/* Real browser DOM regression tests. No WhatsApp account or network API is used.
 * Load this file in a blank Chrome tab, then call:
 *   await runOpenChatPerformanceTests(contentScriptSource)
 * The observer guard prevents a regressed script from freezing the test tab.
 */
globalThis.runOpenChatPerformanceTests = async function (source, stylesheet = "") {
  const results = [];
  const wait = (ms = 180) => new Promise((resolve) => setTimeout(resolve, ms));
  const assert = (condition, message) => { if (!condition) throw new Error(message); };

  async function fixture(options = {}) {
    const frame = document.createElement("iframe");
    frame.title = "Isolated translator regression fixture";
    document.body.appendChild(frame);
    const win = frame.contentWindow;
    const doc = win.document;
    const style = doc.createElement("style");
    style.textContent = stylesheet + (options.layoutCSS || "");
    doc.head.appendChild(style);
    doc.body.innerHTML = '<header data-testid="conversation-info-header" data-id="testchat@c.us"><span dir="auto">Test contact</span></header><main></main><footer><div contenteditable="true" role="textbox"></div></footer>';
    if (options.pane) doc.body.id = "main";
    let hidden = false;
    Object.defineProperty(doc, "hidden", { get: () => hidden });
    const metrics = { observerCallbacks: 0, guardHit: false, documentScans: 0, subtreeScans: 0, domPasses: 0, observed: 0, unobserved: 0 };
    const nativeQueryAll = doc.querySelectorAll.bind(doc);
    doc.querySelectorAll = (selector) => {
      if (selector.includes("div.message-in")) metrics.documentScans++;
      return nativeQueryAll(selector);
    };
    const nativeElementQueryAll = win.Element.prototype.querySelectorAll;
    win.Element.prototype.querySelectorAll = function (selector) {
      if (selector.includes("div.message-in")) metrics.subtreeScans++;
      return nativeElementQueryAll.call(this, selector);
    };
    const settings = {
      enabled: true, autoTranslate: true, translateOutgoing: true,
      sourceLang: "zh-CN", targetLang: "en", engine: "google",
      autoDetectIncoming: true,
      translationColor: "#2563eb", fontSize: 13,
      ...options.settings,
    };
    const requests = [];
    const replies = [];
    const errors = [];
    const intervals = new Map();
    const observers = [];
    const timeouts = new Set();
    let heldDomPasses;
    let intervalId = 0;
    let storageListener;
    const stored = { ...options.stored };
    const chrome = {
      runtime: {
        id: "test-extension",
        sendMessage(message, callback) {
          if (message.type === "getSettings") callback({ ok: true, settings });
          else {
            requests.push(message);
            const reply = () => callback(options.failure ? { ok: false, error: "Test provider unavailable" } : {
              ok: true,
              providers: message.items.map((item) => options.provider || item.engine),
              translations: message.items.map((item) => options.translate?.(item) ?? (options.echo ? `译文(${item.text})` : "测试译文")),
            });
            if (options.delayed) replies.push(reply);
            else reply();
          }
        },
      },
      storage: {
        local: {
          get(key, callback) { callback(stored); },
          set(value, callback) {
            Object.assign(stored, value);
            storageListener(Object.fromEntries(Object.entries(value).map(([key, newValue]) => [key, { newValue }])), "local");
            callback();
          },
        },
        onChanged: { addListener(listener) { storageListener = listener; } },
      },
    };
    const NativeObserver = win.MutationObserver;
    function GuardedObserver(callback) {
      let callbacksInTask = 0;
      let resetPending = false;
      const observer = new NativeObserver((records) => {
        metrics.observerCallbacks++;
        callbacksInTask++;
        if (!resetPending) {
          resetPending = true;
          win.setTimeout(() => { callbacksInTask = 0; resetPending = false; }, 0);
        }
        if (callbacksInTask >= 200) {
          metrics.guardHit = true;
          observer.disconnect();
          return;
        }
        callback(records);
      });
      observers.push(observer);
      return observer;
    }
    const captureTimeout = (callback, delay) => {
      if (delay === 80) metrics.domPasses++;
      const id = win.setTimeout(() => {
        timeouts.delete(id);
        if (delay === 80 && heldDomPasses) heldDomPasses.set(id, callback);
        else callback();
      }, delay);
      timeouts.add(id);
      return id;
    };
    const visible = new Set();
    let visibilityCallback;
    const visibilityObservers = [];
    function VisibilityObserver(callback, config) {
      visibilityCallback = callback;
      const observer = options.realVisibility ? new win.IntersectionObserver(callback, config) : null;
      if (observer) visibilityObservers.push(observer);
      return {
        observe(message) {
          metrics.observed++;
          visible.add(message);
          if (observer) observer.observe(message);
          else queueMicrotask(() => callback([{ target: message, isIntersecting: !options.offscreen }]));
        },
        unobserve(message) { metrics.unobserved++; visible.delete(message); observer?.unobserve(message); },
        disconnect() { visible.clear(); observer?.disconnect(); },
      };
    }
    win.Function("chrome", "MutationObserver", "IntersectionObserver", "setInterval", "clearInterval", "setTimeout", "clearTimeout", "console", source)(
      chrome, GuardedObserver, VisibilityObserver,
      (callback) => { const id = ++intervalId; intervals.set(id, callback); return id; },
      (id) => intervals.delete(id), captureTimeout,
      (id) => { win.clearTimeout(id); timeouts.delete(id); heldDomPasses?.delete(id); },
      { error: (...args) => errors.push(args.map(String).join(" ")) },
    );
    await wait(0);
    return {
      doc, win, metrics, requests, errors, replies, chrome, settings, stored,
      showMessage(message, value) { visibilityCallback([{ target: message, isIntersecting: value }]); },
      holdDomPasses() {
        heldDomPasses = new Map();
        return () => {
          const passes = heldDomPasses;
          heldDomPasses = null;
          passes.forEach((callback) => callback());
        };
      },
      selectReplyLanguage(value) {
        const select = doc.querySelector(".wst-reply-select");
        select.value = value;
        select.dispatchEvent(new win.Event("change", { bubbles: true }));
      },
      changeSettings(patch) {
        const oldValue = { ...settings };
        Object.assign(settings, patch);
        storageListener({ openchatSettings: { oldValue, newValue: { ...settings } } }, "local");
      },
      addMessage(id = "message1", parent = doc.querySelector("main")) {
        const message = doc.createElement("div");
        message.className = "message-in";
        message.dataset.id = `false_testchat${options.pane ? "@c.us" : ""}_${id}`;
        const text = doc.createElement("span");
        text.className = "selectable-text";
        text.textContent = `Hello ${id}`;
        message.appendChild(text);
        parent.appendChild(message);
        return message;
      },
      tick() { [...intervals.values()].forEach((callback) => callback()); },
      setHidden(value) { hidden = value; doc.dispatchEvent(new win.Event("visibilitychange")); },
      setEnabled(value) {
        settings.enabled = value;
        storageListener({ openchatSettings: { newValue: { ...settings } } }, "local");
      },
      dispose() {
        observers.forEach((observer) => observer.disconnect());
        visibilityObservers.forEach((observer) => observer.disconnect());
        timeouts.forEach((id) => win.clearTimeout(id));
        frame.remove();
      },
    };
  }

  async function check(name, action, options) {
    const page = await fixture(options);
    try {
      await action(page);
      assert(!page.metrics.guardHit, "MutationObserver guard reached 200 callbacks");
      assert(page.errors.length === 0, page.errors.join("; "));
      results.push({ name, pass: true, metrics: { ...page.metrics }, requests: page.requests.length });
    } catch (error) {
      results.push({ name, pass: false, error: error.message, metrics: { ...page.metrics }, requests: page.requests.length });
    } finally {
      page.dispose();
    }
  }

  await check("one unrelated DOM mutation settles without feedback", async (page) => {
    page.doc.body.appendChild(page.doc.createElement("section"));
    await wait();
    assert(page.metrics.observerCallbacks <= 3, `Unexpected callbacks: ${page.metrics.observerCallbacks}`);
    assert(page.metrics.documentScans === 1, "Unrelated mutations caused a full document scan");
    const before = page.metrics.observerCallbacks;
    await wait();
    assert(page.metrics.observerCallbacks === before, "Observer did not become idle");
  });

  await check("twenty idle heartbeats perform no DOM scans", async (page) => {
    const scans = page.metrics.documentScans + page.metrics.subtreeScans;
    for (let i = 0; i < 20; i++) page.tick();
    await wait();
    assert(page.metrics.documentScans + page.metrics.subtreeScans === scans, "Heartbeat scanned messages");
    assert(page.metrics.observerCallbacks === 0, "Heartbeat mutated the DOM");
  });

  await check("typing and extension UI updates do not schedule scans", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    for (let i = 0; i < 25; i++) composer.textContent = `Draft ${i}`;
    const status = page.doc.createElement("span");
    status.className = "wst-compose-status";
    page.doc.querySelector("footer").appendChild(status);
    status.textContent = "Test status";
    await wait();
    status.remove();
    await wait();
    assert(page.metrics.domPasses === 0, "Typing or extension UI scheduled a DOM pass");
    assert(page.metrics.documentScans === 1, "Typing caused a full document scan");
  });

  await check("a burst of new messages uses one pass and no duplicate translations", async (page) => {
    for (let i = 0; i < 25; i++) page.addMessage(`burst${i}`);
    await wait();
    assert(page.requests.length === 25, `Expected 25 translations, received ${page.requests.length}`);
    assert(page.doc.querySelectorAll(".wst-translation-row").length === 25, "New messages were not translated");
    assert(page.metrics.domPasses === 1, `Expected one DOM pass, received ${page.metrics.domPasses}`);
    assert(page.metrics.documentScans === 1, "New messages caused a full document scan");
  });

  await check("overlapping added subtrees are scanned once", async (page) => {
    const group = page.doc.createElement("section");
    page.doc.querySelector("main").appendChild(group);
    page.addMessage("nested", group);
    await wait();
    assert(page.metrics.subtreeScans === 1, `Expected one subtree scan, received ${page.metrics.subtreeScans}`);
    assert(page.requests.length === 1, "Nested message translation was duplicated");
  });

  await check("pause blocks new translations and resume processes missed messages", async (page) => {
    page.addMessage("first");
    await wait();
    page.doc.querySelector(".wst-chat-toggle").click();
    await wait();
    page.addMessage("paused");
    await wait();
    assert(page.requests.length === 1, "Paused chat issued a translation request");
    page.doc.querySelector(".wst-chat-toggle").click();
    await wait();
    assert(page.requests.length === 2, "Resume did not translate the new message");
    assert(page.doc.querySelectorAll(".wst-message-action").length === 2, "Resume duplicated message buttons");
  });

  await check("paused chat preserves existing translations and still accepts manual requests", async (page) => {
    const first = page.addMessage("first");
    await wait();
    const pause = page.doc.querySelector(".wst-chat-toggle");
    pause.click();
    await wait(0);
    assert(pause.textContent === "恢复自动翻译", "Pause label does not explain what was paused");
    const next = page.addMessage("paused-manual");
    await wait();
    assert(page.requests.length === 1 && first.querySelector(".wst-translation-row"), "Pause changed completed translations or started another request");
    next.querySelector(".wst-message-action").click();
    const composer = page.doc.querySelector("[contenteditable]");
    composer.textContent = "Manual draft";
    page.doc.querySelector(".wst-compose-action").click();
    await wait();
    assert(next.querySelector(".wst-translation-row") && composer.textContent === "测试译文", "Pause prevented a manual translation");
    assert(page.requests.length === 3, "Unexpected requests during manual translation while paused");
  });

  await check("a replaced composer gets exactly one set of controls", async (page) => {
    const footer = page.doc.createElement("footer");
    footer.style.order = "4";
    footer.innerHTML = '<div contenteditable="true" role="textbox"></div>';
    page.doc.querySelector("footer").replaceWith(footer);
    await wait();
    assert(page.doc.querySelectorAll(".wst-compose-action").length === 1, "Composer translation control missing or duplicated");
    assert(page.doc.querySelectorAll(".wst-chat-toggle").length === 1, "Chat pause control missing or duplicated");
    assert(footer.previousElementSibling.classList.contains("wst-compose-tools"), "Controls did not follow the replacement footer");
    assert(page.win.getComputedStyle(footer.previousElementSibling).order === "4", "Controls kept the previous composer's order");
  });

  await check("chat search is never selected as the message composer", async (page) => {
    const search = page.doc.createElement("div");
    search.contentEditable = "true";
    search.setAttribute("role", "textbox");
    search.textContent = "Search text";
    page.doc.body.prepend(search);
    const composer = page.doc.querySelector("footer [contenteditable]");
    composer.textContent = "Actual message";
    page.doc.querySelector(".wst-compose-action").click();
    await wait(350);
    assert(page.requests[0].items[0].text === "Actual message", "The search field was translated");
    assert(search.textContent === "Search text", "The search field was changed");
  });

  await check("hidden tab defers new messages until visible", async (page) => {
    page.setHidden(true);
    page.addMessage("hidden");
    page.tick();
    await wait();
    assert(page.requests.length === 0, "Hidden tab translated a new message");
    assert(page.metrics.documentScans === 1, "Hidden tab scanned the document");
    page.setHidden(false);
    await wait();
    assert(page.requests.length === 1, "Visible tab did not catch up");
  });

  await check("removing messages in a hidden tab releases visibility targets", async (page) => {
    const history = page.doc.createElement("section");
    page.doc.querySelector("main").appendChild(history);
    for (let i = 0; i < 60; i++) page.addMessage(`hidden-release${i}`, history);
    await wait();
    assert(page.metrics.observed === 60, "Fixture missed observation targets");
    page.setHidden(true);
    history.remove();
    await wait(0);
    assert(page.metrics.unobserved === 60, "Detached messages remain observed while hidden");
  }, { settings: { autoTranslate: false } });

  await check("disable cancels queued scans and enable catches up", async (page) => {
    page.addMessage("disabled");
    await wait(0);
    page.setEnabled(false);
    await wait();
    assert(page.requests.length === 0, "Disabled extension processed queued work");
    page.setEnabled(true);
    await wait();
    assert(page.requests.length === 1, "Enabled extension did not catch up");
  });

  await check("invalidation cancels queued scans", async (page) => {
    page.addMessage("invalidated");
    await wait(0);
    page.chrome.runtime.id = undefined;
    page.tick();
    await wait();
    assert(page.requests.length === 0, "Invalidated extension processed queued work");
    assert(page.doc.querySelectorAll(".wst-reload-notice").length === 1, "Reload notice missing");
    assert(!page.doc.querySelector(".wst-compose-action"), "Invalidated control remains");
  });

  await check("a translation response cannot render after pause", async (page) => {
    page.addMessage("late");
    await wait();
    assert(page.replies.length === 1, "Expected a pending translation");
    page.doc.querySelector(".wst-chat-toggle").click();
    await wait(0);
    page.replies.shift()();
    await wait();
    assert(!page.doc.querySelector(".wst-translation-row"), "Late response rendered in paused chat");
  }, { delayed: true });

  await check("manual message translation still works", async (page) => {
    page.addMessage("manual");
    await wait();
    page.doc.querySelector(".wst-message-action").click();
    await wait();
    assert(page.requests.length === 2, "Manual translation button did not request translation");
  });

  await check("manual mode does not automatically translate new messages", async (page) => {
    const toggle = page.doc.querySelector(".wst-chat-toggle");
    assert(!toggle.getClientRects().length, "Manual mode offers to pause an already disabled feature");
    page.addMessage("manual-only");
    await wait();
    assert(page.requests.length === 0, "Manual mode automatically translated a message");
    page.doc.querySelector(".wst-message-action").click();
    await wait();
    assert(page.requests.length === 1, "Manual mode translation button did not work");
    page.changeSettings({ autoTranslate: true });
    assert(toggle.getClientRects().length, "Re-enabling auto translation did not restore the pause control");
  }, { settings: { autoTranslate: false } });

  await check("repeated clicks preserve pending request deduplication", async (page) => {
    page.addMessage("pending");
    await wait();
    const action = page.doc.querySelector(".wst-message-action");
    action.click();
    await wait(0);
    action.click();
    await wait(0);
    assert(page.requests.length === 1, "Duplicate click deleted another request's pending lock");
    page.replies.shift()();
    await wait();
    assert(page.doc.querySelectorAll(".wst-translation-row").length === 1, "Pending response was not rendered once");
  }, { delayed: true });

  await check("draft translation and restore still work", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    composer.textContent = "Test draft";
    const action = page.doc.querySelector(".wst-compose-action");
    action.click();
    await wait(350);
    assert(composer.textContent === "测试译文", "Draft was not translated");
    action.click();
    await wait(350);
    assert(composer.textContent === "Test draft", "Original draft was not restored");
    assert(page.requests.length === 1, "Restoring a draft made another API request");
  });

  await check("a Chinese reply target can translate a pasted foreign draft into Chinese", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    page.selectReplyLanguage("zh-CN");
    await wait(0);
    composer.textContent = "¿Cuánto cuesta el envío?";
    const action = page.doc.querySelector(".wst-compose-action");
    action.click();
    await wait(0);
    const item = page.requests[0]?.items[0];
    assert(item?.source === "auto" && item.target === "zh-CN", "Identical language settings bypassed detection");
    assert(composer.textContent === "测试译文", "Pasted draft was not translated");
    action.click();
    await wait(0);
    assert(composer.textContent === "¿Cuánto cuesta el envío?" && page.requests.length === 1, "Restore lost the pasted text");
  });

  await check("unchanged translations, links and oversized drafts never trigger shortcut sending", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    composer.parentElement.insertAdjacentHTML("beforeend", '<button data-testid="send">Send</button>');
    let sends = 0;
    composer.parentElement.querySelector("button").addEventListener("click", () => sends++);
    for (const text of ["https://example.org/order", "字".repeat(5001), "Already in English"]) {
      composer.textContent = text;
      composer.dispatchEvent(new page.win.KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true }));
      await wait(120);
      assert(!sends && composer.textContent === text, "Shortcut sent or altered a skipped draft");
      assert(page.doc.querySelector(".wst-compose-status")?.textContent, "Skipped draft got no explanation");
    }
    assert(page.requests.length === 1 && page.requests[0].items[0].text === "Already in English", "Sent a link or oversized draft for translation");
  }, { settings: { sendAfterTranslate: true }, translate: (item) => item.text });

  await check("reply language is per chat and does not change incoming language", async (page) => {
    const header = page.doc.querySelector("header");
    const select = page.doc.querySelector(".wst-reply-select");
    assert(select.value === "ru", "Previously saved reply language was not loaded");
    page.selectReplyLanguage("de");
    await wait(0);
    const message = page.addMessage("fixed-language");
    await wait();
    const composer = page.doc.querySelector("[contenteditable]");
    composer.textContent = "你好";
    page.doc.querySelector(".wst-compose-action").click();
    await wait(0);
    assert(page.requests[0].items[0].source === "es" && page.requests[0].items[0].target === "zh-CN", "Reply selection changed the fixed incoming language");
    assert(page.requests[1].items[0].target === "de", "Draft did not use the selected reply language");
    message.remove();
    header.dataset.id = "another@c.us";
    await wait();
    assert(select.value === "", "Another chat with the same name inherited the selection");
    page.selectReplyLanguage("fr");
    await wait(0);
    header.dataset.id = "testchat@c.us";
    await wait();
    assert(select.value === "de", "Returning to a chat did not restore its own selection");
    assert(page.stored.openchatReplyLanguages["chat:another@c.us"] === "fr", "Other chat's selection was overwritten");
  }, { settings: { autoDetectIncoming: false, targetLang: "es" }, stored: { openchatReplyLanguages: { "chat:testchat@c.us": "ru" } } });

  await check("an unidentified chat never persists a reply language under a contact name", async (page) => {
    const header = page.doc.querySelector("header");
    delete header.dataset.id;
    await wait();
    page.selectReplyLanguage("ru");
    await wait(0);
    assert(page.doc.querySelector(".wst-reply-select").value === "ru", "Unidentified chat cannot use the temporary selection");
    assert(!page.stored.openchatReplyLanguages, "Contact label was used as a persistent identity");
    header.querySelector("span").textContent = "Different contact";
    await wait();
    assert(page.doc.querySelector(".wst-reply-select").value === "", "Temporary selection leaked into a different chat");
  });

  await check("a new title with the old message ID does not persist a preference or send", async (page) => {
    const header = page.doc.querySelector("header");
    delete header.dataset.id;
    const message = page.addMessage("old");
    message.dataset.id = "false_testchat@c.us_old";
    await wait();
    assert(page.doc.querySelector(".wst-reply-select").value === "ru", "Message ID did not identify the original chat");
    header.querySelector("span").textContent = "New contact";
    await wait();
    page.selectReplyLanguage("es");
    await wait(0);
    const composer = page.doc.querySelector("[contenteditable]");
    composer.parentElement.insertAdjacentHTML("beforeend", '<button data-testid="send">Send</button>');
    let sends = 0;
    composer.parentElement.querySelector("button").addEventListener("click", () => sends++);
    composer.textContent = "New draft";
    composer.dispatchEvent(new page.win.KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true }));
    await wait(250);
    assert(page.requests[0]?.items[0].target === "es" && composer.textContent === "测试译文", "Temporary reply language did not prepare the draft");
    assert(page.stored.openchatReplyLanguages["chat:testchat@c.us"] === "ru" && sends === 0, "Transition wrote to the old chat or sent");
    message.dataset.id = "false_newchat@c.us_new";
    await wait();
    assert(page.doc.querySelector(".wst-reply-select").value === "de", "Correct new-chat identity did not restore its saved preference");
  }, {
    settings: { autoTranslate: false, sendAfterTranslate: true },
    stored: { openchatReplyLanguages: { "chat:testchat@c.us": "ru", "chat:newchat@c.us": "de" } },
  });

  await check("changing reply language releases an old request and retranslates the original draft", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    const action = page.doc.querySelector(".wst-compose-action");
    composer.textContent = "原始草稿";
    action.click();
    await wait(0);
    page.selectReplyLanguage("es");
    await wait(0);
    action.click();
    await wait(0);
    assert(page.replies.length === 2, "Old reply request still blocks the composer");
    page.replies.pop()();
    await wait(0);
    page.replies.shift()();
    await wait(0);
    assert(composer.textContent === "es:原始草稿", "Old-language response changed the completed draft");
    assert(page.requests[1].items[0].target === "es", "New draft used the old language");
    page.selectReplyLanguage("ru");
    await wait(0);
    action.click();
    await wait(0);
    assert(page.requests[2].items[0].text === "原始草稿", "A second language used the translated text as its source");
    page.replies.shift()();
  }, { delayed: true, translate: (item) => `${item.target}:${item.text}` });

  await check("Alt+Enter ignores IME composition and only sends when opted in", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    const footer = composer.parentElement;
    footer.insertAdjacentHTML("beforeend", '<button data-testid="send">Send</button>');
    let sends = 0;
    footer.querySelector("button").addEventListener("click", () => sends++);
    const press = (isComposing) => composer.dispatchEvent(new page.win.KeyboardEvent("keydown", { key: "Enter", altKey: true, isComposing, bubbles: true }));
    composer.textContent = "测试草稿";
    press(true);
    await wait(0);
    assert(page.requests.length === 0, "Shortcut captured Enter while typing with an IME");
    press(false);
    await wait();
    assert(page.requests.length === 1 && sends === 0, "Default shortcut did not prepare the draft without sending");
    const repeat = new page.win.KeyboardEvent("keydown", { key: "Enter", altKey: true, repeat: true, bubbles: true, cancelable: true });
    composer.dispatchEvent(repeat);
    await wait(0);
    assert(repeat.defaultPrevented && composer.textContent === "测试译文" && page.requests.length === 1, "Holding Alt+Enter undid the translation or inserted a newline");
    page.changeSettings({ sendAfterTranslate: true });
    composer.textContent = "第二个草稿";
    composer.dispatchEvent(new page.win.Event("input", { bubbles: true }));
    press(false);
    await wait(250);
    assert(page.requests.length === 2 && sends === 1, "Opted-in shortcut did not use the current chat's send button");
  });

  await check("switching tabs during translation disarms shortcut sending even after returning", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    composer.parentElement.insertAdjacentHTML("beforeend", '<button data-testid="send">Send</button>');
    let sends = 0;
    composer.parentElement.querySelector("button").addEventListener("click", () => sends++);
    composer.textContent = "先别发货";
    composer.dispatchEvent(new page.win.KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true }));
    page.setHidden(true);
    page.setHidden(false);
    page.replies.shift()();
    await wait();
    assert(!sends && composer.textContent === "测试译文", "A backgrounded draft was sent or lost");
    assert(page.doc.querySelector(".wst-compose-status").textContent.includes("手动发送"), "Missing manual confirmation hint");
  }, { delayed: true, settings: { sendAfterTranslate: true } });

  await check("composition start cancels a pending draft before the first input event", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    composer.parentElement.insertAdjacentHTML("beforeend", '<button data-testid="send">Send</button>');
    let sends = 0;
    composer.parentElement.querySelector("button").addEventListener("click", () => sends++);
    const press = () => composer.dispatchEvent(new page.win.KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true }));
    const compose = (name) => composer.dispatchEvent(new page.win.CompositionEvent(name, { bubbles: true }));
    composer.textContent = "原始草稿";
    press();
    await wait(0);
    assert(page.replies.length === 1, "Missing pending reply");
    compose("compositionstart");
    page.replies.shift()();
    press();
    page.doc.querySelector(".wst-compose-action").click();
    await wait(250);
    assert(page.requests.length === 1 && composer.textContent === "原始草稿" && sends === 0, "Late response overwrote the IME draft or sent it");
    compose("compositionend");
    press();
    await wait(0);
    assert(page.replies.length === 1, "Shortcut did not recover after composition");
    composer.addEventListener("input", () => compose("compositionstart"), { once: true });
    page.replies.shift()();
    await wait(250);
    assert(composer.textContent === "测试译文" && sends === 0, "Composition begun after draft write still allowed sending");
  }, { delayed: true, settings: { sendAfterTranslate: true } });

  await check("media-only bubble never translates its timestamp or stale plugin UI", async (page) => {
    const media = page.doc.createElement("div");
    media.className = "message-in";
    media.dataset.id = "false_testchat_photo";
    media.innerHTML = '<img alt="Photo"><span dir="auto">05:15</span>';
    page.doc.querySelector("main").appendChild(media);
    await wait();
    for (let i = 0; i < 8; i++) {
      media.dispatchEvent(new page.win.Event("pointerover", { bubbles: true }));
      await wait(0);
    }
    assert(page.requests.length === 0, `Media translated UI: ${page.requests.map((request) => request.items[0].text).join(" | ")}`);
    assert(!media.querySelector(".wst-translation-row"), "Media received a bogus translation");
  }, { echo: true });

  await check("one Chinese draft produces one editor insertion even when rendering is deferred", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    const action = page.doc.querySelector(".wst-compose-action");
    const original = "谢谢！\n谢谢！";
    const translated = "Thank you!\nThank you!";
    composer.style.whiteSpace = "pre-wrap";
    composer.textContent = original;
    // A controlled editor commits its own model after consuming the selected text.
    const edits = [];
    const insert = (event) => {
      if (!event.data) return;
      event.preventDefault();
      edits.push(event.data);
      page.win.queueMicrotask(() => { composer.textContent = edits.join(""); });
    };
    composer.addEventListener("beforeinput", insert);
    composer.addEventListener("input", insert);
    action.click();
    action.click();
    await wait();
    assert(page.requests.length === 1 && page.requests[0].items[0].text === original, "Draft requested more than once or source changed");
    assert(edits.length === 1 && composer.innerText === translated, `One translation caused ${edits.length} editor insertions`);
    edits.length = 0;
    action.click();
    await wait();
    assert(edits.length === 1 && composer.innerText === original && page.requests.length === 1, "Restore duplicated or retranslated the original");
  }, { translate: () => "Thank you!\nThank you!" });

  await check("an editor that already replaced the text receives no extra native or synthetic input", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    composer.textContent = "请确认一下";
    let inputs = 0;
    composer.addEventListener("beforeinput", (event) => { composer.textContent = event.data; });
    composer.addEventListener("input", () => inputs++);
    page.doc.querySelector(".wst-compose-action").click();
    await wait();
    assert(!inputs && composer.textContent === "Please confirm.", "Already handled replacement was replayed");
  }, { translate: () => "Please confirm." });

  await check("a rejected replacement leaves the original draft intact and disarms shortcut sending", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    composer.innerHTML = "<p><strong>暂时别发货</strong></p>";
    const original = composer.firstElementChild;
    composer.addEventListener("beforeinput", (event) => event.preventDefault());
    composer.parentElement.insertAdjacentHTML("beforeend", '<button data-testid="send">Send</button>');
    let sends = 0;
    composer.parentElement.querySelector("button").onclick = () => sends++;
    composer.dispatchEvent(new page.win.KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true }));
    await wait();
    assert(page.requests.length === 1 && !sends && composer.firstElementChild === original &&
      composer.textContent === "暂时别发货", "Canceled editor replacement was forced or sent");
    assert(page.doc.querySelector(".wst-compose-status")?.textContent.includes("检查输入框"), "Unconfirmed draft reported success");
  }, { settings: { sendAfterTranslate: true } });

  await check("repeated draft translation and restore never append duplicate text", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    const action = page.doc.querySelector(".wst-compose-action");
    composer.textContent = "Hello, hello";
    for (let i = 0; i < 3; i++) {
      action.click();
      await wait(200);
      assert(composer.textContent === "测试译文", "Translation appended to the existing draft");
      action.click();
      await wait(200);
      assert(composer.textContent === "Hello, hello", "Restore duplicated the original draft");
    }
    assert(page.requests.length === 3, "Restore sent a translation request");
  });

  await check("an empty composer explains the button without making a request", async (page) => {
    page.doc.querySelector(".wst-compose-action").click();
    await wait();
    assert(page.requests.length === 0, "An empty composer contacted a provider");
    assert(page.doc.querySelector(".wst-compose-status").textContent.includes("请先输入"), "Empty composer has no useful feedback");
  });

  await check("caption rescans never include previous translations or button text", async (page) => {
    const message = page.addMessage("caption");
    message.querySelector(".selectable-text").textContent = "Original caption";
    message.insertAdjacentHTML("afterbegin", '<img alt="Photo">');
    await wait();
    for (let i = 0; i < 10; i++) {
      message.dispatchEvent(new page.win.Event("pointerover", { bubbles: true }));
      await wait(0);
    }
    assert(page.requests.length === 1, "Unchanged caption translated repeatedly");
    assert(page.requests[0].items[0].text === "Original caption", "Caption input contains UI");
    assert(message.querySelectorAll(".wst-translation-row").length === 1, "Caption has duplicate translation rows");
  }, { echo: true });

  await check("message extraction keeps line breaks and excludes quotes and timestamps", async (page) => {
    const message = page.addMessage("multiline");
    message.innerHTML = '<div class="selectable-text"><div data-testid="quoted-message"><span class="selectable-text">Do not translate the quote</span></div>Price: 280 USD<br>Do not ship yet<span data-testid="msg-time">09:45</span></div>';
    await wait();
    const text = message.querySelector(".wst-translation-text");
    assert(page.requests[0].items[0].text === "Price: 280 USD\nDo not ship yet", "The original line break or prose was lost");
    if (stylesheet) assert(page.win.getComputedStyle(text).whiteSpace === "pre-wrap", "Rendered translation loses line breaks");
    text.click();
    await wait();
    assert(text.isConnected, "Selecting translation text dismisses it");
  }, { echo: true });

  if (stylesheet) await check("original text is hidden only with a usable translation and reappears on dismissal", async (page) => {
    const message = page.addMessage("source");
    const source = message.querySelector(".selectable-text");
    message.insertAdjacentHTML("afterbegin", '<div data-testid="quoted-message"><span class="selectable-text">Quote</span></div>');
    message.insertAdjacentHTML("beforeend", '<span data-testid="msg-time">12:10</span>');
    const visible = (node) => Boolean(node.getClientRects().length);
    await wait();
    assert(visible(source), "Original disappeared before the provider replied");
    page.replies.shift()();
    await wait(0);
    assert(!visible(source) && visible(message.querySelector(".wst-translation-text")), "Translation-only mode ignored");
    assert(visible(message.querySelector("[data-testid=quoted-message] span")) && visible(message.querySelector("[data-testid=msg-time]")), "Metadata was hidden");
    const scans = page.metrics.documentScans;
    page.changeSettings({ showOriginal: true });
    assert(visible(source), "Original stayed hidden after enabling it");
    page.changeSettings({ showOriginal: false });
    await wait();
    assert(!visible(source) && page.requests.length === 1 && page.metrics.documentScans === scans, "Display changes reprocessed the chat");
    message.querySelector(".wst-translation-action").click();
    await wait();
    assert(visible(source) && source.textContent === "Hello source", "Closing a translation lost the original");
    message.querySelector(".wst-message-action").click();
    page.replies.shift()();
    await wait(0);
    assert(!visible(source), "Manual translation did not use the current display setting");
    page.setEnabled(false);
    assert(visible(source), "Disabling the extension left original messages hidden");
  }, { delayed: true, settings: { showOriginal: false } });

  if (stylesheet) await check("display switch and popup sync reuse the translation and preserve a pending draft", async (page) => {
    const single = page.doc.querySelector(".wst-mode-single");
    const dual = page.doc.querySelector(".wst-mode-dual");
    const message = page.addMessage("mode");
    const original = message.querySelector("span");
    const visible = (node) => node.getClientRects().length > 0;
    await wait();
    page.replies.shift()();
    await wait(0);
    const scans = page.metrics.documentScans;
    const draft = page.doc.querySelector("[contenteditable]");
    draft.textContent = "先别发货";
    page.doc.querySelector(".wst-compose-action").click();
    single.click();
    await wait(0);
    assert(page.stored.openchatShowOriginal === false && single.getAttribute("aria-pressed") === "true", "Single mode was not saved or selected");
    assert(!visible(original) && !visible(message.querySelector(".wst-translation-label")) && visible(message.querySelector(".wst-translation-text")), "Single mode has extra text");
    assert(!visible(message.querySelector(".wst-message-action")), "Floating control overlaps the translated bubble");
    page.changeSettings({ fontSize: 15, showOriginal: true });
    assert(!visible(original), "An unrelated settings save undid the display choice");
    page.replies.shift()();
    await wait();
    assert(draft.textContent === "测试译文", "Switch lost the pending draft");
    dual.click();
    await wait(0);
    assert(visible(original) && visible(message.querySelector(".wst-translation-label")) && page.stored.openchatShowOriginal === true, "Bilingual mode did not restore both versions");
    page.chrome.storage.local.set({ openchatShowOriginal: false }, () => {});
    assert(!visible(original) && dual.getAttribute("aria-pressed") === "false", "Popup and toolbar are out of sync");
    page.doc.querySelector(".wst-compose-action").click();
    await wait();
    assert(draft.textContent === "先别发货" && page.requests.length === 2 && page.metrics.documentScans === scans, "Switch retriggered work or lost draft restoration");
  }, { delayed: true });

  await check("rapid toolbar changes keep the last choice across a delayed storage write", async (page) => {
    const local = page.chrome.storage.local;
    const write = local.set;
    const pending = [];
    local.set = (value, done) => pending.push(() => write(value, done));
    const dual = page.doc.querySelector(".wst-mode-dual");
    const single = page.doc.querySelector(".wst-mode-single");
    for (let i = 0; i < 20; i++) {
      single.click();
      dual.click();
    }
    while (pending.length) {
      pending.shift()();
      await wait(0);
      assert(dual.getAttribute("aria-pressed") === "true", "An older write overrode the latest click");
    }
    assert(page.stored.openchatShowOriginal === true && !page.requests.length, "Last click was dropped or triggered translation");
  });

  if (stylesheet) await check("single mode rechecks links on reused nodes even when text is unchanged", async (page) => {
    const message = page.addMessage("reuse");
    const source = message.querySelector("span");
    await wait();
    assert(!source.getClientRects().length, "Fixture needs a translated plain message");
    source.innerHTML = 'Hello <a href="https://example.com">reuse</a>';
    await wait();
    assert(source.querySelector("a").getClientRects().length && page.requests.length === 1, "Linkification hid a link or retranslated it");
    source.textContent = "Hello reuse";
    await wait();
    assert(!source.getClientRects().length, "Plain text did not return to translation-only mode");
    message.dataset.id = "false_testchat_new";
    source.innerHTML = 'Check <a href="https://example.com">details</a>';
    await wait();
    assert(source.querySelector("a").getClientRects().length && message.querySelector(".wst-translation-text")?.textContent.includes("Check details"),
      "A recycled bubble hid the new link or retained a stale translation");
  }, { echo: true, settings: { showOriginal: false } });

  if (stylesheet) await check("replacing bubble children restores controls without undoing manual dismissal", async (page) => {
    const message = page.addMessage("rebuild");
    await wait();
    message.innerHTML = '<span class="selectable-text">Hello rebuild</span>';
    await wait();
    assert(message.querySelectorAll(".wst-message-action").length === 1 && message.querySelectorAll(".wst-translation-text").length === 1,
      "Replacement removed translation or control");
    message.querySelector(".wst-translation-action").click();
    await wait();
    message.dispatchEvent(new page.win.Event("pointerover", { bubbles: true }));
    await wait();
    assert(!message.querySelector(".wst-translation-row") && message.querySelector(".selectable-text").getClientRects().length,
      "Hover undid manual dismissal");
  }, { settings: { showOriginal: false } });

  if (stylesheet) await check("single mode preserves interactive text and fallback attribution", async (page) => {
    const message = page.addMessage("linked");
    message.querySelector("span").insertAdjacentHTML("beforeend", ' <a href="https://example.com">Details</a>');
    await wait();
    assert(message.querySelector("a").getClientRects().length, "Link was hidden");
    const label = message.querySelector(".wst-translation-label");
    assert(label.getClientRects().length && label.textContent.includes("备用"), "Fallback was not disclosed");
    assert(page.doc.querySelector(".wst-mode-single").getAttribute("aria-pressed") === "true", "Saved preference not restored");
  }, { provider: "google", settings: { engine: "relay", showOriginal: true }, stored: { openchatShowOriginal: false } });

  if (stylesheet) await check("single mode leaves failed messages readable and reports a denied mode save", async (page) => {
    const message = page.addMessage("failed");
    await wait();
    page.chrome.storage.local.set = () => Promise.reject(new Error("Unavailable"));
    page.doc.querySelector(".wst-mode-dual").click();
    await wait(0);
    assert(page.doc.querySelector(".wst-compose-status")?.dataset.error === "true", "No notice when saving failed");
    assert(page.doc.querySelector(".wst-mode-single").getAttribute("aria-pressed") === "true", "Failed write changed active mode");
    assert(message.querySelector(".selectable-text").getClientRects().length && !message.querySelector(".wst-translation-row"), "Failed translation hid the original");
  }, { failure: true, settings: { showOriginal: false } });

  await check("videos, voice notes, files and QR bubbles have no translation controls", async (page) => {
    const examples = [
      '<video></video><div data-pre-plain-text="clip"><span dir="auto">00:25</span><span dir="auto">140 KB</span></div>',
      '<audio></audio><span dir="auto">00:10</span>',
      '<div data-testid="document-title"><span class="selectable-text">Invoice.pdf</span></div><span data-testid="media-info">140 KB</span>',
      '<canvas></canvas><span class="selectable-text">20:58</span>',
      '<img alt="QR code"><span class="selectable-text">140 KB</span>',
    ];
    for (let i = 0; i < examples.length; i++) {
      const message = page.addMessage(`media${i}`);
      message.innerHTML = examples[i];
    }
    await wait();
    assert(page.requests.length === 0, "Media metadata was submitted to a provider");
    assert(!page.doc.querySelector(".wst-message-action"), "Media has a translation button");
  });

  await check("pure links, wallet addresses and transaction hashes are skipped", async (page) => {
    const examples = [
      "https://example.com/product/long-russian-name?ref=123",
      "https://example.com/a https://example.com/b",
      "www.example.com/hello", "example.com/product",
      "0x" + "a".repeat(40), "a".repeat(64), "T" + "A".repeat(33),
    ];
    for (let i = 0; i < examples.length; i++) page.addMessage(`link${i}`).querySelector(".selectable-text").textContent = examples[i];
    await wait();
    assert(page.requests.length === 0, "A link or address was translated");
    assert(!page.doc.querySelector(".wst-message-action"), "A link or address has a translation button");
  });

  await check("link previews and quoted text never replace the actual message", async (page) => {
    const message = page.addMessage("preview");
    message.querySelector(".selectable-text").textContent = "Please see https://example.com/model-123";
    message.insertAdjacentHTML("afterbegin", '<div data-testid="link-preview"><span class="selectable-text">Long preview description that must never be translated as the original message body</span></div><div data-testid="quoted-message"><span class="selectable-text">Quoted text is not the new message either</span></div>');
    await wait();
    assert(page.requests.length === 1, "Ordinary text containing a URL was skipped");
    assert(page.requests[0].items[0].text === "Please see https://example.com/model-123", "Translated preview or quoted text");
  });

  await check("each incoming Russian, Spanish and English message uses automatic detection", async (page) => {
    for (const [i, text] of ["Сколько стоит доставка?", "¿Está disponible este modelo?", "Can you send more photos?"].entries()) {
      page.addMessage(`language${i}`).querySelector(".selectable-text").textContent = text;
    }
    await wait();
    assert(page.requests.length === 3, "A language was not translated");
    assert(page.requests.every((request) => request.items[0].source === "auto" && request.items[0].target === "zh-CN"), "Contact's fixed English setting leaked into incoming translation");
  });

  await check("fixed incoming language remains available when detection is disabled", async (page) => {
    page.addMessage("fixed");
    await wait();
    assert(page.requests[0].items[0].source === "es", "Fixed incoming source was ignored");
  }, { settings: { autoDetectIncoming: false, targetLang: "es" } });

  await check("sent messages are translated only after an explicit click", async (page) => {
    const message = page.addMessage("outgoing");
    message.className = "message-out";
    message.dataset.id = "true_testchat_outgoing";
    message.querySelector(".selectable-text").textContent = "这款目前有货";
    await wait();
    assert(page.requests.length === 0, "Sent message triggered an automatic translation");
    message.querySelector(".wst-message-action").click();
    await wait();
    assert(page.requests.length === 1 && message.querySelector(".wst-translation-row"), "Sent message cannot be translated on request");
  });

  await check("draft reply language stays explicit while incoming language is automatic", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    composer.textContent = "您好，这款有货";
    page.doc.querySelector(".wst-compose-action").click();
    await wait(350);
    assert(page.requests.length === 1, "Draft request missing");
    assert(page.requests[0].items[0].source === "zh-CN" && page.requests[0].items[0].target === "es", "Incoming detection changed the reply target");
  }, { settings: { targetLang: "es" } });

  await check("AI uses only preceding nearby text in the same chat without rescanning history", async (page) => {
    const older = page.addMessage("older");
    const question = page.addMessage("question");
    const answer = page.addMessage("answer");
    answer.dataset.id = "true_testchat@c.us_answer";
    page.addMessage("foreign").dataset.id = "false_other@c.us_1";
    page.addMessage("photo").innerHTML = '<img alt="Photo">';
    page.addMessage("link").querySelector("span").textContent = "https://example.com/private";
    page.addMessage("offscreen");
    const current = page.addMessage("current");
    const later = page.addMessage("later");
    await wait();
    for (const msg of [older, answer, question, current, later]) page.showMessage(msg, true);
    const scans = page.metrics.subtreeScans;
    current.querySelector(".wst-message-action").click();
    await wait();
    const request = page.requests[0].items[0];
    assert(request.role === "customer" && request.source === "auto", "Wrong incoming role or source");
    assert(JSON.stringify(request.context) === JSON.stringify([
      { role: "customer", text: "Hello question" }, { role: "me", text: "Hello answer" },
    ]), "Incorrect incoming context: " + JSON.stringify(request.context));
    assert(current.querySelector(".wst-translation-label").textContent.includes("中转站"), "Provider not shown");
    page.selectReplyLanguage("es-MX");
    await wait(0);
    const composer = page.doc.querySelector("[contenteditable]");
    composer.textContent = "再确认一下";
    page.doc.querySelector(".wst-compose-action").click();
    await wait();
    const draft = page.requests[1].items[0];
    assert(draft.role === "me" && draft.target === "es-MX", "Draft lost locale or role");
    assert(draft.context.map((row) => row.text).join("|") === "Hello current|Hello later", "Draft context included a translation or skipped the newest messages");
    assert(page.metrics.subtreeScans === scans, "Context collection rescanned the chat");
  }, { pane: true, offscreen: true, settings: { engine: "relay", useChatContext: true, autoTranslate: false } });

  await check("context skips other contacts, media and pure links and stops on uncertain identity", async (page) => {
    page.addMessage("useful");
    page.addMessage("foreign").dataset.id = "false_other@c.us_1";
    page.addMessage("photo").innerHTML = '<img alt="Photo">';
    page.addMessage("link").querySelector("span").textContent = "https://example.com/private";
    const current = page.addMessage("current");
    await wait();
    current.querySelector(".wst-message-action").click();
    await wait();
    const context = page.requests[0].items[0].context;
    assert(context.length === 1 && context[0].text === "Hello useful", "Unrelated message in context");
    page.doc.querySelector("header span").textContent = "Next contact";
    await wait();
    current.querySelector(".wst-message-action").click();
    await wait();
    assert(page.requests[1].items[0].context.length === 0, "Context leaked while switching contacts");
  }, { pane: true, settings: { engine: "gemini", useChatContext: true, autoTranslate: false } });

  await check("same-name drafts never use old bubbles as proof of the contact", async (page) => {
    const header = page.doc.querySelector("header");
    delete header.dataset.id;
    page.addMessage("previous");
    const current = page.addMessage("current");
    await wait();
    current.querySelector(".wst-message-action").click();
    await wait(0);
    assert(page.requests[0].items[0].context[0]?.text === "Hello previous", "Matched message IDs should suffice for a bubble");
    header.replaceWith(header.cloneNode(true));
    const editor = page.doc.querySelector("[contenteditable]");
    const next = editor.cloneNode(false);
    next.textContent = "请确认";
    editor.replaceWith(next);
    next.parentElement.insertAdjacentHTML("beforeend", '<button data-testid="send">Send</button>');
    let sends = 0;
    next.parentElement.querySelector("button").addEventListener("click", () => sends++);
    await wait();
    next.dispatchEvent(new page.win.KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true }));
    await wait(200);
    assert(page.requests[1].items[0].context.length === 0, "Old contact's context leaked into the new draft");
    assert(next.textContent === "测试译文", "A missing header ID should not block draft translation");
    assert(!sends && page.doc.querySelector(".wst-compose-status")?.textContent.includes("手动发送"), "An old bubble authorized sending to a same-name contact");
    assert(page.requests[1].items[0].target === "en", "New composer inherited previous contact's language");
  }, {
    pane: true, settings: { engine: "relay", useChatContext: true, autoTranslate: false, sendAfterTranslate: true },
    stored: { openchatReplyLanguages: { "chat:testchat@c.us": "ru" } },
  });

  await check("shortcut requires a matching header ID both before and after translation", async (page) => {
    const header = page.doc.querySelector("header");
    const composer = page.doc.querySelector("[contenteditable]");
    composer.parentElement.insertAdjacentHTML("beforeend", '<button data-testid="send">Send</button>');
    let sends = 0;
    composer.parentElement.querySelector("button").addEventListener("click", () => sends++);
    page.addMessage("matching");
    await wait();
    for (const startWithId of [true, false]) {
      composer.textContent = "请确认";
      composer.dispatchEvent(new page.win.Event("input", { bubbles: true }));
      composer.dispatchEvent(new page.win.KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true }));
      if (startWithId) delete header.dataset.id;
      else header.dataset.id = "testchat@c.us";
      page.replies.shift()();
      await wait(200);
      assert(composer.textContent === "测试译文" && !sends, "Missing header ID should keep the result as a draft");
    }
  }, { pane: true, delayed: true, settings: { autoTranslate: false, sendAfterTranslate: true } });

  await check("a fallback is labeled on messages and cannot trigger shortcut auto-send", async (page) => {
    const message = page.addMessage("fallback");
    await wait();
    assert(message.querySelector(".wst-translation-label").textContent.includes("备用 Google"), "Silent fallback in chat");
    const composer = page.doc.querySelector("[contenteditable]");
    composer.parentElement.insertAdjacentHTML("beforeend", '<button data-testid="send">Send</button>');
    let sends = 0;
    composer.parentElement.querySelector("button").addEventListener("click", () => sends++);
    composer.textContent = "暂时不要发货";
    composer.dispatchEvent(new page.win.KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true }));
    await wait(250);
    const status = page.doc.querySelector(".wst-compose-status").textContent;
    assert(status.includes("备用 Google") && status.includes("请检查"), "Fallback status missing");
    assert(composer.textContent === "测试译文" && !sends, "Fallback should remain a draft");
  }, { provider: "google", settings: { engine: "relay", sendAfterTranslate: true } });

  await check("offscreen history is deferred and entering view starts translation", async (page) => {
    const message = page.addMessage("outside");
    await wait();
    assert(page.requests.length === 0, "Offscreen history translated automatically");
    page.showMessage(message, true);
    await wait();
    assert(page.requests.length === 1, "Message entering view was not translated");
  }, { offscreen: true });

  await check("removed message nodes release visibility observers and queued work", async (page) => {
    const group = page.doc.createElement("section");
    page.doc.querySelector("main").appendChild(group);
    for (let i = 0; i < 30; i++) page.addMessage(`removed${i}`, group);
    await wait();
    const started = page.requests.length;
    group.remove();
    await wait(0);
    page.replies.splice(0).forEach((reply) => reply());
    await wait();
    assert(page.metrics.unobserved === 30, `Visibility targets retained: ${30 - page.metrics.unobserved}`);
    assert(page.requests.length === started, "Removed messages started new requests");
  }, { delayed: true });

  await check("reused data-id nodes stop being observed and leave the queue", async (page) => {
    page.addMessage("in-flight1");
    page.addMessage("in-flight2");
    await wait();
    assert(page.replies.length === 2, "Both slots must be busy before queuing reusable nodes");
    const attached = page.addMessage("reused-attached");
    const group = page.doc.createElement("section");
    page.doc.querySelector("main").appendChild(group);
    const detached = page.addMessage("reused-detached", group);
    for (const message of [attached, detached]) message.className = "";
    await wait();
    assert(page.requests.length === 2 && page.metrics.observed === 4, "Fixture did not fill both request slots");
    attached.removeAttribute("data-id");
    detached.dataset.id = "not-a-message";
    group.remove();
    await wait(0);
    assert(page.metrics.unobserved === 2, "A mutated data-id target stayed observed");
    assert(!attached.querySelector(".wst-message-action"), "Reused node kept its old translation control");
    page.replies.splice(0).forEach((reply) => reply());
    await wait();
    assert(page.requests.length === 2, "Reused node still started a queued request");
  }, { delayed: true });

  await check("a large history uses native visibility and only translates nearby messages", async (page) => {
    page.doc.head.insertAdjacentHTML("beforeend", '<style>body { margin:0 } main { height:120px; overflow:auto } .message-in { min-height:36px } footer { height:40px }</style>');
    const group = page.doc.createElement("section");
    for (let i = 0; i < 1000; i++) page.addMessage(`history${i}`, group);
    page.doc.querySelector("main").appendChild(group);
    await wait(400);
    assert(page.requests.length > 0 && page.requests.length < 20, `Initial 1000-message history requests: ${page.requests.length}`);
    const initial = page.requests.length;
    page.doc.querySelector("main").scrollTop = 36000;
    await wait(400);
    assert(page.requests.length > initial && page.requests.length < 40, "Scrolling flooded the provider or did not translate the visible history");
    group.remove();
    await wait();
    assert(page.metrics.unobserved === 1000, "Removed history still observed");
  }, { realVisibility: true, pane: true, settings: { engine: "relay", useChatContext: true } });

  await check("new quality settings replace old results while style edits stay local", async (page) => {
    const message = page.addMessage("model");
    await wait();
    page.changeSettings({ translationGuidance: "crown = 表冠" });
    await wait();
    page.changeSettings({ apiSettings: { relay: { model: "other" } } });
    await wait();
    assert(page.requests.length === 3, "A change to glossary or model reused an outdated translation");
    page.changeSettings({ fontSize: 16, translationColor: "#b63548" });
    await wait();
    assert(page.requests.length === 3, "Style edits retransmitted the chat");
    assert(message.querySelector(".wst-translation-row").style.getPropertyValue("--wst-size") === "16px", "Font size did not update");
    if (stylesheet) assert(page.win.getComputedStyle(message.querySelector(".wst-translation-row")).borderInlineStartColor === "rgb(182, 53, 72)", "Custom accent was discarded");
  }, { settings: { engine: "relay" } });

  await check("failed automatic translations do not retry on every hover", async (page) => {
    const message = page.addMessage("failed");
    await wait();
    for (let i = 0; i < 10; i++) message.dispatchEvent(new page.win.Event("pointerover", { bubbles: true }));
    await wait();
    assert(page.requests.length === 1, "A failed provider was flooded with retries");
    assert(!message.querySelector(".wst-translation-row"), "Automatic failure left noise in the chat");
    message.querySelector(".wst-message-action").click();
    await wait();
    assert(page.requests.length === 2, "Explicit retry was blocked");
    const feedback = message.querySelector(".wst-translation-row[role='status']");
    assert(feedback?.textContent.includes("翻译失败") && !feedback.textContent.includes("Test provider"), "Manual error missing or leaked provider output");
  }, { failure: true });

  await check("translation controls reserve their own row outside the native composer", async (page) => {
    page.doc.head.insertAdjacentHTML("beforeend", '<style>body { display:flex; flex-direction:column; margin:0 } main { height:40px } footer { display:flex; align-items:center; min-height:50px } [contenteditable] { min-height:24px; flex:1 }</style>');
    const toolbar = page.doc.querySelector(".wst-compose-tools");
    const footer = page.doc.querySelector("footer");
    assert(toolbar.nextElementSibling === footer, "Toolbar is not immediately above the input area");
    assert(!footer.querySelector(".wst-compose-action"), "Button still overlays the input area");
    assert(toolbar.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top, "Toolbar overlaps the native composer");
  });

  if (stylesheet) await check("ordered chat keeps all controls clickable above the wallpaper and below dialogs", async ({ doc, win }) => {
    doc.body.insertAdjacentHTML("afterbegin", '<div style="position:absolute;inset:0"></div>');
    const toolbar = doc.querySelector(".wst-compose-tools");
    const controls = [...toolbar.querySelectorAll("select, button")];
    const hit = (control) => {
      const { x, y, width, height } = control.getBoundingClientRect();
      return doc.elementFromPoint(x + width / 2, y + height / 2);
    };
    const blocked = controls.filter((control) => hit(control) !== control);
    assert(controls.length === 5 && !blocked.length, "Blocked controls: " + blocked.map((control) => control.className).join(", "));
    const row = toolbar.getBoundingClientRect();
    assert(row.top >= doc.querySelector("main").getBoundingClientRect().bottom &&
      row.bottom === doc.querySelector("footer").getBoundingClientRect().top, "Toolbar is not between the messages and composer");
    assert(win.getComputedStyle(toolbar.querySelector("select")).appearance !== "none", "Missing native language arrow");
    const overlay = doc.createElement("div");
    overlay.style.cssText = "position:absolute;inset:0;z-index:3";
    doc.body.appendChild(overlay);
    assert(controls.every((control) => hit(control) === overlay), "Toolbar intercepts clicks on a native overlay");
  }, { layoutCSS: `
    body { position:relative; display:flex; flex-direction:column; height:100vh; margin:0 }
    header { z-index:1000 }
    main { position:relative; order:2; z-index:1; flex:1 }
    footer { position:relative; order:3; z-index:2; height:50px }
    select { appearance:none; width:100% }
  ` });

  await check("controls fit a narrow dark window and disappear when disabled", async (page) => {
    page.win.frameElement.style.width = "320px";
    page.doc.head.insertAdjacentHTML("beforeend", '<style>body { --panel-background:#202c33; --primary:#fff; display:flex; flex-direction:column; margin:0; background:#111b21 } footer { display:flex; min-height:50px } [contenteditable] { flex:1; min-height:24px }</style>');
    const toolbar = page.doc.querySelector(".wst-compose-tools");
    assert(page.doc.documentElement.scrollWidth <= 320, "Toolbar causes horizontal overflow");
    if (stylesheet) {
      assert(page.win.getComputedStyle(toolbar).backgroundColor === "rgb(32, 44, 51)", "Toolbar ignores WhatsApp's dark panel color");
      const label = toolbar.querySelector(".wst-reply-language span");
      assert(label.getBoundingClientRect().height <= parseFloat(page.win.getComputedStyle(label).lineHeight) + 1, "Reply label wrapped");
      page.setEnabled(false);
      await wait();
      assert(page.win.getComputedStyle(toolbar).display === "none", "Disabled extension leaves controls in the layout");
    }
  });

  if (stylesheet) await check("draft feedback keeps the action button in place at different chat widths", async ({ doc, win, requests }) => {
    const action = doc.querySelector(".wst-compose-action");
    const composer = doc.querySelector("[contenteditable]");
    win.frameElement.style.height = "400px";
    for (const width of [900, 560, 320]) {
      win.frameElement.style.width = width + "px";
      composer.textContent = "先别发货";
      composer.dispatchEvent(new win.Event("input", { bubbles: true }));
      const before = action.getBoundingClientRect();
      action.click();
      await wait(0);
      const after = action.getBoundingClientRect();
      assert(doc.querySelector(".wst-compose-status")?.getClientRects().length, "No draft feedback");
      assert(before.top === after.top && before.left === after.left, "Draft controls moved at " + width);
      assert(doc.documentElement.scrollWidth <= width, "Draft feedback overflow at " + width);
    }
    assert(requests.length === 3, "Each new draft should have been translated once");
  }, { layoutCSS: `
    body { display:flex; flex-direction:column; height:100vh; margin:0 }
    main { flex:1 }
    footer { height:26px }
  ` });

  await check("a pending draft cannot overwrite text edited by the user", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    composer.textContent = "Original draft";
    page.doc.querySelector(".wst-compose-action").click();
    await wait(0);
    composer.textContent = "Edited while waiting";
    composer.dispatchEvent(new page.win.Event("input", { bubbles: true }));
    page.replies.shift()();
    await wait(350);
    assert(composer.textContent === "Edited while waiting", "Late API response overwrote the user's edits");
  }, { delayed: true });

  await check("a pending draft cannot write into a different chat", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    composer.textContent = "Original draft";
    page.doc.querySelector(".wst-compose-action").click();
    await wait(0);
    page.doc.querySelector("header span").textContent = "Other contact";
    page.replies.shift()();
    await wait(350);
    assert(composer.textContent === "Original draft", "Old chat's translation was written after switching contact");
  }, { delayed: true });

  await check("switching contacts during beforeinput stops native replacement and sending", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    composer.parentElement.insertAdjacentHTML("beforeend", '<button data-testid="send">Send</button>');
    let sends = 0;
    composer.parentElement.querySelector("button").addEventListener("click", () => sends++);
    composer.textContent = "First draft";
    composer.addEventListener("beforeinput", () => {
      page.doc.querySelector("header").dataset.id = "another@c.us";
      composer.textContent = "Other draft";
    }, { once: true });
    composer.dispatchEvent(new page.win.KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true }));
    await wait();
    assert(composer.textContent === "Other draft" && !sends && page.requests.length === 1, "Old draft crossed contacts");
  }, { settings: { sendAfterTranslate: true } });

  await check("a pending draft cannot write after disabling translation", async (page) => {
    const composer = page.doc.querySelector("[contenteditable]");
    composer.textContent = "Original draft";
    page.doc.querySelector(".wst-compose-action").click();
    await wait(0);
    page.setEnabled(false);
    page.replies.shift()();
    await wait(350);
    assert(composer.textContent === "Original draft", "Disabled extension wrote a late draft");
  }, { delayed: true });

  await check("a late response cannot translate recycled message text", async (page) => {
    const message = page.addMessage("recycled");
    await wait();
    message.dataset.id = "false_testchat_replacement";
    message.querySelector(".selectable-text").textContent = "Replacement text";
    page.replies.shift()();
    await wait(0);
    assert(!message.querySelector(".wst-translation-row"), "Recycled node displayed stale translation");
  }, { delayed: true });

  await check("automatic translation caps concurrent work and disable drops its backlog", async (page) => {
    for (let i = 0; i < 80; i++) page.addMessage(`slow${i}`);
    await wait();
    assert(page.requests.length > 0 && page.requests.length <= 2, `Automatic requests in flight: ${page.requests.length}`);
    const started = page.requests.length;
    page.setEnabled(false);
    page.replies.splice(0).forEach((reply) => reply());
    await wait();
    assert(page.requests.length === started, "Disabled extension started its queued API requests");
    assert(!page.doc.querySelector(".wst-translation-row"), "Disabled extension rendered a late automatic translation");
  }, { delayed: true });

  await check("drafts bypass both occupied automatic slots and remain unsent", async (page) => {
    page.addMessage("slow-first");
    page.addMessage("slow-second");
    await wait();
    assert(page.replies.length === 2, "Fixture did not fill both automatic slots");
    const composer = page.doc.querySelector("[contenteditable]");
    composer.parentElement.insertAdjacentHTML("beforeend", '<button data-testid="send">Send</button>');
    let sends = 0;
    page.doc.querySelector("[data-testid=send]").addEventListener("click", () => sends++);
    composer.textContent = "先别发货";
    page.doc.querySelector(".wst-compose-action").click();
    await wait(0);
    assert(page.requests[2]?.items[0].text === "先别发货", "Draft waited for the automatic queue");
    page.replies.pop()();
    await wait();
    assert(page.replies.length === 2 && composer.textContent === "测试译文" && !sends, "Draft did not complete independently");
  }, { delayed: true, settings: { sendAfterTranslate: true } });

  await check("an already visible message starts when its header catches up", async (page) => {
    const next = page.addMessage("next-chat");
    next.dataset.id = "false_nextchat@c.us_next-chat";
    await wait();
    assert(!page.requests.length, "Another chat's message started under the previous header");
    const header = page.doc.querySelector("header");
    header.dataset.id = "nextchat@c.us";
    header.querySelector("span").textContent = "Next contact";
    await wait();
    assert(page.requests.length === 1 && next.querySelector(".wst-translation-row"), "Missed a message when only the header changed");
  }, { pane: true });

  await check("a title change cannot unmute old bubbles while waiting for a new chat ID", async (page) => {
    const header = page.doc.querySelector("header");
    delete header.dataset.id;
    const old = page.addMessage("paused");
    await wait();
    header.querySelector("span").textContent = "Next contact";
    const stale = page.addMessage("stale");
    const next = page.addMessage("next-chat");
    next.dataset.id = "false_nextchat@c.us_next-chat";
    await wait();
    assert(!page.requests.length, "Sent text during the title/ID handoff");
    old.remove();
    stale.remove();
    await wait();
    assert(page.requests.length === 1 && next.querySelector(".wst-translation-row"), "New chat did not resume");
  }, { pane: true, stored: { openchatMutedChats: ["chat:testchat@c.us"] } });

  await check("remounting the same pending bubble keeps its in-flight translation", async (page) => {
    const first = page.addMessage("remount");
    page.addMessage("busy");
    await wait();
    first.remove();
    const replacement = page.addMessage("remount");
    await wait();
    assert(page.replies.length === 2, "Remount started a duplicate translation");
    page.replies.splice(0).forEach((reply) => reply());
    await wait();
    assert(replacement.querySelector(".wst-translation-row") && page.requests.length === 2,
      "Replacement bubble lost the response or triggered another request");
  }, { pane: true, delayed: true });

  await check("a fresh arrival takes the first free slot even with just one older message waiting", async (page) => {
    const history = ["first", "second", "third"].map((id) => page.addMessage(id));
    await wait();
    const latest = page.addMessage("latest");
    await wait();
    assert(page.replies.length === 2, "A fresh arrival exceeded the two-request cap");

    page.replies.shift()();
    await wait(30);
    assert(page.requests[2]?.items[0].text === "Hello latest", "New arrival waited for both earlier requests");
    page.replies.shift()();
    await wait(30);
    page.replies.splice(0).forEach((reply) => reply());
    await wait(0);
    assert(page.requests.length === 4 && [...history, latest].every((row) => row.querySelector(".wst-translation-row")),
      "An older message was lost or translated twice");
  }, { delayed: true });

  await check("new visible messages pass a full history queue and older visible work still completes", async (page) => {
    page.addMessage("slow-first");
    page.addMessage("slow-second");
    await wait();
    assert(page.replies.length === 2, "Fixture did not fill both automatic slots");

    const history = Array.from({ length: 40 }, (_, i) => page.addMessage(`waiting${i}`));
    const scrolledAway = page.addMessage("scrolled-away");
    await wait();
    const latest = page.addMessage("latest");
    await wait();
    page.showMessage(scrolledAway, false);
    assert(page.requests.length === 2, "Backlog or new arrivals exceeded the automatic request limit");

    page.replies.shift()();
    await wait(30);
    assert(page.requests[2]?.items[0].text === "Hello latest", "The newest visible message waited behind the full history queue");
    page.replies.shift()();
    await wait(30);
    assert(page.requests[3]?.items[0].text === "Hello waiting0", "Latest arrivals displaced all of the earlier visible work");

    for (let turn = 0; turn < 80 && page.requests.length < 43; turn++) {
      assert(page.replies.length <= 2, "More than two automatic requests in flight");
      page.replies.splice(0).forEach((reply) => reply());
      await wait(10);
    }
    page.replies.splice(0).forEach((reply) => reply());
    await wait();
    const sent = page.requests.map((request) => request.items[0].text);
    assert(sent.length === 43 && new Set(sent).size === 43, "Visible work was skipped or requested multiple times");
    assert(latest.querySelector(".wst-translation-row") && history.every((message) => message.querySelector(".wst-translation-row")),
      "Refill did not render every visible translation");
    assert(!sent.includes("Hello scrolled-away"), "An offscreen queued message was still requested");
  }, { delayed: true });

  await check("the next free automatic slot serves the new chat and rejects stale bubbles", async (page) => {
    const first = page.addMessage("old-first");
    const second = page.addMessage("old-second");
    const queued = page.addMessage("old-queued");
    await wait();
    assert(page.replies.length === 2, "Fixture did not fill both automatic slots");

    const header = page.doc.querySelector("header");
    header.dataset.id = "nextchat@c.us";
    header.querySelector("span").textContent = "Next contact";
    const stale = page.addMessage("stale-bubble");
    const latest = page.addMessage("new-chat");
    latest.dataset.id = "false_nextchat@c.us_new-chat";
    await wait();
    assert(page.requests.length === 2, "Changing chat exceeded the two in-flight requests");

    page.replies.shift()();
    await wait(30);
    assert(page.requests[2]?.items[0].text === "Hello new-chat", "First free slot still served the previous chat");
    page.replies.splice(0).forEach((reply) => reply());
    await wait();
    assert(page.requests.length === 3 && latest.querySelector(".wst-translation-row"), "Old-chat work blocked the new translation");
    assert([first, second, queued, stale].every((message) => !message.querySelector(".wst-translation-row")),
      "A stale response rendered after changing chat");
  }, { delayed: true, pane: true });

  await check("queue overflow is deferred and eventually translates every visible message", async (page) => {
    for (let i = 0; i < 80; i++) page.addMessage(`overflow${i}`);
    await wait();
    const releaseRefill = page.holdDomPasses();
    for (let turn = 0; turn < 80 && page.replies.length; turn++) {
      assert(page.replies.length <= 2, "More than two automatic requests in flight");
      page.replies.splice(0).forEach((reply) => reply());
      await wait(10);
    }
    await wait(100);
    assert(page.requests.length === 32 && !page.replies.length, "Initial queue must hold exactly 32 messages before refill");
    releaseRefill();
    for (let turn = 0; turn < 120 && page.requests.length < 80; turn++) {
      assert(page.replies.length <= 2, `Too many concurrent requests: ${page.replies.length}`);
      page.replies.splice(0).forEach((reply) => reply());
      await wait(10);
    }
    page.replies.splice(0).forEach((reply) => reply());
    await wait();
    assert(page.requests.length === 80, `Visible messages lost at the queue limit: ${80 - page.requests.length}`);
    assert(page.doc.querySelectorAll(".wst-translation-row").length === 80, "Deferred translations did not finish");
  }, { delayed: true });

  return { passed: results.filter((result) => result.pass).length, total: results.length, results };
};
