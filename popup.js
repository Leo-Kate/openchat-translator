const DEFAULT_API_SETTINGS = {
  deepl: { apiKey: "", endpoint: "https://api-free.deepl.com/v2/translate" },
  openai: { apiKey: "", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  anthropic: { apiKey: "", model: "claude-3-5-haiku-latest" },
  gemini: { apiKey: "", model: "gemini-2.0-flash" },
  doubao: { apiKey: "", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", model: "" },
  qwen: { apiKey: "", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  relay: { apiKey: "", baseUrl: "", model: "" },
};

const DEFAULTS = {
  enabled: true,
  engine: "google",
  sourceLang: "zh-CN",
  targetLang: "en",
  autoDetectIncoming: true,
  autoTranslate: true,
  translateOutgoing: true,
  sendAfterTranslate: false,
  translationColor: "#2563eb",
  fontSize: 13,
  translationGuidance: "",
  useChatContext: false,
  watchTerms: false,
  allowFallback: true,
  apiSettings: DEFAULT_API_SETTINGS,
};

const LANGUAGES = [
  ["zh-CN", "中文"], ["en", "英语"], ["en-US", "英语（美国）"], ["en-GB", "英语（英国）"],
  ["es", "西班牙语"], ["es-ES", "西班牙语（西班牙）"], ["es-MX", "西班牙语（墨西哥）"], ["es-419", "西班牙语（拉美）"],
  ["pt", "葡萄牙语"], ["pt-BR", "葡萄牙语（巴西）"], ["pt-PT", "葡萄牙语（葡萄牙）"],
  ["fr", "法语"], ["de", "德语"], ["it", "意大利语"], ["ja", "日语"], ["ko", "韩语"],
  ["ar", "阿拉伯语"], ["ru", "俄语"], ["id", "印度尼西亚语"],
];

const PROVIDER_META = {
  google: { help: "无需 Key。Google 公开接口可能受到网络或频率限制。" },
  mymemory: { help: "无需 Key。适合个人测试，有免费额度和频率限制。" },
  deepl: { fields: [["API Key", "apiKey", "password"], ["API 地址", "endpoint", "text"]], help: "支持 api-free.deepl.com 和 api.deepl.com。" },
  openai: { fields: [["API Key", "apiKey", "password"], ["API 地址", "baseUrl", "text"], ["模型", "model", "text"]], help: "使用 OpenAI Chat Completions 接口。" },
  anthropic: { fields: [["API Key", "apiKey", "password"], ["模型", "model", "text"]], help: "这里使用 Anthropic Messages API；Claude Code 本身不是独立翻译接口。" },
  gemini: { fields: [["API Key", "apiKey", "password"], ["模型", "model", "text"]], help: "使用 Google Gemini generateContent 接口。" },
  doubao: { fields: [["API Key", "apiKey", "password"], ["API 地址", "baseUrl", "text"], ["模型或 Endpoint ID", "model", "text"]], help: "豆包使用火山方舟的 OpenAI 兼容接口。" },
  qwen: { fields: [["API Key", "apiKey", "password"], ["API 地址", "baseUrl", "text"], ["模型", "model", "text"]], help: "通义千问使用 DashScope OpenAI 兼容接口。" },
  relay: { fields: [["API Key", "apiKey", "password"], ["中转站 API 地址", "baseUrl", "text"], ["模型", "model", "text"]], help: "支持返回 OpenAI Chat Completions 格式的 HTTPS 中转站。" },
};

const KNOWN_ORIGINS = new Set([
  "https://api-free.deepl.com",
  "https://api.deepl.com",
  "https://api.openai.com",
  "https://api.anthropic.com",
  "https://generativelanguage.googleapis.com",
  "https://ark.cn-beijing.volces.com",
  "https://dashscope.aliyuncs.com",
]);

const $ = (id) => document.getElementById(id);
const AI_ENGINES = new Set(["relay", "openai", "anthropic", "gemini", "doubao", "qwen"]);
const MAX_GUIDANCE_LENGTH = 800;
const fields = ["enabled", "engine", "sourceLang", "targetLang", "autoDetectIncoming", "autoTranslate", "translateOutgoing", "sendAfterTranslate", "translationColor", "fontSize", "translationGuidance", "useChatContext", "watchTerms", "allowFallback"];
let currentSettings = { ...DEFAULTS, apiSettings: DEFAULT_API_SETTINGS };
let storedDisplayMode;
let displayModeRevision = 0;
let displayModeWrite;
let renderedProvider;
let statusTimer;
let cacheCleared = false;

function mergeApiSettings(stored = {}) {
  return Object.fromEntries(Object.entries(DEFAULT_API_SETTINGS).map(([provider, defaults]) => [
    provider,
    {
      ...defaults,
      ...stored[provider],
      ...(stored[provider]?.baseURL && !stored[provider]?.baseUrl ? { baseUrl: stored[provider].baseURL } : {}),
    },
  ]));
}

function mergeSettings(stored = {}) {
  const settings = { ...DEFAULTS, ...stored, apiSettings: mergeApiSettings(stored.apiSettings) };
  if (settings.sourceLang === "auto") settings.sourceLang = "zh-CN";
  settings.translationGuidance = String(settings.translationGuidance ?? "").slice(0, MAX_GUIDANCE_LENGTH);
  return settings;
}

function send(message) {
  return new Promise((resolve) => chrome.runtime.sendMessage(message, (response) => {
    if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
    else resolve(response || { ok: false, error: "没有收到后台响应" });
  }));
}

function showStatus(message, error = false, keep = false) {
  const element = $("status");
  element.textContent = message;
  element.className = `status show${error ? " error" : ""}`;
  clearTimeout(statusTimer);
  if (!keep) statusTimer = setTimeout(() => element.classList.remove("show"), 3200);
}

function addConfigField(container, labelText, key, type, value) {
  const label = document.createElement("label");
  label.textContent = labelText;
  const input = document.createElement("input");
  input.type = type;
  input.value = value || "";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.dataset.configField = key;
  label.appendChild(input);
  container.appendChild(label);
}

function renderSummaries() {
  const engine = $("engine");
  const ai = AI_ENGINES.has(engine.value);
  const quality = [];
  if ($("watchTerms").checked) quality.push("腕表术语");
  if (ai && $("translationGuidance").value.trim()) quality.push("自定义");
  if (ai && $("useChatContext").checked) quality.push("前文");
  $("qualitySummary").textContent = quality.join(" · ") || "标准";
  $("chatSummary").textContent = $("autoTranslate").checked ? "自动翻译来信" : "手动翻译";
  $("sizeSummary").textContent = $("fontSizeValue").value = `${$("fontSize").value}px`;
  $("engineSummary").textContent = engine.selectedOptions[0]?.textContent || "";
  if (engine.value === "relay") {
    const model = [...$("providerConfig").querySelectorAll("[data-config-field]")].find((input) => input.dataset.configField === "model");
    const family = model?.value.trim().toLowerCase().split(/[-.\d]/)[0];
    const label = { gemini: "Gemini", grok: "Grok", claude: "Claude", gpt: "GPT", qwen: "千问", doubao: "豆包", deepseek: "DeepSeek" };
    if (Object.hasOwn(label, family)) $("engineSummary").textContent = `${label[family]} · 中转站`;
  }
}

function renderProviderConfig(apiSettings) {
  const engine = $("engine");
  const provider = engine.value;
  renderedProvider = provider;
  const supportsAiQuality = AI_ENGINES.has(provider);
  $("aiQualityFields").hidden = !supportsAiQuality;
  $("aiQualityUnavailable").hidden = supportsAiQuality;
  const container = $("providerConfig");
  container.replaceChildren();
  const meta = PROVIDER_META[provider] || PROVIDER_META.google;
  const config = apiSettings[provider] || {};
  for (const [label, key, type] of meta.fields || []) addConfigField(container, label, key, type, config[key]);
  const help = document.createElement("p");
  help.className = "provider-help";
  help.textContent = meta.help;
  container.appendChild(help);
  renderSummaries();
}

function collectApiSettings() {
  const apiSettings = mergeApiSettings(currentSettings.apiSettings);
  const config = apiSettings[renderedProvider];
  if (!config) return apiSettings;
  $("providerConfig").querySelectorAll("[data-config-field]").forEach((input) => {
    const key = input.dataset.configField;
    config[key] = input.value.trim();
    if (key === "baseUrl") delete config.baseURL;
  });
  return apiSettings;
}

async function ensureEndpointPermission(provider, apiSettings) {
  if (!["relay", "openai", "doubao", "qwen", "deepl"].includes(provider)) return;
  const config = apiSettings[provider] || {};
  const endpoint = config.baseUrl || config.endpoint;
  if (!endpoint) {
    if (provider === "relay" || provider === "doubao") throw new Error("请先填写 API 地址");
    return;
  }
  let url;
  try { url = new URL(endpoint); } catch { throw new Error("API 地址格式不正确"); }
  if (url.protocol !== "https:") throw new Error("API 地址必须使用 HTTPS");
  const origin = url.origin;
  if (KNOWN_ORIGINS.has(origin) || !chrome.permissions?.request) return;
  const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
  if (!granted) throw new Error("没有获得中转站域名权限，设置未保存");
}

function readForm() {
  const form = {};
  for (const id of fields) form[id] = $(id).type === "checkbox" ? $(id).checked : $(id).value;
  form.fontSize = Number(form.fontSize);
  form.translationGuidance = form.translationGuidance.trim().slice(0, MAX_GUIDANCE_LENGTH);
  form.apiSettings = collectApiSettings();
  if (currentSettings.showOriginal !== undefined) form.showOriginal = currentSettings.showOriginal;
  return form;
}

function renderDisplayMode() {
  const showOriginal = typeof storedDisplayMode === "boolean" ? storedDisplayMode : currentSettings.showOriginal !== false;
  $("displayDual").checked = showOriginal;
  $("displaySingle").checked = !showOriginal;
}

async function saveDisplayMode(event) {
  const showOriginal = event.target === $("displayDual");
  const revision = displayModeRevision;
  const write = {};
  displayModeWrite = write;
  try {
    // Dispatch before the popup can close; an older completion must not repaint a newer choice.
    await chrome.storage.local.set({ openchatShowOriginal: showOriginal });
    if (displayModeWrite === write && displayModeRevision === revision) storedDisplayMode = showOriginal;
  } catch {
    if (displayModeWrite === write) showStatus("消息显示切换失败，请重试", true);
  } finally {
    if (displayModeWrite === write) {
      displayModeWrite = undefined;
      renderDisplayMode();
    }
  }
}

async function sendSettingsToTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  chrome.tabs.sendMessage(tab.id, { type: "settingsChanged" }, () => void chrome.runtime.lastError);
}

async function save() {
  try {
    const settings = readForm();
    await ensureEndpointPermission(settings.engine, settings.apiSettings);
    await chrome.storage.local.set({ openchatSettings: settings });
    await sendSettingsToTab();
    showStatus("设置已保存");
  } catch (error) {
    showStatus(error.message || "设置保存失败", true);
  }
}

async function testProvider() {
  const button = $("testProvider");
  button.disabled = true;
  $("testScenario").disabled = true;
  showStatus("正在试译示例…", false, true);
  try {
    const draft = readForm();
    const scenario = $("testScenario").value;
    await ensureEndpointPermission(draft.engine, draft.apiSettings);
    const result = await send({
      type: "testProvider",
      provider: draft.engine,
      apiSettings: { [draft.engine]: draft.apiSettings[draft.engine] },
      sample: {
        scenario,
        target: draft.targetLang,
        incomingTarget: draft.sourceLang,
        autoDetectIncoming: draft.autoDetectIncoming,
        watchTerms: draft.watchTerms,
        translationGuidance: draft.translationGuidance,
      },
    });
    if (!result.ok) throw new Error(result.error || "引擎测试失败");
    const timing = Number.isFinite(result.elapsedMs) ? `引擎耗时 ${(result.elapsedMs / 1000).toFixed(2)} 秒\n` : "";
    showStatus(`${timing}示例：${result.original}\n译文：${result.translated}`, false, true);
  } catch (error) {
    showStatus(error.message || "引擎测试失败", true);
  } finally {
    button.disabled = false;
    $("testScenario").disabled = false;
  }
}

function populateLanguages() {
  for (const id of ["sourceLang", "targetLang"]) {
    $(id).replaceChildren(...LANGUAGES.map(([value, label]) => new Option(label, value)));
  }
}

function render(settings) {
  currentSettings = mergeSettings(settings);
  for (const id of fields) {
    const element = $(id);
    if (element.type === "checkbox") element.checked = Boolean(currentSettings[id]);
    else element.value = currentSettings[id];
  }
  renderProviderConfig(currentSettings.apiSettings);
}

async function init() {
  populateLanguages();
  const stored = await chrome.storage.local.get(["openchatSettings", "openchatShowOriginal"]);
  render(stored.openchatSettings || {});
  storedDisplayMode = stored.openchatShowOriginal;
  renderDisplayMode();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.openchatShowOriginal) return;
    displayModeRevision++;
    storedDisplayMode = changes.openchatShowOriginal.newValue;
    if (!displayModeWrite) renderDisplayMode();
  });
  for (const id of ["displayDual", "displaySingle"]) {
    $(id).addEventListener("change", saveDisplayMode);
    $(id).disabled = false;
  }
  const stats = await send({ type: "cacheStats" });
  if (stats.ok && !cacheCleared) $("cacheStats").textContent = `缓存 ${(stats.size || 0) + (stats.temporary || 0)} 条`;
}

$("save").addEventListener("click", save);
$("settings").addEventListener("toggle", ({ target }) => {
  if (target.open) target.scrollIntoView({ block: "start" });
}, true);
$("testProvider").addEventListener("click", testProvider);
$("testScenario").addEventListener("change", () => {
  clearTimeout(statusTimer);
  $("status").textContent = "";
  $("status").className = "status";
});
$("engine").addEventListener("change", () => {
  currentSettings.apiSettings = collectApiSettings();
  renderProviderConfig(currentSettings.apiSettings);
});
for (const id of ["autoTranslate", "translationGuidance", "useChatContext", "watchTerms", "fontSize", "providerConfig"]) {
  $(id).addEventListener("input", renderSummaries);
}
$("swapLang").addEventListener("click", () => {
  const source = $("sourceLang").value;
  const target = $("targetLang").value;
  if (source === "auto") return showStatus("自动检测语言不能交换", true);
  $("sourceLang").value = target;
  $("targetLang").value = source;
  showStatus("语言已交换，保存后生效");
});
$("clearCache").addEventListener("click", async () => {
  const result = await send({ type: "clearCache" });
  if (!result.ok) return showStatus(result.error || "无法清空翻译缓存", true);
  cacheCleared = true;
  $("cacheStats").textContent = "缓存 0 条";
  showStatus("翻译缓存已清空");
});

init();
