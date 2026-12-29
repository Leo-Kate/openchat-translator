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

async function fixture(initial = {}, preview = {}) {
  const elements = Object.fromEntries([...html.matchAll(/<\w+([^>]*?) id="([^"]+)"([^>]*)>/g)].map(([, before, id, after]) => [
    id, element((before + after).match(/ type="([^"]+)"/)?.[1]),
  ]));
  let stored = structuredClone(initial);
  const context = vm.createContext({
    URL, setTimeout() {}, clearTimeout() {},
    Option: class { constructor(label, value) { this.label = label; this.value = value; } },
    document: { getElementById: (id) => elements[id], createElement: () => element() },
    chrome: {
      storage: { local: {
        async get() { return { openchatSettings: stored }; },
        async set({ openchatSettings }) { stored = structuredClone(openchatSettings); },
      } },
      runtime: { sendMessage(message, callback) { callback(message.type === "testProvider" ? preview : { ok: true }); } },
      tabs: { async query() { return []; } },
    },
  });
  await vm.runInContext(source, context, { filename: "popup.js" });
  return {
    elements, saved: () => stored, save: elements.save.listeners.click,
    switchTo(engine) {
      elements.engine.value = engine;
      elements.engine.listeners.change();
    },
    providerField(key) {
      return elements.providerConfig.querySelectorAll().find((field) => field.dataset.configField === key);
    },
  };
}

test("preview reports service time without saving or changing the selected language", async () => {
  const { elements, saved } = await fixture({}, { ok: true, elapsedMs: 1563, original: "请稍等", translated: "One moment, please." });
  elements.targetLang.value = "en-GB";
  await elements.testProvider.listeners.click();
  assert.match(elements.status.textContent, /引擎耗时 1\.56 秒\n示例：请稍等\n译文：One moment, please\./);
  assert.equal(elements.testProvider.disabled, false);
  assert.deepEqual(saved(), {});
});

test("AI controls follow the selected engine and preserve the settings across switches", async () => {
  const popup = await fixture();
  const { elements } = popup;
  assert.equal(elements.aiQualityFields.hidden, true);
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
