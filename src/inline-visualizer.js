/**
 * Inline AI Interactive Visualizer — floating/docked micro-widget panel
 * mounted inside Markdown reading surfaces (content.js, open.html, viewer.html).
 *
 * Renders selected passages as interactive diagrams, simulators, or comparison
 * widgets inside an isolated MV3 sandbox (`widget-sandbox.html#<token>`),
 * streaming live HTML updates via Idiomorph before switching into the final
 * interactive script-enabled document.
 *
 * Exposes window.BaselineInlineVisualizer = {
 *   open, close, isOpen, compileWidgetDocument, extractWidgetSnapshot
 * }.
 */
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

  var INTENT_LABELS = {
    auto: "Auto Visual",
    simulator: "Simulator",
    diagram: "Diagram",
    compare: "Compare"
  };

  var QUICK_CHIPS = [
    "加滑块模拟",
    "转流程图",
    "精简对比"
  ];

  function getDesignPrimitives() {
    return root.BaselineDesignPrimitives || null;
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

  function stripWidgetOutput(raw) {
    if (root.BaselineEditorialRuntime && typeof root.BaselineEditorialRuntime.stripEditorialOutput === "function") {
      return root.BaselineEditorialRuntime.stripEditorialOutput(raw);
    }
    var text = String(raw || "").replace(/^\uFEFF/, "").trim();
    if (!text) return "";
    var fence = text.match(/^```(?:html|htm|xml)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/i);
    if (fence) text = fence[1].trim();
    var docIdx = text.search(/<!doctype\s+html\b|<html\b/i);
    if (docIdx > 0) text = text.slice(docIdx).trim();
    text = text.replace(/\r?\n```[ \t]*$/, "").trim();
    return text;
  }

  function extractWidgetTitle(html, fallback) {
    if (root.BaselineEditorialRuntime && typeof root.BaselineEditorialRuntime.extractEditorialTitle === "function") {
      return root.BaselineEditorialRuntime.extractEditorialTitle(html, fallback || "AI Visualizer");
    }
    var s = String(html || "");
    var tm = s.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    if (tm) {
      var t = tm[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (t) return t;
    }
    var hm = s.match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i);
    if (hm) {
      var h = hm[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (h) return h.length > 60 ? h.slice(0, 59).trimEnd() + "…" : h;
    }
    return fallback || "AI Visualizer";
  }

  function detectWidgetTools(html) {
    if (root.BaselineEditorialRuntime && typeof root.BaselineEditorialRuntime.detectEditorialTools === "function") {
      return root.BaselineEditorialRuntime.detectEditorialTools(html);
    }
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

  function extractWidgetSnapshot(partialHtml, fallbackTitle) {
    if (root.BaselineEditorialRuntime && typeof root.BaselineEditorialRuntime.extractStreamingSnapshot === "function") {
      return root.BaselineEditorialRuntime.extractStreamingSnapshot(partialHtml, fallbackTitle || "AI Visualizer");
    }
    var text = String(partialHtml || "").replace(/^\uFEFF/, "");
    text = text.replace(/^[ \t]*```(?:html|htm|xml)?[ \t]*\r?\n/i, "").replace(/\r?\n```[ \t]*$/, "");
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
    var bodyContent = "";
    var bodyOpen = text.match(/<body\b[^>]*>/i);
    if (bodyOpen) {
      bodyContent = text.slice(bodyOpen.index + bodyOpen[0].length);
    } else {
      var headClose = text.search(/<\/head>/i);
      if (headClose >= 0) bodyContent = text.slice(headClose + "</head>".length);
      else if (!/^\s*(?:<!doctype\b|<html\b|<head\b)/i.test(text) && text.search(/<head\b/i) < 0) bodyContent = text;
    }
    bodyContent = bodyContent
      .replace(/<\/(?:body|html)\s*>[\s\S]*$/i, "")
      .replace(/<script\b[\s\S]*?(?:<\/script\s*>|$)/gi, "")
      .replace(/<style\b[\s\S]*?(?:<\/style\s*>|$)/gi, "")
      .replace(/<meta\b[^>]*>/gi, "")
      .replace(/<base\b[^>]*>/gi, "")
      .replace(/<link\b[^>]*>/gi, "")
      .replace(/<[a-zA-Z!/?][^>]*$/, "")
      .replace(/```[ \t]*$/, "")
      .trim();

    return {
      hasContent: bodyContent.length > 0,
      title: extractWidgetTitle(text, fallbackTitle || "AI Visualizer"),
      css: cssParts.join("\n"),
      bodyHtml: bodyContent,
      isDark: false
    };
  }

  function buildWidgetToolkitsMarkup(tools, options) {
    var mode = options.mode === "extension" ? "extension" : "standalone";
    var vendor = options.vendorAssets || {};
    var isDark = !!options.isDark;
    var parts = [];

    if (mode === "extension") {
      if (tools.katex && vendor.katexCss) parts.push("<style>" + safeInlineStyle(vendor.katexCss) + "</style>");
      if (tools.hljs) {
        var hCss = isDark ? vendor.hljsDarkCss : vendor.hljsLightCss;
        if (hCss) parts.push("<style>" + safeInlineStyle(hCss) + "</style>");
      }
      if (tools.chart && vendor.chart) parts.push("<script>" + safeInlineScript(vendor.chart) + "</script>");
      if (tools.lucide && vendor.lucide) parts.push("<script>" + safeInlineScript(vendor.lucide) + "</script>");
      if (tools.rough && vendor.rough) parts.push("<script>" + safeInlineScript(vendor.rough) + "</script>");
      if (tools.mermaid && vendor.mermaid) parts.push("<script>" + safeInlineScript(vendor.mermaid) + "</script>");
      if (tools.katex && vendor.katexJs) parts.push("<script>" + safeInlineScript(vendor.katexJs) + "</script>");
      if (tools.katex && vendor.katexAutoRender) parts.push("<script>" + safeInlineScript(vendor.katexAutoRender) + "</script>");
      if (tools.hljs && vendor.hljsJs) parts.push("<script>" + safeInlineScript(vendor.hljsJs) + "</script>");
    } else {
      if (tools.katex) parts.push('<link rel="stylesheet" href="' + CDN_URLS.katexCss + '"/>');
      if (tools.hljs) parts.push('<link rel="stylesheet" href="' + (isDark ? CDN_URLS.hljsDarkCss : CDN_URLS.hljsLightCss) + '"/>');
      if (tools.chart) parts.push('<script src="' + CDN_URLS.chart + '"></script>');
      if (tools.lucide) parts.push('<script src="' + CDN_URLS.lucide + '"></script>');
      if (tools.rough) parts.push('<script src="' + CDN_URLS.rough + '"></script>');
      if (tools.mermaid) parts.push('<script src="' + CDN_URLS.mermaid + '"></script>');
      if (tools.katex) {
        parts.push('<script src="' + CDN_URLS.katexJs + '"></script>');
        parts.push('<script src="' + CDN_URLS.katexAutoRender + '"></script>');
      }
      if (tools.hljs) parts.push('<script src="' + CDN_URLS.hljsJs + '"></script>');
    }
    return parts.join("\n");
  }

  function buildWidgetFontCss(fontBaseUrl) {
    if (!fontBaseUrl) return "";
    var base = fontBaseUrl.endsWith("/") ? fontBaseUrl : fontBaseUrl + "/";
    return (
      "@font-face{font-family:'AlibabaPuHuiTi';src:url('" + base + "AlibabaPuHuiTi-3-55-Regular.woff2') format('woff2');font-weight:400;font-style:normal;font-display:swap;}\n" +
      "@font-face{font-family:'AlibabaPuHuiTi';src:url('" + base + "AlibabaPuHuiTi-3-65-Medium.woff2') format('woff2');font-weight:500;font-style:normal;font-display:swap;}\n" +
      "@font-face{font-family:'AlibabaPuHuiTi';src:url('" + base + "AlibabaPuHuiTi-3-85-Bold.woff2') format('woff2');font-weight:700;font-style:normal;font-display:swap;}\n"
    );
  }

  function buildWidgetGlueScript(isDarkHint, isStandalone) {
    var code = "(function(){\n" +
      "var DARK_HINT=" + (isDarkHint ? "true" : "false") + ";\n" +
      "var STANDALONE=" + (isStandalone ? "true" : "false") + ";\n" +
      "window.__BM_REFRESH_ICONS__=function(){\n" +
      "  try{if(window.lucide&&typeof window.lucide.createIcons==='function'){window.lucide.createIcons();}}catch(e){console.warn('[Widget] lucide:',e);}\n" +
      "};\n" +
      "window.bmAskFollowup=function(text){\n" +
      "  if(STANDALONE||!text)return;\n" +
      "  try{window.parent.postMessage({__bmWidgetInner:true,type:'followup',prompt:String(text).slice(0,300)},'*');}catch(_){}\n" +
      "};\n" +
      "function postHeight(){\n" +
      "  if(STANDALONE)return;\n" +
      "  var h=Math.max(140,Math.ceil(Math.max(document.documentElement.scrollHeight||0,document.body.scrollHeight||0)));\n" +
      "  try{window.parent.postMessage({__bmWidgetInner:true,type:'resize',height:h},'*');}catch(_){}\n" +
      "}\n" +
      "function initTools(){\n" +
      "  window.__BM_REFRESH_ICONS__();\n" +
      "  try{if(window.hljs&&typeof window.hljs.highlightElement==='function'){" +
      "    var blocks=document.querySelectorAll('pre code:not(.hljs)');" +
      "    for(var i=0;i<blocks.length;i++){window.hljs.highlightElement(blocks[i]);}" +
      "  }}catch(e){console.warn('[Widget] hljs:',e);}\n" +
      "  try{if(typeof window.renderMathInElement==='function'){" +
      "    window.renderMathInElement(document.body,{delimiters:[{left:'$$',right:'$$',display:true},{left:'\\\\[',right:'\\\\]',display:true},{left:'\\\\(',right:'\\\\)',display:false}],throwOnError:false});" +
      "  }}catch(e){console.warn('[Widget] katex:',e);}\n" +
      "  try{if(window.mermaid&&typeof window.mermaid.initialize==='function'){" +
      "    var nodes=document.querySelectorAll('.mermaid:not([data-processed])');" +
      "    if(nodes.length){" +
      "      window.mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:DARK_HINT?'dark':'neutral',fontFamily:'inherit'});" +
      "      if(typeof window.mermaid.run==='function'){var p=window.mermaid.run({querySelector:'.mermaid:not([data-processed])'});if(p&&typeof p.catch==='function'){p.catch(function(err){console.warn('[Widget] mermaid:',err);});}}" +
      "    }" +
      "  }}catch(e){console.warn('[Widget] mermaid:',e);}\n" +
      "  requestAnimationFrame(postHeight);\n" +
      "  setTimeout(postHeight,250);\n" +
      "}\n" +
      "if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',initTools,{once:true});}else{initTools();}\n" +
      "if(!STANDALONE&&typeof ResizeObserver!=='undefined'){\n" +
      "  var obs=new ResizeObserver(postHeight);\n" +
      "  if(document.body)obs.observe(document.body);\n" +
      "}\n" +
      "})();";
    return '<script id="bm-widget-glue">\n' + safeInlineScript(code) + "\n</script>";
  }

  function injectWidgetHead(doc, cspMetaTag, stylesBlock, toolkitsMarkup) {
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

    if (cspMetaTag) {
      var charsetMatch = headInner.match(/<meta\b[^>]*charset[^>]*>/i);
      if (charsetMatch) {
        var ins = charsetMatch.index + charsetMatch[0].length;
        headInner = headInner.slice(0, ins) + "\n" + cspMetaTag + headInner.slice(ins);
      } else {
        headInner = cspMetaTag + "\n" + headInner;
      }
    }

    var firstStyleOrLink = headInner.search(/<(?:style|link)\b/i);
    if (firstStyleOrLink >= 0) {
      headInner = headInner.slice(0, firstStyleOrLink) + stylesBlock + headInner.slice(firstStyleOrLink);
    } else {
      headInner = stylesBlock + headInner;
    }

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

  function compileWidgetDocument(options) {
    var opts = options || {};
    var mode = opts.mode === "extension" ? "extension" : "standalone";
    var cleaned = stripWidgetOutput(opts.rawHtml || "");
    if (!cleaned) return "";

    var dp = getDesignPrimitives();
    var fontBaseUrl = opts.fontBaseUrl || "";
    if (fontBaseUrl) {
      var fb = fontBaseUrl.endsWith("/") ? fontBaseUrl : fontBaseUrl + "/";
      cleaned = cleaned.replace(/\.\.\/fonts\//g, fb);
    }
    if (mode === "extension" && dp && typeof dp.sanitizeGeneratedHtmlForSandbox === "function") {
      cleaned = dp.sanitizeGeneratedHtmlForSandbox(cleaned);
    }

    var normalizedTheme = dp ? dp.normalizeTheme(opts.theme) : { mode: "light" };
    var isDark = normalizedTheme.mode === "dark";
    var docTitle = String(opts.title || extractWidgetTitle(cleaned, "AI Visualizer")).trim() || "AI Visualizer";
    var isFullDoc = /^\s*(?:<!doctype\b|<html\b)/i.test(cleaned);
    var tools = detectWidgetTools(cleaned);
    var cspMetaTag = (mode === "extension" && dp) ? dp.buildInnerSandboxCspMeta() : "";
    var baseCss = buildWidgetFontCss(fontBaseUrl) +
      "*,*::before,*::after{box-sizing:border-box;}\n" +
      "html,body{margin:0;padding:0;background:var(--bm-bg,#fff);color:var(--bm-ink,#18181b);font-family:var(--bm-font-sans,system-ui,-apple-system,sans-serif);line-height:1.55;-webkit-font-smoothing:antialiased;}\n" +
      "body{padding:18px;overflow-x:hidden;}\n" +
      ".hljs{background:transparent!important;padding:0!important;}\n";
    var primitivesCss = dp ? dp.buildDesignPrimitivesCss(normalizedTheme, { scope: "widget" }) : "";
    var stylesBlock =
      '<style id="bm-widget-base">\n' + safeInlineStyle(baseCss) + "\n</style>\n" +
      (primitivesCss ? '<style id="bm-design-primitives">\n' + safeInlineStyle(primitivesCss) + "\n</style>\n" : "");
    var toolkitsMarkup = buildWidgetToolkitsMarkup(tools, {
      mode: mode,
      vendorAssets: opts.vendorAssets,
      isDark: isDark
    });
    var glue = buildWidgetGlueScript(isDark, mode === "standalone");

    if (isFullDoc) {
      var doc = injectWidgetHead(cleaned, cspMetaTag, stylesBlock, toolkitsMarkup);
      if (/<\/body>/i.test(doc)) {
        var bIdx = doc.toLowerCase().lastIndexOf("</body>");
        doc = doc.slice(0, bIdx) + glue + "\n" + doc.slice(bIdx);
      } else {
        doc += "\n" + glue;
      }
      if (!/^\s*<!doctype\b/i.test(doc)) {
        doc = "<!DOCTYPE html>\n" + doc;
      }
      return doc;
    }

    return "<!DOCTYPE html>\n" +
      '<html lang="zh-CN">\n<head>\n' +
      '<meta charset="UTF-8"/>\n' +
      (cspMetaTag ? cspMetaTag + "\n" : "") +
      '<meta name="viewport" content="width=device-width,initial-scale=1"/>\n' +
      "<title>" + escapeHtml(docTitle) + "</title>\n" +
      stylesBlock +
      (toolkitsMarkup ? toolkitsMarkup + "\n" : "") +
      "</head>\n<body>\n" +
      cleaned + "\n" +
      glue + "\n" +
      "</body>\n</html>";
  }

  function buildLocalWidgetShell(options) {
    var opts = options || {};
    var dp = getDesignPrimitives();
    var cspMeta = dp ? dp.buildInnerSandboxCspMeta() : "";
    var primitivesCss = dp ? dp.buildDesignPrimitivesCss(opts.theme, { scope: "widget" }) : "";
    var idiomorphJs = safeInlineScript(opts.idiomorphJs || "");
    var baseCss = buildWidgetFontCss(opts.fontBaseUrl || "") +
      "*,*::before,*::after{box-sizing:border-box;}\n" +
      "html,body{margin:0;padding:0;background:var(--bm-bg,#fff);color:var(--bm-ink,#18181b);font-family:var(--bm-font-sans,system-ui,sans-serif);}\n" +
      "#bm-stream-root{padding:18px;}\n";
    var streamHelperCss =
      "[data-bm-streaming='1'] canvas,[data-bm-streaming='1'] .mermaid{min-height:140px;border-radius:10px;border:1px dashed var(--bm-border-strong,rgba(128,128,128,0.35));background:linear-gradient(90deg,rgba(128,128,128,0.06) 25%,rgba(128,128,128,0.13) 50%,rgba(128,128,128,0.06) 75%);background-size:200% 100%;animation:bm-shimmer 1.6s ease-in-out infinite;}\n" +
      "@keyframes bm-shimmer{0%{background-position:200% 0;}100%{background-position:-200% 0;}}\n";
    var patchScript =
      "(function(){\n" +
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
      "    var h=Math.max(140,Math.ceil(document.documentElement.scrollHeight||document.body.scrollHeight||0));\n" +
      "    try{window.parent.postMessage({__bmWidgetInner:true,type:'resize',height:h},'*');}catch(_){}\n" +
      "  }\n" +
      "  window.addEventListener('message',function(e){\n" +
      "    if(e.source!==window.parent||!e.data||e.data.__bmStreamCmd!=='patch')return;\n" +
      "    if(typeof e.data.css==='string'&&e.data.css!==lastCss&&styleEl){lastCss=e.data.css;styleEl.textContent=e.data.css;}\n" +
      "    if(typeof e.data.bodyHtml==='string'&&rootEl){\n" +
      "      try{\n" +
      "        if(window.Idiomorph&&typeof window.Idiomorph.morph==='function'){window.Idiomorph.morph(rootEl,e.data.bodyHtml,morphOpts);}\n" +
      "        else{rootEl.innerHTML=e.data.bodyHtml;}\n" +
      "      }catch(_){rootEl.innerHTML=e.data.bodyHtml;}\n" +
      "    }\n" +
      "    requestAnimationFrame(postHeight);\n" +
      "  });\n" +
      "  if(typeof ResizeObserver!=='undefined'&&rootEl)new ResizeObserver(postHeight).observe(rootEl);\n" +
      "  try{window.parent.postMessage({__bmWidgetInner:true,type:'stream-shell-ready'},'*');}catch(_){}\n" +
      "})();";
    return "<!DOCTYPE html>\n" +
      '<html lang="zh-CN">\n<head>\n' +
      '<meta charset="UTF-8"/>\n' +
      (cspMeta ? cspMeta + "\n" : "") +
      '<meta name="viewport" content="width=device-width,initial-scale=1"/>\n' +
      '<style id="bm-widget-base">\n' + safeInlineStyle(baseCss) + "\n</style>\n" +
      (primitivesCss ? '<style id="bm-design-primitives">\n' + safeInlineStyle(primitivesCss) + "\n</style>\n" : "") +
      '<style id="bm-stream-helper">\n' + streamHelperCss + "</style>\n" +
      '<style id="bm-stream-style"></style>\n' +
      "</head>\n<body>\n" +
      '<div id="bm-stream-root" data-bm-streaming="1"></div>\n' +
      (idiomorphJs ? "<script>\n" + idiomorphJs + "\n</script>\n" : "") +
      "<script>\n" + safeInlineScript(patchScript) + "\n</script>\n" +
      "</body>\n</html>";
  }

  // ── Singleton docked panel UI ──────────────────────────────────────
  var panelEl = null;
  var titleEl = null;
  var intentBadgeEl = null;
  var statusEl = null;
  var statusDotEl = null;
  var stopBtnEl = null;
  var regenBtnEl = null;
  var expandBtnEl = null;
  var downloadBtnEl = null;
  var closeBtnEl = null;
  var excerptEl = null;
  var bodyEl = null;
  var frameEl = null;
  var noticeEl = null;
  var followupInputEl = null;
  var followupSendEl = null;

  var sandboxToken = "";
  var sandboxReady = false;
  var activePort = null;
  var isStreaming = false;
  var shellMounted = false;
  var pendingSnap = null;
  var patchTimer = 0;
  var currentRunId = 0;
  var cachedAssets = {};
  var state = {
    selection: "",
    context: "",
    docTitle: "",
    intent: "auto",
    theme: null,
    widgetHtml: "",
    widgetTitle: "AI Visualizer"
  };

  function makeToken() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID().replace(/-/g, "");
    }
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }

  function svg(pathD, size) {
    var sz = size || 15;
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + sz + '" height="' + sz +
      '" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true"><path d="' + pathD + '"/></svg>';
  }

  function loadAssets(keys) {
    var missing = keys.filter(function (k) {
      if (k === "idiomorph") return !cachedAssets.idiomorph;
      if (k === "chart") return !cachedAssets.chart;
      if (k === "lucide") return !cachedAssets.lucide;
      if (k === "rough") return !cachedAssets.rough;
      if (k === "mermaid") return !cachedAssets.mermaid;
      if (k === "katex") return !cachedAssets.katexJs;
      if (k === "hljs") return !cachedAssets.hljsJs;
      return false;
    });
    if (!missing.length) return Promise.resolve(cachedAssets);
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage({ type: "loadWidgetAssets", keys: missing }, function (resp) {
          if (resp && resp.ok && resp.assets) {
            Object.assign(cachedAssets, resp.assets);
          }
          resolve(cachedAssets);
        });
      } catch (_) {
        resolve(cachedAssets);
      }
    });
  }

  function requiredAssetKeys(html) {
    var tools = detectWidgetTools(html);
    var keys = [];
    if (tools.chart) keys.push("chart");
    if (tools.lucide) keys.push("lucide");
    if (tools.rough) keys.push("rough");
    if (tools.mermaid) keys.push("mermaid");
    if (tools.katex) keys.push("katex");
    if (tools.hljs) keys.push("hljs");
    return keys;
  }

  function postToSandbox(msg) {
    if (!frameEl || !frameEl.contentWindow || !sandboxToken) return;
    var payload = Object.assign({ __bmWidgetToken: sandboxToken }, msg);
    try {
      frameEl.contentWindow.postMessage(payload, "*");
    } catch (_) {}
  }

  function setStatus(mode, text) {
    if (!statusEl || !statusDotEl) return;
    statusEl.textContent = text || "";
    statusDotEl.className = "bsw-viz-dot" + (mode ? " is-" + mode : "");
    if (stopBtnEl) stopBtnEl.hidden = mode !== "streaming";
    if (downloadBtnEl) downloadBtnEl.disabled = !state.widgetHtml;
  }

  function showNotice(text, isError) {
    if (!noticeEl) return;
    if (!text) {
      noticeEl.hidden = true;
      noticeEl.textContent = "";
      return;
    }
    noticeEl.textContent = text;
    noticeEl.className = "bsw-viz-notice" + (isError ? " is-error" : "");
    noticeEl.hidden = false;
  }

  function ensureSandboxFrame() {
    if (frameEl && bodyEl && bodyEl.contains(frameEl)) return;
    sandboxReady = false;
    shellMounted = false;
    sandboxToken = makeToken();
    frameEl = document.createElement("iframe");
    frameEl.className = "bsw-viz-frame";
    frameEl.setAttribute("title", "AI Interactive Visualizer");
    frameEl.src = chrome.runtime.getURL("widget-sandbox.html") + "#" + sandboxToken;
    bodyEl.textContent = "";
    bodyEl.appendChild(frameEl);
  }

  function ensurePanel() {
    if (panelEl) return;
    panelEl = document.createElement("aside");
    panelEl.className = "bsw-visualizer-panel";
    panelEl.hidden = true;
    panelEl.setAttribute("role", "dialog");
    panelEl.setAttribute("aria-label", "AI Interactive Visualizer");

    var head = document.createElement("div");
    head.className = "bsw-viz-head";

    var headLeft = document.createElement("div");
    headLeft.className = "bsw-viz-head-left";
    statusDotEl = document.createElement("span");
    statusDotEl.className = "bsw-viz-dot";
    titleEl = document.createElement("span");
    titleEl.className = "bsw-viz-title";
    titleEl.textContent = "AI Visualizer";
    intentBadgeEl = document.createElement("span");
    intentBadgeEl.className = "bsw-viz-intent";
    intentBadgeEl.textContent = INTENT_LABELS.auto;
    headLeft.appendChild(statusDotEl);
    headLeft.appendChild(titleEl);
    headLeft.appendChild(intentBadgeEl);

    var headRight = document.createElement("div");
    headRight.className = "bsw-viz-head-right";
    statusEl = document.createElement("span");
    statusEl.className = "bsw-viz-status";

    stopBtnEl = document.createElement("button");
    stopBtnEl.type = "button";
    stopBtnEl.className = "bsw-viz-text-btn";
    stopBtnEl.textContent = "Stop";
    stopBtnEl.hidden = true;
    stopBtnEl.addEventListener("click", stopStream);

    regenBtnEl = document.createElement("button");
    regenBtnEl.type = "button";
    regenBtnEl.className = "bsw-viz-icon-btn";
    regenBtnEl.title = "Regenerate";
    regenBtnEl.setAttribute("aria-label", "Regenerate");
    regenBtnEl.innerHTML = svg("M480-160q-134 0-227-93t-93-227q0-134 93-227t227-93q69 0 132 28.5T720-690v-110h80v280H520v-80h168q-32-56-87.5-88T480-720q-100 0-170 70t-70 170q0 100 70 170t170 70q77 0 139-44t87-116h84q-28 106-114 173t-196 67Z");
    regenBtnEl.addEventListener("click", function () {
      if (!state.selection) return;
      startGeneration({ followUp: "" });
    });

    expandBtnEl = document.createElement("button");
    expandBtnEl.type = "button";
    expandBtnEl.className = "bsw-viz-icon-btn";
    expandBtnEl.title = "Expand / Compact";
    expandBtnEl.setAttribute("aria-label", "Expand or compact");
    expandBtnEl.innerHTML = svg("M120-120v-240h80v104l124-124 56 56-124 124h104v80H120Zm480-480v-80h104L580-556l-56-56 124-124H544v-80h240v240h-80Z");
    expandBtnEl.addEventListener("click", function () {
      panelEl.classList.toggle("is-expanded");
    });

    downloadBtnEl = document.createElement("button");
    downloadBtnEl.type = "button";
    downloadBtnEl.className = "bsw-viz-icon-btn";
    downloadBtnEl.title = "Download HTML";
    downloadBtnEl.setAttribute("aria-label", "Download standalone HTML");
    downloadBtnEl.disabled = true;
    downloadBtnEl.innerHTML = svg("M480-320 280-520l56-58 104 104v-326h80v326l104-104 56 58-200 200ZM240-160q-33 0-56.5-23.5T160-240v-120h80v120h480v-120h80v120q0 33-23.5 56.5T720-160H240Z");
    downloadBtnEl.addEventListener("click", downloadStandalone);

    closeBtnEl = document.createElement("button");
    closeBtnEl.type = "button";
    closeBtnEl.className = "bsw-viz-icon-btn";
    closeBtnEl.title = "Close (Esc)";
    closeBtnEl.setAttribute("aria-label", "Close");
    closeBtnEl.innerHTML = svg("m256-200-56-56 224-224-224-224 56-56 224 224 224-224 56 56-224 224 224 224-56 56-224-224-224 224Z");
    closeBtnEl.addEventListener("click", close);

    headRight.appendChild(statusEl);
    headRight.appendChild(stopBtnEl);
    headRight.appendChild(regenBtnEl);
    headRight.appendChild(expandBtnEl);
    headRight.appendChild(downloadBtnEl);
    headRight.appendChild(closeBtnEl);
    head.appendChild(headLeft);
    head.appendChild(headRight);

    excerptEl = document.createElement("details");
    excerptEl.className = "bsw-viz-excerpt";
    var sum = document.createElement("summary");
    sum.textContent = "Selected excerpt";
    var excerptBody = document.createElement("div");
    excerptBody.className = "bsw-viz-excerpt-body";
    excerptEl.appendChild(sum);
    excerptEl.appendChild(excerptBody);
    excerptEl._body = excerptBody;
    excerptEl._summary = sum;

    noticeEl = document.createElement("div");
    noticeEl.className = "bsw-viz-notice";
    noticeEl.hidden = true;

    bodyEl = document.createElement("div");
    bodyEl.className = "bsw-viz-body";

    var footer = document.createElement("div");
    footer.className = "bsw-viz-footer";

    var chipsRow = document.createElement("div");
    chipsRow.className = "bsw-viz-chips";
    QUICK_CHIPS.forEach(function (label) {
      var chip = document.createElement("button");
      chip.type = "button";
      chip.className = "bsw-viz-chip";
      chip.textContent = label;
      chip.addEventListener("click", function () {
        submitFollowup(label);
      });
      chipsRow.appendChild(chip);
    });

    var form = document.createElement("form");
    form.className = "bsw-viz-form";
    followupInputEl = document.createElement("input");
    followupInputEl.type = "text";
    followupInputEl.className = "bsw-viz-input";
    followupInputEl.placeholder = "微调要求，例如：加对数坐标、改成步骤演示…";
    followupSendEl = document.createElement("button");
    followupSendEl.type = "submit";
    followupSendEl.className = "bsw-viz-send";
    followupSendEl.textContent = "发送";
    form.appendChild(followupInputEl);
    form.appendChild(followupSendEl);
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var val = followupInputEl.value.trim();
      if (!val) return;
      followupInputEl.value = "";
      submitFollowup(val);
    });

    footer.appendChild(chipsRow);
    footer.appendChild(form);

    panelEl.appendChild(head);
    panelEl.appendChild(excerptEl);
    panelEl.appendChild(noticeEl);
    panelEl.appendChild(bodyEl);
    panelEl.appendChild(footer);
    document.body.appendChild(panelEl);

    window.addEventListener("message", handleSandboxMessage);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && panelEl && !panelEl.hidden) {
        close();
      }
    });
  }

  function handleSandboxMessage(e) {
    if (!frameEl || e.source !== frameEl.contentWindow) return;
    var msg = e.data;
    if (!msg || msg.__bmWidgetSandbox !== true || msg.token !== sandboxToken) return;

    if (msg.type === "sandbox-ready") {
      sandboxReady = true;
      if (isStreaming && pendingSnap && !patchTimer) {
        flushPatch();
      } else if (!isStreaming && state.widgetHtml) {
        renderFinalWidget(state.widgetHtml, currentRunId);
      }
      return;
    }
    if (msg.type === "resize" && typeof msg.height === "number" && bodyEl) {
      var clamped = Math.max(220, Math.min(Math.round(window.innerHeight * 0.72), msg.height + 6));
      bodyEl.style.minHeight = clamped + "px";
      return;
    }
    if (msg.type === "followup" && typeof msg.prompt === "string") {
      submitFollowup(msg.prompt);
    }
  }

  function flushPatch() {
    patchTimer = 0;
    if (!isStreaming || !pendingSnap) return;
    var snap = pendingSnap;
    pendingSnap = null;
    if (!sandboxReady || !snap.hasContent || !cachedAssets.idiomorph) return;

    if (!shellMounted) {
      var fontBase = "";
      try { fontBase = chrome.runtime.getURL("fonts/"); } catch (_) {}
      var shellHtml = (root.BaselineEditorialRuntime && typeof root.BaselineEditorialRuntime.buildStreamingShellDocument === "function")
        ? root.BaselineEditorialRuntime.buildStreamingShellDocument({
            fontBaseUrl: fontBase,
            theme: state.theme,
            idiomorphJs: cachedAssets.idiomorph,
            title: state.widgetTitle,
            isWidget: true
          })
        : buildLocalWidgetShell({
            fontBaseUrl: fontBase,
            theme: state.theme,
            idiomorphJs: cachedAssets.idiomorph
          });
      postToSandbox({ type: "stream-init", html: shellHtml });
      shellMounted = true;
    }
    postToSandbox({ type: "stream-patch", css: snap.css, bodyHtml: snap.bodyHtml });
  }

  function renderFinalWidget(html, runId) {
    var keys = requiredAssetKeys(html);
    loadAssets(keys).then(function (assets) {
      if (runId !== currentRunId) return;
      var fontBase = "";
      try { fontBase = chrome.runtime.getURL("fonts/"); } catch (_) {}
      var compiled = compileWidgetDocument({
        rawHtml: html,
        mode: "extension",
        title: state.widgetTitle,
        fontBaseUrl: fontBase,
        vendorAssets: assets,
        theme: state.theme
      });
      if (!sandboxReady) return;
      shellMounted = false;
      postToSandbox({ type: "render", html: compiled });
      setStatus("ready", "Interactive");
    });
  }

  function stopStream() {
    if (patchTimer) {
      clearTimeout(patchTimer);
      patchTimer = 0;
    }
    pendingSnap = null;
    if (activePort) {
      try { activePort.postMessage({ type: "cancel" }); } catch (_) {}
      try { activePort.disconnect(); } catch (_) {}
      activePort = null;
    }
    if (isStreaming) {
      isStreaming = false;
      setStatus("idle", "Stopped");
    }
  }

  function submitFollowup(prompt) {
    var text = String(prompt || "").trim();
    if (!text || !state.selection) return;
    startGeneration({ followUp: text });
  }

  function downloadStandalone() {
    if (!state.widgetHtml) return;
    var standalone = compileWidgetDocument({
      rawHtml: state.widgetHtml,
      mode: "standalone",
      title: state.widgetTitle,
      theme: state.theme
    });
    var safeName = String(state.widgetTitle || "ai-visualizer")
      .replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, "")
      .trim() || "ai-visualizer";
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

  function startGeneration(extra) {
    var followUp = extra && extra.followUp ? String(extra.followUp) : "";
    stopStream();
    var runId = ++currentRunId;
    showNotice("", false);

    var settingsPromise = (root.BaselineTranslator && typeof root.BaselineTranslator.loadSettings === "function")
      ? root.BaselineTranslator.loadSettings()
      : Promise.resolve(null);

    settingsPromise.then(function (settings) {
      if (runId !== currentRunId) return;
      if (!settings || !settings.apiKey) {
        setStatus("error", "API Key required");
        showNotice("请先点击右下角主题设置 → AI 配置填写 API Key 后再使用「交互图解」。", true);
        return;
      }

      isStreaming = true;
      shellMounted = false;
      pendingSnap = null;
      if (bodyEl) bodyEl.style.minHeight = "260px";
      setStatus("streaming", followUp ? "Updating…" : "Generating…");
      ensureSandboxFrame();

      var idiomorphPromise = loadAssets(["idiomorph"]);
      var port;
      try {
        port = chrome.runtime.connect({ name: "inline-visualizer" });
      } catch (_) {
        isStreaming = false;
        setStatus("error", "Disconnected");
        showNotice("无法连接扩展后台服务，请刷新页面重试。", true);
        return;
      }
      activePort = port;

      port.onMessage.addListener(function (msg) {
        if (!msg || runId !== currentRunId) return;
        if (msg.type === "chunk") {
          var chars = Number(msg.chars) || (msg.text || "").length;
          setStatus("streaming", "Streaming · " + chars.toLocaleString() + " chars");
          var snap = extractWidgetSnapshot(msg.text || "", state.widgetTitle);
          if (snap.title && snap.title !== "AI Visualizer") {
            state.widgetTitle = snap.title;
            if (titleEl) titleEl.textContent = snap.title;
          }
          if (!snap.hasContent) return;
          pendingSnap = snap;
          idiomorphPromise.then(function () {
            if (runId !== currentRunId || !isStreaming) return;
            if (pendingSnap && !patchTimer) {
              patchTimer = setTimeout(flushPatch, 110);
            }
          });
        } else if (msg.type === "done") {
          if (patchTimer) { clearTimeout(patchTimer); patchTimer = 0; }
          pendingSnap = null;
          isStreaming = false;
          try { port.disconnect(); } catch (_) {}
          if (activePort === port) activePort = null;
          var cleaned = stripWidgetOutput(msg.text || "");
          if (!cleaned) {
            setStatus("error", "Empty output");
            showNotice("模型未返回有效 HTML，请重试或换一种意图。", true);
            return;
          }
          state.widgetHtml = cleaned;
          state.widgetTitle = extractWidgetTitle(cleaned, state.widgetTitle);
          if (titleEl) titleEl.textContent = state.widgetTitle;
          setStatus("streaming", "Activating…");
          renderFinalWidget(cleaned, runId);
        } else if (msg.type === "error") {
          if (patchTimer) { clearTimeout(patchTimer); patchTimer = 0; }
          pendingSnap = null;
          isStreaming = false;
          try { port.disconnect(); } catch (_) {}
          if (activePort === port) activePort = null;
          setStatus("error", "Failed");
          showNotice(msg.message || "生成失败，请稍后重试。", true);
        }
      });

      port.onDisconnect.addListener(function () {
        if (activePort === port) activePort = null;
        if (isStreaming && runId === currentRunId) {
          isStreaming = false;
          setStatus("error", "Disconnected");
        }
      });

      port.postMessage({
        type: "startVisualize",
        selection: state.selection,
        context: state.context,
        docTitle: state.docTitle,
        intent: state.intent,
        theme: state.theme,
        previousHtml: followUp ? state.widgetHtml : "",
        followUp: followUp,
        settings: settings
      });
    });
  }

  function open(opts) {
    var options = opts || {};
    var selection = String(options.selection || "").trim();
    if (!selection) return;
    ensurePanel();
    var dp = getDesignPrimitives();
    state = {
      selection: selection,
      context: String(options.context || "").slice(0, 2400),
      docTitle: String(options.docTitle || "").trim(),
      intent: Object.prototype.hasOwnProperty.call(INTENT_LABELS, options.intent) ? options.intent : "auto",
      theme: options.theme || (dp ? dp.captureHostTheme() : null),
      widgetHtml: "",
      widgetTitle: INTENT_LABELS[options.intent] || "AI Visualizer"
    };

    if (titleEl) titleEl.textContent = "AI Visualizer";
    if (intentBadgeEl) intentBadgeEl.textContent = INTENT_LABELS[state.intent] || "Auto Visual";
    if (excerptEl) {
      excerptEl.open = false;
      var compact = selection.replace(/\s+/g, " ").trim();
      excerptEl._summary.textContent = "Selected: " + (compact.length > 52 ? compact.slice(0, 51) + "…" : compact);
      excerptEl._body.textContent = selection;
    }
    panelEl.hidden = false;
    startGeneration({ followUp: "" });
  }

  function close() {
    stopStream();
    if (panelEl) panelEl.hidden = true;
  }

  function isOpen() {
    return !!(panelEl && !panelEl.hidden);
  }

  root.BaselineInlineVisualizer = {
    open: open,
    close: close,
    isOpen: isOpen,
    compileWidgetDocument: compileWidgetDocument,
    extractWidgetSnapshot: extractWidgetSnapshot
  };
})(typeof globalThis !== "undefined" ? globalThis : (typeof self !== "undefined" ? self : this));
