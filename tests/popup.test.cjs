const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "popup.js"), "utf8");
const html = fs.readFileSync(path.join(__dirname, "..", "popup.html"), "utf8");

function element(type) {
  return {
    type, value: "", style: {}, dataset: {}, children: [], listeners: {},
    addEventListener(name, handler) { this.listeners[name] = handler; },
    appendChild(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; },
    querySelectorAll() { return this.children.flatMap((child) => child.children).filter((child) => child.dataset.configField); },
  };
}

async function fixture(initial = {}, preview = {}, displayMode, responses = {}) {
  const elements = Object.fromEntries([...html.matchAll(/<\w+([^>]*?) id="([^"]+)"([^>]*)>/g)].map(([, before, id, after]) => [
    id, element((before + after).match(/ type="([^"]+)"/)?.[1]),
  ]));
  const engineOptions = [...html.match(/<select id="engine">([\s\S]*?)<\/select>/)[1].matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)]
    .map(([, value, textContent]) => ({ value, textContent }));
  Object.defineProperty(elements.engine, "selectedOptions", {
    get() { return engineOptions.filter(({ value }) => value === this.value); },
  });
  const stored = { openchatSettings: structuredClone(initial), openchatShowOriginal: displayMode };
  const writes = [];
  const messages = [];
  let storageListener;
  let rejectDisplayMode = false;
  function changeDisplayMode(newValue, area = "local") {
    const oldValue = stored.openchatShowOriginal;
    if (area === "local") stored.openchatShowOriginal = newValue;
    storageListener({ openchatShowOriginal: { oldValue, newValue } }, area);
  }
  const context = vm.createContext({
    URL, setTimeout() {}, clearTimeout() {},
    Option: class { constructor(label, value) { this.label = label; this.value = value; } },
    document: { getElementById: (id) => elements[id], createElement: () => element() },
    chrome: {
      storage: {
        onChanged: { addListener(listener) { storageListener = listener; } },
        local: {
          async get(keys) { return Object.fromEntries(keys.map((key) => [key, stored[key]])); },
          async set(values) {
            writes.push(structuredClone(values));
            if (Object.hasOwn(values, "openchatShowOriginal")) {
              if (rejectDisplayMode) throw new Error("Storage write failed");
              changeDisplayMode(values.openchatShowOriginal);
            } else {
              Object.assign(stored, structuredClone(values));
            }
          },
        },
      },
      runtime: {
        sendMessage(message, callback) {
          messages.push(structuredClone(message));
          callback(responses[message.type] ?? (message.type === "testProvider" ? preview : { ok: true }));
        },
      },
      tabs: { async query() { return []; } },
    },
  });
  await vm.runInContext(source, context, { filename: "popup.js" });
  return {
    elements, writes, messages, saved: () => stored.openchatSettings, save: elements.save.listeners.click,
    changeDisplayMode,
    failDisplayModeWrites() { rejectDisplayMode = true; },
    chooseDisplayMode(showOriginal) {
      elements.displayDual.checked = showOriginal;
      elements.displaySingle.checked = !showOriginal;
      const target = showOriginal ? elements.displayDual : elements.displaySingle;
      return target.listeners.change({ target });
    },
    switchTo(engine) {
      elements.engine.value = engine;
      elements.engine.listeners.change();
    },
    providerField(key) {
      return elements.providerConfig.querySelectorAll().find((field) => field.dataset.configField === key);
    },
  };
}

test("message display uses the dedicated preference and falls back to the legacy setting", async () => {
  const popup = await fixture({ showOriginal: false }, {}, true);
  const { displayDual, displaySingle } = popup.elements;
  assert.equal(displayDual.checked, true);
  assert.equal(displaySingle.disabled, false);
  popup.changeDisplayMode(false, "sync");
  assert.equal(displayDual.checked, true);
  popup.changeDisplayMode(undefined);
  assert.equal(displayDual.checked, false);
  assert.equal(displaySingle.checked, true);
  popup.changeDisplayMode(true);
  assert.equal(displayDual.checked, true);

  const defaults = await fixture();
  assert.equal(defaults.elements.displayDual.checked, true);
});

test("message display saves immediately without touching unsaved settings or the legacy value", async () => {
  const popup = await fixture({ showOriginal: true, targetLang: "en" });
  popup.elements.targetLang.value = "pt-BR";
  await popup.chooseDisplayMode(false);
  assert.deepEqual(popup.writes, [{ openchatShowOriginal: false }]);
  assert.equal(popup.elements.displaySingle.checked, true);
  assert.equal(popup.saved().targetLang, "en");

  await popup.save();
  assert.deepEqual(Object.keys(popup.writes[1]), ["openchatSettings"]);
  assert.equal(popup.saved().showOriginal, true);
  assert.equal(popup.saved().targetLang, "pt-BR");
  assert.equal(popup.elements.displaySingle.checked, true);
});

test("message display reports a failed write and restores the saved selection", async () => {
  const popup = await fixture({ showOriginal: false });
  popup.failDisplayModeWrites();
  await popup.chooseDisplayMode(true);
  assert.equal(popup.elements.displayDual.checked, false);
  assert.equal(popup.elements.displaySingle.checked, true);
  assert.equal(popup.elements.status.textContent, "消息显示切换失败，请重试");
  assert.match(popup.elements.status.className, /\berror\b/);
});

test("rapid display changes reach storage in order before the popup can close", async () => {
  const popup = await fixture();
  const writes = [popup.chooseDisplayMode(false), popup.chooseDisplayMode(true)];
  assert.deepEqual(popup.writes, [{ openchatShowOriginal: false }, { openchatShowOriginal: true }]);
  await Promise.all(writes);
  assert.equal(popup.elements.displayDual.checked, true);
});

test("language swap updates the draft until settings are saved", async () => {
  const { elements, writes, save, saved } = await fixture({ sourceLang: "zh-CN", targetLang: "en-GB" });
  elements.swapLang.listeners.click();
  assert.equal(elements.sourceLang.value, "en-GB");
  assert.equal(elements.targetLang.value, "zh-CN");
  assert.match(elements.status.textContent, /保存后生效/);
  assert.deepEqual(writes, []);
  await save();
  assert.equal(saved().sourceLang, "en-GB");
  assert.equal(saved().targetLang, "zh-CN");
});

test("failed cache clear retains the count and reports the error", async () => {
  const { elements } = await fixture({}, {}, undefined, {
    cacheStats: { ok: true, size: 2, temporary: 1 },
    clearCache: { ok: false, error: "无法清空翻译缓存" },
  });
  await elements.clearCache.listeners.click();
  assert.equal(elements.cacheStats.textContent, "缓存 3 条");
  assert.equal(elements.status.textContent, "无法清空翻译缓存");
  assert.match(elements.status.className, /\berror\b/);
});

test("preview reports service time without saving or changing the selected language", async () => {
  const { elements, saved } = await fixture({}, { ok: true, elapsedMs: 1563, original: "请稍等", translated: "One moment, please." });
  elements.targetLang.value = "en-GB";
  await elements.testProvider.listeners.click();
  assert.match(elements.status.textContent, /引擎耗时 1\.56 秒\n示例：请稍等\n译文：One moment, please\./);
  assert.equal(elements.testProvider.disabled, false);
  assert.equal(elements.testScenario.disabled, false);
  elements.testScenario.listeners.change();
  assert.equal(elements.status.textContent, "");
  assert.deepEqual(saved(), {});
});

test("changing the preview scenario sends the current draft only when the user requests a test", async () => {
  const initial = { sourceLang: "zh-CN", targetLang: "en" };
  const { elements, messages, writes, saved, save } = await fixture(initial, { ok: true });
  elements.sourceLang.value = "ja";
  elements.targetLang.value = "en-GB";
  elements.watchTerms.checked = true;
  elements.translationGuidance.value = " 用口语 ";
  elements.testScenario.value = "incoming";
  await elements.testScenario.listeners.change?.();
  assert.deepEqual(messages.filter(({ type }) => type === "testProvider"), []);

  await elements.testProvider.listeners.click();
  assert.deepEqual(messages.filter(({ type }) => type === "testProvider").map(({ sample }) => sample), [{
    scenario: "incoming", target: "en-GB", incomingTarget: "ja", autoDetectIncoming: true, watchTerms: true, translationGuidance: "用口语",
  }]);
  assert.deepEqual(writes, []);
  assert.deepEqual(saved(), initial);

  await save();
  assert.equal(Object.hasOwn(saved(), "testScenario"), false);
  assert.equal(Object.hasOwn(saved(), "scenario"), false);
});

test("AI controls follow the selected engine and preserve the settings across switches", async () => {
  const popup = await fixture();
  const { elements } = popup;
  assert.equal(elements.aiQualityFields.hidden, true);
  assert.equal(elements.engineSummary.textContent, "Google Translate");
  assert.equal(elements.aiQualityUnavailable.hidden, false);
  assert.equal(elements.translationGuidance.value, "");
  assert.equal(elements.useChatContext.checked, false);
  assert.equal(elements.watchTerms.checked, false);
  assert.equal(elements.allowFallback.checked, true);

  for (const engine of ["relay", "openai", "anthropic", "gemini", "doubao", "qwen"]) {
    popup.switchTo(engine);
    assert.equal(elements.aiQualityFields.hidden, false, engine);
    assert.equal(elements.aiQualityUnavailable.hidden, true, engine);
  }
  elements.translationGuidance.value = "表冠 = crown\n" + "长".repeat(800);
  elements.useChatContext.checked = true;
  elements.watchTerms.checked = true;
  elements.allowFallback.checked = false;
  for (const engine of ["google", "mymemory", "deepl"]) {
    popup.switchTo(engine);
    assert.equal(elements.aiQualityFields.hidden, true, engine);
  }
  popup.switchTo("google");
  await popup.save();
  assert.equal(popup.saved().translationGuidance.length, 800);
  assert.match(popup.saved().translationGuidance, /^表冠 = crown\n/);
  assert.equal(popup.saved().useChatContext, true);
  assert.equal(popup.saved().watchTerms, true);
  assert.equal(popup.saved().allowFallback, false);
});

test("closed sections reflect live preferences without exposing custom identifiers", async () => {
  const popup = await fixture({ engine: "relay", watchTerms: true, translationGuidance: "tone",
    apiSettings: { relay: { model: "gemini-3.5-flash-lite" } } });
  const { elements } = popup;
  assert.equal(elements.engineSummary.textContent, "Gemini · 中转站");
  assert.equal(elements.qualitySummary.textContent, "腕表术语 · 自定义");
  popup.providerField("model").value = "my-custom-endpoint";
  elements.autoTranslate.checked = false;
  elements.providerConfig.listeners.input();
  assert.equal(elements.engineSummary.textContent, "OpenAI 兼容中转站");
  assert.equal(elements.chatSummary.textContent, "手动翻译");
  popup.switchTo("google");
  assert.equal(elements.qualitySummary.textContent, "腕表术语");
});

test("editing providers keeps other credentials and loads legacy baseURL fields", async () => {
  const popup = await fixture({ engine: "openai", targetLang: "pt-BR", apiSettings: {
    openai: { apiKey: "example-openai-key", baseURL: "https://legacy.example/v1", model: "example-openai-model" },
    relay: { apiKey: "example-relay-key", baseURL: "https://relay.example/v1", model: "example-relay-model" },
  } });
  assert.equal(popup.elements.targetLang.value, "pt-BR");
  assert.equal(popup.providerField("baseUrl").value, "https://legacy.example/v1");
  popup.providerField("baseUrl").value = "https://api.openai.com/v1";
  popup.providerField("model").value = "new-openai-model";
  popup.switchTo("relay");
  assert.equal(popup.providerField("baseUrl").value, "https://relay.example/v1");
  assert.equal(popup.elements.engineSummary.textContent, "OpenAI 兼容中转站");
  popup.providerField("model").value = "new-relay-model";
  popup.switchTo("google");
  await popup.save();
  assert.deepEqual(popup.saved().apiSettings.openai, {
    apiKey: "example-openai-key", baseUrl: "https://api.openai.com/v1", model: "new-openai-model",
  });
  assert.deepEqual(popup.saved().apiSettings.relay, {
    apiKey: "example-relay-key", baseUrl: "https://relay.example/v1", model: "new-relay-model",
  });
});
