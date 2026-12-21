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

  var rawHtml = "";
  var editorialMode = "report";
  var docTitle = "AI Report";
  var vendorAssets = {};
  var sandboxReady = false;
  var docReady = false;
  var hasRendered = false;

  function modeLabel(mode) {
    return mode === "dashboard" ? "AI Dashboard" : "AI Report";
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

  function showEmpty() {
    document.title = modeLabel(editorialMode);
    if (loadingEl) loadingEl.hidden = true;
    if (toolbar) toolbar.hidden = true;
    if (progressBar) progressBar.hidden = true;
    if (emptyEl) emptyEl.hidden = false;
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
          vendorAssets: vendorAssets
        })
      : rawHtml;

    postToSandbox({ type: "render", html: compiled });
    hasRendered = true;
    if (emptyEl) emptyEl.hidden = true;
    if (loadingEl) loadingEl.hidden = true;
    if (toolbar) toolbar.hidden = false;
    if (modeBadge) modeBadge.textContent = modeLabel(editorialMode);
    if (progressBar) {
      progressBar.hidden = editorialMode === "dashboard";
      progressBar.style.width = "0%";
    }
  }

  function loadDocument(html, mode, title) {
    if (typeof html !== "string" || !html.trim()) {
      showEmpty();
      return;
    }
    rawHtml = html;
    editorialMode = mode === "dashboard" ? "dashboard" : "report";
    var fallback = modeLabel(editorialMode);
    docTitle = String(title || (Runtime ? Runtime.extractEditorialTitle(rawHtml, fallback) : fallback)).trim() || fallback;
    document.title = docTitle;
    docReady = false;
    if (emptyEl) emptyEl.hidden = true;
    if (loadingEl && !hasRendered) loadingEl.hidden = false;

    ensureVendorAssets(rawHtml).then(function () {
      docReady = true;
      maybeRender();
    });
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
          title: docTitle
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
  document.addEventListener("fullscreenchange", function () {
    if (fsBtn) fsBtn.classList.toggle("active", !!document.fullscreenElement);
  });

  window.addEventListener("message", function (e) {
    if (frame && e.source === frame.contentWindow && e.data && e.data.__bmEditorialSandbox === true) {
      if (e.data.type === "sandbox-ready") {
        sandboxReady = true;
        maybeRender();
      } else if (e.data.type === "scroll" && progressBar && !progressBar.hidden) {
        var p = typeof e.data.progress === "number" ? Math.max(0, Math.min(1, e.data.progress)) : 0;
        progressBar.style.width = (p * 100).toFixed(2) + "%";
      }
      return;
    }

    if (e.origin === location.origin && e.data && e.data.type === "editorial-html" && typeof e.data.html === "string") {
      loadDocument(e.data.html, e.data.mode, e.data.title);
    }
  });

  chrome.storage.session.get(["editorialHtml", "editorialMode", "editorialTitle"], function (result) {
    if (result && typeof result.editorialHtml === "string" && result.editorialHtml) {
      var html = result.editorialHtml;
      var mode = result.editorialMode || "report";
      var title = typeof result.editorialTitle === "string" ? result.editorialTitle : "";
      chrome.storage.session.remove(["editorialHtml", "editorialMode", "editorialTitle"]);
      loadDocument(html, mode, title);
      return;
    }

    if (window.opener && !window.opener.closed) {
      try {
        window.opener.postMessage({ type: "editorial-ready" }, location.origin);
      } catch (_) {}
      setTimeout(function () {
        if (!rawHtml && !hasRendered) showEmpty();
      }, 2500);
    } else {
      showEmpty();
    }
  });
})();
