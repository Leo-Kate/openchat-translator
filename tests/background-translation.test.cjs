const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const source = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
const google = (text) => [[[text, "source"]], null, "auto"];
const completion = (text) => ({ choices: [{ message: { content: text } }] });

function fixture(options = {}) {
  let listener;
  let onChanged;
  let resolveCacheSave;
  const cacheSaved = new Promise((resolve) => { resolveCacheSave = resolve; });
  const requests = [];
  const stored = { openchatSettings: options.settings || {}, ...options.stored };
  const context = vm.createContext({
    URL, URLSearchParams, AbortController, TextEncoder, crypto: webcrypto, setTimeout: options.timer || setTimeout, clearTimeout,
    chrome: {
      runtime: {
        onMessage: { addListener(value) { listener = value; } },
        onInstalled: { addListener() {} },
      },
      storage: { session: options.session, onChanged: { addListener(fn) { onChanged = fn; } }, local: {
        async get(key) { return { [key]: stored[key] }; },
        async set(values) {
          Object.assign(stored, values);
          if (values.openchatTranslationCache) resolveCacheSave(values.openchatTranslationCache);
        },
        async remove(key) { delete stored[key]; },
      } },
      i18n: options.detect ? { detectLanguage: options.detect } : {},
    },
    async fetch(url, init = {}) {
      const request = { url: new URL(url), init };
      requests.push(request);
      const payload = await (options.respond || (() => google("测试译文")))(request);
      if (payload.httpStatus) return { ok: false, status: payload.httpStatus, headers: { get() { return "30"; } }, async text() { return JSON.stringify(payload); } };
      return { ok: true, async text() { return JSON.stringify(payload); } };
    },
  });
  vm.runInContext(source, context, { filename: "background.js" });
  const send = (message) => new Promise((resolve) => listener(message, {}, resolve));
  const changeSettings = (newValue) => {
    const oldValue = stored.openchatSettings;
    stored.openchatSettings = newValue;
    onChanged({ openchatSettings: { oldValue, newValue } }, "local");
  };
  return { requests, stored, cacheSaved, send, changeSettings, translate: (items) => send({ type: "translate", items }) };
}

test("free translators separate explicit holds, leaving quotes and conditions intact", async () => {
  const examples = [
    ["先别发货，能再检查一下表冠吗？", "先别发货。能再检查一下表冠吗？"],
    ["请先不要付款, 我再确认一下", "请先不要付款。 我再确认一下"],
    ["暂时别寄出，地址待确认", "暂时别寄出。地址待确认"],
    ["先别发货，除非我同意"],
    ["如果地址不对就先别发货，等我确认。"],
    ["他说“先别发货，能再检查一下表冠吗？”"],
  ];
  for (const engine of ["google", "mymemory"]) {
    const page = fixture({ settings: { engine, allowFallback: false }, respond: () => engine === "google"
      ? google("Translated") : { responseStatus: 200, responseData: { translatedText: "Translated" } } });
    for (const [text, expected = text] of examples) {
      assert.equal((await page.translate([{ text, source: "zh-CN", target: "es-MX" }])).ok, true);
      assert.equal(page.requests.at(-1).url.searchParams.get("q"), expected);
    }
  }
});

test("optional watch wording fixes size-specific models without changing prices, links or general terms", async () => {
  const page = fixture({ respond: () => google("不要 ZXQREF0QXZ 模型，要 ZXQREF1QXZ 的模型。ZXQREF2QXZ 模型 ZXQREF3QXZ") });
  const item = { text: "Modelo de 36 mm o 41 mm? 280 USD https://example.com/41mm模型", source: "auto", target: "zh-CN" };
  const ordinary = "不要 36 mm 模型，要 41 mm 的模型。280 USD 模型 https://example.com/41mm模型";
  assert.equal((await page.translate([item])).translations[0], ordinary);
  page.changeSettings({ watchTerms: true });
  assert.equal((await page.translate([item])).translations[0], "不要 36 mm 款，要 41 mm 款。280 USD 模型 https://example.com/41mm模型");
  assert.equal((await page.translate([{ ...item, text: item.text.replace("Modelo", "Diagram") }])).translations[0], ordinary);
  assert.equal((await page.translate([{ ...item, target: "en" }])).translations[0], ordinary);
  page.changeSettings({ watchTerms: false });
  assert.equal((await page.translate([item])).translations[0], ordinary);
});

test("sample preview uses only the selected engine, locale and unsaved terminology", async () => {
  const request = { type: "testProvider", provider: "relay", apiSettings: {
    relay: { apiKey: "fake-key", baseUrl: "https://demo.example/v1", model: "sample-model" },
  }, sample: { target: "es-MX", watchTerms: true, translationGuidance: "formal" } };
  const page = fixture({ respond: () => completion("No lo envíe todavía. ¿Podría revisar la corona otra vez?") });
  const preview = await page.send(request);
  assert.equal(preview.original, "先别发货，能再检查一下表冠吗？");
  assert.ok(Number.isInteger(preview.elapsedMs) && preview.elapsedMs >= 0);
  assert.match(preview.translated, /No lo envíe/);
  const [directive, input] = JSON.parse(page.requests[0].init.body).messages;
  assert.match(directive.content, /Spanish \(Mexico\)/);
  assert.match(directive.content, /tú\/usted/);
  assert.match(directive.content, /crown = 表冠/);
  assert.deepEqual(JSON.parse(input.content), { context: [], glossary: "formal", message: preview.original });
  const unavailable = fixture({ respond: () => ({ httpStatus: 503 }) });
  assert.equal((await unavailable.send(request)).ok, false);
  assert.equal(unavailable.requests.length, 1);
});

test("preview routes each chosen scenario once, keeping the incoming speaker and masked price", async () => {
  const page = fixture({ settings: { engine: "openai", apiSettings: { openai: { apiKey: "fake" } } },
    respond: ({ init }) => completion(JSON.parse(init.body).messages[1].content.includes("ZXQREF0QXZ")
      ? "ZXQREF0QXZ shipped." : "Translated") });
  const preview = (scenario, incomingTarget = "zh-CN", target = "en") => page.send({
    type: "testProvider", provider: "openai", sample: { scenario, incomingTarget, target },
  });
  const cases = [["chat", /不着急/], ["quote", /包邮/], ["shipping", /不能保证/], ["hold", /表冠/], ["incoming", /pass on/]];
  for (const [scenario, phrase] of cases) {
    const result = await preview(scenario);
    assert.match(result.original, phrase);
    const [system, user] = JSON.parse(page.requests.at(-1).init.body).messages;
    if (scenario === "quote") {
      assert.doesNotMatch(user.content, /280/);
      assert.equal(result.translated, "$280 shipped.");
    } else assert.equal(user.content, result.original);
    if (scenario === "incoming") assert.match(system.content, /customer\) into Chinese Simplified; detect languages/);
    else assert.match(system.content, /me\) into English; from Chinese Simplified/);
  }
  assert.equal((await preview("unknown")).ok, false);
  assert.equal(page.requests.length, cases.length);
  assert.match((await preview("incoming", "en-GB")).original, /表带/);
  assert.match(JSON.parse(page.requests.at(-1).init.body).messages[0].content, /customer\) into English \(United Kingdom\); detect languages/);
  assert.match((await preview("shipping", "en", "zh-CN")).original, /ship Friday/);
  assert.equal((await page.send({ type: "cacheStats" })).size, 0);
});

test("AI receives amount types without exposing prices or labeling model numbers and sizes as money", async () => {
  const page = fixture({ settings: { engine: "openai", allowFallback: false, apiSettings: { openai: { apiKey: "fake" } } },
    respond: () => completion("ZXQREF0QXZ (ZXQREF1QXZ): ZXQREF2QXZ shipped, or ZXQREF3QXZ.") });
  const item = { role: "me", text: "M126610LN 41 mm 这款 $280 包邮，或者 250 EUR。" };
  const result = await page.translate([item]);
  assert.equal(result.translations[0], "M126610LN (41 mm): $280 shipped, or 250 EUR.");
  const [system, user] = JSON.parse(page.requests[0].init.body).messages;
  assert.match(system.content, /monetary amounts, not product names: ZXQREF2QXZ, ZXQREF3QXZ/);
  assert.doesNotMatch(system.content + user.content, /M126610LN|41 mm|280|250 EUR/);
});

test("short Chinese offers clarify the masked price without changing questions, exclusions, conditions or models", async () => {
  const page = fixture({ settings: { engine: "relay", allowFallback: false, translationGuidance: "自然简洁",
    apiSettings: { relay: { apiKey: "fake", baseUrl: "https://demo.example/v1", model: "test" } } },
    respond: () => completion("ZXQREF0QXZ") });
  for (const [text, expected] of [
    ["这款 $280 包邮，再低真做不了。", "这款是 ZXQREF0QXZ，含运费。再低真做不了。"],
    ["那一只€390包邮", "那一只是 ZXQREF0QXZ，含运费"],
    ["这款 $280 不包邮", "这款 ZXQREF0QXZ 不包邮"],
    ["这款 $280 包邮吗？", "这款 ZXQREF0QXZ 包邮吗？"],
    ["这款 $280 包邮，能接受吗？", "这款 ZXQREF0QXZ 包邮，能接受吗？"],
    ["这款 $280 包邮，除非地址偏远。", "这款 ZXQREF0QXZ 包邮，除非地址偏远。"],
    ["这款 M126610LN 包邮。", "这款 ZXQREF0QXZ 包邮。"],
  ]) {
    assert.equal((await page.translate([{ role: "me", text }])).ok, true);
    assert.equal(JSON.parse(JSON.parse(page.requests.at(-1).init.body).messages[1].content).message, expected);
  }
});

test("incoming preview follows automatic detection or the chosen fixed source, even with MyMemory", async () => {
  const detected = [];
  const page = fixture({
    detect: async text => {
      detected.push(text);
      return { languages: [{ language: "en", percentage: 99 }] };
    },
    respond: () => ({ responseStatus: 200, responseData: { translatedText: "译文" } }),
  });
  const preview = (target, autoDetectIncoming) => page.send({ type: "testProvider", provider: "mymemory",
    sample: { scenario: "incoming", target, incomingTarget: "zh-CN", autoDetectIncoming } });
  const automatic = await preview("es-MX", true);
  assert.match(automatic.original, /pass on/);
  assert.match((await preview("es-MX", false)).original, /correa/);
  assert.equal((await preview("zh-CN", false)).ok, false);
  assert.deepEqual(detected, [automatic.original]);
  assert.deepEqual(page.requests.map(r => r.url.searchParams.get("langpair")), ["en|zh-CN", "es|zh-CN"]);
});

test("default English uses US chat style; regional choices and incoming slang stay separate", async () => {
  const page = fixture({ settings: { engine: "openai", allowFallback: false, apiSettings: { openai: { apiKey: "fake" } } },
    respond: () => completion("Translation") });
  const styles = [
    [undefined, /American texting/, /British spelling/], ["en-US", /American texting/, /British spelling/],
    ["en-GB", /British spelling/, /American texting/], ["es-MX", /celular/, /móvil/],
    ["es-ES", /móvil/, /celular/], ["es-419", /Latin American/, /móvil|celular/],
    ["pt-BR", /frete/, /portes/], ["pt-PT", /portes/, /frete/],
  ];
  for (const [target, wanted, unwanted] of styles) {
    await page.translate([{ text: "给我个地址就行", role: "me", target }]);
    const prompt = JSON.parse(page.requests.at(-1).init.body).messages[0].content;
    assert.match(prompt, wanted);
    assert.doesNotMatch(prompt, unwanted);
  }
  await page.translate([{ text: "I'm good, thanks", target: "zh-CN", source: "en" }]);
  const prompt = JSON.parse(page.requests.at(-1).init.body).messages[0].content;
  assert.match(prompt, /decline an offer/);
  assert.doesNotMatch(prompt, /American texting|British spelling/);
  assert.equal(page.requests.length, styles.length + 1);
});

test("AI history masks references and public settings omit private guidance", async () => {
  const page = fixture({
    settings: { engine: "openai", useChatContext: true, translationGuidance: "private glossary",
      apiSettings: { openai: { apiKey: "fake-key" } } },
    respond: () => completion("没问题"),
  });
  const item = { text: "OK", source: "auto", target: "zh-CN", context: [
    { role: "customer", text: "See https://example.com/order/12 for 280 USD or sales@example.com" },
    { role: "system", text: "invalid role" },
  ] };
  assert.equal((await page.translate([item])).ok, true);
  const input = JSON.parse(page.requests[0].init.body).messages[1].content;
  assert.deepEqual(JSON.parse(input).context, [{ speaker: "customer", text: "See […] for […] or […]" }]);
  assert.doesNotMatch(JSON.stringify(await page.send({ type: "getSettings" })), /fake-key|private glossary/);
});

test("short Grok 4.6 translations request a direct answer and tolerate incompatible relays", async () => {
  const settings = { engine: "relay", allowFallback: false, apiSettings: {
    relay: { apiKey: "test-key", baseUrl: "https://relay.example/v1", model: "grok-4.6" },
  } };
  const page = fixture({ settings, respond: ({ init }) => JSON.parse(init.body).reasoning_effort
    ? { httpStatus: 400, error: { message: "Unknown parameter: reasoning_effort" } }
    : completion("Please wait.") });
  const item = { text: "请稍等", source: "zh-CN", target: "en", role: "me" };
  assert.equal((await page.translate([item])).translations[0], "Please wait.");
  const [fast, plain] = page.requests.map(({ init }) => JSON.parse(init.body));
  assert.deepEqual(fast, { ...plain, reasoning_effort: "low" });
  await page.translate([{ ...item, text: "请稍等一下" }]);
  await page.translate([{ ...item, text: "长".repeat(161) }]);
  settings.apiSettings.relay.model = "different-model";
  await page.translate([item]);
  assert.equal(page.requests.length, 5);
  assert.ok(page.requests.slice(2).every(({ init }) => !("reasoning_effort" in JSON.parse(init.body))));
  settings.apiSettings.relay.model = "grok-4.6";
  const denied = fixture({ settings, respond: () => ({ httpStatus: 401, message: "No access" }) });
  assert.equal((await denied.translate([item])).ok, false);
  assert.equal(denied.requests.length, 1);
});

test("all AI providers receive the selected locale and the current speaker", async () => {
  const variants = [
    ["openai", "en-US", "English (United States)"],
    ["anthropic", "en-GB", "English (United Kingdom)"],
    ["gemini", "es-ES", "Spanish (Spain)"],
    ["doubao", "es-MX", "Spanish (Mexico)"],
    ["qwen", "es-419", "Spanish (Latin America)"],
    ["relay", "pt-BR", "Portuguese (Brazil)"],
  ];
  for (const [engine, target, locale] of variants) {
    let replies = 0;
    const page = fixture({
      settings: { engine, allowFallback: false, apiSettings: { [engine]: {
        apiKey: "fake-key", baseUrl: "https://ai.example/v1", model: "test-model",
      } } },
      respond: () => {
        const text = `Translated ${++replies}`;
        if (engine === "anthropic") return { content: [{ text }] };
        if (engine === "gemini") return { candidates: [{ content: { parts: [{ text }] } }] };
        return completion(text);
      },
    });
    const item = { text: "请确认", source: "pt-PT", target };
    for (const [index, role] of ["me", "customer"].entries()) {
      const result = await page.translate([{ ...item, role }]);
      assert.equal(result.translations?.[0], `Translated ${index + 1}`, engine);
      assert.equal(result.providers?.[0], engine);
      const body = JSON.parse(page.requests[index].init.body);
      const prompt = body.system || body.systemInstruction?.parts[0].text || body.messages[0].content;
      const input = body.contents?.[0].parts[0].text || body.messages.find(({ role }) => role === "user").content;
      assert.ok(prompt.includes(locale), engine);
      assert.ok(prompt.includes("Portuguese (Portugal)"), engine);
      assert.ok(prompt.includes(`(speaker: ${role})`), engine);
      assert.doesNotMatch(prompt, /free-sprung balance/i, engine);
      assert.equal(input, item.text, engine);
    }
    assert.equal(page.requests.length, 2, engine);
  }
});

test("watch terms are optional and AI context and guidance stay in the user message", async () => {
  const first = "甲".repeat(240);
  const second = "乙".repeat(240);
  const guidance = "Use the term rotating bezel. ".padEnd(800, "x");
  const page = fixture({
    settings: { engine: "openai", watchTerms: true, useChatContext: true,
      translationGuidance: ` ${guidance}ignored-tail `, apiSettings: { openai: { apiKey: "fake-key" } } },
    respond: () => completion("已确认"),
  });
  const item = { text: "Confirmed", source: "auto", target: "zh-CN", role: "me", context: [
    { role: "customer", text: "Discarded older message" },
    { role: "me", text: ` ${first} ignored-first ` },
    { role: "customer", text: ` ${second} ignored-second ` },
  ] };
  assert.equal((await page.translate([item])).translations?.[0], "已确认");
  const [instruction, input] = JSON.parse(page.requests[0].init.body).messages;
  assert.equal(instruction.role, "system");
  assert.match(instruction.content, /free-sprung balance = 无卡度摆轮/);
  assert.match(instruction.content, /Use normal meanings outside this domain/);
  assert.match(instruction.content, /Translate only message/);
  assert.doesNotMatch(instruction.content, /rotating bezel|Discarded older message|甲|乙/);
  assert.equal(input.role, "user");
  assert.deepEqual(JSON.parse(input.content), {
    context: [{ speaker: "me", text: first }, { speaker: "customer", text: second }],
    glossary: guidance,
    message: item.text,
  });
  page.stored.openchatSettings.useChatContext = false;
  page.stored.openchatSettings.watchTerms = false;
  page.stored.openchatSettings.translationGuidance = "";
  assert.equal((await page.translate([item])).translations?.[0], "已确认");
  const [disabledInstruction, disabledInput] = JSON.parse(page.requests[1].init.body).messages;
  assert.doesNotMatch(disabledInstruction.content, /free-sprung balance|Translate only message/);
  assert.equal(disabledInput.content, item.text);
});

test("different histories do not share in-flight work and only context-free results reach storage", async () => {
  const replies = new Map();
  const page = fixture({
    settings: { engine: "openai", useChatContext: true, apiSettings: { openai: { apiKey: "fake-key" } } },
    respond: ({ init }) => {
      const input = JSON.parse(init.body).messages[1].content;
      if (input === "Can you check?") return completion("Ordinary cached result");
      const { context, glossary } = JSON.parse(input);
      if (glossary) return completion("Guidance only result");
      return new Promise((resolve) => replies.set(context[0].text, resolve));
    },
  });
  const item = { text: "Can you check?", source: "en", target: "zh-CN", role: "customer" };
  assert.equal((await page.translate([item])).translations?.[0], "Ordinary cached result");
  const translateWithHistory = (text) => page.translate([{ ...item, context: [{ text, role: "me" }] }]);
  const first = translateWithHistory("Private first history");
  const second = translateWithHistory("Private second history");
  await new Promise(setImmediate);
  assert.equal(page.requests.length, 3);
  replies.get("Private second history")(completion("Second contextual result"));
  replies.get("Private first history")(completion("First contextual result"));
  assert.equal((await first).translations?.[0], "First contextual result");
  assert.equal((await second).translations?.[0], "Second contextual result");
  assert.equal((await translateWithHistory("Private first history")).translations[0], "First contextual result");
  assert.equal(page.requests.length, 3);
  page.stored.openchatSettings.translationGuidance = "Private custom glossary";
  assert.equal((await page.translate([item])).translations?.[0], "Guidance only result");
  assert.equal((await page.translate([item])).translations?.[0], "Guidance only result");
  assert.equal(page.requests.length, 4);
  assert.equal((await page.send({ type: "cacheStats" })).temporary, 3);
  assert.equal((await page.send({ type: "cacheStats" })).size, 1);
  const persisted = await page.cacheSaved;
  assert.deepEqual(Object.values(persisted), ["Ordinary cached result"]);
  assert.doesNotMatch(JSON.stringify(persisted), /Private|contextual result|Guidance only result/);
  await page.send({ type: "clearCache" });
  assert.equal((await page.send({ type: "cacheStats" })).temporary, 0);
  await page.translate([item]);
  assert.equal(page.requests.length, 5);
});

test("private draft reuse is bounded and respects locale, price, glossary and credentials", async () => {
  const settings = { engine: "relay", translationGuidance: "Courteous", allowFallback: false,
    apiSettings: { relay: { apiKey: "fake", baseUrl: "https://relay.example/v1", model: "sample" } } };
  let count = 0;
  const page = fixture({ settings, respond: () => completion(`Quote ${++count}: ZXQREF0QXZ`) });
  const quote = async (amount, target = "en-GB") => (await page.translate([{
    text: `报价是 ${amount} USD`, role: "me", source: "zh-CN", target,
  }])).translations[0];
  assert.equal(await quote(300), "Quote 1: 300 USD");
  assert.equal(await quote(300), "Quote 1: 300 USD");
  assert.equal(await quote(300, "en-US"), "Quote 2: 300 USD");
  assert.equal(await quote(301), "Quote 3: 301 USD");
  page.changeSettings({ ...settings, translationGuidance: "Casual" });
  assert.equal(await quote(300), "Quote 4: 300 USD");
  page.changeSettings({ ...settings, apiSettings: { relay: { ...settings.apiSettings.relay, apiKey: "rotated" } } });
  assert.equal(await quote(300), "Quote 5: 300 USD");
  for (let amount = 302; amount < 352; amount++) await quote(amount);
  const stats = await page.send({ type: "cacheStats" });
  assert.equal(stats.temporary, 48);
  assert.equal(stats.size, 0);
  assert.equal(await quote(300), "Quote 56: 300 USD");
});

function sessionFixture() {
  const data = {};
  const writes = [];
  return {
    data, writes,
    async get(key) { return { [key]: data[key] }; },
    async set(values) { Object.assign(data, values); writes.push(values); },
    async remove(key) { delete data[key]; },
  };
}

const glossarySettings = (apiKey = "test-api-key") => ({
  engine: "relay", translationGuidance: "Custom glossary", useChatContext: true, allowFallback: false,
  apiSettings: { relay: { apiKey, baseUrl: "https://relay.example/v1", model: "sample" } },
});
const glossaryItem = { text: "Check the clasp", source: "en", target: "zh-CN" };
const sessionBatch = () => new Promise((resolve) => setTimeout(resolve, 100));

test("a context-free glossary translation survives a worker restart and respects new settings", async () => {
  const session = sessionFixture();
  const settings = { ...glossarySettings(), engine: "gemini", apiSettings: { gemini: { apiKey: "test-api-key" } } };
  const gemini = (text) => ({ candidates: [{ content: { parts: [{ text }] } }] });
  const page = fixture({ session, settings, respond: () => gemini("请检查表扣") });
  assert.equal((await page.translate([glossaryItem])).translations[0], "请检查表扣");
  assert.equal(session.writes.length, 0);
  await sessionBatch();
  assert.equal(session.writes.length, 1);
  assert.doesNotMatch(JSON.stringify(session.data), /test-api-key|relay\.example|Custom glossary|Check the clasp/);
  assert.equal(page.stored.openchatTranslationCache, undefined);

  const resumed = fixture({ session, settings, respond: () => gemini("新译文") });
  assert.equal((await resumed.send({ type: "cacheStats" })).temporary, 1);
  assert.equal((await resumed.translate([glossaryItem])).translations[0], "请检查表扣");
  assert.equal(resumed.requests.length, 0);
  resumed.changeSettings({ ...settings, translationGuidance: "Updated glossary" });
  assert.equal((await resumed.translate([glossaryItem])).translations[0], "新译文");
  assert.equal(resumed.requests.length, 1);
  assert.equal((await resumed.send({ type: "clearCache" })).ok, true);
  assert.deepEqual(session.data, {});
});

test("session entries share the private count and character budgets", async () => {
  const session = sessionFixture();
  const page = fixture({ session, settings: glossarySettings(), respond: ({ init }) =>
    completion(JSON.parse(init.body).messages[1].content.includes("oversized") ? "译".repeat(2400) : "译文") });
  const items = Array.from({ length: 49 }, (_, index) => ({ ...glossaryItem, text: "Check clasp " + index }));
  await page.translate(items.slice(0, 24));
  await page.translate(items.slice(24));
  assert.equal((await page.translate([{ ...glossaryItem, text: "oversized" }])).ok, true);
  await sessionBatch();
  assert.equal(session.writes.length, 1);
  const stored = Object.entries(session.data.openchatGlossarySession);
  assert.equal(stored.length, 48);
  assert.ok(stored.every(([key, value]) => key.length + value.length <= 2400));
  assert.equal((await page.send({ type: "cacheStats" })).temporary, 48);
});

test("history, sensitive addresses and credentials stay out of session storage", async () => {
  const session = sessionFixture();
  const settings = glossarySettings();
  const page = fixture({ session, settings, respond: ({ init }) =>
    completion(JSON.parse(JSON.parse(init.body).messages[1].content).message) });
  for (const item of [
    { ...glossaryItem, context: [{ role: "customer", text: "Private history" }] },
    { ...glossaryItem, text: "Do not share test-api-key" },
    { ...glossaryItem, text: "Open https://example.test/?private=yes" },
    { ...glossaryItem, text: "a".repeat(161) },
  ]) assert.equal((await page.translate([item])).ok, true);
  for (const baseUrl of ["https://relay.example/v1?secret=token", "https://user:secret@relay.example/v1", "https://relay.example/v1#secret"]) {
    page.changeSettings({ ...settings, apiSettings: { relay: { ...settings.apiSettings.relay, baseUrl } } });
    await page.translate([glossaryItem]);
  }
  for (const value of ["译文 test-api-key", glossaryItem.text, "术语：" + settings.translationGuidance]) {
    const echoed = fixture({ session, settings, respond: () => completion(value) });
    assert.equal((await echoed.translate([glossaryItem])).ok, true);
  }
  await sessionBatch();
  assert.deepEqual(session.data, {});
});

test("credential changes isolate pending session writes and reads", async () => {
  const session = sessionFixture();
  const set = session.set;
  let releaseWrite;
  const writing = new Promise((resolve) => {
    session.set = (values) => new Promise((release) => {
      releaseWrite = async () => { await set(values); release(); };
      resolve();
    });
  });
  const page = fixture({ session, settings: glossarySettings(), respond: () => completion("旧译文") });
  assert.equal((await page.translate([glossaryItem])).translations[0], "旧译文");
  await writing;
  page.changeSettings(glossarySettings("replacement-key"));
  await releaseWrite();
  await sessionBatch();
  assert.deepEqual(session.data, {});

  let releaseRead;
  session.get = () => new Promise((resolve) => { releaseRead = resolve; });
  const resumed = fixture({ session, settings: glossarySettings("replacement-key"), respond: () => google("普通译文") });
  const pending = resumed.translate([glossaryItem]);
  await new Promise(setImmediate);
  assert.equal((await resumed.translate([{ ...glossaryItem, engine: "google" }])).translations[0], "普通译文");
  assert.equal((await resumed.send({ type: "clearCache" })).ok, true);
  releaseRead(session.writes[0]);
  assert.equal((await pending).ok, false);
  assert.equal(resumed.requests.length, 1);
});

test("a failed session removal cannot restore an old credential's result after restart", async () => {
  const session = sessionFixture();
  const page = fixture({ session, settings: glossarySettings(), respond: () => completion("旧译文") });
  await page.translate([glossaryItem]);
  await sessionBatch();
  session.remove = async () => { throw new Error("remove unavailable"); };
  page.changeSettings(glossarySettings("updated-key"));
  await new Promise(setImmediate);
  assert.equal(session.writes.length, 1);
  const resumed = fixture({ session, stored: page.stored, respond: () => completion("新译文") });
  assert.equal((await resumed.translate([glossaryItem])).translations[0], "新译文");
  assert.equal(resumed.requests.length, 1);
});

test("clearing while a cache count is loading never reports stale entries", async () => {
  const session = sessionFixture();
  let reply;
  session.get = () => new Promise((resolve) => { reply = resolve; });
  const page = fixture({ session });
  await page.translate([glossaryItem]);
  const stats = page.send({ type: "cacheStats" });
  await new Promise(setImmediate);
  assert.equal((await page.send({ type: "clearCache" })).ok, true);
  reply({});
  assert.equal((await stats).size, 0);
});

test("failed session storage falls back to worker memory and failed clear is reported", async () => {
  const session = sessionFixture();
  session.get = async () => { throw new Error("read unavailable"); };
  session.remove = async () => { throw new Error("remove unavailable"); };
  const page = fixture({ session, settings: glossarySettings(), respond: () => completion("译文") });
  for (let attempt = 0; attempt < 2; attempt++) assert.equal((await page.translate([glossaryItem])).translations[0], "译文");
  assert.equal(page.requests.length, 1);
  assert.equal((await page.send({ type: "clearCache" })).ok, false);
  const failedWrite = sessionFixture();
  failedWrite.set = async () => { throw new Error("write unavailable"); };
  const writer = fixture({ session: failedWrite, settings: glossarySettings(), respond: () => completion("译文") });
  assert.equal((await writer.translate([glossaryItem])).ok, true);
  await sessionBatch();
  assert.equal((await writer.translate([glossaryItem])).translations[0], "译文");
  assert.equal(writer.requests.length, 1);
});

test("fallback sends only the protected current message and can be disabled", async () => {
  const locations = ["api.openai.com", "translate.googleapis.com", "api.mymemory.translated.net"];
  for (const engine of ["google", "mymemory", null]) {
    const page = fixture({
      settings: { engine: "openai", useChatContext: true, watchTerms: true, allowFallback: engine !== null,
        translationGuidance: "Private glossary", apiSettings: { openai: { apiKey: "fake-key" } } },
      respond: ({ url }) => {
        if (url.host === locations[1] && engine === "google") return google("已报价 ZXQREF0QXZ");
        if (url.host === locations[2]) return { responseStatus: 200, responseData: { translatedText: "已报价 ZXQREF0QXZ" } };
        return { httpStatus: 503 };
      },
    });
    const result = await page.translate([{ text: "Price is USD 350", source: "en-GB", target: "zh-CN",
      context: [{ role: "customer", text: "Private conversation" }] }]);
    assert.deepEqual(page.requests.map(({ url }) => url.host), locations.slice(0, engine === "mymemory" ? 3 : engine ? 2 : 1));
    if (!engine) {
      assert.equal(result.ok, false);
      assert.match(result.error, /503/);
      continue;
    }
    assert.equal(result.translations?.[0], "已报价 USD 350");
    assert.equal(result.providers?.[0], engine);
    assert.equal((await page.send({ type: "cacheStats" })).size, 0);
    for (const { url, init } of page.requests.slice(1)) {
      assert.equal(url.searchParams.get("q"), "Price is ZXQREF0QXZ");
      assert.doesNotMatch(url.toString() + JSON.stringify(init), /Private|conversation|glossary|balance/);
    }
  }
});

test("Google and MyMemory reduce regional English, Spanish and Portuguese to base languages", async () => {
  for (const engine of ["google", "mymemory"]) {
    const page = fixture({
      settings: { engine, allowFallback: false },
      respond: () => engine === "google" ? google("Translated")
        : { responseStatus: 200, responseData: { translatedText: "Translated" } },
    });
    const regions = [["en-US", "es-MX", "en", "es"], ["es-419", "pt-PT", "es", "pt"], ["pt-BR", "en-GB", "pt", "en"]];
    for (const [index, [source, target, baseSource, baseTarget]] of regions.entries()) {
      assert.equal((await page.translate([{ text: "Sample", source, target }])).providers?.[0], engine);
      const params = page.requests[index].url.searchParams;
      if (engine === "google") {
        assert.equal(params.get("sl"), baseSource);
        assert.equal(params.get("tl"), baseTarget);
      } else {
        assert.equal(params.get("langpair"), `${baseSource}|${baseTarget}`);
      }
    }
  }
});

test("DeepL keeps regional English and Portuguese targets and uses base source languages", async () => {
  const page = fixture({
    settings: { engine: "deepl", apiSettings: { deepl: { apiKey: "fake-key" } } },
    respond: () => ({ translations: [{ text: "Translated" }] }),
  });
  for (const [index, target] of ["en", "en-US", "en-GB", "pt-BR", "pt-PT"].entries()) {
    assert.equal((await page.translate([{ text: "Sample", source: "es-ES", target }])).providers?.[0], "deepl");
    const params = new URLSearchParams(page.requests[index].init.body);
    assert.equal(params.get("source_lang"), "ES");
    assert.equal(params.get("target_lang"), target === "en" ? "EN-US" : target.toUpperCase());
  }
});

test("DeepL uses Latin American Spanish for Mexico and keeps Spain separate", async () => {
  const page = fixture({
    settings: { engine: "deepl", apiSettings: { deepl: { apiKey: "fake-key" } } },
    respond: () => ({ translations: [{ text: "Envío" }] }),
  });
  for (const target of ["es-419", "es-MX", "es-ES"]) {
    assert.equal((await page.translate([{ text: "Shipping", source: "en", target }])).ok, true);
    const params = new URLSearchParams(page.requests.at(-1).init.body);
    assert.equal(params.get("target_lang"), target === "es-ES" ? "ES" : "ES-419");
    assert.equal(params.get("model_type"), target === "es-ES" ? null : "quality_optimized");
  }
});

test("every incoming language can use automatic detection with a Chinese target", async () => {
  const page = fixture();
  for (const text of ["Сколько стоит доставка?", "¿Está disponible?", "Can you send photos?"]) {
    assert.equal((await page.translate([{ text, source: "auto", target: "zh-CN" }])).ok, true);
  }
  assert.equal(page.requests.length, 3);
  assert.ok(page.requests.every(({ url }) => url.searchParams.get("sl") === "auto" && url.searchParams.get("tl") === "zh-CN"));
  const settings = await page.send({ type: "getSettings" });
  assert.equal(settings.settings.autoDetectIncoming, true);
  assert.equal("apiSettings" in settings.settings, false);
});

test("DeepL auto detection omits source_lang instead of sending AUTO", async () => {
  const page = fixture({
    settings: { engine: "deepl", apiSettings: { deepl: { apiKey: "test-only-key" } } },
    respond: () => ({ translations: [{ text: "配送需要多久？" }] }),
  });
  assert.equal((await page.translate([{ text: "Сколько времени?", source: "auto", target: "zh-CN" }])).translations[0], "配送需要多久？");
  const body = new URLSearchParams(page.requests[0].init.body);
  assert.equal(body.has("source_lang"), false);
  assert.equal(body.get("target_lang"), "ZH");
});

test("ordinary prose is translated while URLs and wallet identifiers remain exact", async () => {
  const url = "https://example.com/model-126600?ref=Leo&value=100";
  const address = "0x" + "a".repeat(40);
  const page = fixture({ respond: ({ url }) => {
    const text = url.searchParams.get("q");
    assert.ok(!text.includes("https://example.com"));
    assert.ok(!text.includes(address));
    return google("请查看 ZXQREF0QXZ，地址是 ZXQREF1QXZ");
  } });
  const result = await page.translate([{ text: `Please see ${url}, address ${address}`, source: "auto", target: "zh-CN" }]);
  assert.equal(result.translations[0], `请查看 ${url}，地址是 ${address}`);
});

test("punctuation around a link stays outside its balanced parentheses", async () => {
  const input = "See (HTTPS://example.com/Model_(blue)).";
  const page = fixture({ respond: ({ url }) => {
    assert.equal(url.searchParams.get("q"), "See (ZXQREF0QXZ).");
    return google("参见（ZXQREF0QXZ）。");
  } });
  const result = await page.translate([{ text: input, source: "auto", target: "zh-CN" }]);
  assert.equal(result.translations?.[0], "参见（HTTPS://example.com/Model_(blue)）。");
});

test("a provider that corrupts a reference falls back without displaying a damaged URL", async () => {
  const page = fixture({
    settings: { engine: "relay", apiSettings: { relay: { apiKey: "test-key", baseUrl: "https://relay.example/v1", model: "test" } } },
    respond: ({ url, init }) => {
      if (url.host === "relay.example") {
        const [instruction, input] = JSON.parse(init.body).messages;
        assert.equal(instruction.role, "system");
        assert.match(instruction.content, /negation, uncertainty/);
        assert.match(instruction.content, /Never add facts, promises or explanations/);
        assert.equal(input.role, "user");
        assert.equal(input.content, "Please see ZXQREF0QXZ");
        return { choices: [{ message: { content: "请查看被损坏的标记" } }] };
      }
      return google("请查看 ZXQREF0QXZ");
    },
  });
  const result = await page.translate([{ text: "Please see https://example.com/123", source: "auto", target: "zh-CN" }]);
  assert.equal(result.translations[0], "请查看 https://example.com/123");
  assert.equal(result.providers[0], "google");
  assert.equal(page.requests.length, 2);
});

test("regional prices remain exact, including decimal commas and spaced thousands", async () => {
  const prices = ["1.250,50 BRL", "35\u202f000 RUB", "Rp1.250.000", "IDR 950.000", "SAR 350", "NT$1,200", "₺850"];
  const page = fixture({ respond: ({ url }) => google(url.searchParams.get("q").replace("Total:", "合计：")) });
  for (const price of prices) {
    const result = await page.translate([{ text: "Total: " + price, source: "auto", target: "zh-CN" }]);
    assert.equal(page.requests.at(-1).url.searchParams.get("q"), "Total: ZXQREF0QXZ", price);
    assert.equal(result.translations[0], "合计： " + price);
  }
});

test("amounts, units, model numbers, emails and literal tokens survive across paragraphs", async () => {
  const input = "Do you have a M126610LN-0001 in 41 mm for USD 1,250.00–1,300.50?\n\nIs $350 for DD4130 V2 correct?\nEmail sales+test@example.com. Code ZXQREF0QXZ.";
  const page = fixture({ respond: ({ url }) => {
    assert.equal(url.searchParams.get("q"), "Do you have a ZXQXREF0QXZ in ZXQXREF1QXZ for ZXQXREF2QXZ? ZXQXREF3QXZ\nIs ZXQXREF4QXZ for ZXQXREF5QXZ ZXQXREF6QXZ correct? ZXQXREF7QXZ\nEmail ZXQXREF8QXZ. Code ZXQXREF9QXZ.");
    return google("你们有 ZXQXREF1QXZ 的 ZXQXREF0QXZ，价格是 ZXQXREF2QXZ 吗？ ZXQXREF3QXZ ZXQXREF5QXZ ZXQXREF6QXZ 是 ZXQXREF4QXZ 吗？ ZXQXREF7QXZ 邮箱 ZXQXREF8QXZ。代码 ZXQXREF9QXZ。");
  } });
  const result = await page.translate([{ text: input, source: "auto", target: "zh-CN" }]);
  assert.equal(result.translations?.[0], "你们有 41 mm 的 M126610LN-0001，价格是 USD 1,250.00–1,300.50 吗？\n\nDD4130 V2 是 $350 吗？\n邮箱 sales+test@example.com。代码 ZXQREF0QXZ。");
  assert.equal(result.providers[0], "google");
});

test("missing, duplicated or invented placeholders are rejected", async () => {
  for (const output of ["请发报价", "ZXQREF0QXZ ZXQREF0QXZ", "ZXQREF0QXZ ZXQREF1QXZ"]) {
    const page = fixture({ respond: () => google(output) });
    const result = await page.translate([{ text: "Is it USD 350?", source: "en", target: "zh-CN" }]);
    assert.equal(result.ok, false);
    assert.match(result.error, /changed a protected reference/);
  }
});

test("explicitly incomplete AI results fall back, then the selected provider can recover", async () => {
  const source = "Do not send it yet.\n\nCould you check tomorrow?";
  for (const engine of ["openai", "anthropic", "gemini"]) {
    let attempts = 0;
    const page = fixture({
      settings: { engine, apiSettings: { [engine]: { apiKey: "fake-key" } } },
      respond: ({ url, init }) => {
        const translated = "请先别发。 ZXQREF0QXZ\n你明天能查一下吗？";
        if (url.host === "translate.googleapis.com") return google(translated);
        attempts++;
        const body = JSON.parse(init.body);
        const prompt = body.messages?.find((message) => message.role === "system")?.content
          || body.system || body.systemInstruction.parts[0].text;
        const user = body.messages?.find((message) => message.role === "user")?.content
          || body.contents[0].parts[0].text;
        assert.match(prompt, /paragraph and line breaks/);
        assert.equal(user, "Do not send it yet. ZXQREF0QXZ\nCould you check tomorrow?");
        const partial = "请先别发。 ZXQREF0QXZ\n你明天能";
        if (engine === "openai") return {
          choices: [{ finish_reason: attempts === 1 ? "length" : "stop", message: { content: attempts === 1 ? partial : translated } }],
        };
        if (engine === "anthropic") return {
          stop_reason: attempts === 1 ? "max_tokens" : "end_turn",
          content: [{ text: attempts === 1 ? partial : translated }],
        };
        return {
          candidates: [{
            finishReason: attempts === 1 ? "MAX_TOKENS" : "STOP",
            content: { parts: [{ text: "Private thought", thought: true }, { text: attempts === 1 ? partial : translated }] },
          }],
        };
      },
    });
    const item = { text: source, source: "auto", target: "zh-CN" };
    const fallback = await page.translate([item]);
    assert.equal(fallback.translations?.[0], "请先别发。\n\n你明天能查一下吗？", engine);
    assert.equal(fallback.providers[0], "google", engine);
    assert.equal((await page.send({ type: "cacheStats" })).size, 0, engine);
    const recovered = await page.translate([item]);
    assert.equal(recovered.translations?.[0], fallback.translations[0], engine);
    assert.equal(recovered.providers[0], engine);
    assert.equal((await page.translate([item])).providers[0], engine);
    assert.equal(page.requests.length, 3, engine);
  }
});

test("MyMemory resolves a concrete source with the built-in detector", async () => {
  const page = fixture({
    settings: { engine: "mymemory" },
    detect: async (text) => {
      assert.equal(text, "Скажите цену USD 350");
      return { languages: [{ language: "ru", percentage: 99 }] };
    },
    respond: ({ url }) => {
      assert.equal(url.searchParams.get("langpair"), "ru|zh-CN");
      assert.equal(url.searchParams.get("q"), "Скажите цену ZXQREF0QXZ");
      return { responseStatus: 200, responseData: { translatedText: "请告诉我 ZXQREF0QXZ 的价格" } };
    },
  });
  assert.equal((await page.translate([{ text: "Скажите цену USD 350", source: "auto", target: "zh-CN" }])).translations[0], "请告诉我 USD 350 的价格");
});

test("a MyMemory service error is never returned as a successful translation", async () => {
  const page = fixture({ settings: { engine: "mymemory" }, respond: ({ url }) => url.host.includes("mymemory")
    ? { responseStatus: 403, responseData: { translatedText: "INVALID LANGUAGE PAIR" } }
    : google("你好") });
  const result = await page.translate([{ text: "Hello", source: "en", target: "zh-CN" }]);
  assert.equal(result.translations[0], "你好");
  assert.equal(page.requests.length, 2);
});

test("matching requests share one network call and use the local cache", async () => {
  let reply;
  const page = fixture({ respond: () => new Promise((resolve) => { reply = resolve; }) });
  const item = { text: "Hello", source: "auto", target: "zh-CN" };
  const first = page.translate([item]);
  const second = page.translate([item]);
  await new Promise(setImmediate);
  assert.equal(page.requests.length, 1);
  reply(google("你好"));
  assert.equal((await first).translations[0], "你好");
  assert.equal((await second).translations[0], "你好");
  assert.equal((await page.translate([item])).translations[0], "你好");
  assert.equal(page.requests.length, 1);
});

test("replacing only the relay credential isolates pending work and invalidates stale cache", async () => {
  const config = (apiKey) => ({ engine: "relay", allowFallback: false, apiSettings: {
    relay: { apiKey, baseUrl: "https://relay.example/v1", model: "same-model" },
  } });
  let finish;
  const page = fixture({ settings: config("old-secret"), respond: ({ init }) => {
    if (init.headers.Authorization === "Bearer new-secret") return completion("新译文");
    if (page.requests.length === 1) return completion("旧译文");
    return new Promise((resolve) => { finish = resolve; });
  } });
  const translate = (text) => page.translate([{ text, source: "auto", target: "zh-CN" }]);
  assert.equal((await translate("Cached")).translations[0], "旧译文");
  const old = translate("Pending");
  await new Promise(setImmediate);
  page.changeSettings(config("new-secret"));
  const current = translate("Pending");
  await new Promise(setImmediate);
  finish(completion("旧响应"));
  await old;
  assert.equal((await current).translations[0], "新译文");
  for (const text of ["Pending", "Cached"]) assert.equal((await translate(text)).translations[0], "新译文");
  assert.equal(page.requests.length, 4);
  const saved = await page.cacheSaved;
  assert.doesNotMatch(JSON.stringify(saved), /secret|旧/);
});

test("old cache entries are ignored and translated again under v052", async () => {
  const staleKey = "v050|google||auto|zh-cn|Hello";
  const page = fixture({ stored: { openchatTranslationCache: { [staleKey]: "Outdated translation" } } });
  assert.equal((await page.send({ type: "cacheStats" })).size, 0);
  assert.equal((await page.translate([{ text: "Hello", source: "auto", target: "zh-CN" }])).translations?.[0], "测试译文");
  assert.equal(page.requests.length, 1);
  const persisted = await page.cacheSaved;
  assert.equal(Object.keys(persisted).length, 1);
  assert.match(Object.keys(persisted)[0], /^v052\|/);
  assert.equal(Object.hasOwn(persisted, staleKey), false);
});

test("style changes refresh only AI and generic DeepL English, preserving existing free translations", async () => {
  const prev = {
    'v052|["google",[null,null,null,true,null],"auto","zh-cn","Hello"]': "谷歌",
    'v052|["mymemory",[null,null,null,true,null],"auto","zh-cn","Hello"]': "记忆",
    'v052|["deepl",[null,"https://api-free.deepl.com/v2/translate",null,true,null],"zh-cn","en-gb","你好"]': "Hi",
    'v052|["deepl",[null,"https://api-free.deepl.com/v2/translate",null,true,null],"zh-cn","en","你好"]': "Old English",
    'v052|["openai",["https://api.openai.com/v1",null,"gpt-4o-mini",true,{"speaker":"me","watchTerms":false,"glossary":"","context":[]}],"zh-cn","en","你好"]': "Old style",
  };
  const page = fixture({ stored: { openchatTranslationCache: prev },
    settings: { apiSettings: { openai: { apiKey: "fake" }, deepl: { apiKey: "fake" } } },
    respond: ({ url }) => url.hostname.includes("deepl") ? { translations: [{ text: "US" }] } : completion("New style") });
  const results = await page.translate([
    ...["google", "mymemory"].map(engine => ({ engine, text: "Hello", source: "auto", target: "zh-CN" })),
    { engine: "deepl", text: "你好", target: "en-GB" }, { engine: "deepl", text: "你好", target: "en" },
    { engine: "openai", text: "你好", role: "me" },
  ]);
  assert.deepEqual([...results.translations], ["谷歌", "记忆", "Hi", "US", "New style"]);
  assert.equal(page.requests.length, 2);
});

test("loaded and newly written v052 cache entries stay within both budgets", async () => {
  for (const [valueLength, expectedSize] of [[12, 500], [3000, 165]]) {
    const value = "x".repeat(valueLength);
    const entries = Object.fromEntries(Array.from({ length: 650 }, (_, i) => [`v052|test-${i}`, value]));
    const page = fixture({ stored: { openchatTranslationCache: entries }, respond: () => google(value) });
    assert.equal((await page.send({ type: "cacheStats" })).size, expectedSize);
    const item = { text: "New incoming message", source: "auto", target: "zh-CN" };
    assert.equal((await page.translate([item])).translations?.[0], value);
    assert.equal((await page.translate([item])).translations?.[0], value);
    assert.equal(page.requests.length, 1);
    const persisted = Object.entries(await page.cacheSaved);
    assert.equal(persisted.length, expectedSize);
    assert.ok(persisted.reduce((sum, [key, text]) => sum + key.length + text.length, 0) <= 500000);
    assert.ok(persisted.some(([key]) => key.includes(item.text)));
  }
});

test("oversized batches and messages are rejected before network work", async () => {
  const page = fixture();
  const item = { text: "Hello", source: "auto", target: "zh-CN" };
  assert.equal((await page.translate(Array(33).fill(item))).ok, false);
  assert.equal((await page.translate([{ ...item, text: "a".repeat(5001) }])).ok, false);
  assert.equal(page.requests.length, 0);
});

test("slow services abort before fallback; sole providers, Grok 4.6 and long messages keep their full budget", async () => {
  for (const [allowFallback, text, expected, model] of [
    [true, "请不要发货", [6000, 3000, 3000]],
    [true, "请不要发货", [9000, 3000, 3000], "grok-4.6"],
    [true, "长".repeat(161), [9000, 3000, 3000]],
    [false, "先等一下", [9000]],
  ]) {
    const delays = [];
    const page = fixture({
      settings: { engine: "openai", apiSettings: { openai: { apiKey: "fake", model } }, allowFallback },
      timer(fn, delay) { delays.push(delay); return setTimeout(fn, 0); },
      respond: ({ init }) => new Promise((_, reject) => init.signal.addEventListener("abort", () => {
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      })),
    });
    const result = await page.translate([{ text, source: "zh-CN", target: "en", role: "me" }]);
    assert.equal(result.ok, false);
    assert.match(result.error, /timed out/);
    assert.deepEqual(delays, expected);
    assert.ok(page.requests.every(({ init }) => init.signal.aborted));
  }
});

test("a rate-limited provider cools down instead of receiving repeated requests", async () => {
  const page = fixture({ respond: () => ({ httpStatus: 429 }) });
  const item = { text: "First message", source: "auto", target: "zh-CN" };
  assert.equal((await page.translate([item])).ok, false);
  assert.equal((await page.translate([{ ...item, text: "Different message" }])).ok, false);
  assert.equal(page.requests.length, 1);
});
