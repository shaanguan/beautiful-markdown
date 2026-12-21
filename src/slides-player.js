(function () {
  "use strict";

  var DESIGN_W = 1280;
  var DESIGN_H = 720;
  var Runtime = window.BaselineSlidesRuntime;

  var idx = 0;
  var rawDeck = "";
  var deck = { deckHead: "", title: "AI Slides", slides: [] };
  var deckTitle = "AI Slides";
  var vendorAssets = {};
  var assetsPromise = null;
  var stageSandboxReady = false;
  var gridSandboxReady = false;
  var gridFrame = null;
  var deckLoaded = false;
  var notesOpen = false;
  var gridOpen = false;
  var printing = false;
  var fadeTimer = null;
  var pendingGridPayload = null;

  var stage = document.getElementById("stage");
  var stageWrap = document.getElementById("stage-wrap");
  var frame = document.getElementById("frame");
  var progressBar = document.getElementById("progress-bar");
  var counter = document.getElementById("counter");
  var prevBtn = document.getElementById("prev");
  var nextBtn = document.getElementById("next");
  var gridBtn = document.getElementById("grid-btn");
  var notesBtn = document.getElementById("notes-btn");
  var printBtn = document.getElementById("print-btn");
  var downloadBtn = document.getElementById("download-btn");
  var fsBtn = document.getElementById("fs");
  var controls = document.getElementById("controls");
  var hint = document.getElementById("hint");
  var loading = document.getElementById("loading");
  var notesDrawer = document.getElementById("notes-drawer");
  var notesContent = document.getElementById("notes-content");
  var notesClose = document.getElementById("notes-close");
  var gridOverlay = document.getElementById("grid-overlay");
  var gridTitle = document.getElementById("grid-title");
  var gridBody = document.getElementById("grid-body");
  var gridClose = document.getElementById("grid-close");
  var toast = document.getElementById("toast");

  var fontBaseUrl = chrome.runtime.getURL("fonts/");

  function fitStage() {
    var rect = stageWrap.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    var scale = Math.min(rect.width / DESIGN_W, rect.height / DESIGN_H);
    var left = (rect.width - DESIGN_W * scale) / 2;
    var top = (rect.height - DESIGN_H * scale) / 2;
    stage.style.transform = "translate(" + left + "px," + top + "px) scale(" + scale + ")";
  }

  function showToast(msg) {
    if (!toast) return;
    toast.textContent = msg;
    toast.hidden = false;
  }

  function hideToast() {
    if (!toast) return;
    toast.hidden = true;
  }

  function fetchTextAsset(relPath) {
    return fetch(chrome.runtime.getURL(relPath))
      .then(function (res) {
        if (!res.ok) throw new Error("Failed to load " + relPath + " (" + res.status + ")");
        return res.text();
      })
      .catch(function (err) {
        console.warn("[SlidesPlayer]", err);
        return "";
      });
  }

  function ensureVendorAssetsForDeck(parsedDeck) {
    if (!Runtime) return Promise.resolve({});
    var needed = {
      chart: false,
      lucide: false,
      rough: false,
      mermaid: false,
      katex: false,
      hljs: false
    };
    for (var i = 0; i < parsedDeck.slides.length; i++) {
      var t = Runtime.detectSlideTools(parsedDeck.slides[i].raw, parsedDeck.deckHead);
      if (t.chart) needed.chart = true;
      if (t.lucide) needed.lucide = true;
      if (t.rough) needed.rough = true;
      if (t.mermaid) needed.mermaid = true;
      if (t.katex) needed.katex = true;
      if (t.hljs) needed.hljs = true;
    }

    var tasks = [];
    function queue(key, relPath, transform) {
      if (vendorAssets[key]) return;
      tasks.push(fetchTextAsset(relPath).then(function (text) {
        vendorAssets[key] = transform ? transform(text) : text;
      }));
    }

    if (needed.chart) queue("chart", "vendor/chart.umd.min.js");
    if (needed.lucide) queue("lucide", "vendor/lucide.min.js");
    if (needed.rough) queue("rough", "vendor/rough.js");
    if (needed.mermaid) queue("mermaid", "vendor/mermaid.min.js");
    if (needed.katex) {
      var katexFontBase = chrome.runtime.getURL("vendor/katex-fonts/");
      queue("katexJs", "vendor/katex.min.js");
      queue("katexAutoRender", "vendor/katex-auto-render.min.js");
      queue("katexCss", "vendor/katex.min.css", function (css) {
        return css.replace(/url\((['"]?)fonts\//g, "url($1" + katexFontBase);
      });
    }
    if (needed.hljs) {
      queue("hljsJs", "vendor/highlight.min.js");
      queue("hljsDarkCss", "vendor/highlight-dark.min.css");
      queue("hljsLightCss", "vendor/highlight-default.min.css");
    }

    return Promise.all(tasks).then(function () { return vendorAssets; });
  }

  function compileSlide(slideIndex, printMode) {
    var slide = deck.slides[slideIndex];
    if (!slide) return "";
    if (!Runtime) return slide.html || "";
    return Runtime.compileSlideDocument({
      slide: slide,
      deckHead: deck.deckHead,
      fontBaseUrl: fontBaseUrl,
      vendorAssets: vendorAssets,
      mode: "extension",
      printMode: !!printMode,
      slideIndex: slideIndex,
      totalSlides: deck.slides.length
    });
  }

  function postToFrame(targetFrame, msg) {
    if (!targetFrame || !targetFrame.contentWindow) return;
    try {
      targetFrame.contentWindow.postMessage(msg, "*");
    } catch (_) {}
  }

  function renderSlide() {
    var total = deck.slides.length;
    if (total === 0) {
      counter.textContent = "0 / 0";
      progressBar.style.width = "0%";
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      gridBtn.disabled = true;
      printBtn.disabled = true;
      downloadBtn.disabled = true;
      return;
    }
    if (idx < 0) idx = 0;
    if (idx > total - 1) idx = total - 1;

    counter.textContent = (idx + 1) + " / " + total;
    progressBar.style.width = ((idx + 1) / total * 100) + "%";
    prevBtn.disabled = idx <= 0;
    nextBtn.disabled = idx >= total - 1;
    gridBtn.disabled = false;
    printBtn.disabled = false;
    downloadBtn.disabled = false;
    notesContent.textContent = deck.slides[idx].notes || "No speaker notes for this slide.";

    if (!stageSandboxReady || !deckLoaded) return;
    postToFrame(frame, { type: "render", html: compileSlide(idx, false) });
    if (loading) loading.hidden = true;
  }

  function go(delta) {
    var next = idx + delta;
    if (next < 0 || next >= deck.slides.length) return false;
    idx = next;
    renderSlide();
    return true;
  }

  function jumpTo(n) {
    if (n < 1 || n > deck.slides.length) return false;
    idx = n - 1;
    renderSlide();
    return true;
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

  function showControls() {
    controls.classList.remove("fade");
    hint.classList.remove("fade");
    if (fadeTimer) clearTimeout(fadeTimer);
    fadeTimer = setTimeout(function () {
      if (!notesOpen && !gridOpen) {
        controls.classList.add("fade");
        hint.classList.add("fade");
      }
    }, 2400);
  }

  function toggleNotes(force) {
    if (notesBtn.hidden) return;
    notesOpen = typeof force === "boolean" ? force : !notesOpen;
    notesDrawer.hidden = !notesOpen;
    notesBtn.classList.toggle("active", notesOpen);
    if (notesOpen) showControls();
  }

  function ensureGridFrame() {
    if (gridFrame) return gridFrame;
    gridSandboxReady = false;
    gridFrame = document.createElement("iframe");
    gridFrame.id = "grid-frame";
    gridFrame.src = "slides-sandbox.html";
    gridBody.textContent = "";
    gridBody.appendChild(gridFrame);
    return gridFrame;
  }

  function openGrid() {
    if (!deck.slides.length) return;
    gridOpen = true;
    gridOverlay.hidden = false;
    gridBtn.classList.add("active");
    gridTitle.textContent = deckTitle + " (" + deck.slides.length + ")";

    var items = deck.slides.map(function (s, i) {
      return {
        title: s.title || ("Slide " + (i + 1)),
        html: compileSlide(i, true)
      };
    });
    pendingGridPayload = { type: "grid", slides: items, currentIndex: idx };

    ensureGridFrame();
    if (gridSandboxReady) {
      postToFrame(gridFrame, pendingGridPayload);
      pendingGridPayload = null;
    }
  }

  function closeGrid() {
    gridOpen = false;
    gridOverlay.hidden = true;
    gridBtn.classList.remove("active");
    pendingGridPayload = null;
  }

  function toggleGrid() {
    if (gridOpen) closeGrid();
    else openGrid();
  }

  function printDeck() {
    if (printing || !deck.slides.length || !stageSandboxReady) return;
    printing = true;
    showToast("Preparing PDF print…");
    var htmlList = deck.slides.map(function (_s, i) {
      return compileSlide(i, true);
    });
    postToFrame(frame, { type: "print", slides: htmlList });
  }

  function downloadStandalone() {
    if (!rawDeck || !Runtime) return;
    var standalone = Runtime.buildStandalonePlayerHtml(rawDeck, deckTitle);
    var safeName = String(deckTitle || "slides")
      .replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, "")
      .trim() || "slides";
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

  function handleKeyAction(key) {
    if (key === "Escape") {
      if (gridOpen) { closeGrid(); return true; }
      if (notesOpen) { toggleNotes(false); return true; }
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen();
        return true;
      }
      return false;
    }
    if (key === "g" || key === "G") { toggleGrid(); return true; }
    if (key === "n" || key === "N") { toggleNotes(); return true; }
    if (key === "p" || key === "P") { printDeck(); return true; }
    if (key === "f" || key === "F") { toggleFullscreen(); return true; }
    if (gridOpen) return false;
    if (key === "ArrowLeft" || key === "PageUp") return go(-1);
    if (key === "ArrowRight" || key === "PageDown" || key === " ") return go(1);
    if (key === "Home") return jumpTo(1);
    if (key === "End") return jumpTo(deck.slides.length);
    if (/^[1-9]$/.test(key)) return jumpTo(parseInt(key, 10));
    return false;
  }

  prevBtn.addEventListener("click", function () { go(-1); showControls(); });
  nextBtn.addEventListener("click", function () { go(1); showControls(); });
  gridBtn.addEventListener("click", toggleGrid);
  gridClose.addEventListener("click", closeGrid);
  notesBtn.addEventListener("click", function () { toggleNotes(); });
  notesClose.addEventListener("click", function () { toggleNotes(false); });
  printBtn.addEventListener("click", printDeck);
  downloadBtn.addEventListener("click", downloadStandalone);
  fsBtn.addEventListener("click", toggleFullscreen);

  document.addEventListener("fullscreenchange", function () {
    fsBtn.classList.toggle("active", !!document.fullscreenElement);
  });

  document.addEventListener("keydown", function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === " " && document.activeElement && document.activeElement.tagName === "BUTTON") return;
    if (handleKeyAction(e.key)) e.preventDefault();
  });

  document.addEventListener("mousemove", function (e) {
    if (e.clientY > window.innerHeight - 180) showControls();
  });

  window.addEventListener("message", function (e) {
    var fromStage = e.source === frame.contentWindow;
    var fromGrid = gridFrame && e.source === gridFrame.contentWindow;
    if (!fromStage && !fromGrid) return;
    var msg = e.data;
    if (!msg || msg.__bmSandbox !== true) return;

    if (msg.type === "sandbox-ready") {
      if (fromStage) {
        stageSandboxReady = true;
        if (deckLoaded) renderSlide();
      } else if (fromGrid) {
        gridSandboxReady = true;
        if (pendingGridPayload) {
          postToFrame(gridFrame, pendingGridPayload);
          pendingGridPayload = null;
        }
      }
      return;
    }

    if (msg.type === "keydown") {
      handleKeyAction(msg.key);
    } else if (msg.type === "mousemove" && msg.ratioY > 0.78) {
      showControls();
    } else if (msg.type === "select-slide" && typeof msg.index === "number") {
      idx = msg.index;
      closeGrid();
      renderSlide();
    } else if (msg.type === "close-grid") {
      closeGrid();
    } else if (msg.type === "print-done") {
      printing = false;
      hideToast();
    }
  });

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(fitStage).observe(stageWrap);
  } else {
    window.addEventListener("resize", fitStage);
  }

  function loadSlides(raw, titleOverride) {
    rawDeck = String(raw || "");
    if (Runtime) {
      deck = Runtime.parseSlidesDeck(rawDeck);
    } else {
      var fallbackSlides = rawDeck.split(/\n?=== SLIDE \d+ ===\n?/).filter(Boolean);
      deck = {
        deckHead: "",
        title: titleOverride || "AI Slides",
        slides: fallbackSlides.map(function (html, i) {
          return { index: i, raw: html, html: html, notes: "", title: "Slide " + (i + 1), isFullDoc: true };
        })
      };
    }

    deckTitle = String(titleOverride || deck.title || "AI Slides").trim() || "AI Slides";
    document.title = deckTitle;

    var hasNotes = deck.slides.some(function (s) { return !!s.notes; });
    notesBtn.hidden = !hasNotes;
    hint.textContent = hasNotes
      ? "← → Space · G grid · N notes · P print · F fullscreen"
      : "← → Space · G grid · P print · F fullscreen";

    if (deck.slides.length === 0) {
      if (loading) {
        loading.hidden = false;
        loading.textContent = "No slides found";
      }
      renderSlide();
      return;
    }

    assetsPromise = ensureVendorAssetsForDeck(deck);
    assetsPromise.then(function () {
      deckLoaded = true;
      idx = 0;
      renderSlide();
    });
  }

  chrome.storage.session.get(["slidesHtml", "slidesTitle"], function (result) {
    if (result && result.slidesHtml) {
      var title = typeof result.slidesTitle === "string" ? result.slidesTitle : "";
      loadSlides(result.slidesHtml, title);
      chrome.storage.session.remove(["slidesHtml", "slidesTitle"]);
    } else {
      renderSlide();
      if (loading) loading.textContent = "No slides found";
    }
  });

  fitStage();
  showControls();
})();
