/**
 * Translator service worker (MV3 background).
 *
 * Owns the streaming model call so the API key never rides through the
 * page, and so the long-running fetch survives even if the originating
 * tab closes. Two entry points:
 *
 *   1. chrome.runtime.sendMessage({ type:"registerAndOpen", sessionId,
 *      markdown, settings }) — originating tab stages a session and asks
 *      the worker to open a viewer tab. Worker stores the session keyed
 *      by id and calls chrome.tabs.create(viewer.html?session=id).
 *
 *   2. chrome.runtime.connect({ name:"translator-session" }) → postMessage
 *      { type:"subscribe", sessionId } — viewer tab subscribes. Worker
 *      pops the session (one-shot), starts the translation, and pushes
 *        { type:"chunk", text }   — partial translated markdown (cumulative)
 *        { type:"done",  text }   — final translated markdown (tokens restored)
 *        { type:"error", message } — fatal; port disconnects.
 *
 * Why a service worker (vs. fetching from the page):
 *   - In MV3, page-context fetches hit CORS preflight on
 *     generativelanguage.googleapis.com / api.openai.com, which the
 *     streaming SSE endpoints reject.
 *   - Service worker fetches use the extension origin + declared
 *     host_permissions, so no preflight, and the response body is a real
 *     ReadableStream we can chunk-decode.
 *
 * Port lifecycle: closing the port (viewer side) signals cancellation —
 * we set a flag and abort the in-flight fetch so the user isn't billed
 * for tokens they no longer want.
 */

importScripts("/src/translator-core.js");
importScripts("/src/viewer-launch.js");
importScripts("/src/design-primitives.js");
importScripts("/src/slides-runtime.js");
importScripts("/src/editorial-runtime.js");

const Core = self.BaselineTranslatorCore;
const DesignPrimitives = self.BaselineDesignPrimitives || null;
const SlidesRuntime = self.BaselineSlidesRuntime;
const EditorialRuntime = self.BaselineEditorialRuntime;

// ── Session map: bridges the originating tab and the viewer tab ────
//
// Translation now lives in a separate viewer tab. The originating tab
// can't postMessage long-running streams to a tab that doesn't exist yet,
// so we stage {markdown, settings} here keyed by a session id. The viewer
// tab subscribes by id once it loads; we delete the entry on subscribe
// (one-shot) so a reload of the viewer URL is a no-op rather than an
// accidental re-translation.
const sessions = new Map();
const editSessions = new Map();
// Keyed by `${sourceTabId}:${column}` so each (source page, column) pair owns
// at most one editor window. Repeated edit triggers refocus + reposition the
// caret in the existing window instead of spawning duplicates.
const openEditWindows = new Map();
const SESSION_TTL_MS = 5 * 60 * 1000;
const EDIT_SESSIONS_STORAGE_KEY = "bswEditSessions";
const EDIT_WINDOWS_STORAGE_KEY = "bswOpenEditWindows";
let editStateHydrated = false;
let editStateHydratePromise = null;

function persistEditState() {
  try {
    chrome.storage.session.set({
      [EDIT_SESSIONS_STORAGE_KEY]: Array.from(editSessions.entries()),
      [EDIT_WINDOWS_STORAGE_KEY]: Array.from(openEditWindows.entries())
    }).catch(() => {});
  } catch (_) {}
}

async function ensureEditStateHydrated() {
  if (editStateHydrated) return;
  if (!editStateHydratePromise) {
    editStateHydratePromise = (async () => {
      try {
        const stored = await chrome.storage.session.get([
          EDIT_SESSIONS_STORAGE_KEY,
          EDIT_WINDOWS_STORAGE_KEY
        ]);
        if (Array.isArray(stored[EDIT_SESSIONS_STORAGE_KEY])) {
          for (const [k, v] of stored[EDIT_SESSIONS_STORAGE_KEY]) {
            if (!editSessions.has(k)) editSessions.set(k, v);
          }
        }
        if (Array.isArray(stored[EDIT_WINDOWS_STORAGE_KEY])) {
          for (const [k, v] of stored[EDIT_WINDOWS_STORAGE_KEY]) {
            if (!openEditWindows.has(k)) openEditWindows.set(k, v);
          }
        }
      } catch (_) {}
      editStateHydrated = true;
    })();
  }
  await editStateHydratePromise;
}

function editWindowKey(sourceTabId, column) {
  const tab = sourceTabId == null ? "anon" : String(sourceTabId);
  const col = column == null ? "main" : String(column);
  return tab + ":" + col;
}

chrome.windows.onRemoved.addListener((windowId) => {
  ensureEditStateHydrated().then(() => {
    let changed = false;
    for (const [key, info] of openEditWindows) {
      if (info && info.windowId === windowId) {
        openEditWindows.delete(key);
        if (info.sessionId) editSessions.delete(info.sessionId);
        changed = true;
      }
    }
    if (changed) persistEditState();
  });
});

function pruneSessions() {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [id, s] of sessions) {
    if (s.createdAt < cutoff) sessions.delete(id);
  }
}

function pruneEditSessions() {
  const cutoff = Date.now() - SESSION_TTL_MS;
  let changed = false;
  for (const [id, s] of editSessions) {
    if (s.createdAt < cutoff) {
      editSessions.delete(id);
      changed = true;
    }
  }
  if (changed) persistEditState();
}

// Toolbar icon → open a blank Beautiful Markdown tab. No default_popup is
// set in the manifest, so onClicked fires. The page (open.html) lets the
// user open a local .md or paste markdown and renders it with the same
// theme as a .md file tab.
chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL("open.html") });
});

// ── Right-click「粘贴 Markdown」menu item ──────────────────────────
//
// Restricted to our own pages (.md files via content script, plus the
// extension's open.html and viewer.html tabs). Excludes the "editable"
// context so it doesn't double up with Chrome's native Paste when the
// user right-clicks an actual editable element (e.g. an <input>).
//
// Page side listens for "baselinePasteRequest" and resolves the target
// column from the last contextmenu coordinates (see baseline-shared.js).
const PASTE_MENU_ID = "bsw-paste-here";
const PASTE_MENU_PATTERNS = [
  "file://*/*.md",   "file://*/*.markdown",   "file://*/*.mdown",   "file://*/*.mkd",
  "http://*/*.md",   "http://*/*.markdown",   "http://*/*.mdown",   "http://*/*.mkd",
  "https://*/*.md",  "https://*/*.markdown",  "https://*/*.mdown",  "https://*/*.mkd",
  chrome.runtime.getURL("open.html"),
  chrome.runtime.getURL("viewer.html")
];

// ── Web clipper（类 Obsidian Web Clipper）───────────────────────────
//
// Right-click any http(s) page →「剪藏」→ inject vendor/clipper.js
// (Readability + Turndown IIFE) + src/clipper.js, call __bswClip(mode) in
// the page, stage the resulting markdown in chrome.storage.session, and
// open it in an open.html tab (?clip=<id>). open.js pops the payload
// one-shot and renders it like any other markdown document.
// Menu shape depends on what's under the cursor:
//   no selection → single top-level item「剪藏整页为 Markdown」(page context)
//   has selection → parent「剪藏为 Markdown」with a submenu:
//                     「选中内容」/「整页」(both selection context)
const CLIP_PAGE_MENU_ID = "bsw-clip-page";           // top-level, page ctx
const CLIP_PARENT_MENU_ID = "bsw-clip-parent";       // top-level, selection ctx
const CLIP_SELECTION_MENU_ID = "bsw-clip-selection"; // submenu child
const CLIP_SUB_PAGE_MENU_ID = "bsw-clip-sub-page";   // submenu child
const CLIP_STORE_PREFIX = "bswClip:";
const CLIP_URL_PATTERNS = ["http://*/*", "https://*/*"];

let menuRegisterInFlight = false;
let menuRegisterPending = false;

function registerAllMenus() {
  if (menuRegisterInFlight) {
    menuRegisterPending = true;
    return;
  }
  menuRegisterInFlight = true;
  const swallow = () => void chrome.runtime.lastError;
  const finish = () => {
    menuRegisterInFlight = false;
    if (menuRegisterPending) {
      menuRegisterPending = false;
      registerAllMenus();
    }
  };
  try {
    chrome.contextMenus.removeAll(() => {
      swallow();
      chrome.contextMenus.create({
        id: PASTE_MENU_ID,
        title: "Paste Markdown",
        // Include "editable" because the Open/Viewer pages mark their hero as
        // contenteditable (so Chrome offers Paste + ⌘V fires a paste event),
        // which would otherwise hide this menu item there. The page-side
        // handler (toc.js pasteFromClipboard) bails when the right-click
        // target is a real <input>/<textarea>, so we don't stomp on form
        // controls that have their own paste semantics.
        contexts: ["page", "selection", "link", "image", "video", "audio", "frame", "editable"],
        documentUrlPatterns: PASTE_MENU_PATTERNS
      }, swallow);
      chrome.contextMenus.create({
        id: CLIP_PAGE_MENU_ID,
        title: "剪藏整页为 Markdown",
        contexts: ["page"],
        documentUrlPatterns: CLIP_URL_PATTERNS
      }, swallow);
      chrome.contextMenus.create({
        id: CLIP_PARENT_MENU_ID,
        title: "剪藏为 Markdown",
        contexts: ["selection"],
        documentUrlPatterns: CLIP_URL_PATTERNS
      }, () => {
        if (chrome.runtime.lastError) {
          finish();
          return; // parent failed → skip children
        }
        chrome.contextMenus.create({
          id: CLIP_SELECTION_MENU_ID,
          parentId: CLIP_PARENT_MENU_ID,
          title: "选中内容",
          contexts: ["selection"],
          documentUrlPatterns: CLIP_URL_PATTERNS
        }, swallow);
        chrome.contextMenus.create({
          id: CLIP_SUB_PAGE_MENU_ID,
          parentId: CLIP_PARENT_MENU_ID,
          title: "整页",
          contexts: ["selection"],
          documentUrlPatterns: CLIP_URL_PATTERNS
        }, () => {
          swallow();
          finish();
        });
      });
    });
  } catch (err) {
    console.warn("[Baseline] registerAllMenus failed:", err);
    finish();
  }
}

async function handleClipClick(mode, tab, frameId) {
  const tabId = tab.id;
  const target = (mode === "selection" && typeof frameId === "number")
    ? { tabId, frameIds: [frameId] }
    : { tabId };
  await chrome.scripting.executeScript({
    target,
    files: ["vendor/clipper.js", "src/clipper.js"]
  });
  const results = await chrome.scripting.executeScript({
    target,
    func: (m) => (self.__bswClip ? self.__bswClip(m) : null),
    args: [mode]
  });
  const payload = results && results[0] && results[0].result;

  let markdown, name;
  if (payload && payload.ok) {
    markdown = payload.markdown;
    name = payload.name;
  } else {
    const reason = (payload && payload.error) || "unknown error";
    markdown = "# 剪藏失败\n\n> " + reason + "\n\n来源：" + (tab.url || "");
    name = "clip-failed.md";
  }

  const clipId = (crypto.randomUUID && crypto.randomUUID()) ||
    Date.now().toString(36) + Math.random().toString(36).slice(2);
  await chrome.storage.session.set({
    [CLIP_STORE_PREFIX + clipId]: {
      markdown,
      name,
      url: (payload && payload.url) || tab.url || "",
      createdAt: Date.now()
    }
  });
  await chrome.tabs.create({
    url: chrome.runtime.getURL("open.html?clip=" + clipId),
    index: tab.index != null ? tab.index + 1 : undefined
  });
}

chrome.runtime.onInstalled.addListener(registerAllMenus);
chrome.runtime.onStartup.addListener(registerAllMenus);

const CLIP_MENU_MODES = {
  [CLIP_PAGE_MENU_ID]: "page",
  [CLIP_SUB_PAGE_MENU_ID]: "page",
  [CLIP_SELECTION_MENU_ID]: "selection"
};

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const clipMode = CLIP_MENU_MODES[info.menuItemId];
  if (clipMode) {
    if (!tab || tab.id == null) return;
    handleClipClick(clipMode, tab, info.frameId)
      .catch((err) => console.warn("[Baseline] clip failed:", err));
    return;
  }
  if (info.menuItemId !== PASTE_MENU_ID || !tab || tab.id == null) return;
  chrome.tabs.sendMessage(tab.id, { type: "baselinePasteRequest" })
    .catch((err) => console.warn("[Baseline] paste request failed:", err));
});

function isExtensionSender(sender) {
  return Boolean(
    sender &&
    typeof sender.url === "string" &&
    sender.url.startsWith(chrome.runtime.getURL(""))
  );
}

function sanitizeEditorialFilename(raw, fallback) {
  const parts = String(raw || "")
    .replace(/\\/g, "/")
    .split("/")
    .map((seg) => seg
      .replace(/[:*?"<>|\u0000-\u001f]+/g, "")
      .replace(/^\.+/, "")
      .trim()
    )
    .filter((seg) => seg && seg !== "." && seg !== "..");
  return parts.length ? parts.join("/") : (fallback || "editorial.html");
}

function isValidEditorialCacheKey(key) {
  return typeof key === "string" && /^(?:editorial|ed)[_:.-]/i.test(key);
}

function createNewEditWindow({
  msg, column, scrollRatio, scrollOffset, scrollOffsetMatched,
  selStart, selEnd, sourceTabId, dedupeKey, sendResponse
}) {
  const sessionId = crypto.randomUUID();
  editSessions.set(sessionId, {
    markdown: msg.markdown == null ? "" : String(msg.markdown),
    name: msg.name == null ? "" : String(msg.name),
    column,
    scrollRatio,
    scrollOffset,
    scrollOffsetMatched,
    selectionStart: selStart,
    selectionEnd: selEnd,
    sourceTabId,
    createdAt: Date.now()
  });
  persistEditState();
  const params = new URLSearchParams({ session: sessionId });
  if (msg.name) params.set("name", String(msg.name));
  // Popup window (no tab strip, no address bar) — the editor is a tool,
  // not a navigable page, and it should feel like a floating panel.
  // Chrome auto-centers popup windows when left/top are omitted.
  chrome.windows.create({
    url: chrome.runtime.getURL("edit.html?" + params.toString()),
    type: "popup",
    width: 920,
    height: 720,
    focused: true
  }).then((win) => {
    const tabId = win && win.tabs && win.tabs[0] ? win.tabs[0].id : null;
    openEditWindows.set(dedupeKey, {
      windowId: win.id,
      tabId,
      sessionId
    });
    persistEditState();
    sendResponse({ ok: true, sessionId });
  }).catch((err) => {
    editSessions.delete(sessionId);
    persistEditState();
    sendResponse({ ok: false, error: (err && err.message) || String(err) });
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!sender || sender.id !== chrome.runtime.id) return;
  if (msg && msg.type === "loadMermaid") {
    // Content-script renderers can't reach window.mermaid by injecting a
    // <script> (the bundle would land in the page's main world, not the
    // isolated world). Use chrome.scripting.executeScript with `files` —
    // default world is ISOLATED, matching the content script's context.
    if (!sender || !sender.tab) {
      sendResponse({ ok: false, error: "No tab context" });
      return; // sync response — no `return true` needed
    }
    chrome.scripting.executeScript({
      target: { tabId: sender.tab.id, frameIds: [sender.frameId || 0] },
      files: ["vendor/mermaid.min.js"]
    }).then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({
        ok: false,
        error: (err && err.message) || String(err)
      }));
    return true; // async sendResponse
  }
  if (msg && msg.type === "loadVendor") {
    // Generic lazy vendor injection (same mechanics as loadMermaid).
    // Whitelisted: the renderer must never be able to inject arbitrary files.
    const VENDOR_FILES = {
      hljs: ["vendor/highlight.min.js"],
      katex: ["vendor/katex.min.js", "vendor/katex-auto-render.min.js"],
      paperShaders: ["vendor/paper-shaders.js"]
    };
    const files = VENDOR_FILES[msg.name];
    if (!files) {
      sendResponse({ ok: false, error: "unknown vendor: " + msg.name });
      return;
    }
    if (!sender || !sender.tab || sender.tab.id == null) {
      sendResponse({ ok: false, error: "no sender tab" });
      return;
    }
    chrome.scripting.executeScript({
      target: { tabId: sender.tab.id, frameIds: [sender.frameId || 0] },
      files
    }).then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({
        ok: false,
        error: (err && err.message) || String(err)
      }));
    return true; // async sendResponse
  }
  if (msg && msg.type === "downloadMarkdown") {
    downloadMarkdownToDisk(msg.text, msg.filename)
      .then((path) => sendResponse({ ok: true, path }))
      .catch((err) => sendResponse({
        ok: false,
        error: (err && err.message) || String(err)
      }));
    return true;
  }
  if (msg && msg.type === "openEditTab") {
    const selStart = Number.isFinite(msg.selectionStart)
      ? Math.max(0, Math.floor(msg.selectionStart))
      : null;
    const selEnd = selStart != null && Number.isFinite(msg.selectionEnd)
      ? Math.max(selStart, Math.floor(msg.selectionEnd))
      : selStart;
    const sourceTabId = msg.sourceTabId != null
      ? msg.sourceTabId
      : (sender && sender.tab ? sender.tab.id : null);
    const column = msg.column == null ? "main" : String(msg.column);
    const dedupeKey = editWindowKey(sourceTabId, column);
    const scrollRatio = Number(msg.scrollRatio) || 0;
    const scrollOffset = Number(msg.scrollOffset) || 0;
    const scrollOffsetMatched = Boolean(msg.scrollOffsetMatched);

    const openArgs = {
      msg, column, scrollRatio, scrollOffset, scrollOffsetMatched,
      selStart, selEnd, sourceTabId, dedupeKey, sendResponse
    };

    ensureEditStateHydrated().then(() => {
      pruneEditSessions();
      // If an editor window already exists for this (source tab, column),
      // refocus it and tell the existing editor where to put the caret.
      // Markdown handling: if the source content / filename changed (user
      // navigated to a different .md, or pasted new content), push the new
      // text down so the editor follows. If they match, leave markdown alone
      // so unsaved typing in the textarea survives the re-trigger.
      const existing = openEditWindows.get(dedupeKey);
      if (existing) {
        const newMarkdown = msg.markdown == null ? "" : String(msg.markdown);
        const newName = msg.name == null ? "" : String(msg.name);
        chrome.windows.get(existing.windowId).then(() => {
          const s = editSessions.get(existing.sessionId);
          const documentChanged = !s
            || s.markdown !== newMarkdown
            || s.name !== newName;
          if (s) {
            if (documentChanged) {
              s.markdown = newMarkdown;
              s.name = newName;
            }
            s.scrollRatio = scrollRatio;
            s.scrollOffset = scrollOffset;
            s.scrollOffsetMatched = scrollOffsetMatched;
            s.selectionStart = selStart;
            s.selectionEnd = selEnd;
            s.createdAt = Date.now();
            persistEditState();
          }
          chrome.windows.update(existing.windowId, {
            focused: true,
            drawAttention: true
          }).catch(() => {});
          if (existing.tabId != null) {
            const payload = {
              type: "baselineEditReposition",
              sessionId: existing.sessionId,
              selectionStart: selStart,
              selectionEnd: selEnd,
              scrollRatio,
              scrollOffset,
              scrollOffsetMatched
            };
            if (documentChanged) {
              payload.markdown = newMarkdown;
              payload.name = newName;
            }
            chrome.tabs.sendMessage(existing.tabId, payload).catch(() => {});
          }
          sendResponse({ ok: true, sessionId: existing.sessionId, reused: true });
        }).catch(() => {
          // Window vanished between map and lookup (race with onRemoved) —
          // drop the stale entry and directly create a fresh editor window.
          openEditWindows.delete(dedupeKey);
          if (existing.sessionId) editSessions.delete(existing.sessionId);
          persistEditState();
          createNewEditWindow(openArgs);
        });
        return;
      }

      createNewEditWindow(openArgs);
    });
    return true;
  }
  if (msg && msg.type === "getEditSession") {
    ensureEditStateHydrated().then(() => {
      const s = editSessions.get(msg.sessionId);
      if (!s) {
        sendResponse({ ok: false, error: "session not found" });
        return;
      }
      sendResponse({
        ok: true,
        markdown: s.markdown,
        name: s.name,
        scrollRatio: s.scrollRatio,
        scrollOffset: s.scrollOffset,
        scrollOffsetMatched: s.scrollOffsetMatched,
        selectionStart: s.selectionStart == null ? null : s.selectionStart,
        selectionEnd: s.selectionEnd == null ? null : s.selectionEnd
      });
    });
    return true;
  }
  if (msg && msg.type === "applyEdit") {
    ensureEditStateHydrated().then(() => {
      const s = editSessions.get(msg.sessionId);
      if (!s) {
        sendResponse({ ok: false, error: "session not found" });
        return;
      }
      const nextText = msg.text == null ? "" : String(msg.text);
      s.markdown = nextText;
      s.createdAt = Date.now();
      persistEditState();
      const payload = {
        type: "baselineEditApplied",
        text: nextText,
        name: s.name || "",
        column: s.column || "main",
        targetTabId: s.sourceTabId == null ? null : s.sourceTabId
      };
      // tabs.sendMessage only reaches content scripts (file:// .md). Extension
      // pages (open.html) need runtime.sendMessage; listeners filter targetTabId.
      if (s.sourceTabId != null) {
        chrome.tabs.sendMessage(s.sourceTabId, payload).catch(() => {});
      }
      chrome.runtime.sendMessage(payload).catch(() => {});
      sendResponse({ ok: true });
    });
    return true;
  }
  if (msg && msg.type === "openCachedEditorial") {
    if (!isExtensionSender(sender)) {
      sendResponse({ ok: false, error: "unauthorized sender" });
      return;
    }
    var filePath = typeof msg.path === "string" ? msg.path : "";
    if (!filePath || filePath.includes("..") || /[\u0000-\u001f]/.test(filePath) ||
        !/\.html$/i.test(filePath)) {
      sendResponse({ ok: false, error: "invalid path" });
      return;
    }
    var fileUrl = "file://" + filePath;
    if (msg.mode === "slides") {
      fetch(fileUrl).then(r => {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.text();
      }).then(text => {
        chrome.storage.session.set({ slidesHtml: text }, () => {
          chrome.tabs.create({ url: chrome.runtime.getURL("slides-player.html") });
        });
        sendResponse({ ok: true });
      }).catch(() => {
        sendResponse({ ok: false });
      });
    } else {
      chrome.tabs.create({ url: fileUrl });
      sendResponse({ ok: true });
    }
    return true;
  }
  if (msg && msg.type === "fetchUrl") {
    let parsedUrl = null;
    try { parsedUrl = new URL(String(msg.url || "")); } catch (_) {}
    const isHttp = parsedUrl && (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:");
    let isAllowedLocalMd = false;
    if (parsedUrl && parsedUrl.protocol === "file:") {
      const senderUrl = (sender && sender.url) || "";
      const trustedLocalSender = isExtensionSender(sender) ||
        /^file:\/\/.*\.(md|markdown|mdown|mkd)(?:$|\?|#)/i.test(senderUrl);
      if (trustedLocalSender) {
        const rawUrl = String(msg.url || "");
        let decodedRaw = rawUrl;
        let decodedPath = "";
        try { decodedRaw = decodeURIComponent(rawUrl); } catch (_) {}
        try { decodedPath = decodeURIComponent(parsedUrl.pathname || ""); } catch (_) {}
        isAllowedLocalMd = Boolean(
          decodedPath &&
          !rawUrl.includes("..") &&
          !decodedRaw.includes("..") &&
          !decodedPath.includes("..") &&
          !/[\u0000-\u001f]/.test(decodedPath) &&
          /\.(md|markdown|mdown|mkd)$/i.test(decodedPath)
        );
      }
    }
    if (!parsedUrl || (!isHttp && !isAllowedLocalMd)) {
      sendResponse({ ok: false, error: "disallowed URL scheme" });
      return;
    }
    fetch(parsedUrl.href)
      .then(function (res) {
        if (!res.ok && !(parsedUrl.protocol === "file:" && res.status === 0)) {
          throw new Error("HTTP " + res.status);
        }
        return res.text();
      })
      .then(function (text) { sendResponse({ ok: true, text: text }); })
      .catch(function (err) { sendResponse({ ok: false, error: String(err) }); });
    return true;
  }
  if (msg && msg.type === "openExtensionPage") {
    var rawPage = String(msg.page || "").trim();
    if (!rawPage || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawPage) ||
        rawPage.includes("..") || !/^[A-Za-z0-9_/-]+\.html(?:[?#].*)?$/.test(rawPage)) {
      return;
    }
    chrome.tabs.create({ url: chrome.runtime.getURL(rawPage.replace(/^\/+/, "")) });
    return;
  }
  if (msg && msg.type === "loadWidgetAssets") {
    if (!sender || sender.id !== chrome.runtime.id) {
      sendResponse({ ok: false, error: "unauthorized sender" });
      return;
    }
    const keys = Array.isArray(msg.keys) ? msg.keys : [];
    loadWidgetAssetsByKeys(keys)
      .then((assets) => sendResponse({ ok: true, assets }))
      .catch((err) => sendResponse({ ok: false, error: errorMessage(err) }));
    return true;
  }
  if (msg && msg.type === "downloadEditorial") {
    var safeFilename = sanitizeEditorialFilename(msg.filename, "editorial.html");
    var validCacheKey = isValidEditorialCacheKey(msg.cacheKey) ? msg.cacheKey : "";
    var rawHtml = String(msg.html || "");
    var isSlidesDl = SlidesRuntime && SlidesRuntime.looksLikeSlides(rawHtml, msg.editorialMode);
    var safeBase = safeFilename.replace(/^.*\//, "").replace(/\.[^.]+$/, "").trim() || (isSlidesDl ? "AI Slides" : "AI Report");
    if (isSlidesDl && !/<!--\s*BM_STANDALONE_SLIDES\s*-->/.test(rawHtml)) {
      rawHtml = SlidesRuntime.buildStandalonePlayerHtml(rawHtml, safeBase, msg.theme || null);
    } else if (!isSlidesDl && EditorialRuntime && !/<!--\s*BM_STANDALONE_EDITORIAL\s*-->/.test(rawHtml)) {
      rawHtml = EditorialRuntime.compileEditorialDocument({
        rawHtml: rawHtml,
        mode: "standalone",
        editorialType: msg.editorialMode === "dashboard" ? "dashboard" : "report",
        title: safeBase,
        theme: msg.theme || null
      });
    }
    var dataUrl = "data:text/html;charset=utf-8," + encodeURIComponent(rawHtml);
    chrome.downloads.download({
      url: dataUrl,
      filename: safeFilename,
      saveAs: false,
      conflictAction: "overwrite"
    }, function (downloadId) {
      if (!downloadId || !validCacheKey) return;
      function onDone(delta) {
        if (delta.id !== downloadId) return;
        if (delta.state && delta.state.current === "complete") {
          chrome.downloads.onChanged.removeListener(onDone);
          chrome.downloads.search({ id: downloadId }, function (items) {
            if (items && items[0] && items[0].filename && validCacheKey) {
              var obj = {};
              obj[validCacheKey] = items[0].filename;
              chrome.storage.local.set(obj);
            }
          });
        }
        if (delta.state && delta.state.current === "interrupted") {
          chrome.downloads.onChanged.removeListener(onDone);
        }
      }
      chrome.downloads.onChanged.addListener(onDone);
    });
    return;
  }
  if (msg && msg.type === "registerAndOpenEditorial") {
    pruneSessions();
    sessions.set(msg.sessionId, {
      markdown: msg.markdown,
      settings: msg.settings,
      mode: "editorial",
      editorialMode: msg.editorialMode || "slides",
      theme: msg.theme || null,
      createdAt: Date.now()
    });
    const url = (typeof self !== "undefined" && self.ViewerLaunch && self.ViewerLaunch.buildViewerTabUrl)
      ? self.ViewerLaunch.buildViewerTabUrl(msg)
      : (chrome.runtime.getURL("viewer.html?session=" + msg.sessionId + (msg.preset ? "&preset=" + msg.preset : "")));
    chrome.tabs.create({ url }).then(() => sendResponse({ ok: true }))
      .catch((err) => {
        sessions.delete(msg.sessionId);
        sendResponse({ ok: false, error: err && err.message || String(err) });
      });
    return true;
  }
  if (!msg || msg.type !== "registerAndOpen") return;
  pruneSessions();
  sessions.set(msg.sessionId, {
    markdown: msg.markdown,
    settings: msg.settings,
    createdAt: Date.now()
  });
  // Open the viewer tab as part of the same round-trip so the content
  // script doesn't need its own chrome.tabs permission (content scripts
  // can't call chrome.tabs.create anyway). Source name + language ride
  // along on the URL so the viewer's Edit button can name its download.
  const url = (typeof self !== "undefined" && self.ViewerLaunch && self.ViewerLaunch.buildViewerTabUrl)
    ? self.ViewerLaunch.buildViewerTabUrl(msg)
    : (chrome.runtime.getURL("viewer.html?session=" + msg.sessionId + (msg.preset ? "&preset=" + msg.preset : "")));
  chrome.tabs.create({ url }).then(() => sendResponse({ ok: true }))
    .catch((err) => {
      sessions.delete(msg.sessionId);
      sendResponse({ ok: false, error: err && err.message || String(err) });
    });
  return true; // async sendResponse
});

chrome.runtime.onConnect.addListener((port) => {
  if (!port.sender || port.sender.id !== chrome.runtime.id) {
    try { port.disconnect(); } catch (_) {}
    return;
  }
  if (port.name === "translator-session") handleSessionPort(port);
  if (port.name === "editorial-direct") handleEditorialPort(port);
  if (port.name === "editorial-stream") handleEditorialStreamSubscriber(port);
  if (port.name === "inline-visualizer") handleVisualizerPort(port);
});

// ── Cached widget vendor loader (whitelisted keys only) ────────────
const widgetAssetCache = new Map();
const WIDGET_ASSET_SPECS = {
  idiomorph: [["idiomorph", "vendor/idiomorph.min.js"]],
  chart: [["chart", "vendor/chart.umd.min.js"]],
  lucide: [["lucide", "vendor/lucide.min.js"]],
  rough: [["rough", "vendor/rough.js"]],
  mermaid: [["mermaid", "vendor/mermaid.min.js"]],
  katex: [
    ["katexJs", "vendor/katex.min.js"],
    ["katexAutoRender", "vendor/katex-auto-render.min.js"],
    ["katexCss", "vendor/katex.min.css", (css) => {
      const base = chrome.runtime.getURL("vendor/katex-fonts/");
      return css.replace(/url\((['"]?)fonts\//g, "url($1" + base);
    }]
  ],
  hljs: [
    ["hljsJs", "vendor/highlight.min.js"],
    ["hljsDarkCss", "vendor/highlight-dark.min.css"],
    ["hljsLightCss", "vendor/highlight-default.min.css"]
  ]
};

async function fetchExtensionAssetText(relPath, transform) {
  if (widgetAssetCache.has(relPath)) return widgetAssetCache.get(relPath);
  const res = await fetch(chrome.runtime.getURL(relPath));
  if (!res.ok) throw new Error("Failed to load asset: " + relPath);
  let text = await res.text();
  if (typeof transform === "function") text = transform(text);
  widgetAssetCache.set(relPath, text);
  return text;
}

async function loadWidgetAssetsByKeys(keys) {
  const out = {};
  const tasks = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (typeof k !== "string" || !Object.prototype.hasOwnProperty.call(WIDGET_ASSET_SPECS, k)) continue;
    const entries = WIDGET_ASSET_SPECS[k];
    for (let j = 0; j < entries.length; j++) {
      const [outKey, relPath, transform] = entries[j];
      tasks.push(
        fetchExtensionAssetText(relPath, transform)
          .then((txt) => { out[outKey] = txt; })
          .catch((err) => { console.warn("[Baseline] widget asset error:", relPath, err); })
      );
    }
  }
  await Promise.all(tasks);
  return out;
}

// ── Live editorial streaming hub ───────────────────────────────────
const LIVE_STREAM_TTL_MS = 15 * 60 * 1000;
const liveEditorialStreams = new Map();

function pruneLiveEditorialStreams() {
  const now = Date.now();
  for (const [id, st] of liveEditorialStreams) {
    if (st.status !== "streaming" && now - st.createdAt > LIVE_STREAM_TTL_MS) {
      liveEditorialStreams.delete(id);
    }
  }
}

function broadcastToStreamSubscribers(stream, msg) {
  if (!stream || !stream.subscribers) return;
  for (const sub of Array.from(stream.subscribers)) {
    try {
      sub.postMessage(msg);
    } catch (_) {
      stream.subscribers.delete(sub);
    }
  }
}

function cancelLiveStream(stream, reason) {
  if (!stream || stream.status !== "streaming") return;
  stream.cancelled = true;
  stream.status = "cancelled";
  if (stream.broadcastTimer) {
    clearTimeout(stream.broadcastTimer);
    stream.broadcastTimer = 0;
  }
  if (stream.aborter) {
    try { stream.aborter.abort(); } catch (_) {}
  }
  broadcastToStreamSubscribers(stream, {
    type: "stream-cancelled",
    text: stream.accumText,
    title: stream.baseTitle,
    mode: stream.mode,
    theme: stream.theme,
    reason: reason || ""
  });
  if (stream.originPort) {
    safePost(stream.originPort, { type: "done" });
  }
}

function wrapSlidesAsStandalone(raw, title, theme) {
  if (SlidesRuntime && typeof SlidesRuntime.buildStandalonePlayerHtml === "function") {
    return SlidesRuntime.buildStandalonePlayerHtml(raw, title, theme || null);
  }
  return String(raw || "");
}

function triggerEditorialDownload(stream, html) {
  var folders = { slides: "AI Slides", report: "AI Report", dashboard: "AI Dashboard" };
  var folder = folders[stream.mode] || "AI Slides";
  var dlFilename = "Beautiful Markdown/" + folder + "/" + stream.baseTitle + ".html";
  var dlHtml = stream.isSlides
    ? wrapSlidesAsStandalone(html, stream.baseTitle, stream.theme)
    : (EditorialRuntime
        ? EditorialRuntime.compileEditorialDocument({
            rawHtml: html,
            mode: "standalone",
            editorialType: stream.edType,
            title: stream.baseTitle,
            theme: stream.theme || null
          })
        : html);
  var dataUrl = "data:text/html;charset=utf-8," + encodeURIComponent(dlHtml);
  var validCacheKey = isValidEditorialCacheKey(stream.cacheKey) ? stream.cacheKey : "";
  chrome.downloads.download({
    url: dataUrl, filename: dlFilename,
    saveAs: false, conflictAction: "overwrite"
  }, function (downloadId) {
    if (!downloadId || !validCacheKey) return;
    function onDl(delta) {
      if (delta.id !== downloadId) return;
      if (delta.state && delta.state.current === "complete") {
        chrome.downloads.onChanged.removeListener(onDl);
        chrome.downloads.search({ id: downloadId }, function (items) {
          if (items && items[0] && items[0].filename && validCacheKey) {
            var obj = {};
            obj[validCacheKey] = items[0].filename;
            chrome.storage.local.set(obj);
          }
        });
      }
      if (delta.state && delta.state.current === "interrupted") {
        chrome.downloads.onChanged.removeListener(onDl);
      }
    }
    chrome.downloads.onChanged.addListener(onDl);
  });
}

function handleEditorialStreamSubscriber(port) {
  let attachedStream = null;

  port.onDisconnect.addListener(() => {
    if (!attachedStream) return;
    attachedStream.subscribers.delete(port);
    // If user closed the preview tab while still streaming, abort cleanly to save tokens.
    if (
      attachedStream.everHadSubscriber &&
      attachedStream.subscribers.size === 0 &&
      attachedStream.status === "streaming"
    ) {
      cancelLiveStream(attachedStream, "Preview tab closed");
    }
  });

  port.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === "attachStream") {
      pruneLiveEditorialStreams();
      const stream = liveEditorialStreams.get(String(msg.streamId || ""));
      if (!stream) {
        safePost(port, { type: "stream-missing" });
        try { port.disconnect(); } catch (_) {}
        return;
      }
      attachedStream = stream;
      stream.subscribers.add(port);
      stream.everHadSubscriber = true;
      safePost(port, {
        type: "init",
        mode: stream.mode,
        edType: stream.edType,
        title: stream.baseTitle,
        theme: stream.theme,
        status: stream.status,
        text: stream.accumText,
        errorMessage: stream.errorMessage
      });
      return;
    }
    if (msg.type === "cancelStream" && attachedStream) {
      cancelLiveStream(attachedStream, "Cancelled by user");
    }
  });
}

function handleEditorialPort(port) {
  let activeStream = null;

  port.onDisconnect.addListener(() => {
    // Keep the live preview stream alive even if the originating reading tab closes or reloads!
    if (activeStream && activeStream.originPort === port) {
      activeStream.originPort = null;
    }
  });

  port.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === "cancelEditorial" && activeStream) {
      cancelLiveStream(activeStream, "Cancelled by user");
      return;
    }
    if (msg.type !== "startEditorial") return;

    pruneLiveEditorialStreams();
    var mode = msg.editorialMode || "slides";
    var isSlides = mode === "slides";
    var edType = mode === "dashboard" ? "dashboard" : "report";
    var base = String(msg.sourceName || "document")
      .replace(/\.[^.]+$/, "")
      .replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, "")
      .replace(/^\.+/, "")
      .replace(/\.\./g, "")
      .trim() || "document";
    var streamId = (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function")
      ? crypto.randomUUID()
      : (Date.now().toString(36) + "-" + Math.random().toString(36).slice(2));

    var stream = {
      streamId: streamId,
      mode: mode,
      edType: edType,
      isSlides: isSlides,
      baseTitle: base,
      cacheKey: msg.cacheKey || "",
      theme: msg.theme || null,
      accumText: "",
      lastSlidesCount: 0,
      status: "streaming",
      errorMessage: "",
      subscribers: new Set(),
      originPort: port,
      aborter: null,
      cancelled: false,
      everHadSubscriber: false,
      broadcastTimer: 0,
      createdAt: Date.now()
    };
    activeStream = stream;
    liveEditorialStreams.set(streamId, stream);

    var targetUrl = isSlides
      ? chrome.runtime.getURL("slides-player.html?stream=" + encodeURIComponent(streamId))
      : chrome.runtime.getURL("editorial.html?stream=" + encodeURIComponent(streamId) + "&mode=" + encodeURIComponent(edType));
    chrome.tabs.create({ url: targetUrl }).catch((err) => {
      console.warn("[Baseline] failed to open live editorial tab:", err);
    });
    safePost(port, { type: "stream-opened", streamId: streamId, editorialMode: mode });

    function flushBroadcast() {
      stream.broadcastTimer = 0;
      if (stream.status !== "streaming") return;
      broadcastToStreamSubscribers(stream, {
        type: "stream-chunk",
        text: stream.accumText,
        slidesCount: stream.lastSlidesCount
      });
      if (stream.originPort) {
        safePost(stream.originPort, {
          type: "chunk",
          tokens: stream.accumText.length,
          slidesCount: stream.lastSlidesCount,
          editorialMode: stream.mode
        });
      }
    }

    const ctx = {
      isCancelled: () => stream.cancelled,
      registerAborter: (a) => { stream.aborter = a; }
    };

    runEditorial(
      { markdown: msg.markdown, settings: msg.settings, editorialMode: mode, theme: stream.theme },
      {
        postMessage: (m) => {
          if (stream.cancelled) return;
          if (m.type === "chunk") {
            stream.accumText = m.text || "";
            var sc = (isSlides && SlidesRuntime) ? SlidesRuntime.countStreamedSlides(stream.accumText) : 0;
            var slideIncreased = sc > stream.lastSlidesCount;
            stream.lastSlidesCount = sc;
            if (slideIncreased) {
              if (stream.broadcastTimer) { clearTimeout(stream.broadcastTimer); stream.broadcastTimer = 0; }
              flushBroadcast();
            } else if (!stream.broadcastTimer) {
              stream.broadcastTimer = setTimeout(flushBroadcast, 120);
            }
          } else if (m.type === "done") {
            if (stream.broadcastTimer) { clearTimeout(stream.broadcastTimer); stream.broadcastTimer = 0; }
            var html = m.text || "";
            stream.accumText = html;
            stream.status = "done";
            stream.isSlides = SlidesRuntime
              ? SlidesRuntime.looksLikeSlides(html, mode)
              : (isSlides || /===\s*(?:DECK|SLIDE\s+1)\s*===/i.test(html));
            broadcastToStreamSubscribers(stream, {
              type: "stream-done",
              text: html,
              title: stream.baseTitle,
              mode: stream.mode,
              theme: stream.theme
            });
            triggerEditorialDownload(stream, html);
            if (stream.originPort) safePost(stream.originPort, { type: "done" });
          } else if (m.type === "error") {
            if (stream.broadcastTimer) { clearTimeout(stream.broadcastTimer); stream.broadcastTimer = 0; }
            stream.status = "error";
            stream.errorMessage = m.message || "生成失败";
            broadcastToStreamSubscribers(stream, { type: "stream-error", message: stream.errorMessage });
            if (stream.originPort) safePost(stream.originPort, { type: "error", message: stream.errorMessage });
          }
        },
        disconnect: () => {}
      },
      ctx
    ).catch((err) => {
      if (stream.cancelled) return;
      if (stream.broadcastTimer) { clearTimeout(stream.broadcastTimer); stream.broadcastTimer = 0; }
      stream.status = "error";
      stream.errorMessage = errorMessage(err);
      broadcastToStreamSubscribers(stream, { type: "stream-error", message: stream.errorMessage });
      if (stream.originPort) {
        safePost(stream.originPort, { type: "error", message: stream.errorMessage });
        try { stream.originPort.disconnect(); } catch (_) {}
      }
    });
  });
}

// ── Inline AI Interactive Visualizer port ──────────────────────────
function handleVisualizerPort(port) {
  let cancelled = false;
  let aborter = null;
  let chunkTimer = 0;
  let latestAccum = "";

  port.onDisconnect.addListener(() => {
    cancelled = true;
    if (chunkTimer) { clearTimeout(chunkTimer); chunkTimer = 0; }
    if (aborter) { try { aborter.abort(); } catch (_) {} }
  });

  port.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === "cancel") {
      cancelled = true;
      if (chunkTimer) { clearTimeout(chunkTimer); chunkTimer = 0; }
      if (aborter) { try { aborter.abort(); } catch (_) {} }
      safePost(port, { type: "cancelled" });
      return;
    }
    if (msg.type !== "startVisualize") return;

    cancelled = false;
    latestAccum = "";
    const ctx = {
      isCancelled: () => cancelled,
      registerAborter: (a) => { aborter = a; }
    };

    const selection = String(msg.selection || "").trim();
    if (!selection) {
      safePost(port, { type: "error", message: "没有选中的内容" });
      return;
    }

    loadEditorialPrompt("widget")
      .then((systemPrompt) => {
        if (cancelled) return;
        const intent = String(msg.intent || "auto");
        const themeHint = DesignPrimitives && msg.theme
          ? (DesignPrimitives.buildThemePromptHint(msg.theme, "widget") + "\n\n")
          : "";
        const contextPart = msg.context
          ? ("\n\n上下文参考（仅作理解，聚焦选中段落）：\n" + String(msg.context).slice(0, 2400))
          : "";
        const followUpPart = (msg.previousHtml && msg.followUp)
          ? (
              "\n\n用户基于上一版微组件提出迭代修改请求：\n" +
              "「" + String(msg.followUp).slice(0, 600) + "」\n\n" +
              "上一版源码（供保留优点并精准修改）：\n" + String(msg.previousHtml).slice(0, 12000)
            )
          : "";
        const userPrompt =
          "这是自动化一次性调用：不要提问、不要解释、不要使用 markdown 代码块包裹。\n" +
          "请直接从 <!DOCTYPE html> 开始输出紧凑、精致、可即时交互的微组件 HTML（建议 100–280 行，严格遵循 <style> → 语义 HTML → 末尾 IIFE <script> 顺序）。\n" +
          "目标交互意图 intent: " + intent + "\n" +
          (msg.docTitle ? ("来源文档：" + String(msg.docTitle).slice(0, 120) + "\n") : "") +
          themeHint +
          "用户选中内容：\n---\n" + selection.slice(0, 6000) + "\n---" +
          contextPart +
          followUpPart;

        return streamWithModel({
          prompt: userPrompt,
          systemPrompt: systemPrompt,
          opts: msg.settings || {},
          ctx: ctx,
          temperature: 0.45,
          inactivityTimeoutMs: 120_000,
          onChunk: (_delta, accum) => {
            latestAccum = accum;
            if (!chunkTimer) {
              chunkTimer = setTimeout(() => {
                chunkTimer = 0;
                if (cancelled) return;
                safePost(port, { type: "chunk", text: latestAccum, chars: latestAccum.length });
              }, 100);
            }
          }
        });
      })
      .then((result) => {
        if (chunkTimer) { clearTimeout(chunkTimer); chunkTimer = 0; }
        if (cancelled || !result) return;
        if (!result.success) {
          safePost(port, { type: "error", message: errorMessage(result.error) || "图解生成失败" });
          return;
        }
        let html = String(result.output || "");
        if (EditorialRuntime && typeof EditorialRuntime.stripEditorialOutput === "function") {
          html = EditorialRuntime.stripEditorialOutput(html);
        }
        safePost(port, { type: "done", text: html });
      })
      .catch((err) => {
        if (chunkTimer) { clearTimeout(chunkTimer); chunkTimer = 0; }
        if (cancelled) return;
        safePost(port, { type: "error", message: errorMessage(err) || "图解生成失败" });
      });
  });
}

function handleSessionPort(port) {
  let cancelled = false;
  let aborter = null;

  port.onDisconnect.addListener(() => {
    cancelled = true;
    if (aborter) {
      try { aborter.abort(); } catch (_) {}
    }
  });

  port.onMessage.addListener((msg) => {
    if (!msg || msg.type !== "subscribe") return;
    const sess = sessions.get(msg.sessionId);
    if (!sess) {
      safePost(port, {
        type: "error",
        message: "会话已过期或不存在，请重试。"
      });
      try { port.disconnect(); } catch (_) {}
      return;
    }
    sessions.delete(msg.sessionId); // one-shot — viewer reload won't re-fire
    const ctx = {
      isCancelled: () => cancelled,
      registerAborter: (a) => { aborter = a; }
    };
    if (sess.mode === "editorial") {
      runEditorial(
        { markdown: sess.markdown, settings: sess.settings, editorialMode: sess.editorialMode, theme: sess.theme || null },
        port, ctx
      ).catch((err) => {
        if (cancelled) return;
        safePost(port, { type: "error", message: errorMessage(err) });
        try { port.disconnect(); } catch (_) {}
      });
    } else {
      safePost(port, { type: "original", text: sess.markdown });
      runTranslate(
        { markdown: sess.markdown, settings: sess.settings },
        port, ctx
      ).catch((err) => {
        if (cancelled) return;
        safePost(port, { type: "error", message: errorMessage(err) });
        try { port.disconnect(); } catch (_) {}
      });
    }
  });
}

// ── Top-level translation pipeline ─────────────────────────────────

async function runTranslate({ markdown, settings }, port, ctx) {
  const opts = settings || {};

  // Cache check first — same source + same settings → identical output,
  // so we can skip the API round-trip entirely (zero tokens billed) and
  // serve the cached final text. Cache hits look like a single-shot
  // stream from the viewer's perspective (one "done" message), so the
  // bilingual scaffold / Edit button / etc. all light up immediately.
  const key = await cacheKey(markdown, opts);
  if (key) {
    const cached = await readCache(key).catch(() => null);
    if (cached && !ctx.isCancelled()) {
      safePost(port, { type: "done", text: cached });
      touchCache(key).catch(() => {}); // bump LRU; fire-and-forget
      try { port.disconnect(); } catch (_) {}
      return;
    }
  }

  const { text: protectedText, tokens } =
    Core.protectMarkdown(markdown, opts.preserveBlockquotes !== false);

  // Skip the round-trip entirely when there's nothing to translate
  // (e.g. a file that's all code blocks and links). Saves a token bill
  // and avoids odd model behavior on prompts with empty input.
  if (!Core.hasTranslatableContent(protectedText)) {
    safePost(port, { type: "done", text: String(markdown == null ? "" : markdown) });
    try { port.disconnect(); } catch (_) {}
    return;
  }

  const prompt = Core.buildTranslationPrompt(protectedText, opts);

  const result = await streamWithModel({
    prompt,
    opts,
    ctx,
    onChunk: (_delta, accum) => {
      // Restore tokens on EVERY emitted chunk so the user sees the
      // protected segments (code, links, etc.) in their original form
      // as the translation streams in. Cleaning fences here too — the
      // model occasionally opens a ```markdown wrapper mid-stream.
      const partial = Core.restoreProtectedMarkdown(
        Core.cleanModelOutput(accum),
        tokens
      );
      safePost(port, { type: "chunk", text: partial });
    }
  });

  if (ctx.isCancelled()) return;

  if (!result.success) {
    safePost(port, {
      type: "error",
      message: errorMessage(result.error) || "Translation failed"
    });
    try { port.disconnect(); } catch (_) {}
    return;
  }

  const finalText = Core.restoreProtectedMarkdown(
    Core.cleanModelOutput(result.output),
    tokens
  );
  safePost(port, { type: "done", text: finalText });
  // Persist for next time. Fire-and-forget — a storage failure here must
  // never delay or break the viewer's "done" path, and a future cache
  // miss is the worst that can happen.
  if (key) {
    const provider = opts.provider === "openai" ? "openai" : "google";
    writeCache(key, finalText, {
      provider,
      model: result.model || "",
      requestedModel: opts.model || ""
    }).catch(() => {});
  }
  try { port.disconnect(); } catch (_) {}
}

// ── Editorial layout pipeline ─────────────────────────────────────
const editorialPromptCache = {};
const EDITORIAL_PROMPT_FILES = {
  slides: "prompts/editorial-layout.md",
  report: "prompts/editorial-report.md",
  dashboard: "prompts/editorial-dashboard.md",
  widget: "prompts/inline-visualizer.md"
};

async function loadEditorialPrompt(mode) {
  const key = mode || "slides";
  if (editorialPromptCache[key]) return editorialPromptCache[key];
  const file = EDITORIAL_PROMPT_FILES[key] || EDITORIAL_PROMPT_FILES.slides;
  const url = chrome.runtime.getURL(file);
  const res = await fetch(url);
  if (!res.ok) throw new Error("Failed to load editorial prompt: " + file);
  editorialPromptCache[key] = await res.text();
  return editorialPromptCache[key];
}

async function runEditorial({ markdown, settings, editorialMode, theme }, port, ctx) {
  const opts = settings || {};
  const mode = editorialMode || "slides";
  const isSlidesMode = mode === "slides";
  const isDashboardMode = mode === "dashboard";
  const systemPrompt = await loadEditorialPrompt(mode);
  const themeHint = (DesignPrimitives && theme)
    ? ("\n" + DesignPrimitives.buildThemePromptHint(theme, mode) + "\n")
    : "";
  const userPrompt = isSlidesMode
    ? (
        "这是自动化一次性调用：不要提问、不要输出方案说明、不要使用 markdown 代码块包裹。\n" +
        "请直接从 === DECK === 开始输出（包含共享字体与 CSS），接着按顺序输出 === SLIDE 1 ===、=== SLIDE 2 === ... 每一页幻灯片。\n" +
        themeHint + "\n---\n\n" + markdown
      )
    : isDashboardMode
      ? (
          "这是自动化一次性调用：不要提问、不要输出方案说明、不要使用 markdown 代码块包裹。\n" +
          "请直接从 <!DOCTYPE html> 开始输出完整的交互式数据仪表盘 HTML 源码，确保所有筛选、搜索、排序与图表更新均真实可用且严禁编造数据。\n" +
          themeHint + "\n---\n\n" + markdown
        )
      : (
          "这是自动化一次性调用：不要提问、不要输出方案说明、不要使用 markdown 代码块包裹。\n" +
          "请直接从 <!DOCTYPE html> 开始输出完整的出版级交互式报告 HTML 源码，保留原文全部深度内容且严禁编造数据。\n" +
          themeHint + "\n---\n\n" + markdown
        );

  const result = await streamWithModel({
    prompt: userPrompt,
    systemPrompt,
    opts,
    ctx,
    temperature: isSlidesMode ? 0.65 : (isDashboardMode ? 0.45 : 0.55),
    inactivityTimeoutMs: 180_000,
    onChunk: (_delta, accum) => {
      safePost(port, { type: "chunk", text: accum });
    },
    onActivity: () => {
      safePost(port, { type: "heartbeat" });
    }
  });

  if (ctx.isCancelled()) return;

  if (!result.success) {
    safePost(port, {
      type: "error",
      message: errorMessage(result.error) || "Editorial layout failed"
    });
    try { port.disconnect(); } catch (_) {}
    return;
  }

  let html = String(result.output || "");
  if (isSlidesMode) {
    const fence = html.trim().match(/^```(?:html|markdown|md)?\s*\r?\n([\s\S]*)\r?\n```$/i);
    if (fence) html = fence[1];
    const firstDelim = html.search(/^[ \t]*===[ \t]*(?:DECK|SLIDE[ \t]+\d+)[ \t]*===[ \t]*$/im);
    if (firstDelim > 0) html = html.slice(firstDelim);
  } else if (EditorialRuntime && typeof EditorialRuntime.stripEditorialOutput === "function") {
    html = EditorialRuntime.stripEditorialOutput(html);
  } else {
    const fence = html.trim().match(/^```(?:html|markdown|md)?\s*\r?\n([\s\S]*)\r?\n```$/i);
    if (fence) html = fence[1];
  }

  safePost(port, { type: "done", text: html });
  try { port.disconnect(); } catch (_) {}
}

// ── Generic streaming runner ───────────────────────────────────────
// Both translation (runTranslate) and rewrite (runRewrite) need the
// same provider routing + model fallback + abort plumbing. The only
// per-caller variation is what to do with each accumulated chunk
// (translate restores tokens; rewrite emits the raw partial text).
// onChunk receives both the raw delta and the running accumulator so
// the caller can choose. Returns { success, output, model, error }.
async function streamWithModel({ prompt, systemPrompt, opts, ctx, onChunk, onActivity, temperature, inactivityTimeoutMs }) {
  const provider = opts.provider === "openai" ? "openai" : "google";
  const models = provider === "google"
    ? Core.orderSelectedFirst(Core.GOOGLE_MODEL_OPTIONS, opts.model)
    : [opts.model || Core.OPENAI_DEFAULT_MODEL];

  // MV3 service worker keepalive — prevent Chrome from killing the worker
  // during long AI generation pauses (thinking time before first chunk).
  const keepalive = setInterval(() => {
    chrome.runtime.getPlatformInfo(() => {});
  }, 20000);

  let lastError = null;
  let output = "";
  let success = false;
  let usedModel = null;

  try {
    for (let i = 0; i < models.length; i++) {
      if (ctx.isCancelled()) {
        return { success: false, output: "", model: null, error: null };
      }
      const model = models[i];
      output = "";

      const aborter = new AbortController();
      ctx.registerAborter(aborter);

      const wrappedOnChunk = (delta) => {
        if (ctx.isCancelled()) return;
        output += delta;
        try { onChunk(delta, output); }
        catch (e) { console.warn("[Baseline] onChunk threw:", e); }
      };

      try {
        if (provider === "google") {
          await streamGoogleAiStudio({
            prompt, systemPrompt, model, apiKey: opts.apiKey,
            signal: aborter.signal, onChunk: wrappedOnChunk,
            temperature, inactivityTimeoutMs
          });
        } else {
          await streamOpenAiCompatible({
            prompt, systemPrompt, model, apiKey: opts.apiKey,
            baseUrl: opts.baseUrl,
            signal: aborter.signal, onChunk: wrappedOnChunk,
            onActivity: onActivity || null,
            temperature, inactivityTimeoutMs
          });
        }
        success = true;
        usedModel = model;
        break;
      } catch (err) {
        if (ctx.isCancelled()) {
          return { success: false, output: "", model: null, error: null };
        }
        lastError = err;
        // Last model in the list — no point continuing.
        if (i === models.length - 1) break;
        // shouldTryFallback bails on auth errors (which would fail identically
        // on every model). Transient/rate-limit/404s do retry the next model.
        if (!Core.shouldTryFallback(err)) break;
      }
    }
  } finally {
    clearInterval(keepalive);
  }

  if (ctx.isCancelled()) {
    return { success: false, output: "", model: null, error: null };
  }
  return { success, output, model: usedModel, error: lastError };
}

// Read the translator settings blob (mirrors translator-client.js's
// loadSettings shape so the worker doesn't depend on it directly).
const TRANSLATOR_STORAGE_KEY = "translator";
function loadTranslatorSettings() {
  return new Promise((resolve, reject) => {
    try {
      chrome.storage.local.get({ [TRANSLATOR_STORAGE_KEY]: {} }, (items) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        const stored = items[TRANSLATOR_STORAGE_KEY] || {};
        resolve(stored);
      });
    } catch (e) { reject(e); }
  });
}

// ── Translation cache (chrome.storage.local) ───────────────────────
// Same source markdown + same generation knobs ⇒ identical output. So
// we hash the request shape and serve cached final text on repeat opens
// (e.g. user reloads the viewer tab, or re-translates the same .md a
// week later). Bounded by both entry count and total byte size so we
// don't crowd out other extensions' storage; eviction is LRU.

const CACHE_STORAGE_KEY = "translatorCache";
const CACHE_MAX_ENTRIES = 30;
const CACHE_MAX_BYTES = 5 * 1024 * 1024;

async function cacheKey(markdown, opts) {
  if (!markdown) return "";
  const provider = opts.provider === "openai" ? "openai" : "google";
  const model = opts.model || "";
  const source = opts.sourceLanguage || "";
  const target = opts.targetLanguage || "";
  const preserve = opts.preserveBlockquotes !== false ? "1" : "0";
  // baseUrl matters for OpenAI-compat because users may point at very
  // different model endpoints (Ollama, OpenRouter, Azure) that produce
  // different outputs; for Google it's a fixed endpoint, so omit it.
  const baseUrl = provider === "openai" ? (opts.baseUrl || "") : "";
  // \u0000 separator so a value containing a literal newline can't
  // collide with a different shape (e.g. model="foo\nbar" colliding
  // with model="foo" + target="bar").
  const input = [provider, model, source, target, preserve, baseUrl, markdown]
    .join("\n\u0000\n");
  try {
    const buf = new TextEncoder().encode(input);
    const hash = await crypto.subtle.digest("SHA-256", buf);
    const bytes = new Uint8Array(hash);
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return hex;
  } catch (_) {
    return ""; // cache becomes a no-op if SubtleCrypto is unavailable
  }
}

async function readCache(key) {
  if (!key) return null;
  const out = await chrome.storage.local.get(CACHE_STORAGE_KEY);
  const cache = out[CACHE_STORAGE_KEY];
  const entry = cache && cache.entries && cache.entries[key];
  return entry && typeof entry.text === "string" ? entry.text : null;
}

async function touchCache(key) {
  if (!key) return;
  const out = await chrome.storage.local.get(CACHE_STORAGE_KEY);
  const cache = out[CACHE_STORAGE_KEY];
  if (!cache || !Array.isArray(cache.order)) return;
  const idx = cache.order.indexOf(key);
  if (idx < 0) return;
  // Already most-recent — skip the write.
  if (idx === cache.order.length - 1) return;
  cache.order.splice(idx, 1);
  cache.order.push(key);
  await chrome.storage.local.set({ [CACHE_STORAGE_KEY]: cache });
}

async function writeCache(key, text, meta) {
  if (!key || typeof text !== "string") return;
  const out = await chrome.storage.local.get(CACHE_STORAGE_KEY);
  const cache = (out[CACHE_STORAGE_KEY] && typeof out[CACHE_STORAGE_KEY] === "object")
    ? out[CACHE_STORAGE_KEY]
    : { entries: {}, order: [] };
  if (!cache.entries) cache.entries = {};
  if (!Array.isArray(cache.order)) cache.order = [];

  const bytes = byteLength(text);
  cache.entries[key] = {
    text,
    bytes,
    ts: Date.now(),
    provider: meta && meta.provider || "",
    model: meta && meta.model || "",
    requestedModel: meta && meta.requestedModel || ""
  };
  // Re-insert at the tail of the LRU.
  const existing = cache.order.indexOf(key);
  if (existing >= 0) cache.order.splice(existing, 1);
  cache.order.push(key);

  // Evict from the head until within both bounds.
  let totalBytes = 0;
  for (const k of cache.order) {
    const e = cache.entries[k];
    if (e && typeof e.bytes === "number") totalBytes += e.bytes;
  }
  while (
    cache.order.length > CACHE_MAX_ENTRIES ||
    totalBytes > CACHE_MAX_BYTES
  ) {
    if (cache.order.length <= 1) break; // never evict the entry we just wrote
    const oldest = cache.order.shift();
    const e = cache.entries[oldest];
    if (e && typeof e.bytes === "number") totalBytes -= e.bytes;
    delete cache.entries[oldest];
  }

  await chrome.storage.local.set({ [CACHE_STORAGE_KEY]: cache });
}

function byteLength(s) {
  try { return new TextEncoder().encode(s).length; }
  catch (_) { return s.length * 2; } // pessimistic fallback (UTF-16 cap)
}

const STREAM_INACTIVITY_TIMEOUT_MS = 90_000;

function createInactivityController(parentSignal, timeoutMs) {
  const controller = new AbortController();
  let timer = null;
  let timedOut = false;

  const onParentAbort = () => {
    if (timer) clearTimeout(timer);
    controller.abort(parentSignal && parentSignal.reason);
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  const reset = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error("Request timed out after inactivity"));
    }, timeoutMs);
  };

  const cleanup = () => {
    if (timer) clearTimeout(timer);
    if (parentSignal) {
      parentSignal.removeEventListener("abort", onParentAbort);
    }
  };

  reset();
  return {
    signal: controller.signal,
    reset,
    cleanup,
    didTimeout: () => timedOut
  };
}

// ── Google AI Studio (streamGenerateContent) ───────────────────────

async function streamGoogleAiStudio({ prompt, systemPrompt, model, apiKey, signal, onChunk, temperature, inactivityTimeoutMs }) {
  if (!apiKey) throw new Error("Missing Google AI Studio API key");

  const url =
    "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(model) +
    ":streamGenerateContent?alt=sse";

  const body = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { temperature: typeof temperature === "number" ? temperature : 0.2 }
  };
  if (systemPrompt) {
    body.systemInstruction = { parts: [{ text: systemPrompt }] };
  }

  const timeoutCtrl = createInactivityController(
    signal,
    typeof inactivityTimeoutMs === "number" && inactivityTimeoutMs > 0 ? inactivityTimeoutMs : STREAM_INACTIVITY_TIMEOUT_MS
  );
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify(body),
      signal: timeoutCtrl.signal
    });

    if (!res.ok) {
      const detail = await safeReadText(res);
      throw new Error(
        "Google AI " + res.status + " " + res.statusText +
        (detail ? " — " + detail.slice(0, 400) : "")
      );
    }

    await readSse(res, (data) => {
      if (data === "[DONE]") return;
      let json;
      try { json = JSON.parse(data); } catch (_) { return; }
      const parts = (json && json.candidates && json.candidates[0]
                     && json.candidates[0].content
                     && json.candidates[0].content.parts) || [];
      for (const p of parts) {
        if (typeof p.text === "string" && p.text.length) onChunk(p.text);
      }
    }, timeoutCtrl.reset);
  } catch (err) {
    if (timeoutCtrl.didTimeout()) {
      throw new Error("Google AI stream timeout after inactivity");
    }
    throw err;
  } finally {
    timeoutCtrl.cleanup();
  }
}

// ── OpenAI-compatible chat.completions ─────────────────────────────

async function streamOpenAiCompatible({ prompt, systemPrompt, model, apiKey, baseUrl, signal, onChunk, onActivity, temperature, inactivityTimeoutMs }) {
  if (!apiKey) throw new Error("Missing API key");

  const url = Core.buildOpenAiChatCompletionsUrl(
    baseUrl || Core.OPENAI_DEFAULT_BASE_URL
  );

  const messages = [];
  if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
  messages.push({ role: "user", content: prompt });

  const body = {
    model: model || Core.OPENAI_DEFAULT_MODEL,
    messages,
    stream: true,
    temperature: typeof temperature === "number" ? temperature : 0.2
  };

  const timeoutCtrl = createInactivityController(
    signal,
    typeof inactivityTimeoutMs === "number" && inactivityTimeoutMs > 0 ? inactivityTimeoutMs : STREAM_INACTIVITY_TIMEOUT_MS
  );
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + apiKey
      },
      body: JSON.stringify(body),
      signal: timeoutCtrl.signal
    });

    if (!res.ok) {
      const detail = await safeReadText(res);
      throw new Error(
        "API " + res.status + " " + res.statusText +
        (detail ? " — " + detail.slice(0, 400) : "")
      );
    }

    await readSse(res, (data) => {
      if (data === "[DONE]") return;
      let json;
      try { json = JSON.parse(data); } catch (_) { return; }
      if (onActivity) { try { onActivity(); } catch (_) {} }
      const delta = json && json.choices && json.choices[0]
                    && json.choices[0].delta && json.choices[0].delta.content;
      if (typeof delta === "string" && delta.length) onChunk(delta);
    }, timeoutCtrl.reset);
  } catch (err) {
    if (timeoutCtrl.didTimeout()) {
      throw new Error("API stream timeout after inactivity");
    }
    throw err;
  } finally {
    timeoutCtrl.cleanup();
  }
}

// ── SSE reader ─────────────────────────────────────────────────────
// Both Google AI and OpenAI-compatible endpoints use the SSE wire format:
// events separated by a blank line, each event composed of one or more
// "data: ..." lines whose payloads we join with a newline.

async function readSse(res, onData, onRawChunk) {
  if (!res.body) throw new Error("Empty response body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (onRawChunk) onRawChunk();
      buffer += decoder.decode(value, { stream: true });

      // Drain every complete event in the buffer. Event boundary is
      // \n\n (or \r\n\r\n on stricter servers).
      for (;;) {
        const match = buffer.match(/\r?\n\r?\n/);
        if (!match) break;
        const idx = match.index;
        const event = buffer.slice(0, idx);
        buffer = buffer.slice(idx + match[0].length);
        emitEvent(event, onData);
      }
    }
    // Flush any pending multi-byte UTF-8 bytes from the streaming decoder.
    buffer += decoder.decode();
    // Flush any trailing event without a terminator (some servers cut off
    // the last \n\n on stream close).
    if (buffer.trim()) emitEvent(buffer, onData);
  } finally {
    try { reader.releaseLock(); } catch (_) {}
  }
}

function emitEvent(event, onData) {
  const dataLines = [];
  for (const line of event.split(/\r?\n/)) {
    // Per SSE spec, "data: foo" — strip the prefix and a single optional space.
    if (line.startsWith("data:")) {
      const v = line.slice(5);
      dataLines.push(v.startsWith(" ") ? v.slice(1) : v);
    }
  }
  if (dataLines.length) onData(dataLines.join("\n"));
}

// ── Misc helpers ───────────────────────────────────────────────────

function safePost(port, msg) {
  try { port.postMessage(msg); } catch (_) { /* port already closed */ }
}

function errorMessage(err) {
  if (!err) return "";
  if (err.name === "AbortError") return "Translation cancelled";
  return err.message ? err.message : String(err);
}

async function safeReadText(res) {
  try { return await res.text(); } catch (_) { return ""; }
}

function downloadMarkdownToDisk(text, filename) {
  const safeName = String(filename || "document.md")
    .replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, "")
    .replace(/^\.+/, "")
    .trim() || "document.md";
  const dataUrl =
    "data:text/markdown;charset=utf-8," + encodeURIComponent(text == null ? "" : text);

  return new Promise((resolve, reject) => {
    chrome.downloads.download(
      { url: dataUrl, filename: safeName, saveAs: false, conflictAction: "uniquify" },
      (downloadId) => {
        if (chrome.runtime.lastError || !downloadId) {
          reject(new Error(
            (chrome.runtime.lastError && chrome.runtime.lastError.message) ||
            "Could not start download"
          ));
          return;
        }

        const onChanged = (delta) => {
          if (delta.id !== downloadId) return;
          if (delta.state && delta.state.current === "complete") {
            chrome.downloads.onChanged.removeListener(onChanged);
            chrome.downloads.search({ id: downloadId }, (items) => {
              const item = items && items[0];
              if (!item || !item.filename) {
                reject(new Error("Could not resolve downloaded file path"));
                return;
              }
              resolve(item.filename.replace(/\\/g, "/"));
            });
          } else if (delta.state && delta.state.current === "interrupted") {
            chrome.downloads.onChanged.removeListener(onChanged);
            reject(new Error("Download interrupted"));
          }
        };
        chrome.downloads.onChanged.addListener(onChanged);
      }
    );
  });
}
