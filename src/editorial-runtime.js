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

  function buildRuntimeGlueScript(isDarkHint, restoreScrollY) {
    var scrollTarget = Number(restoreScrollY) > 0 ? Math.round(Number(restoreScrollY)) : 0;
    var code = "(function(){\n" +
      "var DARK_HINT=" + (isDarkHint ? "true" : "false") + ";\n" +
      "var RESTORE_SCROLL_Y=" + scrollTarget + ";\n" +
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
      "  if(RESTORE_SCROLL_Y>0){\n" +
      "    requestAnimationFrame(function(){requestAnimationFrame(function(){try{window.scrollTo({top:RESTORE_SCROLL_Y,behavior:'instant'});}catch(_){try{window.scrollTo(0,RESTORE_SCROLL_Y);}catch(__){}}});});\n" +
      "  }\n" +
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
      "  var scrollY=window.scrollY||el.scrollTop||0;\n" +
      "  var max=(el.scrollHeight||0)-(window.innerHeight||0);\n" +
      "  var progress=max>0?Math.max(0,Math.min(1,scrollY/max)):0;\n" +
      "  try{window.parent.postMessage({__bmEditorial:true,type:'scroll',progress:progress,scrollY:scrollY},'*');}catch(_){}\n" +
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

  function injectIntoHead(doc, cspMetaTag, baseStyleTag, primitivesStyleTag, toolkitsMarkup) {
    var stylesBlock = (baseStyleTag ? baseStyleTag + "\n" : "") + (primitivesStyleTag ? primitivesStyleTag + "\n" : "");
    var headMatch = doc.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
    if (!headMatch) {
      var headBlock = "<head>\n" +
        (cspMetaTag ? cspMetaTag + "\n" : "") +
        stylesBlock +
        (toolkitsMarkup ? toolkitsMarkup + "\n" : "") +
        "</head>\n";
      if (/<html\b[^>]*>/i.test(doc)) {
        return doc.replace(/(<html\b[^>]*>)/i, "$1\n" + headBlock);
      }
      return headBlock + doc;
    }

    var headOpenEnd = headMatch.index + headMatch[0].indexOf(">") + 1;
    var headCloseStart = headMatch.index + headMatch[0].length - "</head>".length;
    var headInner = doc.slice(headOpenEnd, headCloseStart);

    // Put CSP meta at the very top of <head> so it applies before subsequent links/styles.
    if (cspMetaTag) {
      var charsetMatch = headInner.match(/<meta\b[^>]*charset[^>]*>/i);
      if (charsetMatch) {
        var ins = charsetMatch.index + charsetMatch[0].length;
        headInner = headInner.slice(0, ins) + "\n" + cspMetaTag + headInner.slice(ins);
      } else {
        headInner = cspMetaTag + "\n" + headInner;
      }
    }

    // Place base + primitives CSS before existing <style>/<link> so bespoke document styles win.
    var firstStyleOrLink = headInner.search(/<(?:style|link)\b/i);
    if (firstStyleOrLink >= 0) {
      headInner = headInner.slice(0, firstStyleOrLink) + stylesBlock + headInner.slice(firstStyleOrLink);
    } else {
      headInner = stylesBlock + headInner;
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

  function extractStreamingSnapshot(partialHtml, fallbackTitle) {
    var text = String(partialHtml || "").replace(/^\uFEFF/, "");
    // Strip leading markdown fence if model started with ```html
    text = text.replace(/^[ \t]*```(?:html|htm|xml)?[ \t]*\r?\n/i, "");
    text = text.replace(/\r?\n```[ \t]*$/, "");

    var dp = getDesignPrimitives();
    var cssParts = [];
    var styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
    var sm;
    while ((sm = styleRe.exec(text)) !== null) {
      var chunkCss = safeInlineStyle(sm[1]);
      if (dp && typeof dp.stripDisallowedCssImports === "function") {
        chunkCss = dp.stripDisallowedCssImports(chunkCss);
      }
      if (chunkCss.trim()) cssParts.push(chunkCss);
    }
    var css = cssParts.join("\n");

    // Extract partial body content cleanly without showing raw <head>/<style> text.
    var bodyContent = "";
    var bodyOpen = text.match(/<body\b[^>]*>/i);
    if (bodyOpen) {
      bodyContent = text.slice(bodyOpen.index + bodyOpen[0].length);
    } else {
      var headCloseIdx = text.search(/<\/head>/i);
      if (headCloseIdx >= 0) {
        bodyContent = text.slice(headCloseIdx + "</head>".length);
      } else if (!/^\s*(?:<!doctype\b|<html\b|<head\b)/i.test(text) && text.search(/<head\b/i) < 0) {
        bodyContent = text;
      } else {
        bodyContent = "";
      }
    }

    // Strip closing document tags
    bodyContent = bodyContent.replace(/<\/(?:body|html)\s*>[\s\S]*$/i, "");
    // Strip complete and unclosed <script> tags so streaming never executes partial JS
    bodyContent = bodyContent.replace(/<script\b[\s\S]*?(?:<\/script\s*>|$)/gi, "");
    // Strip complete and unclosed <style> tags inside body
    bodyContent = bodyContent.replace(/<style\b[\s\S]*?(?:<\/style\s*>|$)/gi, "");
    // Strip unsafe tags (<meta>, <base>, <link>)
    bodyContent = bodyContent.replace(/<meta\b[^>]*>/gi, "");
    bodyContent = bodyContent.replace(/<base\b[^>]*>/gi, "");
    bodyContent = bodyContent.replace(/<link\b[^>]*>/gi, "");
    // Strip incomplete trailing HTML tag (e.g. `<div class="kpi` mid-chunk)
    bodyContent = bodyContent.replace(/<[a-zA-Z!/?][^>]*$/, "");
    // Clean dangling empty fence
    bodyContent = bodyContent.replace(/```[ \t]*$/, "").trim();

    var title = extractEditorialTitle(text, fallbackTitle || "AI Report");
    var isDark = isDarkDocument(css + "\n" + text.slice(0, 1200));
    return {
      hasContent: bodyContent.length > 0,
      title: title,
      css: css,
      bodyHtml: bodyContent,
      isDark: isDark
    };
  }

  function buildStreamingShellDocument(options) {
    var opts = options || {};
    var dp = getDesignPrimitives();
    var isWidget = !!opts.isWidget;
    var editorialType = opts.editorialType === "dashboard" ? "dashboard" : "report";
    var fontBaseUrl = opts.fontBaseUrl || "";
    var title = escapeHtml(opts.title || (isWidget ? "AI Visualizer" : (editorialType === "dashboard" ? "AI Dashboard" : "AI Report")));
    var cspMeta = dp ? dp.buildInnerSandboxCspMeta() : "";
    var baseCss = isWidget
      ? (buildFontFaceCss(fontBaseUrl) +
          "*,*::before,*::after{box-sizing:border-box;}\n" +
          "html,body{margin:0;padding:0;background:var(--bm-bg,#fff);color:var(--bm-ink,#18181b);font-family:var(--bm-font-sans,system-ui,sans-serif);}\n" +
          "#bm-stream-root{padding:18px;}\n")
      : buildBaseCss(fontBaseUrl, editorialType);
    var primitivesCss = dp ? dp.buildDesignPrimitivesCss(opts.theme, { scope: isWidget ? "widget" : "editorial" }) : "";
    var streamHelperCss =
      "[data-bm-streaming='1'] canvas,[data-bm-streaming='1'] .mermaid{min-height:140px;border-radius:10px;border:1px dashed var(--bm-border-strong,rgba(128,128,128,0.35));background:linear-gradient(90deg,rgba(128,128,128,0.06) 25%,rgba(128,128,128,0.13) 50%,rgba(128,128,128,0.06) 75%);background-size:200% 100%;animation:bm-shimmer 1.6s ease-in-out infinite;}\n" +
      "@keyframes bm-shimmer{0%{background-position:200% 0;}100%{background-position:-200% 0;}}\n";
    var idiomorphJs = safeInlineScript(opts.idiomorphJs || "");
    var patchScript =
      "(function(){\n" +
      "  var IS_WIDGET=" + (isWidget ? "true" : "false") + ";\n" +
      "  var styleEl=document.getElementById('bm-stream-style');\n" +
      "  var rootEl=document.getElementById('bm-stream-root');\n" +
      "  var lastCss='';\n" +
      "  var touched=new WeakSet();\n" +
      "  if(rootEl){\n" +
      "    rootEl.addEventListener('input',function(e){if(e.target)touched.add(e.target);},true);\n" +
      "    rootEl.addEventListener('change',function(e){if(e.target)touched.add(e.target);},true);\n" +
      "  }\n" +
      "  var morphOpts={\n" +
      "    morphStyle:'innerHTML',\n" +
      "    callbacks:{\n" +
      "      beforeAttributeUpdated:function(attr,node){\n" +
      "        if(node&&touched.has(node)&&(attr==='value'||attr==='checked'||attr==='selected'))return false;\n" +
      "      },\n" +
      "      beforeNodeMorphed:function(oldNode,newNode){\n" +
      "        if(oldNode&&touched.has(oldNode)&&(oldNode.tagName==='INPUT'||oldNode.tagName==='TEXTAREA'||oldNode.tagName==='SELECT')){\n" +
      "          if(newNode&&newNode.tagName===oldNode.tagName){\n" +
      "            newNode.value=oldNode.value;\n" +
      "            if(oldNode.type==='checkbox'||oldNode.type==='radio')newNode.checked=oldNode.checked;\n" +
      "          }\n" +
      "        }\n" +
      "        return true;\n" +
      "      }\n" +
      "    }\n" +
      "  };\n" +
      "  function postHeight(){\n" +
      "    if(!IS_WIDGET)return;\n" +
      "    var h=Math.max(120,Math.ceil(document.documentElement.scrollHeight||document.body.scrollHeight||0));\n" +
      "    try{window.parent.postMessage({__bmWidgetInner:true,type:'resize',height:h},'*');}catch(_){}\n" +
      "  }\n" +
      "  function applyPatch(css,bodyHtml){\n" +
      "    if(typeof css==='string'&&css!==lastCss&&styleEl){lastCss=css;styleEl.textContent=css;}\n" +
      "    if(typeof bodyHtml==='string'&&rootEl){\n" +
      "      try{\n" +
      "        if(window.Idiomorph&&typeof window.Idiomorph.morph==='function'){\n" +
      "          window.Idiomorph.morph(rootEl,bodyHtml,morphOpts);\n" +
      "        }else{rootEl.innerHTML=bodyHtml;}\n" +
      "      }catch(_){rootEl.innerHTML=bodyHtml;}\n" +
      "    }\n" +
      "    if(IS_WIDGET)requestAnimationFrame(postHeight);\n" +
      "  }\n" +
      "  window.addEventListener('message',function(e){\n" +
      "    if(e.source!==window.parent||!e.data||e.data.__bmStreamCmd!=='patch')return;\n" +
      "    applyPatch(e.data.css,e.data.bodyHtml);\n" +
      "  });\n" +
      "  if(!IS_WIDGET){\n" +
      "    var lastScroll=0;\n" +
      "    function reportScroll(){\n" +
      "      var now=Date.now();if(now-lastScroll<80)return;lastScroll=now;\n" +
      "      var el=document.documentElement;\n" +
      "      var scrollY=window.scrollY||el.scrollTop||0;\n" +
      "      var max=(el.scrollHeight||0)-(window.innerHeight||0);\n" +
      "      var progress=max>0?Math.max(0,Math.min(1,scrollY/max)):0;\n" +
      "      try{window.parent.postMessage({__bmEditorial:true,type:'scroll',progress:progress,scrollY:scrollY},'*');}catch(_){}\n" +
      "    }\n" +
      "    window.addEventListener('scroll',reportScroll,{passive:true});\n" +
      "    window.addEventListener('resize',reportScroll,{passive:true});\n" +
      "  }else if(typeof ResizeObserver!=='undefined'&&rootEl){\n" +
      "    new ResizeObserver(postHeight).observe(rootEl);\n" +
      "  }\n" +
      "  try{\n" +
      "    window.parent.postMessage(IS_WIDGET?{__bmWidgetInner:true,type:'stream-shell-ready'}:{__bmEditorial:true,type:'stream-shell-ready'},'*');\n" +
      "  }catch(_){}\n" +
      "})();";

    return "<!DOCTYPE html>\n" +
      '<html lang="zh-CN">\n<head>\n' +
      '<meta charset="UTF-8"/>\n' +
      (cspMeta ? cspMeta + "\n" : "") +
      '<meta name="viewport" content="width=device-width,initial-scale=1"/>\n' +
      "<title>" + title + "</title>\n" +
      '<style id="bm-editorial-base">\n' + safeInlineStyle(baseCss) + "\n</style>\n" +
      (primitivesCss ? '<style id="bm-design-primitives">\n' + safeInlineStyle(primitivesCss) + "\n</style>\n" : "") +
      '<style id="bm-stream-helper">\n' + streamHelperCss + "</style>\n" +
      '<style id="bm-stream-style"></style>\n' +
      "</head>\n<body>\n" +
      '<div id="bm-stream-root" data-bm-streaming="1"></div>\n' +
      (idiomorphJs ? "<script>\n" + idiomorphJs + "\n</script>\n" : "") +
      "<script>\n" + safeInlineScript(patchScript) + "\n</script>\n" +
      "</body>\n</html>";
  }

  function compileEditorialDocument(options) {
    var opts = options || {};
    var mode = opts.mode === "extension" ? "extension" : "standalone";
    var editorialType = opts.editorialType === "dashboard" ? "dashboard" : "report";
    var rawInput = String(opts.rawHtml || "");
    var dp = getDesignPrimitives();

    if (mode === "standalone" && STANDALONE_MARKER_RE.test(rawInput)) {
      return rawInput;
    }

    var cleaned = stripEditorialOutput(rawInput);
    if (!cleaned) return "";

    var fontBaseUrl = opts.fontBaseUrl || "";
    cleaned = rewriteFontPaths(cleaned, fontBaseUrl);
    if (mode === "extension" && dp && typeof dp.sanitizeGeneratedHtmlForSandbox === "function") {
      cleaned = dp.sanitizeGeneratedHtmlForSandbox(cleaned);
    }

    var fallbackTitle = editorialType === "dashboard" ? "AI Dashboard" : "AI Report";
    var docTitle = String(opts.title || extractEditorialTitle(cleaned, fallbackTitle)).trim() || fallbackTitle;
    var isFullDoc = /^\s*(?:<!doctype\b|<html\b)/i.test(cleaned);
    var tools = detectEditorialTools(cleaned);
    var isDark = isDarkDocument(cleaned);
    var cspMetaTag = (mode === "extension" && dp) ? dp.buildInnerSandboxCspMeta() : "";
    var baseStyleTag = '<style id="bm-editorial-base">\n' + safeInlineStyle(buildBaseCss(fontBaseUrl, editorialType)) + "\n</style>";
    var primitivesCss = dp ? dp.buildDesignPrimitivesCss(opts.theme, { scope: editorialType }) : "";
    var primitivesStyleTag = primitivesCss
      ? '<style id="bm-design-primitives">\n' + safeInlineStyle(primitivesCss) + "\n</style>"
      : "";
    var toolkitsMarkup = buildToolkitsMarkup(tools, {
      mode: mode,
      vendorAssets: opts.vendorAssets,
      isDark: isDark
    });
    var glue = buildRuntimeGlueScript(isDark, mode === "extension" ? opts.restoreScrollY : 0);

    var doc;
    if (isFullDoc) {
      doc = injectIntoHead(cleaned, cspMetaTag, baseStyleTag, primitivesStyleTag, toolkitsMarkup);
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
        (cspMetaTag ? cspMetaTag + "\n" : "") +
        '<meta name="viewport" content="width=device-width,initial-scale=1"/>\n' +
        "<title>" + escapeHtml(docTitle) + "</title>\n" +
        baseStyleTag + "\n" +
        (primitivesStyleTag ? primitivesStyleTag + "\n" : "") +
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
    extractStreamingSnapshot: extractStreamingSnapshot,
    buildStreamingShellDocument: buildStreamingShellDocument,
    compileEditorialDocument: compileEditorialDocument
  };
})(typeof globalThis !== "undefined" ? globalThis : (typeof self !== "undefined" ? self : this));
