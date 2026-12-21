(function () {
  "use strict";

  var Runtime = window.BaselineEditorialRuntime;
  var fontBaseUrl = chrome.runtime.getURL("fonts/");

  var frame = document.getElementById("frame");
  var progressBar = document.getElementById("progress-bar");
  var toolbar = document.getElementById("toolbar");
  var modeBadge = document.getElementById("mode-badge");
  var printBtn = document.getElementById("print-btn");
  var downloadBtn = document.getElementById("download-btn");
  var fsBtn = document.getElementById("fs-btn");
  var loadingEl = document.getElementById("loading");
  var emptyEl = document.getElementById("editorial-empty");
  var streamPill = document.getElementById("stream-pill");
  var streamStatus = document.getElementById("stream-status");
  var streamStop = document.getElementById("stream-stop");

  var rawHtml = "";
  var editorialMode = "report";
  var docTitle = "AI Report";
  var hostTheme = null;
  var vendorAssets = {};
  var sandboxReady = false;
  var docReady = false;
  var hasRendered = false;

  var isStreaming = false;
  var streamPort = null;
  var idiomorphJs = "";
  var idiomorphPromise = null;
  var streamShellMounted = false;
  var streamPatchTimer = 0;
  var pendingSnapshot = null;
  var lastScrollY = 0;

  function modeLabel(mode) {
    return mode === "dashboard" ? "AI Dashboard" : "AI Report";
  }

  function updateStreamPill(visible, text) {
    if (!streamPill) return;
    streamPill.hidden = !visible;
    if (visible && streamStatus && text) {
      streamStatus.textContent = text;
    }
  }

  function fetchTextAsset(relPath) {
    return fetch(chrome.runtime.getURL(relPath))
      .then(function (res) {
        if (!res.ok) throw new Error("Failed to load " + relPath + " (" + res.status + ")");
        return res.text();
      })
      .catch(function (err) {
        console.warn("[EditorialPage]", err);
        return "";
      });
  }

  function ensureIdiomorph() {
    if (idiomorphJs) return Promise.resolve(idiomorphJs);
    if (!idiomorphPromise) {
      idiomorphPromise = fetchTextAsset("vendor/idiomorph.min.js").then(function (code) {
        idiomorphJs = code || "";
        return idiomorphJs;
      });
    }
    return idiomorphPromise;
  }

  function ensureVendorAssets(html) {
    if (!Runtime) return Promise.resolve({});
    var tools = Runtime.detectEditorialTools(html);
    var tasks = [];
    function queue(key, relPath, transform) {
      if (vendorAssets[key]) return;
      tasks.push(fetchTextAsset(relPath).then(function (text) {
        vendorAssets[key] = transform ? transform(text) : text;
      }));
    }

    if (tools.chart) queue("chart", "vendor/chart.umd.min.js");
    if (tools.lucide) queue("lucide", "vendor/lucide.min.js");
    if (tools.rough) queue("rough", "vendor/rough.js");
    if (tools.mermaid) queue("mermaid", "vendor/mermaid.min.js");
    if (tools.katex) {
      var katexFontBase = chrome.runtime.getURL("vendor/katex-fonts/");
      queue("katexJs", "vendor/katex.min.js");
      queue("katexAutoRender", "vendor/katex-auto-render.min.js");
      queue("katexCss", "vendor/katex.min.css", function (css) {
        return css.replace(/url\((['"]?)fonts\//g, "url($1" + katexFontBase);
      });
    }
    if (tools.hljs) {
      queue("hljsJs", "vendor/highlight.min.js");
      queue("hljsDarkCss", "vendor/highlight-dark.min.css");
      queue("hljsLightCss", "vendor/highlight-default.min.css");
    }

    return Promise.all(tasks).then(function () { return vendorAssets; });
  }

  function postToSandbox(msg) {
    if (!frame || !frame.contentWindow) return;
    try {
      frame.contentWindow.postMessage(msg, "*");
    } catch (_) {}
  }

  function showEmpty(message) {
    document.title = modeLabel(editorialMode);
    if (loadingEl) loadingEl.hidden = true;
    if (toolbar) toolbar.hidden = true;
    if (progressBar) progressBar.hidden = true;
    updateStreamPill(false);
    if (emptyEl) {
      if (message) emptyEl.textContent = message;
      emptyEl.hidden = false;
    }
  }

  function maybeRender() {
    if (!sandboxReady || !docReady || !rawHtml) return;
    var compiled = Runtime
      ? Runtime.compileEditorialDocument({
          rawHtml: rawHtml,
          mode: "extension",
          editorialType: editorialMode,
          title: docTitle,
          fontBaseUrl: fontBaseUrl,
          vendorAssets: vendorAssets,
          theme: hostTheme,
          restoreScrollY: lastScrollY
        })
      : rawHtml;

    streamShellMounted = false;
    postToSandbox({ type: "render", html: compiled });
    hasRendered = true;
    if (emptyEl) emptyEl.hidden = true;
    if (loadingEl) loadingEl.hidden = true;
    if (toolbar) toolbar.hidden = false;
    if (modeBadge) modeBadge.textContent = modeLabel(editorialMode);
    if (progressBar) {
      progressBar.hidden = editorialMode === "dashboard";
    }
  }

  function loadDocument(html, mode, title, theme) {
    if (typeof html !== "string" || !html.trim()) {
      showEmpty();
      return;
    }
    if (theme) hostTheme = theme;
    rawHtml = html;
    editorialMode = mode === "dashboard" ? "dashboard" : "report";
    var fallback = modeLabel(editorialMode);
    docTitle = String(title || (Runtime ? Runtime.extractEditorialTitle(rawHtml, fallback) : fallback)).trim() || fallback;
    document.title = docTitle;
    docReady = false;
    if (emptyEl) emptyEl.hidden = true;
    if (loadingEl && !hasRendered && !streamShellMounted) loadingEl.hidden = false;

    ensureVendorAssets(rawHtml).then(function () {
      docReady = true;
      maybeRender();
    });
  }

  function flushStreamPatch() {
    streamPatchTimer = 0;
    if (!isStreaming || !pendingSnapshot) return;
    var snap = pendingSnapshot;
    pendingSnapshot = null;
    if (!sandboxReady || !idiomorphJs || !snap.hasContent || !Runtime) return;

    if (!streamShellMounted) {
      var shellHtml = Runtime.buildStreamingShellDocument({
        editorialType: editorialMode,
        fontBaseUrl: fontBaseUrl,
        theme: hostTheme,
        idiomorphJs: idiomorphJs,
        title: docTitle,
        isWidget: false
      });
      postToSandbox({ type: "stream-init", html: shellHtml });
      streamShellMounted = true;
      if (emptyEl) emptyEl.hidden = true;
      if (loadingEl) loadingEl.hidden = true;
      if (progressBar) {
        progressBar.hidden = editorialMode === "dashboard";
        progressBar.style.width = "0%";
      }
    }
    postToSandbox({
      type: "stream-patch",
      css: snap.css,
      bodyHtml: snap.bodyHtml
    });
  }

  function applyStreamingChunk(partialText) {
    if (!Runtime || typeof Runtime.extractStreamingSnapshot !== "function") return;
    var chars = String(partialText || "").length;
    updateStreamPill(true, "Streaming " + modeLabel(editorialMode) + " · " + chars.toLocaleString() + " chars");

    var snap = Runtime.extractStreamingSnapshot(partialText, docTitle || modeLabel(editorialMode));
    if (snap.title && snap.title !== modeLabel(editorialMode)) {
      docTitle = snap.title;
      document.title = docTitle;
    }
    if (!snap.hasContent) return;

    pendingSnapshot = snap;
    if (!idiomorphJs) {
      ensureIdiomorph().then(function () {
        if (isStreaming && pendingSnapshot && !streamPatchTimer) {
          streamPatchTimer = setTimeout(flushStreamPatch, 20);
        }
      });
      return;
    }
    if (!streamPatchTimer) {
      streamPatchTimer = setTimeout(flushStreamPatch, 140);
    }
  }

  function finalizeStream(finalText, mode, title, theme, wasCancelled) {
    isStreaming = false;
    if (streamPatchTimer) {
      clearTimeout(streamPatchTimer);
      streamPatchTimer = 0;
    }
    pendingSnapshot = null;
    updateStreamPill(false);

    var text = String(finalText || "");
    if (!text.trim()) {
      if (!streamShellMounted) {
        showEmpty(wasCancelled ? "Generation stopped before any content arrived." : undefined);
      }
      return;
    }
    loadDocument(text, mode || editorialMode, title || docTitle, theme || hostTheme);
  }

  function attachStream(streamId, initialMode) {
    isStreaming = true;
    editorialMode = initialMode === "dashboard" ? "dashboard" : "report";
    docTitle = modeLabel(editorialMode);
    document.title = docTitle;
    lastScrollY = 0;
    if (emptyEl) emptyEl.hidden = true;
    if (toolbar) toolbar.hidden = true;
    if (loadingEl) loadingEl.hidden = false;
    updateStreamPill(true, "Streaming " + modeLabel(editorialMode) + "…");
    ensureIdiomorph();

    try {
      streamPort = chrome.runtime.connect({ name: "editorial-stream" });
    } catch (_) {
      isStreaming = false;
      updateStreamPill(false);
      showEmpty("Unable to connect to stream service.");
      return;
    }

    streamPort.onMessage.addListener(function (msg) {
      if (!msg) return;
      if (msg.type === "init") {
        if (msg.theme) hostTheme = msg.theme;
        if (msg.edType) editorialMode = msg.edType === "dashboard" ? "dashboard" : "report";
        if (msg.title) {
          docTitle = String(msg.title);
          document.title = docTitle;
        }
        if (msg.status === "done") {
          finalizeStream(msg.text, editorialMode, docTitle, hostTheme, false);
        } else if (msg.status === "cancelled") {
          finalizeStream(msg.text, editorialMode, docTitle, hostTheme, true);
        } else if (msg.status === "error") {
          isStreaming = false;
          updateStreamPill(false);
          showEmpty(msg.errorMessage || "Generation failed.");
        } else if (msg.text) {
          applyStreamingChunk(msg.text);
        }
      } else if (msg.type === "stream-chunk") {
        applyStreamingChunk(msg.text);
      } else if (msg.type === "stream-done") {
        finalizeStream(msg.text, msg.mode === "dashboard" ? "dashboard" : editorialMode, msg.title, msg.theme, false);
      } else if (msg.type === "stream-cancelled") {
        finalizeStream(msg.text, msg.mode === "dashboard" ? "dashboard" : editorialMode, msg.title, msg.theme, true);
      } else if (msg.type === "stream-error") {
        isStreaming = false;
        updateStreamPill(false);
        if (!streamShellMounted) showEmpty(msg.message || "Generation failed.");
      } else if (msg.type === "stream-missing") {
        isStreaming = false;
        updateStreamPill(false);
        showEmpty("This editorial generation session has expired.");
      }
    });

    streamPort.onDisconnect.addListener(function () {
      streamPort = null;
      if (isStreaming) {
        isStreaming = false;
        updateStreamPill(false);
      }
    });

    streamPort.postMessage({ type: "attachStream", streamId: streamId });
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) {
      if (document.exitFullscreen) document.exitFullscreen();
    } else {
      var root = document.documentElement;
      if (root && root.requestFullscreen) {
        var p = root.requestFullscreen();
        if (p && typeof p.catch === "function") p.catch(function () {});
      }
    }
  }

  function downloadStandalone() {
    if (!rawHtml) return;
    var standalone = Runtime
      ? Runtime.compileEditorialDocument({
          rawHtml: rawHtml,
          mode: "standalone",
          editorialType: editorialMode,
          title: docTitle,
          theme: hostTheme
        })
      : rawHtml;
    var safeName = String(docTitle || modeLabel(editorialMode))
      .replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, "")
      .trim() || modeLabel(editorialMode);
    var blob = new Blob([standalone], { type: "text/html;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = safeName + ".html";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  if (printBtn) {
    printBtn.addEventListener("click", function () {
      if (hasRendered) postToSandbox({ type: "print" });
    });
  }
  if (downloadBtn) {
    downloadBtn.addEventListener("click", downloadStandalone);
  }
  if (fsBtn) {
    fsBtn.addEventListener("click", toggleFullscreen);
  }
  if (streamStop) {
    streamStop.addEventListener("click", function () {
      if (streamPort) {
        try { streamPort.postMessage({ type: "cancelStream" }); } catch (_) {}
      }
    });
  }
  document.addEventListener("fullscreenchange", function () {
    if (fsBtn) fsBtn.classList.toggle("active", !!document.fullscreenElement);
  });

  window.addEventListener("message", function (e) {
    if (frame && e.source === frame.contentWindow && e.data && e.data.__bmEditorialSandbox === true) {
      if (e.data.type === "sandbox-ready") {
        sandboxReady = true;
        if (isStreaming && pendingSnapshot && !streamPatchTimer) {
          flushStreamPatch();
        } else {
          maybeRender();
        }
      } else if (e.data.type === "scroll") {
        if (typeof e.data.scrollY === "number" && Number.isFinite(e.data.scrollY)) {
          lastScrollY = e.data.scrollY;
        }
        if (progressBar && !progressBar.hidden) {
          var p = typeof e.data.progress === "number" ? Math.max(0, Math.min(1, e.data.progress)) : 0;
          progressBar.style.width = (p * 100).toFixed(2) + "%";
        }
      }
      return;
    }

    if (e.origin === location.origin && e.data && e.data.type === "editorial-html" && typeof e.data.html === "string") {
      loadDocument(e.data.html, e.data.mode, e.data.title, e.data.theme);
    }
  });

  var params = new URLSearchParams(location.search);
  var streamId = params.get("stream");
  var modeParam = params.get("mode");
  if (streamId) {
    attachStream(streamId, modeParam);
  } else {
    chrome.storage.session.get(["editorialHtml", "editorialMode", "editorialTitle", "editorialTheme"], function (result) {
      if (result && typeof result.editorialHtml === "string" && result.editorialHtml) {
        var html = result.editorialHtml;
        var mode = result.editorialMode || "report";
        var title = typeof result.editorialTitle === "string" ? result.editorialTitle : "";
        var theme = result.editorialTheme || null;
        chrome.storage.session.remove(["editorialHtml", "editorialMode", "editorialTitle", "editorialTheme"]);
        loadDocument(html, mode, title, theme);
        return;
      }

      if (window.opener && !window.opener.closed) {
        try {
          window.opener.postMessage({ type: "editorial-ready" }, location.origin);
        } catch (_) {}
        setTimeout(function () {
          if (!rawHtml && !hasRendered && !isStreaming) showEmpty();
        }, 2500);
      } else {
        showEmpty();
      }
    });
  }
})();
