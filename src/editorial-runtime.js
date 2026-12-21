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

  var STANDALONE_MARKER = "<!-- BM_STANDALONE_EDITORIAL -->";
  var STANDALONE_MARKER_RE = /<!--\s*BM_STANDALONE_EDITORIAL\s*-->/;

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

  function stripEditorialOutput(raw) {
    var text = String(raw || "").replace(/^\uFEFF/, "").trim();
    if (!text) return "";

    var outerFence = text.match(/^```(?:html|htm|xml)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/i);
    if (outerFence) {
      text = outerFence[1].trim();
    } else {
      // Handle brief model commentary before a single fenced HTML block.
      var innerFence = text.match(/^[\s\S]{0,600}?```(?:html|htm)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/i);
      if (innerFence && /<(?:!doctype|html|head|style|div|main|article|section)\b/i.test(innerFence[1])) {
        text = innerFence[1].trim();
      }
    }

    var docIdx = text.search(/<!doctype\s+html\b|<html\b/i);
    if (docIdx > 0) {
      text = text.slice(docIdx).trim();
    } else if (docIdx < 0) {
      var fragIdx = text.search(/<(?:head|style|div|main|article|section)\b/i);
      if (fragIdx > 0) {
        text = text.slice(fragIdx).trim();
      }
    }

    // Strip any stray trailing markdown fence left at the end of a stream.
    text = text.replace(/\r?\n```[ \t]*$/, "").trim();
    return text;
  }

  function extractEditorialTitle(raw, fallbackTitle) {
    var text = String(raw || "");
    var fallback = String(fallbackTitle || "AI Report").trim() || "AI Report";

    var titleMatch = text.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch) {
      var t = decodeEntities(titleMatch[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
      if (t) return t;
    }

    var h1Match = text.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    if (h1Match) {
      var h = decodeEntities(h1Match[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
      if (h) return h.length > 80 ? h.slice(0, 79).trimEnd() + "…" : h;
    }

    return fallback;
  }

  function detectEditorialTools(html) {
    var s = String(html || "");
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
    var varMatch = s.match(/--(?:bg|bg-primary|background|canvas|page-bg)\s*:\s*(#[0-9a-f]{3,8}|rgba?\([^)]+\))/i);
    if (varMatch) return varMatch[1];
    var ruleRe = /(?:^|[}\s,])(?:html|body)\s*(?:,[^{]*)?\{([^}]*)\}/gi;
    var rule;
    while ((rule = ruleRe.exec(s)) !== null) {
      var bgMatch = rule[1].match(/background(?:-color)?\s*:\s*[^;]*?(#[0-9a-f]{3,8}|rgba?\([^)]+\))/i);
      if (bgMatch) return bgMatch[1];
    }
    var inlineMatch = s.match(/<body\b[^>]*style\s*=\s*["'][^"']*background(?:-color)?\s*:\s*[^;'"]*?(#[0-9a-f]{3,8}|rgba?\([^)]+\))/i);
    if (inlineMatch) return inlineMatch[1];
    return null;
  }

  function isDarkDocument(html) {
    var lum = parseColorLuminance(findBgColorInSource(html));
    return lum !== null ? lum < 0.45 : false;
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

  function buildBaseCss(fontBaseUrl, editorialType) {
    var isDashboard = editorialType === "dashboard";
    var printRules = isDashboard
      ? "@page{size:A4 landscape;margin:10mm;}\n" +
        "@media print{html,body{print-color-adjust:exact;-webkit-print-color-adjust:exact;}.card,.kpi,.kpi-card,.chart-card,.panel{break-inside:avoid;page-break-inside:avoid;}}\n"
      : "@page{size:A4 portrait;margin:14mm;}\n" +
        "@media print{html,body{print-color-adjust:exact;-webkit-print-color-adjust:exact;}figure,table,pre,blockquote,.chart-card,.kpi-card,.callout{break-inside:avoid;page-break-inside:avoid;}}\n";

    return buildFontFaceCss(fontBaseUrl) +
      "*,*::before,*::after{box-sizing:border-box;}\n" +
      "html{scroll-behavior:smooth;}\n" +
      "body{font-family:'AlibabaPuHuiTi','PingFang SC','Noto Sans SC','Hiragino Sans GB','Microsoft YaHei',system-ui,-apple-system,sans-serif;text-rendering:optimizeLegibility;-webkit-font-smoothing:antialiased;}\n" +
      ".hljs{background:transparent!important;padding:0!important;}\n" +
      printRules;
  }

  function buildToolkitsMarkup(tools, options) {
    var mode = options.mode === "extension" ? "extension" : "standalone";
    var vendor = options.vendorAssets || {};
    var isDark = !!options.isDark;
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

  function buildRuntimeGlueScript(isDarkHint) {
    var code = "(function(){\n" +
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
      "    var l=parseLum(getComputedStyle(document.body).backgroundColor);\n" +
      "    if(l!==null)return l<0.45;\n" +
      "    l=parseLum(getComputedStyle(document.documentElement).backgroundColor);\n" +
      "    if(l!==null)return l<0.45;\n" +
      "  }catch(_){}\n" +
      "  return DARK_HINT;\n" +
      "}\n" +
      "window.__BM_REFRESH_ICONS__=function(){\n" +
      "  try{if(window.lucide&&typeof window.lucide.createIcons==='function'){window.lucide.createIcons();}}catch(e){console.warn('[Editorial] lucide:',e);}\n" +
      "};\n" +
      "function initTools(){\n" +
      "  window.__BM_REFRESH_ICONS__();\n" +
      "  try{if(window.hljs&&typeof window.hljs.highlightElement==='function'){" +
      "    var blocks=document.querySelectorAll('pre code:not(.hljs)');" +
      "    for(var i=0;i<blocks.length;i++){window.hljs.highlightElement(blocks[i]);}" +
      "  }}catch(e){console.warn('[Editorial] hljs:',e);}\n" +
      "  try{if(typeof window.renderMathInElement==='function'){" +
      "    window.renderMathInElement(document.body,{delimiters:[{left:'$$',right:'$$',display:true},{left:'\\\\[',right:'\\\\]',display:true},{left:'\\\\(',right:'\\\\)',display:false}],throwOnError:false});" +
      "  }}catch(e){console.warn('[Editorial] katex:',e);}\n" +
      "  try{if(window.mermaid&&typeof window.mermaid.initialize==='function'){" +
      "    var nodes=document.querySelectorAll('.mermaid:not([data-processed])');" +
      "    if(nodes.length){" +
      "      window.mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:detectDark()?'dark':'neutral',fontFamily:'inherit'});" +
      "      if(typeof window.mermaid.run==='function'){var p=window.mermaid.run({querySelector:'.mermaid:not([data-processed])'});if(p&&typeof p.catch==='function'){p.catch(function(err){console.warn('[Editorial] mermaid:',err);});}}" +
      "    }" +
      "  }}catch(e){console.warn('[Editorial] mermaid:',e);}\n" +
      "}\n" +
      "if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',initTools,{once:true});}else{initTools();}\n" +
      "window.addEventListener('message',function(e){\n" +
      "  if(e.source===window.parent&&e.data&&e.data.__bmCmd==='print'){\n" +
      "    requestAnimationFrame(function(){requestAnimationFrame(function(){try{window.print();}catch(_){}});});\n" +
      "  }\n" +
      "});\n" +
      "var lastScroll=0;\n" +
      "function reportScroll(){\n" +
      "  var now=Date.now();\n" +
      "  if(now-lastScroll<80)return;\n" +
      "  lastScroll=now;\n" +
      "  var el=document.documentElement;\n" +
      "  var max=(el.scrollHeight||0)-(window.innerHeight||0);\n" +
      "  var progress=max>0?Math.max(0,Math.min(1,(window.scrollY||el.scrollTop||0)/max)):0;\n" +
      "  try{window.parent.postMessage({__bmEditorial:true,type:'scroll',progress:progress},'*');}catch(_){}\n" +
      "}\n" +
      "window.addEventListener('scroll',reportScroll,{passive:true});\n" +
      "window.addEventListener('resize',reportScroll,{passive:true});\n" +
      "})();";
    return "<script id=\"bm-editorial-glue\">\n" + safeInlineScript(code) + "\n</script>";
  }

  function rewriteFontPaths(html, fontBaseUrl) {
    if (!fontBaseUrl) return html;
    var base = fontBaseUrl.endsWith("/") ? fontBaseUrl : fontBaseUrl + "/";
    return String(html || "").replace(/\.\.\/fonts\//g, base);
  }

  function injectIntoHead(doc, baseStyleTag, toolkitsMarkup) {
    var headMatch = doc.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
    if (!headMatch) {
      var headBlock = "<head>\n" + baseStyleTag + "\n" + (toolkitsMarkup ? toolkitsMarkup + "\n" : "") + "</head>\n";
      if (/<html\b[^>]*>/i.test(doc)) {
        return doc.replace(/(<html\b[^>]*>)/i, "$1\n" + headBlock);
      }
      return headBlock + doc;
    }

    var headOpenEnd = headMatch.index + headMatch[0].indexOf(">") + 1;
    var headCloseStart = headMatch.index + headMatch[0].length - "</head>".length;
    var headInner = doc.slice(headOpenEnd, headCloseStart);

    // Place base CSS before existing <style>/<link> so bespoke document styles win.
    var firstStyleOrLink = headInner.search(/<(?:style|link)\b/i);
    if (firstStyleOrLink >= 0) {
      headInner = headInner.slice(0, firstStyleOrLink) + baseStyleTag + "\n" + headInner.slice(firstStyleOrLink);
    } else {
      headInner = baseStyleTag + "\n" + headInner;
    }

    // Place vendor libraries before any inline <script> inside <head>.
    if (toolkitsMarkup) {
      var firstScript = headInner.search(/<script\b/i);
      if (firstScript >= 0) {
        headInner = headInner.slice(0, firstScript) + toolkitsMarkup + "\n" + headInner.slice(firstScript);
      } else {
        headInner = headInner + "\n" + toolkitsMarkup + "\n";
      }
    }

    return doc.slice(0, headOpenEnd) + headInner + doc.slice(headCloseStart);
  }

  function compileEditorialDocument(options) {
    var opts = options || {};
    var mode = opts.mode === "extension" ? "extension" : "standalone";
    var editorialType = opts.editorialType === "dashboard" ? "dashboard" : "report";
    var rawInput = String(opts.rawHtml || "");

    if (mode === "standalone" && STANDALONE_MARKER_RE.test(rawInput)) {
      return rawInput;
    }

    var cleaned = stripEditorialOutput(rawInput);
    if (!cleaned) return "";

    var fontBaseUrl = opts.fontBaseUrl || "";
    cleaned = rewriteFontPaths(cleaned, fontBaseUrl);

    var fallbackTitle = editorialType === "dashboard" ? "AI Dashboard" : "AI Report";
    var docTitle = String(opts.title || extractEditorialTitle(cleaned, fallbackTitle)).trim() || fallbackTitle;
    var isFullDoc = /^\s*(?:<!doctype\b|<html\b)/i.test(cleaned);
    var tools = detectEditorialTools(cleaned);
    var isDark = isDarkDocument(cleaned);
    var baseStyleTag = '<style id="bm-editorial-base">\n' + safeInlineStyle(buildBaseCss(fontBaseUrl, editorialType)) + "\n</style>";
    var toolkitsMarkup = buildToolkitsMarkup(tools, {
      mode: mode,
      vendorAssets: opts.vendorAssets,
      isDark: isDark
    });
    var glue = buildRuntimeGlueScript(isDark);

    var doc;
    if (isFullDoc) {
      doc = injectIntoHead(cleaned, baseStyleTag, toolkitsMarkup);
      if (!/<body\b/i.test(doc)) {
        doc += "\n" + glue;
      } else if (/<\/body>/i.test(doc)) {
        var bodyCloseIdx = doc.toLowerCase().lastIndexOf("</body>");
        doc = doc.slice(0, bodyCloseIdx) + glue + "\n" + doc.slice(bodyCloseIdx);
      } else {
        doc += "\n" + glue;
      }
      if (!/^\s*<!doctype\b/i.test(doc)) {
        doc = "<!DOCTYPE html>\n" + doc;
      }
    } else {
      doc = "<!DOCTYPE html>\n" +
        '<html lang="zh-CN">\n<head>\n' +
        '<meta charset="UTF-8"/>\n' +
        '<meta name="viewport" content="width=device-width,initial-scale=1"/>\n' +
        "<title>" + escapeHtml(docTitle) + "</title>\n" +
        baseStyleTag + "\n" +
        (toolkitsMarkup ? toolkitsMarkup + "\n" : "") +
        "</head>\n<body>\n" +
        cleaned + "\n" +
        glue + "\n" +
        "</body>\n</html>";
    }

    if (mode === "standalone" && !STANDALONE_MARKER_RE.test(doc)) {
      doc = doc.replace(/^(<!doctype\s+html[^>]*>)/i, "$1\n" + STANDALONE_MARKER);
    }

    return doc;
  }

  root.BaselineEditorialRuntime = {
    CDN_URLS: CDN_URLS,
    stripEditorialOutput: stripEditorialOutput,
    extractEditorialTitle: extractEditorialTitle,
    detectEditorialTools: detectEditorialTools,
    isDarkDocument: isDarkDocument,
    compileEditorialDocument: compileEditorialDocument
  };
})(typeof globalThis !== "undefined" ? globalThis : (typeof self !== "undefined" ? self : this));
