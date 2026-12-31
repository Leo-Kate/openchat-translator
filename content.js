(() => {
  "use strict";

  if (window.__openChatTranslatorLoaded) return;
  window.__openChatTranslatorLoaded = true;

  const state = {
    settings: null,
    scanned: new WeakMap(),
    failures: new WeakMap(),
    pending: new Map(),
    mutedChats: new Set(),
    replyLanguages: new Map(),
    activeChatKey: "",
    activeChatLabel: "当前对话",
    activeChatStable: false,
    chatTransition: false,
    lastStableChat: null,
    staleBubbleId: "",
    chatRevision: 0,
    temporaryReplyLanguage: "",
    replySaving: false,
    pauseSaving: false,
    showOriginal: undefined,
    pendingMode: undefined,
    boundComposers: new WeakSet(),
    composingComposers: new WeakSet(),
    composerDraft: null,
    composerRequest: null,
    composerWriting: false,
    composerRevision: 0,
    translationEpoch: 0,
    qualityRevision: 0,
    autoQueue: new Set(),
    autoActive: 0,
    autoTimer: null,
    autoOverflow: false,
    autoRefillTimer: null,
    autoNewest: null,
    autoPreferNewest: true,
    toolbar: null,
    observedMessages: new WeakSet(),
    visibleMessages: new Set(),
    contextInvalidated: false,
    scanTimer: null,
    domTimer: null,
    scanRoots: new Set(),
    observer: null,
  };

  const MUTED_CHATS_KEY = "openchatMutedChats";
  const REPLY_LANGUAGES_KEY = "openchatReplyLanguages";
  const SHOW_ORIGINAL_KEY = "openchatShowOriginal";
  const MAX_CHAT_PREFERENCES = 200;
  const MAX_AUTO_ACTIVE = 2;
  const MAX_AUTO_QUEUE = 32;

  const messageIdSelector = "[data-id^='true_'], [data-id^='false_'], [data-id^='true-'], [data-id^='false-']";
  const messageSelector = [
    "[data-testid='msg-container']",
    "div.message-in",
    "div.message-out",
    messageIdSelector,
  ].join(",");
  const messageTextSelector = "[data-testid='selectable-text'], .selectable-text, [data-testid='msg-text']";
  const ownedSelector = ".wst-translation-row, .wst-message-action, .wst-compose-tools, .wst-compose-status, .wst-reload-notice";
  const excludedTextSelector = `${ownedSelector}, [data-testid='quoted-message'], [data-testid='quoted-text'], [data-testid='msg-meta'], [data-testid='msg-time'], [data-testid='link-preview'], [data-testid='document-title'], [data-testid='document-message'], [data-testid='audio-message'], [data-testid='media-info'], time, button`;

  const LANG_LABELS = {
    "zh-CN": "中文",
    en: "英语",
    "en-US": "英语（美国）",
    "en-GB": "英语（英国）",
    es: "西班牙语",
    "es-ES": "西班牙语（西班牙）",
    "es-MX": "西班牙语（墨西哥）",
    "es-419": "西班牙语（拉美）",
    ru: "俄语",
    fr: "法语",
    de: "德语",
    it: "意大利语",
    pt: "葡萄牙语",
    "pt-BR": "葡萄牙语（巴西）",
    "pt-PT": "葡萄牙语（葡萄牙）",
    ja: "日语",
    ko: "韩语",
    ar: "阿拉伯语",
    id: "印度尼西亚语",
  };

  const PROVIDER_LABELS = {
    google: "Google",
    mymemory: "MyMemory",
    deepl: "DeepL",
    openai: "OpenAI",
    anthropic: "Claude",
    gemini: "Gemini",
    doubao: "豆包",
    qwen: "千问",
    relay: "中转站",
  };

  function isContextInvalidated(error) {
    return /extension context invalidated|context invalidated/i.test(
      String(error?.message || error || ""),
    );
  }

  function markContextInvalidated() {
    if (state.contextInvalidated) return;
    state.contextInvalidated = true;
    state.settings = null;
    state.observer?.disconnect();
    visibilityObserver?.disconnect();
    state.observedMessages = new WeakSet();
    state.visibleMessages.clear();
    state.composerDraft = null;
    state.composerRequest = null;
    clearInterval(state.scanTimer);
    cancelDomUpdate();
    cancelAutomaticTranslations();
    state.pending.clear();
    document.documentElement.dataset.openchatTranslator = "off";
    clearComposerStatus(state.toolbar);
    state.toolbar?.remove();
    state.toolbar = null;
    document.querySelectorAll(".wst-message-action, .wst-translation-row").forEach((element) => element.remove());
    const notice = document.createElement("aside");
    if (!document.body || document.querySelector(".wst-reload-notice")) return;
    notice.className = "wst-reload-notice";
    notice.setAttribute("role", "status");
    const text = document.createElement("span");
    text.textContent = "翻译扩展已更新 刷新 WhatsApp 后继续使用";
    const reload = document.createElement("button");
    reload.type = "button";
    reload.textContent = "刷新页面";
    reload.addEventListener("click", () => window.location.reload());
    notice.append(text, reload);
    document.body.appendChild(notice);
  }

  function extensionContextAvailable() {
    try {
      return !state.contextInvalidated && typeof chrome !== "undefined" && Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  }

  function safeStorageGet(key) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value || {});
      };
      const fail = (error) => {
        if (settled) return;
        if (isContextInvalidated(error) || !extensionContextAvailable()) markContextInvalidated();
        finish({});
      };
      if (!extensionContextAvailable()) {
        markContextInvalidated();
        finish({});
        return;
      }
      try {
        const pending = chrome.storage.local.get(key, (result) => {
          try {
            const runtimeError = chrome.runtime.lastError;
            if (!extensionContextAvailable() || isContextInvalidated(runtimeError)) {
              markContextInvalidated();
              finish({});
            } else {
              finish(result);
            }
          } catch (error) {
            fail(error);
          }
        });
        if (pending && typeof pending.then === "function") pending.then(finish, fail);
      } catch (error) {
        fail(error);
      }
    });
  }

  function safeStorageSet(value) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (success) => {
        if (settled) return;
        settled = true;
        resolve(Boolean(success));
      };
      const fail = (error) => {
        if (settled) return;
        if (isContextInvalidated(error) || !extensionContextAvailable()) markContextInvalidated();
        finish(false);
      };
      if (!extensionContextAvailable()) {
        markContextInvalidated();
        finish(false);
        return;
      }
      try {
        const pending = chrome.storage.local.set(value, () => {
          try {
            const runtimeError = chrome.runtime.lastError;
            if (!extensionContextAvailable() || isContextInvalidated(runtimeError)) {
              markContextInvalidated();
              finish(false);
            } else {
              finish(!runtimeError);
            }
          } catch (error) {
            fail(error);
          }
        });
        if (pending && typeof pending.then === "function") pending.then(() => finish(true), fail);
      } catch (error) {
        fail(error);
      }
    });
  }

  function send(message) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const fail = (error) => {
        if (settled) return;
        if (isContextInvalidated(error) || !extensionContextAvailable()) markContextInvalidated();
        finish({ ok: false, error: error?.message || "后台通信失败" });
      };
      if (!extensionContextAvailable()) {
        markContextInvalidated();
        finish({ ok: false, error: "扩展已更新，请刷新 WhatsApp 页面" });
        return;
      }
      try {
        const pending = chrome.runtime.sendMessage(message, (response) => {
          try {
            const runtimeError = chrome.runtime.lastError;
            if (!extensionContextAvailable() || isContextInvalidated(runtimeError)) {
              markContextInvalidated();
              finish({ ok: false, error: "扩展已更新，请刷新 WhatsApp 页面" });
            } else if (runtimeError) {
              finish({ ok: false, error: runtimeError.message });
            } else {
              finish(response || { ok: false, error: "No response" });
            }
          } catch (error) {
            fail(error);
          }
        });
        if (pending && typeof pending.then === "function") pending.then((response) => {
          if (response !== undefined) finish(response);
        }, fail);
      } catch (error) {
        fail(error);
      }
    });
  }

  function publicSettings(settings) {
    if (!settings) return settings;
    const { apiSettings: _apiSettings, translationGuidance: _guidance, ...safeSettings } = settings;
    return { autoDetectIncoming: true, ...safeSettings };
  }

  function normalizeChatKey(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
      .slice(0, 180);
  }

  function messageChatId(message) {
    const id = message?.getAttribute("data-id") || "";
    return id.match(/^(?:true|false)[_-]([^_]+?@[a-z.]+)[_-]/i)?.[1] || "";
  }

  function readActiveChat(checkComposer = false) {
    const pane = document.querySelector("#main") || document;
    const info = pane.querySelector("[data-testid='conversation-info-header']");
    const header = info || pane.querySelector("header");
    const name = header?.querySelector("span[dir='auto'], span[title]") || header;
    const headerId = header?.getAttribute("data-id")?.match(/^[^@\s]+@[a-z.]+$/i)?.[0];
    const bubble = !headerId && pane.querySelector(messageIdSelector);
    const id = headerId || messageChatId(bubble);
    const title = (name?.textContent || name?.innerText || "").trim().split("\n")[0].slice(0, 120);
    const label = title || "当前对话";
    const identity = id ? "chat:" + normalizeChatKey(id) : "";
    // WhatsApp can update the title before replacing the previous chat's IDs.
    const previous = state.lastStableChat;
    // A replacement editor can still sit below the previous contact's bubbles.
    const bubbleId = bubble ? bubble.getAttribute("data-id") : "";
    if (checkComposer && bubbleId && previous?.key === identity && state.observedMessages.has(bubble)) {
      const composer = readComposer();
      if (composer && !state.boundComposers.has(composer)) state.staleBubbleId = bubbleId;
    }
    if (headerId || (bubbleId && bubbleId !== state.staleBubbleId)) state.staleBubbleId = "";
    const transitioning = Boolean(state.staleBubbleId || (previous?.key === identity && previous.label !== label));
    const stable = Boolean(identity && !transitioning);
    return { key: stable ? identity : title ? "chat:" + normalizeChatKey(title) : "", label, stable, headerId, transitioning };
  }

  function isCurrentChat(chat) {
    return chat.key === state.activeChatKey && chat.label === state.activeChatLabel &&
      chat.stable === state.activeChatStable && chat.transitioning === state.chatTransition;
  }

  function currentChatMuted() {
    return Boolean(state.activeChatKey && state.mutedChats.has(state.activeChatKey));
  }

  function replyLanguageOverride() {
    return (state.activeChatStable ? state.replyLanguages.get(state.activeChatKey) : state.temporaryReplyLanguage) || "";
  }

  function replyLanguage() {
    return replyLanguageOverride() || state.settings?.targetLang || "en";
  }

  function updateControls() {
    const muted = currentChatMuted();
    const paused = String(muted);
    const toolbar = state.toolbar;
    if (!toolbar) return;
    const toggle = toolbar.querySelector(".wst-chat-toggle");
    toggle.hidden = !state.settings?.autoTranslate;
    const pauseLabel = muted ? "恢复自动翻译" : "暂停自动翻译";
    if (toggle.textContent !== pauseLabel) toggle.textContent = pauseLabel;
    if (toggle.dataset.muted !== paused) toggle.dataset.muted = paused;
    toggle.title = `${pauseLabel}（仅当前对话）`;
    toggle.disabled = !state.activeChatKey || state.chatTransition || state.pauseSaving;

    const action = toolbar.querySelector(".wst-compose-action");
    const restore = state.composerDraft?.target === replyLanguage();
    const actionLabel = state.composerRequest ? "翻译中…" : restore ? "恢复原文" : "翻译草稿";
    if (action.textContent !== actionLabel) action.textContent = actionLabel;
    action.disabled = Boolean(state.composerRequest || state.replySaving);
    action.title = restore ? "恢复草稿原文" : "翻译草稿（Alt + Enter）";

    const select = toolbar.querySelector(".wst-reply-select");
    const defaultOption = select.firstElementChild;
    const defaultLabel = `默认 · ${LANG_LABELS[state.settings?.targetLang] || "英语"}`;
    if (defaultOption.textContent !== defaultLabel) defaultOption.textContent = defaultLabel;
    const language = replyLanguageOverride();
    if (!state.replySaving && select.value !== language) select.value = language;
    select.disabled = state.replySaving;
  }

  function refreshActiveChat() {
    const next = readActiveChat(true);
    if (isCurrentChat(next)) return next;
    state.activeChatKey = next.key;
    state.activeChatLabel = next.label;
    state.activeChatStable = next.stable;
    state.chatTransition = next.transitioning;
    if (next.stable) state.lastStableChat = next;
    state.chatRevision++;
    state.temporaryReplyLanguage = "";
    state.composerDraft = null;
    state.composerRequest = null;
    cancelAutomaticTranslations();
    clearComposerStatus(state.toolbar);
    updateControls();
    // A bubble may have entered the viewport before the new header appeared.
    if (!next.transitioning && state.settings?.autoTranslate && !currentChatMuted()) revisitVisibleMessages();
    return next;
  }

  async function setCurrentChatMuted(muted) {
    if (!state.activeChatKey || state.contextInvalidated) return false;
    const nextMutedChats = new Set(state.mutedChats);
    if (muted) nextMutedChats.add(state.activeChatKey);
    else nextMutedChats.delete(state.activeChatKey);
    const list = Array.from(nextMutedChats).slice(-MAX_CHAT_PREFERENCES);
    const saved = await safeStorageSet({ [MUTED_CHATS_KEY]: list });
    if (!saved || state.contextInvalidated) return false;
    applyMutedChats(list);
    return true;
  }

  function applyMutedChats(list) {
    const wasMuted = currentChatMuted();
    state.mutedChats = new Set(Array.isArray(list) ? list.slice(-MAX_CHAT_PREFERENCES) : []);
    if (wasMuted === currentChatMuted()) return;
    cancelAutomaticTranslations();
    updateControls();
    if (!currentChatMuted()) scheduleDomUpdate(document);
  }

  async function changeReplyLanguage(language) {
    if (!state.activeChatStable) {
      state.temporaryReplyLanguage = language;
      return true;
    }
    const next = new Map(state.replyLanguages);
    next.delete(state.activeChatKey);
    if (language) next.set(state.activeChatKey, language);
    const entries = [...next].slice(-MAX_CHAT_PREFERENCES);
    const saved = await safeStorageSet({ [REPLY_LANGUAGES_KEY]: Object.fromEntries(entries) });
    if (saved && !state.contextInvalidated) state.replyLanguages = new Map(entries);
    return saved;
  }

  function readReplyLanguages(value) {
    return new Map(Object.entries(value || {}).filter(([, language]) => Object.hasOwn(LANG_LABELS, language)).slice(-MAX_CHAT_PREFERENCES));
  }

  function messageText(message, originals) {
    const parts = [];
    let anchor = message;
    // Limit extraction to the message or caption and keep its line breaks.
    for (const element of message.querySelectorAll(messageTextSelector)) {
      if (element.closest(excludedTextSelector)) continue;
      const outerText = element.parentElement?.closest(messageTextSelector);
      if (outerText && message.contains(outerText)) continue;
      const copy = element.childElementCount === 0 ? element : element.cloneNode(true);
      if (copy !== element) {
        copy.querySelectorAll(excludedTextSelector).forEach((node) => node.remove());
        copy.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
        copy.querySelectorAll("div, p, li").forEach((node) => node.after("\n"));
      }
      const text = (copy.textContent || "").replace(/\r\n?/g, "\n").trim();
      if (!text) continue;
      parts.push(text);
      // Keep interactive content and mixed text/metadata intact in translation-only mode.
      if (originals && !element.closest("a, [role='link'], [role='button']") &&
          !element.querySelector(`${excludedTextSelector}, a, [role='link'], [role='button'], img, audio, video, canvas`)) originals.push(element);
      anchor = element.parentElement || message;
    }
    const text = parts.join("\n");
    return { text: isNonTranslatableText(text) ? "" : text, anchor };
  }

  function isNonTranslatableText(value) {
      const text = value.replace(/\s+/g, " ").trim();
      if (!/\p{L}/u.test(text)) return true;
      // A standalone link is already readable and often contains a long slug.
      if (!text.replace(/(?:(?:https?|ftp):\/\/|www\.)[^\s<>]+/gi, "").replace(/[\s,;，；。()（）<>]+/g, "")) return true;
      if (/^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?$/i.test(text)) return true;
      // Common wallet addresses and transaction hashes are identifiers, not prose.
      if (/^0x[a-f0-9]{40}$/i.test(text)) return true;
      if (/^(?:bc1[ac-hj-np-z02-9]{11,71}|[13][a-km-zA-HJ-NP-Z1-9]{25,62})$/.test(text)) return true;
      if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(text)) return true;
      if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text)) return true;
      if (/^[a-f0-9]{64}$/i.test(text)) return true;
      if (/^\d{1,2}:\d{2}(?:\s*[ap]m)?$/i.test(text)) return true;
      if (/^\d+(?:[.,]\d+)?\s*(?:B|KB|MB|GB|TB)$/i.test(text)) return true;
      return false;
  }

  function isOutgoing(message) {
    const dataId = message.getAttribute("data-id") || "";
    if (/^(true|outgoing)[_-]/i.test(dataId)) return true;
    if (/^(false|incoming)[_-]/i.test(dataId)) return false;
    return message.classList.contains("message-out") || Boolean(message.querySelector("[data-testid='msg-dblcheck'], [data-testid='msg-check']"));
  }

  function messageId(message, text) {
    return message.getAttribute("data-id") || message.querySelector("[data-pre-plain-text]")?.getAttribute("data-pre-plain-text") || text;
  }

  function translationContext(message) {
    const { useChatContext, engine } = state.settings;
    if (!useChatContext || !["openai", "anthropic", "gemini", "doubao", "qwen", "relay"].includes(engine) ||
        !state.activeChatStable || state.visibleMessages.size > 64) return [];
    const chat = readActiveChat();
    // A new composer can appear before the old bubbles disappear, even for identical contact names.
    if (!isCurrentChat(chat) || (!message && !chat.headerId)) return [];
    const pane = document.querySelector("#main");
    const sameChat = (node) => pane?.contains(node) && "chat:" + normalizeChatKey(messageChatId(node)) === state.activeChatKey;
    if (!pane || (message && !sameChat(message))) return [];

    // Observer order changes on scroll. Read only preceding, nearby bubbles with a matching chat ID.
    const before = (a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
    const nearby = [...state.visibleMessages].filter((node) =>
      sameChat(node) && (!message || before(node, message)));
    nearby.sort((a, b) => before(a, b) ? -1 : 1);
    const context = [];
    // Skip media and link-only bubbles, with a fixed bound on text extraction.
    for (let i = nearby.length - 1; i >= Math.max(0, nearby.length - 6) && context.length < 2; i--) {
      const node = nearby[i];
      const text = messageText(node).text;
      if (text) context.unshift({ role: isOutgoing(node) ? "me" : "customer", text: text.slice(0, 240) });
    }
    return context;
  }

  function providerLabel(provider) {
    const name = PROVIDER_LABELS[provider];
    if (!name) return "";
    return provider === state.settings.engine ? name : "备用 " + name;
  }

  function setVisual(row) {
    row.style.setProperty("--wst-color", state.settings.translationColor);
    row.style.setProperty("--wst-size", `${state.settings.fontSize}px`);
  }

  function markOriginals(message, originals = []) {
    // WhatsApp may turn text into a link without changing the message ID or text.
    for (const node of message.querySelectorAll("[data-wst-original]")) {
      if (!originals.includes(node)) delete node.dataset.wstOriginal;
    }
    for (const node of originals) {
      if (!node.dataset.wstOriginal) node.dataset.wstOriginal = "true";
    }
  }

  function removeTranslation(message) {
    const row = message.querySelector(":scope > .wst-translation-row, .wst-translation-row");
    if (!row) return;
    const previous = state.scanned.get(message);
    if (previous) previous.dismissed = true;
    markOriginals(message);
    row.classList.add("wst-leaving");
    setTimeout(() => row.remove(), 140);
  }

  function showMessageError(message, anchor, description) {
    message.querySelector(".wst-translation-row")?.remove();
    markOriginals(message);
    state.scanned.delete(message);
    const row = document.createElement("div");
    row.className = "wst-translation-row";
    row.dataset.error = "true";
    row.setAttribute("role", "status");
    row.textContent = description;
    anchor.appendChild(row);
    setTimeout(() => row.remove(), 4000);
  }

  function renderTranslation(message, anchor, translated, target, provider) {
    message.querySelectorAll(".wst-translation-row").forEach((row) => row.remove());
    const row = document.createElement("div");
    row.className = "wst-translation-row";
    row.dataset.wstTranslation = "true";
    setVisual(row);

    const label = document.createElement("span");
    label.className = "wst-translation-label";
    const targetLabel = LANG_LABELS[target] || target;
    const service = providerLabel(provider);
    label.textContent = service ? `${targetLabel} · ${service}` : targetLabel;
    label.title = service ? `实际引擎：${service}` : "翻译结果";
    if (service && provider !== state.settings.engine) label.dataset.fallback = "true";
    const text = document.createElement("span");
    text.className = "wst-translation-text";
    text.dir = "auto";
    text.lang = target;
    text.title = label.title;
    text.textContent = translated;
    const toggle = document.createElement("button");
    toggle.className = "wst-translation-action";
    toggle.type = "button";
    toggle.title = "隐藏译文，查看原文";
    toggle.setAttribute("aria-label", toggle.title);
    toggle.textContent = "×";
    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      removeTranslation(message);
    });
    row.append(label, text, toggle);
    anchor.appendChild(row);
  }

  function messageLanguages(message) {
    const { sourceLang, targetLang, autoDetectIncoming, translateOutgoing } = state.settings;
    const user = sourceLang === "auto" ? "zh-CN" : sourceLang;
    return isOutgoing(message)
      ? (translateOutgoing && targetLang && targetLang !== "auto" ? { source: user, target: targetLang } : null)
      : { source: autoDetectIncoming === false ? (targetLang || "auto") : "auto", target: user };
  }

  function messageTranslationKey(id, text, source, target, epoch = state.translationEpoch) {
    return `${epoch}|${state.chatRevision}|${id}|${text}|${source}|${target}`;
  }

  function joinPendingMessage(key, message, force = false) {
    const request = state.pending.get(key);
    if (!request) return false;
    if (force) request.manual = true;
    // A virtualized list can remount the same message while its request is in flight.
    // Never transfer a result using only a timestamp or identical text.
    if (!request.message.isConnected && message.dataset.id && message.dataset.id === request.message.dataset.id) {
      request.message = message;
    }
    return true;
  }

  async function translateMessage(message, force = false) {
    let key = "";
    let ownsPending = false;
    try {
      if (!state.settings?.enabled || !message.isConnected || !message.matches(messageSelector) || (!force && currentChatMuted())) return;
      if (force) refreshActiveChat();
      const { text: sourceText, anchor: originalAnchor } = messageText(message);
      if (!sourceText) return;
      if (sourceText.length > 5000) {
        if (force) showMessageError(message, originalAnchor, "消息过长，请分段翻译");
        return;
      }
      const languages = messageLanguages(message);
      if (!languages) return;
      const { source, target } = languages;
      const id = messageId(message, sourceText);
      const settings = state.settings;
      const epoch = state.translationEpoch;
      const chatRevision = state.chatRevision;
      const previous = state.scanned.get(message);
      if (!force && previous?.id === id && previous.source === sourceText && previous.target === target && previous.sourceLanguage === source && previous.engine === settings.engine) return;
      const failed = state.failures.get(message);
      if (!force && failed?.text === sourceText && failed.engine === settings.engine && Date.now() - failed.at < 30000) return;
      key = messageTranslationKey(id, sourceText, source, target, force && currentChatMuted() ? "manual" : epoch);
      if (joinPendingMessage(key, message, force)) return;
      const request = { message, manual: force };
      state.pending.set(key, request);
      ownsPending = true;
      const result = await send({ type: "translate", items: [{
        text: sourceText,
        source,
        target,
        engine: state.settings.engine,
        context: translationContext(message),
        role: isOutgoing(message) ? "me" : "customer",
      }] });
      message = request.message;
      if (state.contextInvalidated || state.settings !== settings || message.isConnected === false || state.chatRevision !== chatRevision) return;
      if (!force && (state.translationEpoch !== epoch || currentChatMuted())) return;
      if (!message.matches(messageSelector) || !isCurrentChat(readActiveChat())) return;
      const originals = [];
      const { text, anchor } = messageText(message, originals);
      if (text !== sourceText || messageId(message, text) !== id) return;
      if (result.ok && result.translations?.[0]) {
        state.failures.delete(message);
        markOriginals(message, originals);
        renderTranslation(message, anchor, result.translations[0], target, result.providers?.[0]);
        state.scanned.set(message, { id, source: text, target, sourceLanguage: source, engine: settings.engine, qualityRevision: state.qualityRevision });
      } else {
        state.failures.set(message, { text: sourceText, engine: settings.engine, at: Date.now() });
        if (request.manual) showMessageError(message, anchor, "翻译失败，点 T 重试或检查引擎设置");
      }
    } catch (error) {
      if (isContextInvalidated(error) || !extensionContextAvailable()) markContextInvalidated();
      else console.error("OpenChat Translator message translation failed", error);
    } finally {
      if (ownsPending) state.pending.delete(key);
    }
  }

  function cancelAutomaticTranslations() {
    state.translationEpoch++;
    state.autoQueue.clear();
    state.autoNewest = null;
    state.autoPreferNewest = true;
    state.autoOverflow = false;
    clearTimeout(state.autoTimer);
    state.autoTimer = null;
    clearTimeout(state.autoRefillTimer);
    state.autoRefillTimer = null;
  }

  function newestQueuedMessage() {
    if (!state.autoQueue.has(state.autoNewest)) {
      state.autoNewest = null;
      for (const message of state.autoQueue) {
        if (!state.autoNewest || (state.autoNewest.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING)) {
          state.autoNewest = message;
        }
      }
    }
    return state.autoNewest;
  }

  function dequeueAutomaticMessage(message) {
    state.autoQueue.delete(message);
    if (state.autoNewest === message) state.autoNewest = null;
  }

  function matchesAutomaticChat(message) {
    if (state.chatTransition) return false;
    const chatId = messageChatId(message);
    return !chatId || "chat:" + normalizeChatKey(chatId) === state.activeChatKey;
  }

  function revisitVisibleMessages() {
    const candidates = visibilityObserver ? state.visibleMessages : document.querySelectorAll("[data-wst-message='true']");
    for (const message of candidates) decorateMessage(message);
  }

  function pumpAutomaticTranslations() {
    if (!state.settings?.enabled || !state.settings.autoTranslate || state.contextInvalidated || document.hidden || currentChatMuted()) return;
    if (state.autoOverflow && state.autoQueue.size <= MAX_AUTO_QUEUE / 2 && state.autoRefillTimer === null) {
      // Refill nearby history independently so a new arrival never waits for this timer.
      state.autoRefillTimer = setTimeout(() => {
        state.autoRefillTimer = null;
        if (!state.autoOverflow || state.autoQueue.size > MAX_AUTO_QUEUE / 2 || !isCurrentChat(readActiveChat())) return;
        state.autoOverflow = false;
        revisitVisibleMessages();
      }, 80);
    }
    if (state.autoTimer !== null || state.autoActive >= MAX_AUTO_ACTIVE || !state.autoQueue.size) return;
    // Yield between small groups, and never flood a slow provider with all of
    // the mounted conversation at once. Manual translation remains immediate.
    state.autoTimer = setTimeout(() => {
      state.autoTimer = null;
      if (!state.settings?.enabled || !state.settings.autoTranslate || state.contextInvalidated || document.hidden || currentChatMuted() ||
          !isCurrentChat(readActiveChat())) return;
      while (state.autoActive < MAX_AUTO_ACTIVE && state.autoQueue.size) {
        // Even two waiting messages compete when only one request has finished.
        const freeSlots = MAX_AUTO_ACTIVE - state.autoActive;
        const takeNewest = state.autoPreferNewest && state.autoQueue.size > freeSlots;
        const message = takeNewest ? newestQueuedMessage() : state.autoQueue.values().next().value;
        dequeueAutomaticMessage(message);
        if (!message.isConnected || !message.matches(messageSelector)) {
          releaseMessage(message);
          continue;
        }
        if ((visibilityObserver && !state.visibleMessages.has(message)) || isOutgoing(message) || !matchesAutomaticChat(message)) continue;
        state.autoPreferNewest = !takeNewest;
        state.autoActive++;
        translateMessage(message).finally(() => {
          state.autoActive--;
          pumpAutomaticTranslations();
        });
      }
      pumpAutomaticTranslations();
    }, 0);
  }

  function queueAutomaticTranslation(message, text) {
    if (isOutgoing(message) || document.hidden || currentChatMuted() || (visibilityObserver && !state.visibleMessages.has(message))) return;
    const languages = messageLanguages(message);
    if (!languages || text.length > 5000 || state.autoQueue.has(message) || !matchesAutomaticChat(message)) return;
    const { source, target } = languages;
    const previous = state.scanned.get(message);
    if (previous?.source === text && previous.sourceLanguage === source && previous.target === target && previous.engine === state.settings.engine) return;
    const failed = state.failures.get(message);
    if (failed?.text === text && failed.engine === state.settings.engine && Date.now() - failed.at < 30000) return;
    if (joinPendingMessage(messageTranslationKey(messageId(message, text), text, source, target), message)) return;
    const newest = newestQueuedMessage();
    const isNewest = !newest || Boolean(newest.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (state.autoQueue.size >= MAX_AUTO_QUEUE) {
      state.autoOverflow = true;
      if (!isNewest) return;
      dequeueAutomaticMessage(newest);
    }
    state.autoQueue.add(message);
    if (isNewest) state.autoNewest = message;
    pumpAutomaticTranslations();
  }

  function decorateMessage(message) {
    if (!state.settings?.enabled || state.contextInvalidated || !(message instanceof HTMLElement) || !message.isConnected || !message.matches(messageSelector)) return;
    const parentMessage = message.parentElement?.closest(messageSelector);
    if (parentMessage && parentMessage !== message) return;
    const previous = state.scanned.get(message);
    const originals = previous && !previous.dismissed ? [] : null;
    const { text } = messageText(message, originals);
    if (!text || !messageLanguages(message)) {
      clearMessageDecoration(message);
      return;
    }
    if (previous && (previous.id !== messageId(message, text) || previous.source !== text ||
        previous.qualityRevision !== state.qualityRevision || (!previous.dismissed && !message.querySelector(".wst-translation-row")))) {
      message.querySelector(".wst-translation-row")?.remove();
      markOriginals(message);
      state.scanned.delete(message);
    } else if (originals) {
      markOriginals(message, originals);
    }
    if (message.dataset.wstMessage === "true" && message.querySelector(".wst-message-action")) {
      if (state.settings.autoTranslate) queueAutomaticTranslation(message, text);
      return;
    }
    message.dataset.wstMessage = "true";
    if (getComputedStyle(message).position === "static") message.style.position = "relative";
    const action = document.createElement("button");
    action.className = "wst-message-action";
    action.type = "button";
    action.textContent = "T";
    action.title = "翻译这条消息";
    action.setAttribute("aria-label", "翻译这条消息");
    action.addEventListener("click", (event) => {
      event.stopPropagation();
      translateMessage(message, true);
    });
    message.appendChild(action);
    if (state.settings.autoTranslate) queueAutomaticTranslation(message, text);
  }

  function scanMessages(root = document) {
    if (!state.settings?.enabled || state.contextInvalidated) return;
    if (root === document) root = document.querySelector("#main") || document;
    if (root instanceof Element && root.matches(messageSelector)) watchMessage(root);
    root.querySelectorAll?.(messageSelector).forEach(watchMessage);
  }

  // Native visibility tracking batches geometry work and avoids translating the
  // entire mounted history. Offscreen and removed nodes leave the visible set.
  const visibilityObserver = typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => {
    if (!state.settings?.enabled || state.contextInvalidated) return;
    const entered = [];
    for (const entry of entries) {
      if (!state.observedMessages.has(entry.target)) continue;
      if (!entry.target.isConnected || !entry.target.matches(messageSelector)) {
        releaseMessage(entry.target);
      } else if (entry.isIntersecting) {
        state.visibleMessages.add(entry.target);
        entered.push(entry.target);
      } else {
        state.visibleMessages.delete(entry.target);
        dequeueAutomaticMessage(entry.target);
      }
    }
    if (!document.hidden) entered.forEach(decorateMessage);
    pumpAutomaticTranslations();
  }, { rootMargin: "160px 0px" }) : null;

  function watchMessage(message) {
    if (message.parentElement?.closest(messageSelector)) return;
    if (!visibilityObserver) return decorateMessage(message);
    if (!state.observedMessages.has(message)) {
      state.observedMessages.add(message);
      visibilityObserver.observe(message);
    } else if (state.visibleMessages.has(message)) decorateMessage(message);
  }

  function releaseMessage(message) {
    if (state.observedMessages.delete(message)) visibilityObserver?.unobserve(message);
    state.visibleMessages.delete(message);
    dequeueAutomaticMessage(message);
  }

  function clearMessageDecoration(message) {
    if (message.dataset.wstMessage) markOriginals(message);
    message.querySelectorAll(".wst-translation-row, .wst-message-action").forEach((node) => node.remove());
    delete message.dataset.wstMessage;
    state.scanned.delete(message);
    dequeueAutomaticMessage(message);
  }

  function releaseMessages(root) {
    releaseMessage(root);
    root.querySelectorAll?.(messageSelector).forEach(releaseMessage);
  }

  function readComposer() {
    return (document.querySelector("#main") || document).querySelector("footer [contenteditable='true']");
  }

  function composerText(composer) {
    return (composer?.innerText || composer?.textContent || "").replace(/\u200b/g, "").trim();
  }

  function nextFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }

  function writeComposer(composer, value, canReplace) {
    composer.focus();
    if (document.activeElement !== composer || !canReplace()) return false;
    state.composerWriting = true;
    try {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(composer);
      selection.removeAllRanges();
      selection.addRange(range);
      // Lexical consumes beforeinput itself. Only a plain, untouched editor needs native insertion.
      const useDefault = composer.dispatchEvent(new InputEvent("beforeinput", {
        bubbles: true,
        composed: true,
        cancelable: true,
        inputType: "insertReplacementText",
        data: value,
      }));
      if (useDefault && canReplace()) {
        if (document.activeElement !== composer || selection.rangeCount !== 1 ||
            selection.getRangeAt(0) !== range || range.collapsed) return false;
        document.execCommand("insertText", false, value);
      }
      return true;
    } finally {
      state.composerWriting = false;
    }
  }

  async function translateComposer(sendAfter = false) {
    if (!state.settings?.enabled || state.contextInvalidated || state.replySaving) return;
    const chat = refreshActiveChat();
    const composer = readComposer();
    const toolbar = state.toolbar;
    if (!composer || !toolbar || state.composerRequest || state.composingComposers.has(composer)) return;
    const value = composerText(composer);
    if (!value) {
      setComposerStatus(toolbar, "请先输入需要翻译的文字");
      return;
    }
    const settings = state.settings;
    const chatRevision = state.chatRevision;
    const revision = state.composerRevision;
    const target = replyLanguage();
    const saved = state.composerDraft;
    const draft = saved?.composer === composer && saved.translated === value ? saved : null;
    const restoring = draft?.target === target;
    const original = draft?.original || value;
    if (!restoring && original.length > 5000) {
      setComposerStatus(toolbar, "草稿超过 5000 字 请分段翻译", true);
      return;
    }
    if (!restoring && isNonTranslatableText(original)) {
      setComposerStatus(toolbar, "没有需要翻译的文字");
      return;
    }
    const request = { composer, canSend: sendAfter && !document.hidden && chat.stable && Boolean(chat.headerId) };
    const stillCurrent = (text, currentChat) => {
      if (state.composerRequest !== request || state.settings !== settings || state.chatRevision !== chatRevision ||
          state.composerRevision !== revision || state.composingComposers.has(composer) ||
          target !== replyLanguage() || readComposer() !== composer || composerText(composer) !== text) return false;
      return isCurrentChat(currentChat);
    };
    state.composerRequest = request;
    clearComposerStatus(toolbar);
    updateControls();
    try {
      const result = restoring ? null : await send({
        type: "translate",
        items: [{
          text: original,
          source: settings.sourceLang === target ? "auto" : settings.sourceLang,
          target,
          engine: settings.engine,
          context: translationContext(),
          role: "me",
        }],
      });
      if (!stillCurrent(value, readActiveChat())) return;
      const translated = restoring ? original : result.translations?.[0];
      if (!restoring && (!result.ok || !translated)) {
        setComposerStatus(toolbar, "翻译失败 请重试或检查引擎设置", true);
        return;
      }
      if (value !== translated) {
        const attempted = writeComposer(composer, translated, () => stillCurrent(value, readActiveChat()));
        // Allow a deferred editor commit without retrying the insertion or waiting on hidden tabs.
        if (attempted && composerText(composer) !== translated) await new Promise((resolve) => setTimeout(resolve, 50));
        if (!attempted || !stillCurrent(translated, readActiveChat())) {
          if (state.composerRequest === request) setComposerStatus(toolbar, "草稿未确认 请检查输入框", true);
          return;
        }
      }
      state.composerDraft = !restoring && translated !== original ? { composer, original, translated, target } : null;
      const provider = result?.providers?.[0];
      const service = providerLabel(provider);
      const fallback = !restoring && provider !== settings.engine;
      const unchanged = translated === original || translated === value;
      const status = restoring ? "已恢复原文" : unchanged ? "译文无变化 请检查回复语言" : "已写入译文";
      setComposerStatus(toolbar, [status, service, sendAfter && fallback ? "请检查后发送" : ""].filter(Boolean).join(" · "));
      if (sendAfter && !restoring && !unchanged && !fallback) {
        if (request.canSend) await nextFrame();
        const current = readActiveChat();
        if (!stillCurrent(translated, current)) return;
        if (request.canSend && chat.headerId === current.headerId && sendComposer(composer)) state.composerDraft = null;
        else setComposerStatus(toolbar, "草稿已就绪 请手动发送");
      }
    } catch (error) {
      if (isContextInvalidated(error) || !extensionContextAvailable()) markContextInvalidated();
      else if (state.composerRequest === request) setComposerStatus(toolbar, "草稿操作失败 请重试", true);
    } finally {
      if (state.composerRequest === request) {
        state.composerRequest = null;
        updateControls();
      }
    }
  }

  function sendComposer(composer) {
    if (state.composingComposers.has(composer)) return false;
    const footer = composer.closest("footer");
    const sendButton = footer?.querySelector("button[data-testid='send'], button[aria-label='Send'], button[title='Send'], button:has([data-icon='send'])");
    if (!sendButton || sendButton.disabled || sendButton.getAttribute("aria-disabled") === "true") return false;
    sendButton.click();
    return true;
  }

  function clearComposerStatus(toolbar) {
    const status = toolbar?.querySelector(".wst-compose-status");
    if (status) {
      clearTimeout(status.__wstTimer);
      status.remove();
    }
  }

  function setComposerStatus(toolbar, text, error = false) {
    if (!toolbar || state.toolbar !== toolbar || state.contextInvalidated || !state.settings?.enabled) return;
    let status = toolbar.querySelector(".wst-compose-status");
    if (!status) {
      status = document.createElement("span");
      status.className = "wst-compose-status";
      status.setAttribute("role", "status");
      toolbar.appendChild(status);
    }
    status.textContent = text;
    status.dataset.error = error ? "true" : "false";
    clearTimeout(status.__wstTimer);
    status.__wstTimer = setTimeout(() => status.remove(), 3200);
  }

  function decorateComposer() {
    if (!state.settings?.enabled || state.contextInvalidated) return;
    const composer = readComposer();
    const footer = composer?.closest("footer") || composer?.parentElement;
    if (!composer || !footer) {
      clearComposerStatus(state.toolbar);
      state.toolbar?.remove();
      state.toolbar = null;
      state.composerDraft = null;
      state.composerRequest = null;
      return;
    }
    if (state.composerDraft?.composer !== composer) state.composerDraft = null;
    if (state.composerRequest?.composer !== composer) state.composerRequest = null;
    let toolbar = state.toolbar;
    if (!toolbar || toolbar.nextElementSibling !== footer || !state.boundComposers.has(composer)) {
      clearComposerStatus(toolbar);
      toolbar?.remove();
      toolbar = document.createElement("div");
      toolbar.className = "wst-compose-tools";
      // Equal flex order keeps the toolbar immediately before the composer in both layouts.
      toolbar.style.order = getComputedStyle(footer).order;
      toolbar.setAttribute("role", "group");
      toolbar.setAttribute("aria-label", "聊天翻译");

      const language = document.createElement("label");
      language.className = "wst-reply-language";
      const label = document.createElement("span");
      label.textContent = "回复语言";
      const select = document.createElement("select");
      select.className = "wst-reply-select";
      for (const [value, text] of [["", "默认"], ...Object.entries(LANG_LABELS)]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = text;
        select.appendChild(option);
      }
      language.append(label, select);
      select.addEventListener("change", async () => {
        const value = select.value;
        const revision = state.chatRevision;
        refreshActiveChat();
        if (state.chatRevision !== revision || state.replySaving || !state.settings?.enabled) return;
        state.composerRequest = null;
        state.replySaving = true;
        clearComposerStatus(toolbar);
        updateControls();
        const saved = await changeReplyLanguage(value);
        state.replySaving = false;
        updateControls();
        if (state.chatRevision === revision) {
          if (!saved) setComposerStatus(toolbar, "回复语言保存失败 请重试", true);
          else if (value && !state.activeChatStable) setComposerStatus(toolbar, "本次对话暂用所选语言");
        }
      });

      const action = document.createElement("button");
      action.className = "wst-compose-action";
      action.type = "button";
      action.addEventListener("click", () => translateComposer());

      const chatToggle = document.createElement("button");
      chatToggle.className = "wst-chat-toggle";
      chatToggle.type = "button";
      chatToggle.addEventListener("click", async () => {
        if (state.pauseSaving || !state.settings?.enabled) return;
        refreshActiveChat();
        const revision = state.chatRevision;
        const muted = !currentChatMuted();
        state.pauseSaving = true;
        updateControls();
        const saved = await setCurrentChatMuted(muted);
        state.pauseSaving = false;
        updateControls();
        if (state.chatRevision === revision && !saved) setComposerStatus(toolbar, "暂停状态保存失败 请重试", true);
      });
      const modes = document.createElement("div");
      modes.className = "wst-display-mode";
      modes.setAttribute("role", "group");
      modes.setAttribute("aria-label", "消息显示方式，适用于所有对话");
      for (const dual of [true, false]) {
        const button = document.createElement("button");
        button.className = dual ? "wst-mode-dual" : "wst-mode-single";
        button.type = "button";
        button.textContent = dual ? "双译" : "直译";
        button.title = dual ? "双译：同时显示原文和译文" : "直译：翻译成功后只显示译文";
        button.setAttribute("aria-label", button.title);
        button.addEventListener("click", () => selectDisplayMode(dual));
        modes.appendChild(button);
      }
      const draftTools = document.createElement("div");
      draftTools.className = "wst-draft-tools";
      draftTools.append(language, action);
      const readingTools = document.createElement("div");
      readingTools.className = "wst-reading-tools";
      readingTools.append(modes, chatToggle);
      toolbar.append(draftTools, readingTools);
      footer.before(toolbar);
      state.toolbar = toolbar;
      applyDisplaySettings();
    }

    if (!state.boundComposers.has(composer)) {
      state.boundComposers.add(composer);
      composer.addEventListener("compositionstart", () => {
        state.composingComposers.add(composer);
        if (state.composerRequest?.composer !== composer) return;
        state.composerRequest = null;
        clearComposerStatus(state.toolbar);
        updateControls();
      });
      composer.addEventListener("compositionend", () => state.composingComposers.delete(composer));
      composer.addEventListener("input", () => {
        if (state.composerWriting) return;
        state.composerRevision++;
        if (state.composerDraft || state.composerRequest) {
          state.composerDraft = null;
          state.composerRequest = null;
          clearComposerStatus(state.toolbar);
          updateControls();
        }
      });
      composer.addEventListener("keydown", (event) => {
        if (!state.settings?.enabled || state.contextInvalidated || event.isComposing ||
            state.composingComposers.has(composer) || readComposer() !== composer) return;
        if (event.key === "Enter" && event.altKey && !event.ctrlKey && !event.metaKey) {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          translateComposer(state.settings.sendAfterTranslate);
        }
      });
    }
    updateControls();
  }

  function showOriginal() {
    if (state.pendingMode !== undefined) return state.pendingMode;
    return typeof state.showOriginal === "boolean" ? state.showOriginal : state.settings?.showOriginal !== false;
  }

  async function selectDisplayMode(dual) {
    if (!state.settings?.enabled || showOriginal() === dual) return;
    const writing = state.pendingMode !== undefined;
    state.pendingMode = dual;
    applyDisplaySettings();
    if (writing) return;
    // Keep one write in flight and coalesce rapid clicks to the latest choice.
    while (!state.contextInvalidated) {
      const requested = state.pendingMode;
      const saved = await safeStorageSet({ [SHOW_ORIGINAL_KEY]: requested });
      if (requested !== state.pendingMode) continue;
      state.pendingMode = undefined;
      if (!saved) setComposerStatus(state.toolbar, "消息显示切换失败，请重试", true);
      applyDisplaySettings();
      return;
    }
  }

  function applyDisplaySettings() {
    const dual = showOriginal();
    const root = document.documentElement.dataset;
    root.openchatTranslator = state.settings?.enabled ? "on" : "off";
    root.wstHideOriginal = String(!dual);
    state.toolbar?.querySelector(".wst-mode-dual").setAttribute("aria-pressed", String(dual));
    state.toolbar?.querySelector(".wst-mode-single").setAttribute("aria-pressed", String(!dual));
  }

  async function loadSettings() {
    const result = await send({ type: "getSettings" });
    if (state.contextInvalidated) return;
    state.settings = publicSettings(result.settings || {
      enabled: true,
      engine: "google",
      sourceLang: "zh-CN",
      targetLang: "en",
      autoTranslate: true,
      autoDetectIncoming: true,
      translateOutgoing: true,
      sendAfterTranslate: false,
      translationColor: "#2563eb",
      fontSize: 13,
    });
    applyDisplaySettings();
  }

  async function loadChatPreferences() {
    const stored = await safeStorageGet([MUTED_CHATS_KEY, REPLY_LANGUAGES_KEY, SHOW_ORIGINAL_KEY]);
    if (state.contextInvalidated) return;
    state.showOriginal = stored[SHOW_ORIGINAL_KEY];
    applyDisplaySettings();
    applyMutedChats(stored[MUTED_CHATS_KEY]);
    state.replyLanguages = readReplyLanguages(stored[REPLY_LANGUAGES_KEY]);
  }

  function nodeElement(node) {
    return node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  }

  function isOwnedNode(node) {
    return Boolean(nodeElement(node)?.closest(ownedSelector));
  }

  function cancelDomUpdate() {
    clearTimeout(state.domTimer);
    state.domTimer = null;
    state.scanRoots.clear();
  }

  function scheduleDomUpdate(root) {
    if (!state.settings?.enabled || state.contextInvalidated || document.hidden) return;
    if (root) state.scanRoots.add(root);
    if (state.domTimer !== null) return;
    // One pass per burst of WhatsApp mutations, outside the observer microtask.
    state.domTimer = setTimeout(() => {
      state.domTimer = null;
      const roots = new Set(state.scanRoots);
      state.scanRoots.clear();
      if (!state.settings?.enabled || state.contextInvalidated || document.hidden) return;
      refreshActiveChat();
      for (const candidate of roots) {
        if (candidate.isConnected === false) continue;
        let ancestor = candidate.parentNode;
        while (ancestor && !roots.has(ancestor)) ancestor = ancestor.parentNode;
        if (!ancestor) scanMessages(candidate);
      }
      decorateComposer();
    }, 80);
  }

  const observer = new MutationObserver((mutations) => {
    if (!state.settings?.enabled || state.contextInvalidated) return;
    for (const mutation of mutations) {
      const target = nodeElement(mutation.target);
      // Our UI and composer keystrokes cannot introduce received messages.
      if (isOwnedNode(mutation.target) || target?.closest("[contenteditable='true']")) continue;
      const lostMessage = mutation.type === "attributes" && !target.matches(messageSelector) &&
        (state.observedMessages.has(target) || target.dataset.wstMessage === "true");
      if (lostMessage) {
        if (target.dataset.wstMessage === "true") clearMessageDecoration(target);
        releaseMessage(target);
      }
      const changed = [...mutation.addedNodes, ...mutation.removedNodes];
      if (mutation.type === "childList" && changed.every(isOwnedNode)) continue;
      for (const node of mutation.removedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE && node.isConnected === false && !isOwnedNode(node)) releaseMessages(node);
      }
      if (document.hidden) continue;
      scheduleDomUpdate();
      const message = lostMessage ? target : target?.closest(messageSelector);
      if (message) scheduleDomUpdate(message);
      for (const node of mutation.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE && !isOwnedNode(node)) scheduleDomUpdate(node);
      }
    }
  });
  state.observer = observer;

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (state.composerRequest) state.composerRequest.canSend = false;
      cancelDomUpdate();
      cancelAutomaticTranslations();
    }
    else scheduleDomUpdate(document);
  });

  document.addEventListener("pointerover", (event) => {
    if (!state.settings?.enabled) return;
    if (event.relatedTarget && event.target instanceof Element && event.target.closest(ownedSelector)) return;
    const target = event.target instanceof Element ? event.target.closest(messageSelector) : null;
    if (target) decorateMessage(target);
  }, { passive: true });

  function onStorageChanged(changes, area) {
    if (state.contextInvalidated || area !== "local") return;
    if (changes[SHOW_ORIGINAL_KEY]) {
      state.showOriginal = changes[SHOW_ORIGINAL_KEY].newValue;
      applyDisplaySettings();
    }
    if (changes[MUTED_CHATS_KEY]) {
      applyMutedChats(changes[MUTED_CHATS_KEY].newValue);
    }
    if (changes[REPLY_LANGUAGES_KEY]) {
      const previous = replyLanguage();
      state.replyLanguages = readReplyLanguages(changes[REPLY_LANGUAGES_KEY].newValue);
      if (previous !== replyLanguage()) {
        state.composerRequest = null;
        clearComposerStatus(state.toolbar);
      }
      updateControls();
    }
    if (changes.openchatSettings) {
      const { oldValue: before, newValue: after } = changes.openchatSettings;
      const engine = after?.engine;
      const relevant = ["engine", "sourceLang", "targetLang", "autoDetectIncoming", "allowFallback", "watchTerms"];
      if (["openai", "anthropic", "gemini", "doubao", "qwen", "relay"].includes(engine)) {
        relevant.push("translationGuidance", "useChatContext");
      }
      const qualityChanged = relevant.some((key) => before?.[key] !== after?.[key]) ||
        JSON.stringify(before?.apiSettings?.[engine]) !== JSON.stringify(after?.apiSettings?.[engine]);
      if (qualityChanged) {
        state.qualityRevision++;
        state.failures = new WeakMap();
      }
      const visualOnly = state.settings && before && after && !qualityChanged &&
        ["enabled", "autoTranslate", "translateOutgoing", "sendAfterTranslate"].every((key) => before[key] === after[key]);
      if (visualOnly) Object.assign(state.settings, publicSettings(after));
      else state.settings = publicSettings(after);
      applyDisplaySettings();
      if (after?.enabled && (before?.fontSize !== after.fontSize || before?.translationColor !== after.translationColor)) {
        document.querySelectorAll(".wst-translation-row").forEach(setVisual);
      }
      if (visualOnly) return;
      state.composerRequest = null;
      clearComposerStatus(state.toolbar);
      cancelDomUpdate();
      cancelAutomaticTranslations();
      if (!state.settings?.enabled) {
        visibilityObserver?.disconnect();
        state.observedMessages = new WeakSet();
        state.visibleMessages.clear();
        state.composerDraft = null;
      }
      updateControls();
      scheduleDomUpdate(document);
    }
  }

  (async () => {
    try {
      if (!extensionContextAvailable()) {
        markContextInvalidated();
        return;
      }
      chrome.storage.onChanged.addListener(onStorageChanged);
      await loadSettings();
      if (state.contextInvalidated) return;
      await loadChatPreferences();
      if (state.contextInvalidated) return;
      if (!document.hidden && state.settings?.enabled) {
        refreshActiveChat();
        scanMessages();
        decorateComposer();
      }
      observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["data-id"] });
      state.scanTimer = setInterval(() => {
        if (state.contextInvalidated) return;
        if (!extensionContextAvailable()) {
          markContextInvalidated();
          return;
        }
        // Only check extension lifetime here; idle tabs must not rescan the DOM.
      }, 1500);
    } catch (error) {
      if (isContextInvalidated(error)) markContextInvalidated();
      else console.error("OpenChat Translator initialization failed", error);
    }
  })();
})();
