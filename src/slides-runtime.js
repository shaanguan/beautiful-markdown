(function (root) {
  "use strict";

  var CDN_URLS = {
    chart: "https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js",
    lucide: "https://cdn.jsdelivr.net/npm/lucide@0.469.0/dist/umd/lucide.min.js",
    rough: "https://cdn.jsdelivr.net/npm/roughjs@4.6.6/bundled/rough.js",
    mermaid: "https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.min.js",
    katexJs: "https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js",
    katexAutoRender: "https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js",
    katexCss: "https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css",
    hljsJs: "https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.10.0/highlight.min.js",
    hljsDarkCss: "https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.10.0/styles/github-dark.min.css",
    hljsLightCss: "https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.10.0/styles/github.min.css"
  };

  var DELIM_RE = /^[ \t]*===[ \t]*(?:DECK|SLIDE[ \t]+\d+)[ \t]*===[ \t]*$/im;
  var SLIDE_DELIM_GLOBAL_RE = /^[ \t]*===[ \t]*SLIDE[ \t]+\d+[ \t]*===[ \t]*$/gim;
  var SPLIT_DELIM_RE = /^[ \t]*===[ \t]*(DECK|SLIDE[ \t]+\d+)[ \t]*===[ \t]*$/gim;
  var DesignPrimitives = root.BaselineDesignPrimitives || null;

  function getDesignPrimitives() {
    return DesignPrimitives || root.BaselineDesignPrimitives || null;
  }

  function safeInlineScript(code) {
    return String(code || "").replace(/<\/(script)/gi, "<\\/$1");
  }

  function safeInlineStyle(css) {
    return String(css || "").replace(/<\/(style)/gi, "<\\/$1");
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function decodeEntities(str) {
    return String(str || "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#(\d+);/g, function (_m, n) {
        var code = parseInt(n, 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      })
      .replace(/&#x([0-9a-f]+);/gi, function (_m, h) {
        var code = parseInt(h, 16);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      });
  }

  function stripFences(raw) {
    var text = String(raw || "").replace(/^\uFEFF/, "").trim();
    var fence = text.match(/^```(?:html|markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/i);
    if (fence) return fence[1].trim();
    // Handle case where model emitted a brief note before an opening fenced block.
    var innerFence = text.match(/^[\s\S]{0,400}?```(?:html)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/i);
    if (innerFence && /===\s*(?:DECK|SLIDE\s+\d+)\s*===/i.test(innerFence[1])) {
      return innerFence[1].trim();
    }
    return text;
  }

  function looksLikeSlides(raw, editorialMode) {
    if (editorialMode === "slides") return true;
    var text = stripFences(raw);
    if (!text) return false;
    if (DELIM_RE.test(text)) return true;
    var sectionMatches = text.match(/<section\b[^>]*class\s*=\s*["'][^"']*\bslide\b[^"']*["']/gi);
    return !!(sectionMatches && sectionMatches.length >= 2);
  }

  function countStreamedSlides(raw) {
    if (!raw) return 0;
    var m = String(raw).match(SLIDE_DELIM_GLOBAL_RE);
    return m ? m.length : 0;
  }

  function extractNotes(html) {
    var notesParts = [];
    var re = /<aside\b[^>]*class\s*=\s*["'][^"']*\bnotes\b[^"']*["'][^>]*>([\s\S]*?)<\/aside>/gi;
    var match;
    while ((match = re.exec(html)) !== null) {
      var body = match[1]
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(?:p|div|li|h[1-6]|blockquote)>/gi, "\n")
        .replace(/<li\b[^>]*>/gi, "• ")
        .replace(/<[^>]+>/g, "");
      var cleaned = decodeEntities(body)
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      if (cleaned) notesParts.push(cleaned);
    }
    return notesParts.join("\n\n");
  }

  function extractHeadingTitle(html) {
    var m = String(html || "").match(/<(h[1-3])\b[^>]*>([\s\S]*?)<\/\1>/i);
    if (!m) return "";
    var text = decodeEntities(m[2].replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
    if (text.length > 60) return text.slice(0, 59).trimEnd() + "…";
    return text;
  }

  function extractDocTitle(headHtml, fallbackHtml) {
    var m = String(headHtml || "").match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    if (m) {
      var t = decodeEntities(m[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
      if (t) return t;
    }
    return extractHeadingTitle(fallbackHtml) || "AI Slides";
  }

  function extractBalancedSections(html) {
    var sections = [];
    var openRe = /<section\b[^>]*class\s*=\s*["'][^"']*\bslide\b[^"']*["'][^>]*>/gi;
    var tagRe = /<\/?section\b[^>]*>/gi;
    var match;
    while ((match = openRe.exec(html)) !== null) {
      var start = match.index;
      var depth = 1;
      tagRe.lastIndex = openRe.lastIndex;
      var tagMatch;
      var end = -1;
      while ((tagMatch = tagRe.exec(html)) !== null) {
        var tag = tagMatch[0];
        if (tag.charAt(1) === "/") {
          depth -= 1;
          if (depth === 0) {
            end = tagRe.lastIndex;
            break;
          }
        } else if (!/\/\s*>$/.test(tag)) {
          depth += 1;
        }
      }
      if (end > start) {
        sections.push(html.slice(start, end));
        openRe.lastIndex = end;
      }
    }
    return sections;
  }

  function extractHeadInner(docHtml) {
    var m = String(docHtml || "").match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
    if (!m) return "";
    return m[1]
      .replace(/<meta\b[^>]*(?:charset|viewport)[^>]*>/gi, "")
      .trim();
  }

  function parseSlidesDeck(raw) {
    var text = stripFences(raw);
    if (!text) {
      return { deckHead: "", title: "AI Slides", slides: [] };
    }

    var firstDelim = text.search(DELIM_RE);
    if (firstDelim >= 0) {
      var trimmed = text.slice(firstDelim);
      var deckHead = "";
      var slides = [];
      var parts = [];
      var m;
      SPLIT_DELIM_RE.lastIndex = 0;
      var matches = [];
      while ((m = SPLIT_DELIM_RE.exec(trimmed)) !== null) {
        matches.push({
          label: m[1].toUpperCase(),
          start: m.index,
          contentStart: SPLIT_DELIM_RE.lastIndex
        });
      }
      for (var i = 0; i < matches.length; i++) {
        var cur = matches[i];
        var contentEnd = i + 1 < matches.length ? matches[i + 1].start : trimmed.length;
        var body = trimmed.slice(cur.contentStart, contentEnd).trim();
        // Strip accidental trailing closing fence on the last block
        body = body.replace(/\r?\n```[ \t]*$/, "").trim();
        parts.push({ label: cur.label, body: body });
      }
      for (var j = 0; j < parts.length; j++) {
        var part = parts[j];
        if (part.label === "DECK") {
          deckHead += (deckHead ? "\n" : "") + part.body;
        } else if (part.body) {
          var isFullDoc = /^\s*(?:<!doctype\b|<html\b)/i.test(part.body);
          slides.push({
            index: slides.length,
            raw: part.body,
            html: part.body,
            notes: extractNotes(part.body),
            title: extractHeadingTitle(part.body) || ("Slide " + (slides.length + 1)),
            isFullDoc: isFullDoc
          });
        }
      }
      var deckTitle = extractDocTitle(deckHead, slides[0] ? slides[0].html : "");
      return { deckHead: deckHead, title: deckTitle, slides: slides };
    }

    // Fallback: single HTML document containing multiple <section class="slide">
    var sections = extractBalancedSections(text);
    if (sections.length >= 2) {
      var head = extractHeadInner(text);
      // Extract trailing inline <script> tags outside sections so interactive decks keep working.
      var parsedSlides = sections.map(function (sec, idx) {
        return {
          index: idx,
          raw: sec,
          html: sec,
          notes: extractNotes(sec),
          title: extractHeadingTitle(sec) || ("Slide " + (idx + 1)),
          isFullDoc: false
        };
      });
      return {
        deckHead: head,
        title: extractDocTitle(head, parsedSlides[0].html),
        slides: parsedSlides
      };
    }

    // Single HTML document fallback
    var singleIsFull = /^\s*(?:<!doctype\b|<html\b)/i.test(text);
    return {
      deckHead: singleIsFull ? extractHeadInner(text) : "",
      title: extractDocTitle(text, text),
      slides: [{
        index: 0,
        raw: text,
        html: text,
        notes: extractNotes(text),
        title: extractHeadingTitle(text) || "Slide 1",
        isFullDoc: singleIsFull
      }]
    };
  }

  function parseStreamingSlidesDeck(raw, isFinal) {
    var text = stripFences(raw);
    if (!text) {
      return {
        deckHead: "",
        deckHeadComplete: !!isFinal,
        title: "AI Slides",
        slides: [],
        readySlides: [],
        totalDetected: 0,
        hasActiveStreamingSlide: false
      };
    }

    var firstDelim = text.search(DELIM_RE);
    if (firstDelim >= 0) {
      var trimmed = text.slice(firstDelim);
      var deckHead = "";
      var hasDeckBlock = false;
      var slideBlocks = [];
      var m;
      SPLIT_DELIM_RE.lastIndex = 0;
      var matches = [];
      while ((m = SPLIT_DELIM_RE.exec(trimmed)) !== null) {
        matches.push({
          label: m[1].toUpperCase(),
          start: m.index,
          contentStart: SPLIT_DELIM_RE.lastIndex
        });
      }
      for (var i = 0; i < matches.length; i++) {
        var cur = matches[i];
        var contentEnd = i + 1 < matches.length ? matches[i + 1].start : trimmed.length;
        var body = trimmed.slice(cur.contentStart, contentEnd).trim();
        body = body.replace(/\r?\n```[ \t]*$/, "").trim();
        if (cur.label === "DECK") {
          hasDeckBlock = true;
          deckHead += (deckHead ? "\n" : "") + body;
        } else {
          slideBlocks.push({ label: cur.label, body: body });
        }
      }

      var deckHeadComplete = !hasDeckBlock || slideBlocks.length > 0 || !!isFinal;
      var slides = [];
      for (var j = 0; j < slideBlocks.length; j++) {
        var sb = slideBlocks[j];
        var isLastBlock = j === slideBlocks.length - 1;
        var complete = !isLastBlock || !!isFinal;
        if (!sb.body && !complete) continue;
        if (!sb.body && complete) continue;
        var isFullDoc = /^\s*(?:<!doctype\b|<html\b)/i.test(sb.body);
        slides.push({
          index: slides.length,
          raw: sb.body,
          html: sb.body,
          notes: extractNotes(sb.body),
          title: extractHeadingTitle(sb.body) || ("Slide " + (slides.length + 1)),
          isFullDoc: isFullDoc,
          complete: complete
        });
      }

      var readySlides = slides.filter(function (s) { return s.complete; });
      var totalDetected = slideBlocks.length;
      var hasActiveStreamingSlide = !isFinal && slideBlocks.length > 0;
      var deckTitle = extractDocTitle(deckHead, readySlides[0] ? readySlides[0].html : (slides[0] ? slides[0].html : ""));
      return {
        deckHead: deckHead,
        deckHeadComplete: deckHeadComplete,
        title: deckTitle,
        slides: slides,
        readySlides: readySlides,
        totalDetected: totalDetected,
        hasActiveStreamingSlide: hasActiveStreamingSlide
      };
    }

    // Fallback: model emitted <section class="slide">...</section> without delimiters
    var sections = extractBalancedSections(text);
    if (sections.length > 0) {
      var head = extractHeadInner(text);
      var parsedSlides = sections.map(function (sec, idx) {
        return {
          index: idx,
          raw: sec,
          html: sec,
          notes: extractNotes(sec),
          title: extractHeadingTitle(sec) || ("Slide " + (idx + 1)),
          isFullDoc: false,
          complete: true
        };
      });
      return {
        deckHead: head,
        deckHeadComplete: true,
        title: extractDocTitle(head, parsedSlides[0].html),
        slides: parsedSlides,
        readySlides: parsedSlides,
        totalDetected: parsedSlides.length,
        hasActiveStreamingSlide: !isFinal
      };
    }

    return {
      deckHead: "",
      deckHeadComplete: !!isFinal,
      title: "AI Slides",
      slides: [],
      readySlides: [],
      totalDetected: 0,
      hasActiveStreamingSlide: !isFinal
    };
  }

  function detectSlideTools(slideRaw, deckHead) {
    var s = String(slideRaw || "");
    var d = String(deckHead || "");
    void d;
    return {
      chart: /<canvas\b|\bnew\s+Chart\s*\(|\bChart\.(defaults|register)\b/i.test(s),
      lucide: /data-lucide\s*=|\blucide\.createIcons\b/i.test(s),
      rough: /\brough\.(svg|canvas|generator)\b/i.test(s),
      mermaid: /class\s*=\s*["'][^"']*\bmermaid\b|\bmermaid\.(initialize|run|render)\b/i.test(s),
      katex: /data-math|\$\$[\s\S]+?\$\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]|\bkatex\.render/i.test(s),
      hljs: /<pre\b[^>]*>\s*<code\b|\bhljs\.highlight/i.test(s)
    };
  }

  function parseColorLuminance(colorStr) {
    if (!colorStr) return null;
    var s = String(colorStr).trim().toLowerCase();
    var r, g, b;
    var hex3 = s.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i);
    var hex6 = s.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})(?:[0-9a-f]{2})?$/i);
    var rgb = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (hex3) {
      r = parseInt(hex3[1] + hex3[1], 16) / 255;
      g = parseInt(hex3[2] + hex3[2], 16) / 255;
      b = parseInt(hex3[3] + hex3[3], 16) / 255;
    } else if (hex6) {
      r = parseInt(hex6[1], 16) / 255;
      g = parseInt(hex6[2], 16) / 255;
      b = parseInt(hex6[3], 16) / 255;
    } else if (rgb) {
      r = Math.min(255, parseInt(rgb[1], 10)) / 255;
      g = Math.min(255, parseInt(rgb[2], 10)) / 255;
      b = Math.min(255, parseInt(rgb[3], 10)) / 255;
    } else {
      return null;
    }
    var toLin = function (c) {
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
  }

  function findBgColorInSource(source) {
    if (!source) return null;
    var s = String(source);
    // Prioritize explicit custom background variables (--bg, --bg-primary, --canvas, --surface-bg)
    var varMatch = s.match(/--(?:bg|bg-primary|background|canvas|surface-bg)\s*:\s*(#[0-9a-f]{3,8}|rgba?\([^)]+\))/i);
    if (varMatch) return varMatch[1];
    // Then look at body / html / .slide background rules
    var ruleRe = /(?:^|[}\s,])(?:html|body|\.slide)\s*(?:,[^{]*)?\{([^}]*)\}/gi;
    var rule;
    while ((rule = ruleRe.exec(s)) !== null) {
      var bgMatch = rule[1].match(/background(?:-color)?\s*:\s*[^;]*?(#[0-9a-f]{3,8}|rgba?\([^)]+\))/i);
      if (bgMatch) return bgMatch[1];
    }
    // Inline style on <section class="slide" style="background: ...">
    var inlineMatch = s.match(/<section\b[^>]*class\s*=\s*["'][^"']*\bslide\b[^>]*style\s*=\s*["'][^"']*background(?:-color)?\s*:\s*[^;'"]*?(#[0-9a-f]{3,8}|rgba?\([^)]+\))/i);
    if (inlineMatch) return inlineMatch[1];
    return null;
  }

  function isDarkPalette(deckHead, slideRaw) {
    var slideBg = findBgColorInSource(slideRaw);
    var slideLum = parseColorLuminance(slideBg);
    if (slideLum !== null) return slideLum < 0.45;
    var deckBg = findBgColorInSource(deckHead);
    var deckLum = parseColorLuminance(deckBg);
    if (deckLum !== null) return deckLum < 0.45;
    return false;
  }

  function buildFontFaceCss(fontBaseUrl) {
    if (!fontBaseUrl) return "";
    var base = fontBaseUrl.endsWith("/") ? fontBaseUrl : fontBaseUrl + "/";
    return (
      "@font-face{font-family:'AlibabaPuHuiTi';src:url('" + base + "AlibabaPuHuiTi-3-55-Regular.woff2') format('woff2');font-weight:400;font-style:normal;font-display:swap;}\n" +
      "@font-face{font-family:'AlibabaPuHuiTi';src:url('" + base + "AlibabaPuHuiTi-3-65-Medium.woff2') format('woff2');font-weight:500;font-style:normal;font-display:swap;}\n" +
      "@font-face{font-family:'AlibabaPuHuiTi';src:url('" + base + "AlibabaPuHuiTi-3-85-Bold.woff2') format('woff2');font-weight:700;font-style:normal;font-display:swap;}\n"
    );
  }

  function buildBaseStageCss(fontBaseUrl, printMode) {
    var css = buildFontFaceCss(fontBaseUrl) +
      "*,*::before,*::after{box-sizing:border-box;}\n" +
      "html,body{margin:0;padding:0;width:1280px;height:720px;overflow:hidden;position:relative;}\n" +
      "body{font-family:'AlibabaPuHuiTi','PingFang SC','Noto Sans SC','Hiragino Sans GB','Microsoft YaHei',system-ui,-apple-system,sans-serif;text-rendering:optimizeLegibility;-webkit-font-smoothing:antialiased;}\n" +
      ".slide{width:1280px;height:720px;position:relative;overflow:hidden;}\n" +
      "aside.notes,.notes{display:none!important;}\n" +
      ".hljs{background:transparent!important;padding:0!important;}\n" +
      ".bm-fitted-nobg{background-color:transparent!important;background-image:none!important;}\n" +
      ".bm-fitted-nobg::before{display:none!important;}\n";
    if (printMode) {
      css += "*,*::before,*::after{animation-duration:0.001ms!important;animation-delay:0ms!important;transition-duration:0.001ms!important;}\n";
    }
    return css;
  }

  function buildToolkitsMarkup(tools, options) {
    var mode = options.mode === "extension" ? "extension" : "standalone";
    var vendor = options.vendorAssets || {};
    var isDark = !!options.isDark;
    var printMode = !!options.printMode;
    var parts = [];

    if (mode === "extension") {
      if (tools.katex && vendor.katexCss) {
        parts.push("<style>" + safeInlineStyle(vendor.katexCss) + "</style>");
      }
      if (tools.hljs) {
        var hCss = isDark ? vendor.hljsDarkCss : vendor.hljsLightCss;
        if (hCss) parts.push("<style>" + safeInlineStyle(hCss) + "</style>");
      }
      if (tools.chart && vendor.chart) {
        parts.push("<script>" + safeInlineScript(vendor.chart) + "</script>");
        if (printMode) {
          parts.push("<script>if(window.Chart){window.Chart.defaults.animation=false;}</script>");
        }
      }
      if (tools.lucide && vendor.lucide) {
        parts.push("<script>" + safeInlineScript(vendor.lucide) + "</script>");
      }
      if (tools.rough && vendor.rough) {
        parts.push("<script>" + safeInlineScript(vendor.rough) + "</script>");
      }
      if (tools.mermaid && vendor.mermaid) {
        parts.push("<script>" + safeInlineScript(vendor.mermaid) + "</script>");
      }
      if (tools.katex && vendor.katexJs) {
        parts.push("<script>" + safeInlineScript(vendor.katexJs) + "</script>");
      }
      if (tools.katex && vendor.katexAutoRender) {
        parts.push("<script>" + safeInlineScript(vendor.katexAutoRender) + "</script>");
      }
      if (tools.hljs && vendor.hljsJs) {
        parts.push("<script>" + safeInlineScript(vendor.hljsJs) + "</script>");
      }
    } else {
      if (tools.katex) {
        parts.push('<link rel="stylesheet" href="' + CDN_URLS.katexCss + '"/>');
      }
      if (tools.hljs) {
        parts.push('<link rel="stylesheet" href="' + (isDark ? CDN_URLS.hljsDarkCss : CDN_URLS.hljsLightCss) + '"/>');
      }
      if (tools.chart) {
        parts.push('<script src="' + CDN_URLS.chart + '"></script>');
        if (printMode) {
          parts.push("<script>if(window.Chart){window.Chart.defaults.animation=false;}</script>");
        }
      }
      if (tools.lucide) {
        parts.push('<script src="' + CDN_URLS.lucide + '"></script>');
      }
      if (tools.rough) {
        parts.push('<script src="' + CDN_URLS.rough + '"></script>');
      }
      if (tools.mermaid) {
        parts.push('<script src="' + CDN_URLS.mermaid + '"></script>');
      }
      if (tools.katex) {
        parts.push('<script src="' + CDN_URLS.katexJs + '"></script>');
        parts.push('<script src="' + CDN_URLS.katexAutoRender + '"></script>');
      }
      if (tools.hljs) {
        parts.push('<script src="' + CDN_URLS.hljsJs + '"></script>');
      }
    }
    return parts.join("\n");
  }

  function buildRuntimeGlueScript(printMode, isDarkHint) {
    var code = "(function(){\n" +
      "var PRINT_MODE=" + (printMode ? "true" : "false") + "||!!window.__BM_PRINT_MODE__;\n" +
      "var DARK_HINT=" + (isDarkHint ? "true" : "false") + ";\n" +
      "function parseLum(c){\n" +
      "  if(!c)return null;\n" +
      "  var m=String(c).match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([0-9.]+))?\\)/i);\n" +
      "  if(!m)return null;\n" +
      "  if(m[4]!==undefined&&parseFloat(m[4])<0.05)return null;\n" +
      "  var lin=function(v){v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);};\n" +
      "  return 0.2126*lin(+m[1])+0.7152*lin(+m[2])+0.0722*lin(+m[3]);\n" +
      "}\n" +
      "function detectDark(){\n" +
      "  try{\n" +
      "    var r=document.querySelector('.slide')||document.body;\n" +
      "    var l=parseLum(getComputedStyle(r).backgroundColor);\n" +
      "    if(l!==null)return l<0.45;\n" +
      "    l=parseLum(getComputedStyle(document.body).backgroundColor);\n" +
      "    if(l!==null)return l<0.45;\n" +
      "  }catch(_){}\n" +
      "  return DARK_HINT;\n" +
      "}\n" +
      "function initTools(){\n" +
      "  try{if(window.lucide&&typeof window.lucide.createIcons==='function'){window.lucide.createIcons();}}catch(e){console.warn('[Slides] lucide:',e);}\n" +
      "  try{if(window.hljs&&typeof window.hljs.highlightElement==='function'){" +
      "    var blocks=document.querySelectorAll('pre code:not(.hljs)');" +
      "    for(var i=0;i<blocks.length;i++){window.hljs.highlightElement(blocks[i]);}" +
      "  }}catch(e){console.warn('[Slides] hljs:',e);}\n" +
      "  try{if(typeof window.renderMathInElement==='function'){" +
      "    window.renderMathInElement(document.body,{delimiters:[{left:'$$',right:'$$',display:true},{left:'\\\\[',right:'\\\\]',display:true},{left:'\\\\(',right:'\\\\)',display:false}],throwOnError:false});" +
      "  }}catch(e){console.warn('[Slides] katex:',e);}\n" +
      "  try{if(window.mermaid&&typeof window.mermaid.initialize==='function'){" +
      "    var nodes=document.querySelectorAll('.mermaid:not([data-processed])');" +
      "    if(nodes.length){" +
      "      window.mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:detectDark()?'dark':'neutral',fontFamily:'inherit'});" +
      "      if(typeof window.mermaid.run==='function'){var p=window.mermaid.run({querySelector:'.mermaid:not([data-processed])'});if(p&&typeof p.catch==='function'){p.catch(function(err){console.warn('[Slides] mermaid:',err);});}}" +
      "    }" +
      "  }}catch(e){console.warn('[Slides] mermaid:',e);}\n" +
      "}\n" +
      "function autoFit(){\n" +
      "  try{\n" +
      "    var root=document.querySelector('.slide')||document.querySelector('body > section')||document.body;\n" +
      "    if(!root)return;\n" +
      "    var prevT=root.style.transform;var prevH=root.style.height;var prevOv=root.style.overflow;\n" +
      "    var wasFitted=root.getAttribute('data-bm-fitted')==='1';\n" +
      "    if(wasFitted){root.style.transform='';root.style.height='auto';root.style.overflow='visible';root.classList.remove('bm-fitted-nobg');}\n" +
      "    var sw=Math.max(root.scrollWidth||0,document.documentElement.scrollWidth||0);\n" +
      "    var sh=Math.max(root.scrollHeight||0,document.body.scrollHeight||0);\n" +
      "    if(sh<=724&&sw<=1284){\n" +
      "      if(wasFitted){root.style.transform=prevT;root.style.height=prevH;root.style.overflow=prevOv;if(root!==document.body)root.classList.add('bm-fitted-nobg');}\n" +
      "      return;\n" +
      "    }\n" +
      "    var cs=getComputedStyle(root);\n" +
      "    var bgCol=cs.backgroundColor;\n" +
      "    var bgImg=cs.backgroundImage;\n" +
      "    if(bgCol&&bgCol!=='rgba(0, 0, 0, 0)'&&bgCol!=='transparent'){\n" +
      "      document.documentElement.style.backgroundColor=bgCol;\n" +
      "      if(root!==document.body)document.body.style.backgroundColor=bgCol;\n" +
      "    }\n" +
      "    if(bgImg&&bgImg!=='none'){\n" +
      "      document.documentElement.style.backgroundImage=bgImg;\n" +
      "      if(root!==document.body){document.body.style.backgroundImage=bgImg;document.body.style.backgroundRepeat=cs.backgroundRepeat;document.body.style.backgroundSize=cs.backgroundSize;}\n" +
      "    }\n" +
      "    if(root!==document.body){root.classList.add('bm-fitted-nobg');}\n" +
      "    var scale=Math.max(0.76,Math.min(720/Math.max(sh,1),1280/Math.max(sw,1))*0.985);\n" +
      "    root.style.width='1280px';\n" +
      "    root.style.height='auto';\n" +
      "    root.style.overflow='visible';\n" +
      "    root.style.transformOrigin='top center';\n" +
      "    root.style.transform='scale('+scale.toFixed(4)+')';\n" +
      "    root.setAttribute('data-bm-fitted','1');\n" +
      "  }catch(e){console.warn('[Slides] autoFit:',e);}\n" +
      "}\n" +
      "function scheduleFit(){\n" +
      "  var run=function(){requestAnimationFrame(function(){requestAnimationFrame(autoFit);});};\n" +
      "  if(document.fonts&&document.fonts.ready){document.fonts.ready.then(run).catch(run);}else{run();}\n" +
      "  setTimeout(autoFit,450);\n" +
      "}\n" +
      "function boot(){\n" +
      "  initTools();\n" +
      "  if(document.readyState==='complete'){scheduleFit();}\n" +
      "  else{window.addEventListener('load',scheduleFit,{once:true});}\n" +
      "}\n" +
      "if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',boot,{once:true});}else{boot();}\n" +
      "if(!PRINT_MODE){\n" +
      "  var NAV={ArrowLeft:1,ArrowRight:1,PageUp:1,PageDown:1,Home:1,End:1,' ':1,f:1,F:1,g:1,G:1,n:1,N:1,p:1,P:1,Escape:1,'1':1,'2':1,'3':1,'4':1,'5':1,'6':1,'7':1,'8':1,'9':1};\n" +
      "  document.addEventListener('keydown',function(e){\n" +
      "    if(e.ctrlKey||e.metaKey||e.altKey)return;\n" +
      "    var t=e.target;\n" +
      "    if(t&&(t.tagName==='INPUT'||t.tagName==='TEXTAREA'||t.tagName==='SELECT'||t.isContentEditable))return;\n" +
      "    if(!NAV[e.key])return;\n" +
      "    e.preventDefault();\n" +
      "    try{window.parent.postMessage({__bmSlide:true,type:'keydown',key:e.key},'*');}catch(_){}\n" +
      "  });\n" +
      "  var lastMove=0;\n" +
      "  document.addEventListener('mousemove',function(e){\n" +
      "    var now=Date.now();\n" +
      "    if(now-lastMove<120)return;\n" +
      "    var ratio=e.clientY/720;\n" +
      "    if(ratio>0.78){\n" +
      "      lastMove=now;\n" +
      "      try{window.parent.postMessage({__bmSlide:true,type:'mousemove',ratioY:ratio},'*');}catch(_){}\n" +
      "    }\n" +
      "  });\n" +
      "}\n" +
      "})();";
    return "<script>\n" + safeInlineScript(code) + "\n</script>";
  }

  function rewriteFontPaths(html, fontBaseUrl) {
    if (!fontBaseUrl) return html;
    var base = fontBaseUrl.endsWith("/") ? fontBaseUrl : fontBaseUrl + "/";
    return String(html || "").replace(/\.\.\/fonts\//g, base);
  }

  function compileSlideDocument(options) {
    var opts = options || {};
    var slide = opts.slide || {};
    var rawHtml = typeof slide === "string" ? slide : (slide.html || slide.raw || "");
    var deckHead = String(opts.deckHead || "");
    var fontBaseUrl = opts.fontBaseUrl || "";
    var mode = opts.mode === "extension" ? "extension" : "standalone";
    var printMode = !!opts.printMode;
    var isFullDoc = !!(slide && slide.isFullDoc) || /^\s*(?:<!doctype\b|<html\b)/i.test(rawHtml);
    var dp = getDesignPrimitives();

    rawHtml = rewriteFontPaths(rawHtml, fontBaseUrl);
    deckHead = rewriteFontPaths(deckHead, fontBaseUrl);
    if (mode === "extension" && dp && typeof dp.sanitizeGeneratedHtmlForSandbox === "function") {
      rawHtml = dp.sanitizeGeneratedHtmlForSandbox(rawHtml);
      deckHead = dp.sanitizeGeneratedHtmlForSandbox(deckHead);
    }

    var tools = detectSlideTools(rawHtml, deckHead);
    var isDark = isDarkPalette(deckHead, rawHtml);
    var baseCss = buildBaseStageCss(fontBaseUrl, printMode);
    var primitivesCss = dp ? dp.buildDesignPrimitivesCss(opts.theme, { scope: "slides" }) : "";
    var cspMetaTag = (mode === "extension" && dp) ? dp.buildInnerSandboxCspMeta() : "";
    var primitivesTag = primitivesCss
      ? '<style id="bm-design-primitives">\n' + safeInlineStyle(primitivesCss) + "\n</style>\n"
      : "";
    var toolkits = buildToolkitsMarkup(tools, {
      mode: mode,
      vendorAssets: opts.vendorAssets,
      isDark: isDark,
      printMode: printMode
    });
    var glue = buildRuntimeGlueScript(printMode, isDark);

    if (isFullDoc) {
      var doc = rawHtml;
      var headInjection = '<style id="bm-base-stage">\n' + safeInlineStyle(baseCss) + "\n</style>\n" + primitivesTag + toolkits + "\n";
      if (/<head\b[^>]*>/i.test(doc)) {
        if (cspMetaTag) {
          var headOpen = doc.match(/<head\b[^>]*>/i);
          if (headOpen) {
            var afterHeadOpen = headOpen.index + headOpen[0].length;
            var charsetInDoc = doc.slice(afterHeadOpen).match(/^\s*<meta\b[^>]*charset[^>]*>/i);
            if (charsetInDoc) {
              var insPos = afterHeadOpen + charsetInDoc[0].length;
              doc = doc.slice(0, insPos) + "\n" + cspMetaTag + doc.slice(insPos);
            } else {
              doc = doc.slice(0, afterHeadOpen) + "\n" + cspMetaTag + doc.slice(afterHeadOpen);
            }
          }
        }
        var scriptInHead = doc.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
        if (scriptInHead && /<script\b/i.test(scriptInHead[1])) {
          doc = doc.replace(/(<head\b[^>]*>[\s\S]*?)(<script\b)/i, "$1" + headInjection + "$2");
        } else {
          doc = doc.replace(/<\/head>/i, headInjection + "</head>");
        }
      } else {
        doc = "<head>" + (cspMetaTag ? cspMetaTag + "\n" : "") + headInjection + "</head>" + doc;
      }
      if (/<\/body>/i.test(doc)) {
        doc = doc.replace(/<\/body>/i, glue + "\n</body>");
      } else {
        doc += "\n" + glue;
      }
      return doc;
    }

    var title = escapeHtml((slide && slide.title) || ("Slide " + ((opts.slideIndex || 0) + 1)));
    return "<!DOCTYPE html>\n" +
      '<html lang="zh-CN">\n<head>\n' +
      '<meta charset="UTF-8"/>\n' +
      (cspMetaTag ? cspMetaTag + "\n" : "") +
      '<meta name="viewport" content="width=1280,initial-scale=1"/>\n' +
      "<title>" + title + "</title>\n" +
      '<style id="bm-base-stage">\n' + safeInlineStyle(baseCss) + "\n</style>\n" +
      primitivesTag +
      (deckHead ? deckHead + "\n" : "") +
      (toolkits ? toolkits + "\n" : "") +
      "</head>\n<body>\n" +
      rawHtml + "\n" +
      glue + "\n" +
      "</body>\n</html>";
  }

  function buildStandalonePlayerHtml(raw, titleOverride, theme) {
    var deck = parseSlidesDeck(raw);
    var deckTitle = String(titleOverride || deck.title || "AI Slides").trim() || "AI Slides";
    var baseCss = safeInlineStyle(buildBaseStageCss("", false));
    var dp = getDesignPrimitives();
    var primitivesCss = dp ? safeInlineStyle(dp.buildDesignPrimitivesCss(theme, { scope: "slides" })) : "";
    var glueDark = buildRuntimeGlueScript(false, true);
    var glueLight = buildRuntimeGlueScript(false, false);
    var hasDark = false;
    var hasLight = false;
    var compiled = deck.slides.map(function (slide, idx) {
      var rawHtml = slide.html || slide.raw || "";
      var isFullDoc = !!slide.isFullDoc || /^\s*(?:<!doctype\b|<html\b)/i.test(rawHtml);
      var slideTitle = slide.title || ("Slide " + (idx + 1));
      var slideNotes = slide.notes || "";
      if (isFullDoc) {
        return {
          title: slideTitle,
          notes: slideNotes,
          fullHtml: compileSlideDocument({
            slide: slide,
            deckHead: deck.deckHead,
            fontBaseUrl: "",
            vendorAssets: null,
            mode: "standalone",
            printMode: false,
            theme: theme,
            slideIndex: idx,
            totalSlides: deck.slides.length
          })
        };
      }
      var tools = detectSlideTools(rawHtml, deck.deckHead);
      var isDark = isDarkPalette(deck.deckHead, rawHtml);
      if (isDark) hasDark = true;
      else hasLight = true;
      return {
        title: slideTitle,
        notes: slideNotes,
        body: rawHtml,
        toolkits: buildToolkitsMarkup(tools, {
          mode: "standalone",
          vendorAssets: null,
          isDark: isDark,
          printMode: false
        }),
        isDark: isDark
      };
    });
    var hasNotes = compiled.some(function (s) { return !!s.notes; });
    var payload = {
      title: deckTitle,
      deckHead: deck.deckHead || "",
      baseCss: baseCss,
      primitivesCss: primitivesCss,
      glueDark: hasDark ? glueDark : "",
      glueLight: hasLight ? glueLight : "",
      slides: compiled
    };
    var escapedPayload = JSON.stringify(payload)
      .replace(/<\//g, "<\\/")
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029");
    var safeTitle = escapeHtml(deckTitle);

    return "<!DOCTYPE html>\n" +
      "<!-- BM_STANDALONE_SLIDES -->\n" +
      '<html lang="zh-CN">\n<head>\n' +
      '<meta charset="UTF-8"/>\n' +
      '<meta name="viewport" content="width=device-width,initial-scale=1"/>\n' +
      "<title>" + safeTitle + "</title>\n" +
      "<style>\n" +
      ":root{color-scheme:dark;--bg:#0a0a0c;--glass:rgba(18,18,22,.82);--border:rgba(255,255,255,.12);--text:#f5f5f7;--muted:rgba(255,255,255,.55);--accent:#f59e0b;}\n" +
      "*{box-sizing:border-box;}\n" +
      "html,body{margin:0;padding:0;width:100%;height:100%;background:var(--bg);color:var(--text);overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;}\n" +
      "#progress-bar{position:fixed;top:0;left:0;height:2px;width:0;background:linear-gradient(90deg,#f59e0b,#fbbf24);box-shadow:0 0 10px rgba(245,158,11,.55);transition:width .25s ease;z-index:30;}\n" +
      "#stage-wrap{position:fixed;inset:0;overflow:hidden;background:radial-gradient(circle at 50% 45%,#16161c 0%,#0a0a0c 72%);}\n" +
      "#stage{width:1280px;height:720px;transform-origin:0 0;background:#000;box-shadow:0 24px 80px rgba(0,0,0,.72),0 0 0 1px rgba(255,255,255,.06);position:absolute;}\n" +
      "#stage iframe{width:100%;height:100%;border:0;display:block;background:#000;}\n" +
      "#controls{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);display:flex;align-items:center;gap:6px;padding:6px 10px;background:var(--glass);border:1px solid var(--border);border-radius:999px;backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);box-shadow:0 12px 32px rgba(0,0,0,.45);transition:opacity .25s ease,transform .25s ease;opacity:1;z-index:25;}\n" +
      "#controls.fade{opacity:0;pointer-events:none;transform:translateX(-50%) translateY(6px);}\n" +
      "#controls button{width:32px;height:32px;border-radius:50%;border:0;background:transparent;color:var(--text);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;transition:background .15s ease,color .15s ease;}\n" +
      "#controls button:hover:not(:disabled){background:rgba(255,255,255,.14);}\n" +
      "#controls button:disabled{opacity:.3;cursor:default;}\n" +
      "#controls button.active{background:rgba(245,158,11,.24);color:#fbbf24;}\n" +
      "#controls .sep{width:1px;height:18px;background:rgba(255,255,255,.14);margin:0 2px;}\n" +
      "#counter{font-variant-numeric:tabular-nums;font-size:12.5px;font-weight:500;min-width:54px;text-align:center;user-select:none;color:rgba(255,255,255,.88);}\n" +
      "#hint{position:fixed;right:18px;bottom:22px;font-size:11px;color:rgba(255,255,255,.38);user-select:none;pointer-events:none;transition:opacity .25s ease;z-index:20;}\n" +
      "#hint.fade{opacity:0;}\n" +
      "#notes-drawer{position:fixed;left:24px;bottom:70px;width:min(420px,calc(100vw - 48px));max-height:42vh;background:rgba(16,16,20,.92);border:1px solid var(--border);border-radius:14px;backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);box-shadow:0 18px 48px rgba(0,0,0,.6);z-index:28;display:flex;flex-direction:column;overflow:hidden;}\n" +
      "#notes-drawer[hidden]{display:none!important;}\n" +
      "#notes-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid rgba(255,255,255,.08);font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--muted);}\n" +
      "#notes-close{border:0;background:transparent;color:var(--muted);cursor:pointer;font-size:16px;line-height:1;padding:2px 6px;border-radius:6px;}\n" +
      "#notes-close:hover{background:rgba(255,255,255,.1);color:var(--text);}\n" +
      "#notes-content{padding:14px 16px;font-size:13.5px;line-height:1.65;color:rgba(255,255,255,.88);white-space:pre-wrap;overflow:auto;}\n" +
      "#grid-overlay{position:fixed;inset:0;background:rgba(8,8,10,.96);z-index:40;display:flex;flex-direction:column;}\n" +
      "#grid-overlay[hidden]{display:none!important;}\n" +
      "#grid-head{display:flex;align-items:center;justify-content:space-between;padding:14px 24px;border-bottom:1px solid rgba(255,255,255,.08);flex-shrink:0;}\n" +
      "#grid-title{font-size:14px;font-weight:600;color:rgba(255,255,255,.9);}\n" +
      "#grid-close{border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.06);color:#fff;padding:6px 14px;border-radius:999px;font-size:12px;cursor:pointer;}\n" +
      "#grid-close:hover{background:rgba(255,255,255,.14);}\n" +
      "#grid-scroll{flex:1;overflow:auto;padding:24px;}\n" +
      "#grid-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:20px;max-width:1440px;margin:0 auto;}\n" +
      ".grid-card{background:#141418;border:1px solid rgba(255,255,255,.1);border-radius:12px;overflow:hidden;cursor:pointer;transition:transform .16s ease,border-color .16s ease;padding:0;text-align:left;color:inherit;}\n" +
      ".grid-card:hover{transform:translateY(-2px);border-color:rgba(255,255,255,.35);}\n" +
      ".grid-card.active{border-color:#fbbf24;box-shadow:0 0 0 2px rgba(245,158,11,.35);}\n" +
      ".grid-thumb{position:relative;width:100%;aspect-ratio:16/9;overflow:hidden;background:#000;}\n" +
      ".grid-thumb iframe{position:absolute;top:0;left:0;width:1280px;height:720px;border:0;transform-origin:0 0;pointer-events:none;}\n" +
      ".grid-meta{display:flex;align-items:center;gap:8px;padding:9px 12px;font-size:12px;}\n" +
      ".grid-num{color:#fbbf24;font-variant-numeric:tabular-nums;font-weight:600;}\n" +
      ".grid-label{color:rgba(255,255,255,.82);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}\n" +
      "#toast{position:fixed;top:18px;left:50%;transform:translateX(-50%);background:rgba(20,20,24,.92);border:1px solid rgba(255,255,255,.14);padding:8px 16px;border-radius:999px;font-size:12.5px;color:#fff;z-index:50;pointer-events:none;}\n" +
      "#toast[hidden]{display:none!important;}\n" +
      "#print-host{position:fixed;left:-99999px;top:0;width:1280px;height:720px;overflow:hidden;visibility:hidden;pointer-events:none;}\n" +
      ".print-page{width:1280px;height:720px;overflow:hidden;page-break-after:always;break-after:page;}\n" +
      ".print-page:last-child{page-break-after:auto;break-after:auto;}\n" +
      ".print-page iframe{width:1280px;height:720px;border:0;display:block;}\n" +
      "@page{size:1280px 720px;margin:0;}\n" +
      "@media print{\n" +
      "  html,body{background:#fff!important;overflow:visible!important;width:1280px!important;height:auto!important;}\n" +
      "  #progress-bar,#stage-wrap,#controls,#hint,#notes-drawer,#grid-overlay,#toast{display:none!important;}\n" +
      "  #print-host{position:static!important;left:auto!important;top:auto!important;visibility:visible!important;width:1280px!important;height:auto!important;overflow:visible!important;display:block!important;}\n" +
      "}\n" +
      "</style>\n</head>\n<body>\n" +
      '<div id="progress-bar"></div>\n' +
      '<div id="stage-wrap"><div id="stage"><iframe id="frame" sandbox="allow-scripts" allow="fullscreen"></iframe></div></div>\n' +
      '<div id="controls" role="toolbar" aria-label="Presenter controls">\n' +
      '  <button id="prev" type="button" title="Previous (←)"><svg width="15" height="15" viewBox="0 0 14 14" fill="none"><path d="M9 3L5 7L9 11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>\n' +
      '  <span id="counter">- / -</span>\n' +
      '  <button id="next" type="button" title="Next (→)"><svg width="15" height="15" viewBox="0 0 14 14" fill="none"><path d="M5 3L9 7L5 11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>\n' +
      '  <span class="sep"></span>\n' +
      '  <button id="grid-btn" type="button" title="Overview (G)"><svg width="14" height="14" viewBox="0 0 14 14" fill="none"><rect x="1.5" y="1.5" width="4.5" height="4.5" rx="1" stroke="currentColor" stroke-width="1.3"/><rect x="8" y="1.5" width="4.5" height="4.5" rx="1" stroke="currentColor" stroke-width="1.3"/><rect x="1.5" y="8" width="4.5" height="4.5" rx="1" stroke="currentColor" stroke-width="1.3"/><rect x="8" y="8" width="4.5" height="4.5" rx="1" stroke="currentColor" stroke-width="1.3"/></svg></button>\n' +
      '  <button id="notes-btn" type="button" title="Speaker Notes (N)"' + (hasNotes ? "" : " hidden") + '><svg width="14" height="14" viewBox="0 0 14 14" fill="none"><rect x="2" y="1.5" width="10" height="11" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 5h5M4.5 7.5h5M4.5 10h3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg></button>\n' +
      '  <button id="print-btn" type="button" title="Print / PDF (P)"><svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M3.5 5V1.8h7V5M3.5 10H2V6.2c0-.7.5-1.2 1.2-1.2h7.6c.7 0 1.2.5 1.2 1.2V10h-1.5" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/><rect x="3.5" y="8.2" width="7" height="4" rx=".8" stroke="currentColor" stroke-width="1.25"/></svg></button>\n' +
      '  <button id="fs" type="button" title="Fullscreen (F)"><svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M2 5V2H5 M9 2H12V5 M12 9V12H9 M5 12H2V9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>\n' +
      '</div>\n' +
      '<div id="hint">&larr; &rarr; Space &middot; G grid' + (hasNotes ? " &middot; N notes" : "") + ' &middot; P print &middot; F fullscreen</div>\n' +
      '<div id="notes-drawer" hidden><div id="notes-head"><span>Speaker Notes</span><button id="notes-close" type="button" aria-label="Close">&times;</button></div><div id="notes-content"></div></div>\n' +
      '<div id="grid-overlay" hidden><div id="grid-head"><span id="grid-title">' + safeTitle + '</span><button id="grid-close" type="button">Close (Esc)</button></div><div id="grid-scroll"><div id="grid-list"></div></div></div>\n' +
      '<div id="toast" hidden></div>\n' +
      '<div id="print-host"></div>\n' +
      "<script>\n" +
      "(function(){\n" +
      "var DECK=" + escapedPayload + ";\n" +
      "var W=1280,H=720,idx=0,fadeTimer=null,notesOpen=false,gridOpen=false,printing=false;\n" +
      "var stage=document.getElementById('stage'),wrap=document.getElementById('stage-wrap'),frame=document.getElementById('frame');\n" +
      "var progress=document.getElementById('progress-bar'),counter=document.getElementById('counter');\n" +
      "var prevBtn=document.getElementById('prev'),nextBtn=document.getElementById('next'),fsBtn=document.getElementById('fs');\n" +
      "var gridBtn=document.getElementById('grid-btn'),notesBtn=document.getElementById('notes-btn'),printBtn=document.getElementById('print-btn');\n" +
      "var controls=document.getElementById('controls'),hint=document.getElementById('hint');\n" +
      "var notesDrawer=document.getElementById('notes-drawer'),notesContent=document.getElementById('notes-content'),notesClose=document.getElementById('notes-close');\n" +
      "var gridOverlay=document.getElementById('grid-overlay'),gridList=document.getElementById('grid-list'),gridClose=document.getElementById('grid-close');\n" +
      "var toast=document.getElementById('toast'),printHost=document.getElementById('print-host');\n" +
      "function escT(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}\n" +
      "function injectPrint(h){\n" +
      "  var s=String(h||'');\n" +
      "  s=s.replace(/<head([^>]*)>/i,'<head$1><script>window.__BM_PRINT_MODE__=true;<\\/script><style>*,*::before,*::after{animation-duration:0.001ms!important;animation-delay:0ms!important;transition-duration:0.001ms!important;}<\\/style>');\n" +
      "  s=s.replace(/(chart\\.umd\\.min\\.js\"[^>]*><\\/script>)/i,'$1<script>if(window.Chart){window.Chart.defaults.animation=false;}<\\/script>');\n" +
      "  return s;\n" +
      "}\n" +
      "function assemble(s,pm){\n" +
      "  if(!s)return '';\n" +
      "  if(s.fullHtml)return pm?injectPrint(s.fullHtml):s.fullHtml;\n" +
      "  var tk=s.toolkits||'';\n" +
      "  if(pm&&tk)tk=tk.replace(/(chart\\.umd\\.min\\.js\"[^>]*><\\/script>)/i,'$1<script>if(window.Chart){window.Chart.defaults.animation=false;}<\\/script>');\n" +
      "  var p=pm?'<script>window.__BM_PRINT_MODE__=true;<\\/script><style>*,*::before,*::after{animation-duration:0.001ms!important;animation-delay:0ms!important;transition-duration:0.001ms!important;}<\\/style>':'';\n" +
      "  return '<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"UTF-8\"/><meta name=\"viewport\" content=\"width=1280,initial-scale=1\"/><title>'+escT(s.title)+'</title>'+p+'<style id=\"bm-base-stage\">'+DECK.baseCss+'</style>'+(DECK.primitivesCss?'<style id=\"bm-design-primitives\">'+DECK.primitivesCss+'</style>':'')+(DECK.deckHead||'')+tk+'</head><body>'+(s.body||'')+(s.isDark?DECK.glueDark:DECK.glueLight)+'</body></html>';\n" +
      "}\n" +
      "function fit(){\n" +
      "  var r=wrap.getBoundingClientRect();if(!r.width||!r.height)return;\n" +
      "  var sc=Math.min(r.width/W,r.height/H);\n" +
      "  var l=(r.width-W*sc)/2,t=(r.height-H*sc)/2;\n" +
      "  stage.style.transform='translate('+l+'px,'+t+'px) scale('+sc+')';\n" +
      "}\n" +
      "function fitGridThumbs(){\n" +
      "  var cards=gridList.querySelectorAll('.grid-thumb');\n" +
      "  for(var i=0;i<cards.length;i++){\n" +
      "    var cw=cards[i].clientWidth;var ifr=cards[i].querySelector('iframe');\n" +
      "    if(cw>0&&ifr)ifr.style.transform='scale('+(cw/W)+')';\n" +
      "  }\n" +
      "}\n" +
      "function render(){\n" +
      "  var total=DECK.slides.length;\n" +
      "  if(!total){counter.textContent='0 / 0';prevBtn.disabled=nextBtn.disabled=true;progress.style.width='0%';return;}\n" +
      "  if(idx<0)idx=0;if(idx>total-1)idx=total-1;\n" +
      "  var slide=DECK.slides[idx];\n" +
      "  frame.srcdoc=assemble(slide,false);\n" +
      "  counter.textContent=(idx+1)+' / '+total;\n" +
      "  progress.style.width=((idx+1)/total*100)+'%';\n" +
      "  prevBtn.disabled=idx<=0;nextBtn.disabled=idx>=total-1;\n" +
      "  notesContent.textContent=slide.notes||'No speaker notes for this slide.';\n" +
      "}\n" +
      "function go(d){var n=idx+d;if(n<0||n>=DECK.slides.length)return false;idx=n;render();return true;}\n" +
      "function jump(n){if(n<1||n>DECK.slides.length)return false;idx=n-1;render();return true;}\n" +
      "function showControls(){\n" +
      "  controls.classList.remove('fade');hint.classList.remove('fade');\n" +
      "  if(fadeTimer)clearTimeout(fadeTimer);\n" +
      "  fadeTimer=setTimeout(function(){if(!notesOpen&&!gridOpen){controls.classList.add('fade');hint.classList.add('fade');}},2400);\n" +
      "}\n" +
      "function toggleNotes(force){\n" +
      "  if(notesBtn.hidden)return;\n" +
      "  notesOpen=typeof force==='boolean'?force:!notesOpen;\n" +
      "  notesDrawer.hidden=!notesOpen;notesBtn.classList.toggle('active',notesOpen);\n" +
      "  if(notesOpen)showControls();\n" +
      "}\n" +
      "function openGrid(){\n" +
      "  gridOpen=true;gridOverlay.hidden=false;gridBtn.classList.add('active');\n" +
      "  gridList.textContent='';\n" +
      "  for(var i=0;i<DECK.slides.length;i++){\n" +
      "    (function(si){\n" +
      "      var s=DECK.slides[si];\n" +
      "      var card=document.createElement('button');card.type='button';card.className='grid-card'+(si===idx?' active':'');\n" +
      "      var thumb=document.createElement('div');thumb.className='grid-thumb';\n" +
      "      var ifr=document.createElement('iframe');ifr.sandbox='allow-scripts';ifr.loading='lazy';ifr.srcdoc=assemble(s,true);\n" +
      "      thumb.appendChild(ifr);\n" +
      "      var meta=document.createElement('div');meta.className='grid-meta';\n" +
      "      var num=document.createElement('span');num.className='grid-num';num.textContent=String(si+1);\n" +
      "      var lbl=document.createElement('span');lbl.className='grid-label';lbl.textContent=s.title||('Slide '+(si+1));\n" +
      "      meta.appendChild(num);meta.appendChild(lbl);card.appendChild(thumb);card.appendChild(meta);\n" +
      "      card.addEventListener('click',function(){idx=si;closeGrid();render();});\n" +
      "      gridList.appendChild(card);\n" +
      "    })(i);\n" +
      "  }\n" +
      "  requestAnimationFrame(fitGridThumbs);\n" +
      "}\n" +
      "function closeGrid(){gridOpen=false;gridOverlay.hidden=true;gridBtn.classList.remove('active');gridList.textContent='';}\n" +
      "function toggleGrid(){if(gridOpen)closeGrid();else openGrid();}\n" +
      "function toggleFs(){\n" +
      "  if(document.fullscreenElement){if(document.exitFullscreen)document.exitFullscreen();}\n" +
      "  else{var r=document.documentElement;if(r&&r.requestFullscreen){var p=r.requestFullscreen();if(p&&p.catch)p.catch(function(){});}}\n" +
      "}\n" +
      "function showToast(msg){toast.textContent=msg;toast.hidden=false;}\n" +
      "function hideToast(){toast.hidden=true;}\n" +
      "function printDeck(){\n" +
      "  if(printing||!DECK.slides.length)return;\n" +
      "  printing=true;showToast('Preparing PDF print…');printHost.textContent='';\n" +
      "  var pending=DECK.slides.length,doneCalled=false;\n" +
      "  var triggerPrint=function(){\n" +
      "    if(doneCalled)return;doneCalled=true;\n" +
      "    setTimeout(function(){\n" +
      "      hideToast();\n" +
      "      var cleanup=function(){printHost.textContent='';printing=false;window.removeEventListener('afterprint',cleanup);};\n" +
      "      window.addEventListener('afterprint',cleanup);\n" +
      "      try{window.print();}catch(_){cleanup();}\n" +
      "      setTimeout(function(){if(printing)cleanup();},2000);\n" +
      "    },650);\n" +
      "  };\n" +
      "  setTimeout(triggerPrint,4000);\n" +
      "  for(var i=0;i<DECK.slides.length;i++){\n" +
      "    var pg=document.createElement('div');pg.className='print-page';\n" +
      "    var ifr=document.createElement('iframe');ifr.sandbox='allow-scripts';\n" +
      "    ifr.addEventListener('load',function(){pending-=1;if(pending<=0)triggerPrint();});\n" +
      "    ifr.srcdoc=assemble(DECK.slides[i],true);\n" +
      "    pg.appendChild(ifr);printHost.appendChild(pg);\n" +
      "  }\n" +
      "}\n" +
      "function handleKey(key){\n" +
      "  if(key==='Escape'){if(gridOpen){closeGrid();return true;}if(notesOpen){toggleNotes(false);return true;}if(document.fullscreenElement&&document.exitFullscreen){document.exitFullscreen();return true;}return false;}\n" +
      "  if(key==='g'||key==='G'){toggleGrid();return true;}\n" +
      "  if(key==='n'||key==='N'){toggleNotes();return true;}\n" +
      "  if(key==='p'||key==='P'){printDeck();return true;}\n" +
      "  if(key==='f'||key==='F'){toggleFs();return true;}\n" +
      "  if(gridOpen)return false;\n" +
      "  if(key==='ArrowLeft'||key==='PageUp')return go(-1);\n" +
      "  if(key==='ArrowRight'||key==='PageDown'||key===' ')return go(1);\n" +
      "  if(key==='Home')return jump(1);\n" +
      "  if(key==='End')return jump(DECK.slides.length);\n" +
      "  if(/^[1-9]$/.test(key))return jump(parseInt(key,10));\n" +
      "  return false;\n" +
      "}\n" +
      "document.addEventListener('keydown',function(e){\n" +
      "  if(e.ctrlKey||e.metaKey||e.altKey)return;\n" +
      "  if(e.key===' '&&document.activeElement&&document.activeElement.tagName==='BUTTON')return;\n" +
      "  if(handleKey(e.key))e.preventDefault();\n" +
      "});\n" +
      "window.addEventListener('message',function(e){\n" +
      "  if(e.source!==frame.contentWindow||!e.data||e.data.__bmSlide!==true)return;\n" +
      "  if(e.data.type==='keydown')handleKey(e.data.key);\n" +
      "  else if(e.data.type==='mousemove'&&e.data.ratioY>0.78)showControls();\n" +
      "});\n" +
      "document.addEventListener('mousemove',function(e){if(e.clientY>window.innerHeight-180)showControls();});\n" +
      "prevBtn.addEventListener('click',function(){go(-1);showControls();});\n" +
      "nextBtn.addEventListener('click',function(){go(1);showControls();});\n" +
      "gridBtn.addEventListener('click',toggleGrid);\n" +
      "gridClose.addEventListener('click',closeGrid);\n" +
      "notesBtn.addEventListener('click',function(){toggleNotes();});\n" +
      "notesClose.addEventListener('click',function(){toggleNotes(false);});\n" +
      "printBtn.addEventListener('click',printDeck);\n" +
      "fsBtn.addEventListener('click',toggleFs);\n" +
      "document.addEventListener('fullscreenchange',function(){fsBtn.classList.toggle('active',!!document.fullscreenElement);});\n" +
      "if(typeof ResizeObserver!=='undefined'){new ResizeObserver(function(){fit();if(gridOpen)fitGridThumbs();}).observe(wrap);}\n" +
      "else{window.addEventListener('resize',function(){fit();if(gridOpen)fitGridThumbs();});}\n" +
      "render();fit();showControls();\n" +
      "})();\n</script>\n</body>\n</html>";
  }

  root.BaselineSlidesRuntime = {
    CDN_URLS: CDN_URLS,
    looksLikeSlides: looksLikeSlides,
    countStreamedSlides: countStreamedSlides,
    parseSlidesDeck: parseSlidesDeck,
    parseStreamingSlidesDeck: parseStreamingSlidesDeck,
    detectSlideTools: detectSlideTools,
    isDarkPalette: isDarkPalette,
    compileSlideDocument: compileSlideDocument,
    buildStandalonePlayerHtml: buildStandalonePlayerHtml
  };
})(typeof globalThis !== "undefined" ? globalThis : (typeof self !== "undefined" ? self : this));
