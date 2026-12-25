/**
 * Web clipper page script (injected on demand via chrome.scripting).
 *
 * Runs in the extension's isolated world AFTER vendor/clipper.js, which
 * provides BaselineClipperLibs = {
 *   Defuddle, createMarkdownContent, Readability, isProbablyReaderable,
 *   TurndownService, gfm
 * }.
 * Exposes self.__bswClip(mode) — called by a follow-up executeScript from
 * the service worker — returning { ok, markdown, name, title, url }.
 *
 *   mode "page"      → Defuddle extraction on a normalized document clone
 *                      (Readability fallback if Defuddle fails or is empty)
 *   mode "selection" → smart-wrapped selection HTML (falls back to "page")
 *
 * Never mutates the live page DOM. Output mirrors Obsidian Web Clipper:
 * YAML frontmatter (title / source / author / site / published / created /
 * description / clipped? / tags) + clean GFM/Obsidian markdown body.
 */
(function () {
  "use strict";

  if (self.__bswClip) return; // idempotent across repeated injections

  const LAZY_IMG_ATTRS = [
    "data-original",
    "data-actualsrc",
    "data-src",
    "data-lazy-src",
    "data-hi-res-src",
    "data-original-src",
    "data-url",
    "data-echo"
  ];

  const HIGH_RES_LAZY_ATTRS = ["data-original", "data-actualsrc", "data-hi-res-src", "data-original-src"];

  const REDIRECT_HOSTS = new Map([
    ["link.zhihu.com", ["target"]],
    ["link.juejin.cn", ["target"]],
    ["link.csdn.net", ["target"]],
    ["link.jianshu.com", ["t", "url"]],
    ["c.pc.qq.com", ["pfurl", "url"]],
    ["www.google.com", ["q", "url"]]
  ]);

  const GH_LANG_MAP = {
    js: "javascript",
    ts: "typescript",
    shell: "bash",
    sh: "bash",
    "html-basic": "html",
    md: "markdown",
    py: "python",
    rb: "ruby",
    yml: "yaml",
    cs: "csharp",
    objectivec: "objc",
    "c++": "cpp"
  };

  const CALLOUT_TYPES = new Set([
    "note", "abstract", "summary", "tldr", "info", "todo", "tip", "hint",
    "important", "success", "check", "done", "question", "help", "faq",
    "warning", "caution", "attention", "failure", "fail", "missing",
    "danger", "error", "bug", "example", "quote", "cite"
  ]);

  const KNOWN_TITLE_SUFFIXES = [
    /\s*[-–—|·]\s*维基百科，自由的百科全书\s*$/,
    /\s*[-–—|·]\s*Wikipedia\s*$/i,
    /\s*[-–—|·]\s*知乎\s*$/,
    /\s*[-–—|·]\s*掘金\s*$/,
    /\s*[-–—|·]\s*CSDN博客\s*$/i,
    /\s*[-–—|·]\s*少数派\s*$/,
    /\s*[-–—|·]\s*博客园\s*$/,
    /\s*[-–—|·]\s*阮一峰的网络日志\s*$/,
    /\s*[-–—]\s*JavaScript\s*\|\s*MDN\s*$/i,
    /\s*\|\s*MDN\s*$/i,
    /\s*[-–—|]\s*MDN Web Docs\s*$/i
  ];

  const CODE_NOISE_SELECTOR = [
    ".copy-code-btn",
    ".copy-button",
    ".btn-copy",
    ".code-block-extension-header",
    ".code-block-extension-copyCodeBtn",
    ".code-block-extension-foldBtn",
    ".zeroclipboard-container",
    "clipboard-copy",
    'button[aria-label*="copy" i]',
    'button[title*="copy" i]',
    ".hljs-button",
    ".hljs-ln-numbers",
    ".line-numbers-rows",
    "ul.code-snippet__line-index",
    ".pre-numbering",
    ".hide-preCode-box",
    "span.line-number"
  ].join(",");

  const WIDTH_DESC_RE = /^(\d+)w,?$/;
  const DENSITY_DESC_RE = /^(\d+(?:\.\d+)?)x,?$/;

  function meta(doc, sel) {
    const el = doc.querySelector(sel);
    return (el && (el.getAttribute("content") || "").trim()) || "";
  }

  function firstMeta(doc, list) {
    for (const sel of list) {
      const v = meta(doc, sel);
      if (v) return v;
    }
    return "";
  }

  function isPlaceholderImgUrl(url) {
    if (!url) return true;
    const s = url.trim();
    if (!s) return true;
    if (/^data:image\/(?:svg\+xml|gif)/i.test(s)) return true;
    if (/^data:[^,]*;base64,/i.test(s) && s.length < 180) return true;
    if (/^data:/i.test(s) && !/^data:image\/(?:png|jpeg|jpg|webp|avif|bmp)/i.test(s)) return true;
    return false;
  }

  function safeAbsUrl(raw, baseUrl) {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (/^(?:javascript|vbscript):/i.test(s)) return "";
    try {
      const u = new URL(s, baseUrl);
      if (u.protocol === "http:" || u.protocol === "https:") return u.href;
      return s;
    } catch (_) {
      return s;
    }
  }

  function unwrapNextImage(raw, baseUrl) {
    if (!raw || !/\/_next\/image\?/i.test(raw)) return raw;
    try {
      const u = new URL(raw, baseUrl);
      if (u.pathname.endsWith("/_next/image")) {
        const inner = u.searchParams.get("url");
        if (inner && (/^https?:\/\//i.test(inner) || inner.startsWith("/") || inner.startsWith("//"))) {
          return new URL(inner, u.origin).href;
        }
      }
    } catch (_) {}
    return raw;
  }

  function parseBestSrcset(srcset) {
    if (!srcset || !srcset.trim()) return "";
    const tokens = srcset.trim().split(/\s+/);
    let bestUrl = "";
    let bestScore = -1;
    let urlParts = [];
    for (const token of tokens) {
      const wm = token.match(WIDTH_DESC_RE);
      const dm = token.match(DENSITY_DESC_RE);
      if (wm) {
        const w = parseInt(wm[1], 10);
        const candidate = urlParts.join(" ").replace(/^,\s*/, "").replace(/,$/, "");
        if (candidate && !isPlaceholderImgUrl(candidate) && w > bestScore) {
          bestScore = w;
          bestUrl = candidate;
        }
        urlParts = [];
      } else if (dm) {
        const d = parseFloat(dm[1]) * 100;
        const candidate = urlParts.join(" ").replace(/^,\s*/, "").replace(/,$/, "");
        if (candidate && !isPlaceholderImgUrl(candidate) && d > bestScore) {
          bestScore = d;
          bestUrl = candidate;
        }
        urlParts = [];
      } else {
        urlParts.push(token);
      }
    }
    if (urlParts.length && !bestUrl) {
      const candidate = urlParts.join(" ").replace(/^,\s*/, "").replace(/,$/, "");
      if (candidate && !isPlaceholderImgUrl(candidate)) bestUrl = candidate;
    }
    return bestUrl;
  }

  function getPictureBestSrc(imgEl) {
    const parent = imgEl.parentElement;
    if (!parent || parent.tagName !== "PICTURE") return "";
    const sources = parent.querySelectorAll("source[srcset]");
    let best = "";
    let bestW = -1;
    for (const src of sources) {
      const srcset = src.getAttribute("srcset") || "";
      const candidate = parseBestSrcset(srcset);
      if (!candidate) continue;
      // Extract max width descriptor if present to compare across sources
      let maxW = 0;
      for (const m of srcset.matchAll(/(\d+)w\b/g)) {
        const w = parseInt(m[1], 10);
        if (w > maxW) maxW = w;
      }
      if (!best || maxW > bestW) {
        best = candidate;
        bestW = maxW;
      }
    }
    return best;
  }

  function hasLazyAttr(imgEl) {
    for (const attr of LAZY_IMG_ATTRS) {
      const v = (imgEl.getAttribute(attr) || "").trim();
      if (v && !isPlaceholderImgUrl(v)) return true;
    }
    return false;
  }

  function pickBestImgSrc(cloneImg, liveImg, baseUrl) {
    const srcAttr = (cloneImg.getAttribute("src") || "").trim();
    const isSrcPlaceholder = isPlaceholderImgUrl(srcAttr);
    let lazyAny = "";
    let lazyHiRes = "";
    for (const attr of LAZY_IMG_ATTRS) {
      const v = (cloneImg.getAttribute(attr) || "").trim();
      if (!v || isPlaceholderImgUrl(v)) continue;
      if (!lazyAny) lazyAny = v;
      if (!lazyHiRes && HIGH_RES_LAZY_ATTRS.includes(attr)) lazyHiRes = v;
    }
    const pictureSrc = getPictureBestSrc(cloneImg);
    const srcsetBest = parseBestSrcset(
      cloneImg.getAttribute("srcset") || cloneImg.getAttribute("data-srcset") || ""
    );
    const liveCurrent = liveImg && liveImg.currentSrc && !isPlaceholderImgUrl(liveImg.currentSrc)
      ? liveImg.currentSrc
      : "";

    let chosen = "";
    if (isSrcPlaceholder) {
      chosen = lazyHiRes || lazyAny || pictureSrc || srcsetBest || liveCurrent || "";
    } else {
      chosen = pictureSrc || lazyHiRes || srcsetBest || srcAttr || lazyAny || liveCurrent || "";
    }

    if (!chosen) return "";
    chosen = unwrapNextImage(chosen, baseUrl);
    return safeAbsUrl(chosen, baseUrl);
  }

  function isTinyLoadedImage(liveImg, cloneImg) {
    const hasLazy = hasLazyAttr(cloneImg) || hasLazyAttr(liveImg);
    if (hasLazy) return false;

    const wAttr = parseInt(cloneImg.getAttribute("width") || "", 10);
    const hAttr = parseInt(cloneImg.getAttribute("height") || "", 10);
    if (wAttr > 0 && wAttr <= 24 && hAttr > 0 && hAttr <= 24) return true;

    if (liveImg && liveImg.complete && liveImg.naturalWidth > 0 && liveImg.naturalHeight > 0) {
      if (liveImg.naturalWidth <= 24 && liveImg.naturalHeight <= 24) return true;
      try {
        const rect = liveImg.getBoundingClientRect();
        if (
          rect.width > 0 && rect.height > 0 &&
          rect.width <= 24 && rect.height <= 24 &&
          !liveImg.closest("figure")
        ) {
          return true;
        }
      } catch (_) {}
    }
    return false;
  }

  function finalizeNormalizedImg(cloneImg, finalUrl) {
    if (!finalUrl) {
      cloneImg.remove();
      return;
    }
    cloneImg.setAttribute("src", finalUrl);
    cloneImg.removeAttribute("srcset");
    cloneImg.removeAttribute("data-srcset");
    for (const attr of LAZY_IMG_ATTRS) cloneImg.removeAttribute(attr);

    // Unwrap <picture> so Defuddle keeps the promoted src AND alt/title intact.
    const parent = cloneImg.parentElement;
    if (parent && parent.tagName === "PICTURE" && parent.parentNode) {
      const cloned = cloneImg.cloneNode(true);
      parent.parentNode.replaceChild(cloned, parent);
    }
  }

  function dedupeFigureNoscript(rootEl) {
    for (const fig of rootEl.querySelectorAll("figure")) {
      const hasRealImg = Array.from(fig.querySelectorAll("img")).some((img) => {
        const s = (img.getAttribute("src") || "").trim();
        return /^https?:\/\//i.test(s);
      });
      if (!hasRealImg) continue;
      for (const ns of fig.querySelectorAll("noscript")) {
        if (/<img\b/i.test(ns.textContent || "") || ns.querySelector("img")) {
          ns.remove();
        }
      }
    }
  }

  function collectShadowPairs(liveDoc, docClone) {
    if (!liveDoc.body || !docClone.body) return [];
    const liveEls = liveDoc.body.querySelectorAll("*");
    const cloneEls = docClone.body.querySelectorAll("*");
    const len = Math.min(liveEls.length, cloneEls.length);
    const pairs = [];
    for (let i = len - 1; i >= 0; i--) {
      const liveEl = liveEls[i];
      const sr = liveEl.shadowRoot;
      if (!sr || !sr.childNodes || sr.childNodes.length === 0) continue;
      // Only flatten content-bearing shadow roots (avoid UI dropdowns, nav, search widgets, ads)
      const hasContent = !!sr.querySelector("pre, code, table, math, blockquote, article");
      const inMain = !!(liveEl.closest && liveEl.closest("main, article, [role='main']"));
      if (!hasContent && !inMain) continue;
      pairs.push({ cloneEl: cloneEls[i], shadowHtml: sr.innerHTML });
    }
    return pairs;
  }

  function applyShadowPairs(shadowPairs, docClone, baseUrl) {
    for (const { cloneEl, shadowHtml } of shadowPairs) {
      if (!cloneEl || !cloneEl.parentNode || !shadowHtml) continue;
      const lightChildren = Array.from(cloneEl.childNodes);
      const parsed = new DOMParser().parseFromString(shadowHtml, "text/html");
      removeAll(parsed.body, ["style", "script", "link[rel='stylesheet']"]);
      const defaultSlot = parsed.body.querySelector("slot:not([name])");
      if (defaultSlot && defaultSlot.parentNode) {
        const frag = docClone.createDocumentFragment();
        for (const n of lightChildren) frag.appendChild(n);
        defaultSlot.parentNode.replaceChild(frag, defaultSlot);
      }
      cloneEl.innerHTML = "";
      while (parsed.body.firstChild) {
        cloneEl.appendChild(docClone.adoptNode(parsed.body.firstChild));
      }
      normalizeImagesSimple(cloneEl, baseUrl);
    }
  }

  // Must run BEFORE any removals on docClone so live/clone indices match 1-to-1.
  function normalizeImagesWithLive(liveDoc, docClone, baseUrl) {
    // Capture shadow DOM pairs first before any <picture>/<img> replacements shift indices.
    const shadowPairs = collectShadowPairs(liveDoc, docClone);
    const liveImgs = liveDoc.querySelectorAll("img");
    const cloneImgs = docClone.querySelectorAll("img");
    const len = Math.min(liveImgs.length, cloneImgs.length);
    for (let i = 0; i < len; i++) {
      const liveImg = liveImgs[i];
      const cloneImg = cloneImgs[i];
      if (!cloneImg.parentNode) continue;
      if (isTinyLoadedImage(liveImg, cloneImg)) {
        cloneImg.remove();
        continue;
      }
      const best = pickBestImgSrc(cloneImg, liveImg, baseUrl);
      finalizeNormalizedImg(cloneImg, best);
    }
    dedupeFigureNoscript(docClone);
    applyShadowPairs(shadowPairs, docClone, baseUrl);
  }

  function normalizeImagesSimple(rootEl, baseUrl) {
    for (const cloneImg of Array.from(rootEl.querySelectorAll("img"))) {
      if (!cloneImg.parentNode) continue;
      const wAttr = parseInt(cloneImg.getAttribute("width") || "", 10);
      const hAttr = parseInt(cloneImg.getAttribute("height") || "", 10);
      if (!hasLazyAttr(cloneImg) && wAttr > 0 && wAttr <= 24 && hAttr > 0 && hAttr <= 24) {
        cloneImg.remove();
        continue;
      }
      const best = pickBestImgSrc(cloneImg, null, baseUrl);
      finalizeNormalizedImg(cloneImg, best);
    }
    dedupeFigureNoscript(rootEl);
  }

  function getText(doc, sel) {
    const el = doc.querySelector(sel);
    return el ? (el.textContent || "").replace(/\s+/g, " ").trim() : "";
  }

  function removeAll(rootEl, selectors) {
    for (const sel of selectors) {
      for (const el of Array.from(rootEl.querySelectorAll(sel))) {
        el.remove();
      }
    }
  }

  function extractWeChatLang(pre, wrapper) {
    const attrLang = (pre.getAttribute("data-lang") || pre.getAttribute("lang") || "").trim();
    if (attrLang) return attrLang.toLowerCase();
    const sources = [pre.className || "", wrapper ? wrapper.className || "" : ""].join(" ");
    for (const m of sources.matchAll(/code-snippet__([a-z0-9_+-]+)/gi)) {
      const token = m[1].toLowerCase();
      if (token === "fix" || token === "line-index" || token === "outer" || token === "highlight") continue;
      return GH_LANG_MAP[token] || token;
    }
    return "";
  }

  function normalizeWeChatCodeBlocks(rootEl, doc) {
    for (const wrapper of Array.from(rootEl.querySelectorAll(".code-snippet__fix"))) {
      removeAll(wrapper, ["ul.code-snippet__line-index"]);
      const pre = wrapper.querySelector("pre");
      if (!pre) continue;
      const lang = extractWeChatLang(pre, wrapper);
      const directCodes = Array.from(pre.children).filter((c) => c.tagName === "CODE");
      let codeText;
      if (directCodes.length > 1) {
        codeText = directCodes.map((c) => c.textContent || "").join("\n");
      } else {
        codeText = pre.textContent || "";
      }
      const newPre = doc.createElement("pre");
      const newCode = doc.createElement("code");
      if (lang) {
        newCode.className = "language-" + lang;
        newCode.setAttribute("data-lang", lang);
      }
      newCode.textContent = codeText;
      newPre.appendChild(newCode);
      if (wrapper.parentNode) wrapper.parentNode.replaceChild(newPre, wrapper);
    }
  }

  function isDecorativeWeChatSvg(svg) {
    if (svg.closest("math, .katex, mjx-container")) return false;
    if (svg.querySelector("text") || svg.getAttribute("aria-label")) return false;
    const w = parseFloat(svg.getAttribute("width") || "0");
    const h = parseFloat(svg.getAttribute("height") || "0");
    // Pure shape SVGs (spacers, dividers, empty rects) with no text labels
    if (svg.querySelectorAll("path, rect, circle, ellipse, line, polyline, polygon").length > 0) {
      if ((w > 0 && h > 0 && (h <= 80 || w <= 80)) || svg.querySelectorAll("image").length === 0) {
        return true;
      }
    }
    return false;
  }

  function detectSiteOverrides(docClone, urlStr) {
    let host = "";
    let pathname = "";
    try {
      const u = new URL(urlStr);
      host = u.hostname.toLowerCase();
      pathname = u.pathname;
    } catch (_) {}

    const overrides = {};

    // 1. 微信公众号
    if (host === "mp.weixin.qq.com") {
      const jsContent = docClone.querySelector("#js_content");
      if (jsContent) {
        jsContent.style.removeProperty("visibility");
        jsContent.style.removeProperty("opacity");
        jsContent.style.removeProperty("display");
        overrides.contentSelector = "#js_content";
      }
      const title = getText(docClone, "#activity-name");
      if (title) overrides.title = title;

      const authorParts = [];
      const metaAuthorNodes = docClone.querySelectorAll("#meta_content .rich_media_meta_text:not(#publish_time)");
      for (const node of metaAuthorNodes) {
        const t = (node.textContent || "").replace(/\s+/g, " ").trim();
        if (t && !authorParts.includes(t)) authorParts.push(t);
      }
      const nick = getText(docClone, "#js_name");
      if (nick && !authorParts.includes(nick)) authorParts.push(nick);
      if (authorParts.length) overrides.author = authorParts.join(" · ");

      const pub = getText(docClone, "#publish_time");
      if (pub) overrides.published = pub;
      overrides.site = "微信公众号";

      normalizeWeChatCodeBlocks(jsContent || docClone, docClone);
      removeAll(docClone, [
        "#js_toobar3",
        ".rich_media_tool",
        "#js_pc_qr_code",
        ".qr_code_pc",
        ".reward_area",
        "#js_tags_preview_toast"
      ]);
      if (jsContent) {
        for (const svg of Array.from(jsContent.querySelectorAll("svg"))) {
          if (isDecorativeWeChatSvg(svg)) svg.remove();
        }
      }
      return overrides;
    }

    // 2. 知乎
    if (host === "zhuanlan.zhihu.com" || host === "www.zhihu.com") {
      const title = getText(docClone, "h1.Post-Title") || getText(docClone, "h1.QuestionHeader-title");
      if (title) overrides.title = title;

      const authorMeta = meta(docClone, '.AuthorInfo meta[itemprop="name"]');
      const author = authorMeta || getText(docClone, ".AuthorInfo-name") || getText(docClone, ".AuthorInfo .UserLink-link");
      if (author) overrides.author = author;

      const pubMeta = firstMeta(docClone, ['meta[itemprop="datePublished"]', 'meta[itemprop="dateModified"]']);
      const timeText = getText(docClone, ".ContentItem-time");
      const dateMatch = timeText.match(/(\d{4}-\d{2}-\d{2})/);
      if (pubMeta) overrides.published = pubMeta;
      else if (dateMatch) overrides.published = dateMatch[1];

      overrides.site = "知乎";
      if (/^\/p\//.test(pathname)) {
        overrides.contentSelector = ".Post-RichTextContainer .RichText, .Post-RichText";
      } else if (/\/question\/.*\/answer\//.test(pathname)) {
        overrides.contentSelector = ".AnswerCard .RichContent-inner .RichText, .RichContent-inner .RichText";
      }
      removeAll(docClone, [
        ".ContentItem-time",
        ".Post-topicsAndReviewer",
        ".Recommendations",
        ".Reward",
        ".ContentItem-actions",
        ".RichContent-actions",
        ".Voters",
        ".ColumnPageHeader"
      ]);
      return overrides;
    }

    // 3. 掘金
    if (host === "juejin.cn") {
      const title = getText(docClone, "h1.article-title");
      if (title) overrides.title = title;
      const author = getText(docClone, ".author-info-block .name") || getText(docClone, ".author-name");
      if (author) overrides.author = author;
      const timeEl = docClone.querySelector("time.time");
      const pub = (timeEl && (timeEl.getAttribute("datetime") || timeEl.textContent || "").trim()) || "";
      if (pub) overrides.published = pub;
      overrides.site = "掘金";
      overrides.contentSelector = "#article-root .markdown-body, .article-content .markdown-body";
      removeAll(docClone, [
        ".code-block-extension-header",
        ".code-block-extension-copyCodeBtn",
        ".code-block-extension-foldBtn"
      ]);
      return overrides;
    }

    // 4. CSDN
    if (host === "blog.csdn.net") {
      const title = getText(docClone, "#articleContentId") || getText(docClone, "h1.title-article");
      if (title) overrides.title = title;
      const author = getText(docClone, ".follow-nickName");
      if (author) overrides.author = author;
      const pub = getText(docClone, ".bar-content .time") || getText(docClone, ".time");
      if (pub) overrides.published = pub;
      overrides.site = "CSDN";
      overrides.contentSelector = "#content_views, #article_content";
      removeAll(docClone, [".hljs-button", ".pre-numbering", ".hide-preCode-box"]);
      return overrides;
    }

    // 5. 少数派
    if (host === "sspai.com") {
      const title = getText(docClone, ".article-title") || getText(docClone, "h1");
      if (title) overrides.title = title;
      const author = getText(docClone, ".author-name");
      if (author) overrides.author = author;
      overrides.site = "少数派";
      overrides.contentSelector = ".article-body, .content.wangEditor-txt";
      return overrides;
    }

    // 6. 博客园
    if (host.endsWith("cnblogs.com")) {
      const title = getText(docClone, "#cb_post_title_url");
      if (title) overrides.title = title;
      overrides.site = "博客园";
      overrides.contentSelector = "#cnblogs_post_body";
      return overrides;
    }

    return overrides;
  }

  function isSoleChildOfBlock(el) {
    const parent = el.parentElement;
    if (!parent || !/^(P|DIV|SECTION|CENTER)$/.test(parent.tagName)) return false;
    for (const child of parent.childNodes) {
      if (child === el) continue;
      if (child.nodeType === 3 && !(child.textContent || "").trim()) continue;
      return false;
    }
    return true;
  }

  function makeMathNode(doc, tex, isBlock) {
    const mathEl = doc.createElementNS("http://www.w3.org/1998/Math/MathML", "math");
    mathEl.setAttribute("display", isBlock ? "block" : "inline");
    mathEl.setAttribute("data-latex", tex);
    const semantics = doc.createElementNS("http://www.w3.org/1998/Math/MathML", "semantics");
    const annotation = doc.createElementNS("http://www.w3.org/1998/Math/MathML", "annotation");
    annotation.setAttribute("encoding", "application/x-tex");
    annotation.textContent = tex;
    semantics.appendChild(annotation);
    mathEl.appendChild(semantics);
    return mathEl;
  }

  function normalizeMathElements(rootEl, doc) {
    // Zhihu math: .ztext-math[data-tex]
    for (const el of Array.from(rootEl.querySelectorAll(".ztext-math[data-tex]"))) {
      if (!el.parentNode) continue;
      let tex = (el.getAttribute("data-tex") || "").trim();
      if (!tex) continue;
      const endsDoubleSlash = /\\\\\s*$/.test(tex);
      const isBlock = endsDoubleSlash || isSoleChildOfBlock(el);
      if (endsDoubleSlash) {
        tex = tex.replace(/\s*\\\\\s*$/, "").trim();
      }
      el.parentNode.replaceChild(makeMathNode(doc, tex, isBlock), el);
    }

    // KaTeX display blocks first
    for (const el of Array.from(rootEl.querySelectorAll(".katex-display"))) {
      if (!el.parentNode) continue;
      const ann = el.querySelector('annotation[encoding="application/x-tex"]');
      const tex = ann ? (ann.textContent || "").trim() : "";
      if (!tex) continue;
      el.parentNode.replaceChild(makeMathNode(doc, tex, true), el);
    }

    // Remaining inline KaTeX
    for (const el of Array.from(rootEl.querySelectorAll(".katex"))) {
      if (!el.parentNode) continue;
      const ann = el.querySelector('annotation[encoding="application/x-tex"]');
      const tex = ann ? (ann.textContent || "").trim() : "";
      if (!tex) continue;
      const isBlock = isSoleChildOfBlock(el);
      el.parentNode.replaceChild(makeMathNode(doc, tex, isBlock), el);
    }

    // MathJax v3 mjx-container
    for (const el of Array.from(rootEl.querySelectorAll("mjx-container"))) {
      if (!el.parentNode) continue;
      const ann = el.querySelector('annotation[encoding="application/x-tex"]');
      const tex = ann ? (ann.textContent || "").trim() : "";
      if (!tex) continue;
      const isBlock = el.getAttribute("display") === "true" || isSoleChildOfBlock(el);
      el.parentNode.replaceChild(makeMathNode(doc, tex, isBlock), el);
    }

    // Legacy MathJax <script type="math/tex">
    for (const el of Array.from(rootEl.querySelectorAll('script[type^="math/tex"]'))) {
      if (!el.parentNode) continue;
      const tex = (el.textContent || "").trim();
      if (!tex) continue;
      const isBlock = /mode\s*=\s*display/i.test(el.getAttribute("type") || "");
      el.parentNode.replaceChild(makeMathNode(doc, tex, isBlock), el);
    }
  }

  function detectLangFromClasses(str) {
    if (!str) return "";
    let m = str.match(/\bhighlight-(?:source|text)-([a-z0-9_+-]+)\b/i);
    if (m) {
      const raw = m[1].toLowerCase();
      return GH_LANG_MAP[raw] || raw;
    }
    m = str.match(/\b(?:language|lang)-([a-z0-9_+-]+)\b/i);
    if (m) {
      const raw = m[1].toLowerCase();
      return GH_LANG_MAP[raw] || raw;
    }
    m = str.match(/\bbrush:\s*([a-z0-9_+-]+)\b/i);
    if (m) {
      const raw = m[1].toLowerCase();
      if (raw === "plain" || raw === "none" || raw === "text") return "";
      return GH_LANG_MAP[raw] || raw;
    }
    return "";
  }

  function detectLangForPre(pre) {
    const code = pre.querySelector("code");
    const candidates = [
      code && (code.getAttribute("data-lang") || code.getAttribute("data-language") || code.getAttribute("lang")),
      pre.getAttribute("data-lang") || pre.getAttribute("data-language") || pre.getAttribute("lang"),
      code && detectLangFromClasses(code.className),
      detectLangFromClasses(pre.className)
    ];
    let p = pre.parentElement;
    for (let d = 0; d < 3 && p; d++, p = p.parentElement) {
      candidates.push(p.getAttribute("data-lang") || p.getAttribute("data-language"));
      candidates.push(detectLangFromClasses(p.className));
    }
    for (const c of candidates) {
      const v = String(c || "").trim().toLowerCase();
      if (v) return GH_LANG_MAP[v] || v;
    }
    return "";
  }

  function normalizeCodeBlocks(rootEl, doc) {
    // Strip copy buttons / headers / line gutters inside <pre> and code wrappers
    for (const pre of Array.from(rootEl.querySelectorAll("pre"))) {
      removeAll(pre, [CODE_NOISE_SELECTOR]);
    }
    for (const wrapper of Array.from(rootEl.querySelectorAll(".highlight, .vp-code-group, [class*='language-'], .code-block"))) {
      if (wrapper.tagName === "CODE" || wrapper.tagName === "PRE") continue;
      if (!wrapper.querySelector("pre")) continue;
      // Only strip known code chrome directly inside code wrappers
      for (const el of Array.from(wrapper.querySelectorAll(CODE_NOISE_SELECTOR))) {
        if (el.closest("pre") || el.parentElement === wrapper || el.closest(".highlight") === wrapper) {
          el.remove();
        }
      }
    }

    for (const pre of Array.from(rootEl.querySelectorAll("pre"))) {
      const lang = detectLangForPre(pre);
      let code = pre.querySelector("code");
      if (!code) {
        code = doc.createElement("code");
        while (pre.firstChild) code.appendChild(pre.firstChild);
        pre.appendChild(code);
      }
      if (lang) {
        code.setAttribute("data-lang", lang);
        pre.setAttribute("data-lang", lang);
        if (!new RegExp("\\blanguage-" + lang.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(code.className || "")) {
          code.className = ((code.className || "") + " language-" + lang).trim();
        }
      }
    }
  }

  function buildStandardCallout(doc, type, titleText, bodyNodes) {
    const outer = doc.createElement("div");
    outer.className = "callout";
    outer.setAttribute("data-callout", type);
    const titleDiv = doc.createElement("div");
    titleDiv.className = "callout-title";
    const titleInner = doc.createElement("div");
    titleInner.className = "callout-title-inner";
    titleInner.textContent = titleText || (type.charAt(0).toUpperCase() + type.slice(1));
    titleDiv.appendChild(titleInner);
    const contentDiv = doc.createElement("div");
    contentDiv.className = "callout-content";
    for (const node of bodyNodes) contentDiv.appendChild(node);
    outer.appendChild(titleDiv);
    outer.appendChild(contentDiv);
    return outer;
  }

  function normalizeCallouts(rootEl, doc) {
    // VitePress .custom-block (skip <details>)
    for (const el of Array.from(rootEl.querySelectorAll(".custom-block"))) {
      if (!el.parentNode || el.tagName === "DETAILS" || el.hasAttribute("data-callout")) continue;
      let type = "";
      for (const cls of el.classList) {
        const lower = cls.toLowerCase();
        if (lower !== "custom-block" && CALLOUT_TYPES.has(lower)) {
          type = lower;
          break;
        }
      }
      if (!type) continue;
      const titleEl = el.querySelector(".custom-block-title");
      const titleText = titleEl ? (titleEl.textContent || "").trim() : "";
      if (titleEl) titleEl.remove();
      const bodyNodes = Array.from(el.childNodes);
      el.parentNode.replaceChild(buildStandardCallout(doc, type, titleText, bodyNodes), el);
    }

    // Docusaurus .theme-admonition
    for (const el of Array.from(rootEl.querySelectorAll(".theme-admonition"))) {
      if (!el.parentNode || el.hasAttribute("data-callout")) continue;
      let type = "note";
      for (const cls of el.classList) {
        const m = cls.match(/^(?:theme-admonition-|admonition-|alert--)(.+)$/i);
        if (m && CALLOUT_TYPES.has(m[1].toLowerCase())) {
          type = m[1].toLowerCase();
          break;
        }
      }
      const titleEl = el.querySelector('[class*="admonitionHeading"]');
      const titleText = titleEl ? (titleEl.textContent || "").trim() : "";
      const contentEl = el.querySelector('[class*="admonitionContent"]');
      const bodyNodes = contentEl ? Array.from(contentEl.childNodes) : Array.from(el.childNodes).filter((n) => n !== titleEl);
      el.parentNode.replaceChild(buildStandardCallout(doc, type, titleText, bodyNodes), el);
    }

    // MkDocs .admonition
    for (const el of Array.from(rootEl.querySelectorAll(".admonition"))) {
      if (!el.parentNode || el.hasAttribute("data-callout")) continue;
      let type = "note";
      for (const cls of el.classList) {
        const lower = cls.toLowerCase();
        if (lower !== "admonition" && CALLOUT_TYPES.has(lower)) {
          type = lower;
          break;
        }
      }
      const titleEl = el.querySelector(".admonition-title");
      const titleText = titleEl ? (titleEl.textContent || "").trim() : "";
      if (titleEl) titleEl.remove();
      const bodyNodes = Array.from(el.childNodes);
      el.parentNode.replaceChild(buildStandardCallout(doc, type, titleText, bodyNodes), el);
    }
  }

  function unwrapRedirectUrl(href) {
    try {
      const u = new URL(href);
      const keys = REDIRECT_HOSTS.get(u.hostname.toLowerCase());
      if (!keys) return href;
      for (const k of keys) {
        const target = u.searchParams.get(k);
        if (target && /^https?:\/\//i.test(target)) return target;
      }
    } catch (_) {}
    return href;
  }

  function stripZeroWidthFromHeadings(rootEl) {
    for (const h of rootEl.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
      for (const anchor of Array.from(h.querySelectorAll(".header-anchor, .headerlink"))) {
        anchor.remove();
      }
      const walker = (h.ownerDocument || document).createTreeWalker(h, 4 /* NodeFilter.SHOW_TEXT */);
      let node;
      while ((node = walker.nextNode())) {
        if (/[\u200B\u200D\uFEFF]/.test(node.textContent || "")) {
          node.textContent = node.textContent.replace(/[\u200B\u200D\uFEFF]/g, "");
        }
      }
    }
  }

  function normalizeLinks(rootEl, baseUrl) {
    stripZeroWidthFromHeadings(rootEl);
    for (const a of rootEl.querySelectorAll("a[href]")) {
      const raw = (a.getAttribute("href") || "").trim();
      const norm = raw.toLowerCase();
      if (!raw || norm.startsWith("#") || norm.startsWith("javascript:") || norm.startsWith("vbscript:")) {
        a.removeAttribute("href");
        continue;
      }
      try {
        const abs = new URL(raw, baseUrl).href;
        a.setAttribute("href", unwrapRedirectUrl(abs));
      } catch (_) {}
    }
  }

  function normalizeDom(rootEl, doc, baseUrl) {
    normalizeMathElements(rootEl, doc);
    normalizeCodeBlocks(rootEl, doc);
    normalizeCallouts(rootEl, doc);
    normalizeLinks(rootEl, baseUrl);
  }

  function cleanTitle(rawTitle, siteName) {
    let t = String(rawTitle || "").replace(/\s+/g, " ").trim();
    if (!t) return "Untitled";
    for (const re of KNOWN_TITLE_SUFFIXES) {
      const next = t.replace(re, "").trim();
      if (next.length >= 2) t = next;
    }
    if (siteName) {
      const esc = siteName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp("\\s*[-–—|·]\\s*" + esc + "\\s*$", "i");
      const next = t.replace(re, "").trim();
      if (next.length >= 2) t = next;
    }
    return t || "Untitled";
  }

  function normalizeDate(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
    m = s.match(/(\d{4})年(\d{1,2})月(\d{1,2})日?/);
    if (m) return m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
    return s;
  }

  function yamlQuote(v) {
    return '"' + String(v)
      .replace(/\r?\n/g, " ")
      .replace(/[\x00-\x1f\x7f]/g, "")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .trim() + '"';
  }

  function isoDate(d) {
    const p = (n) => String(n).padStart(2, "0");
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  function buildFrontmatter(info, isSelection) {
    const lines = ["---"];
    lines.push("title: " + yamlQuote(info.title || "Untitled"));
    lines.push("source: " + yamlQuote(info.url));
    if (info.author) lines.push("author: " + yamlQuote(info.author));
    if (info.site && info.site !== info.author) lines.push("site: " + yamlQuote(info.site));
    if (info.published) lines.push("published: " + yamlQuote(info.published));
    lines.push("created: " + isoDate(new Date()));
    if (info.description) {
      lines.push("description: " + yamlQuote(info.description));
    }
    if (isSelection) {
      lines.push('clipped: "selection"');
    }
    lines.push("tags:");
    lines.push("  - clippings");
    lines.push("---");
    return lines.join("\n");
  }

  function cleanDescription(rawDesc, info) {
    const d = String(rawDesc || "").replace(/\s+/g, " ").trim();
    if (!d) return "";
    if (info.author && d === info.author.replace(/\s+/g, " ").trim()) return "";
    if (info.published && d.includes(info.published) && info.author && d.includes(info.author) && d.length < 80) {
      return "";
    }
    return d.length > 240 ? d.slice(0, 239).trimEnd() + "…" : d;
  }

  function htmlToMarkdown(libs, html, url) {
    if (typeof libs.createMarkdownContent === "function") {
      try {
        return String(libs.createMarkdownContent(html, url) || "").trim();
      } catch (e) {
        console.warn("[Baseline clipper] createMarkdownContent failed:", e);
      }
    }
    const td = new libs.TurndownService({
      headingStyle: "atx",
      hr: "---",
      bulletListMarker: "-",
      codeBlockStyle: "fenced",
      emDelimiter: "*"
    });
    td.use(libs.gfm);
    td.remove(["script", "style", "noscript", "iframe", "object", "embed"]);
    return td.turndown(html).trim();
  }

  function polishProseLineBlock(block) {
    // Replace inline code / math spans with tokens so we can tighten CJK spacing
    // right next to markdown tokens like `**`, `*`, `]`, `)`, `==`, `~~` AND
    // adjacent to `$...$` / `` `...` `` safely without altering inner content.
    const protectedSpans = [];
    const parts = [];
    let i = 0;
    const n = block.length;
    while (i < n) {
      const ch = block[i];
      if (ch === "$" && block[i + 1] === "$") {
        const end = block.indexOf("$$", i + 2);
        if (end !== -1) {
          parts.push("\u0000" + protectedSpans.length + "\u0000");
          protectedSpans.push(block.slice(i, end + 2));
          i = end + 2;
          continue;
        }
      }
      if (ch === "$" && block[i + 1] !== "$" && block[i + 1] && !/\s/.test(block[i + 1]) && block[i - 1] !== "\\") {
        let j = i + 1;
        let found = -1;
        while (j < n && block[j] !== "\n") {
          if (block[j] === "$" && block[j - 1] !== "\\" && !/\s/.test(block[j - 1]) && !/\d/.test(block[j + 1] || "")) {
            found = j;
            break;
          }
          j++;
        }
        if (found !== -1) {
          parts.push("\u0000" + protectedSpans.length + "\u0000");
          protectedSpans.push(block.slice(i, found + 1));
          i = found + 1;
          continue;
        }
      }
      if (ch === "`") {
        let tickEnd = i;
        while (tickEnd < n && block[tickEnd] === "`") tickEnd++;
        const ticks = block.slice(i, tickEnd);
        let search = tickEnd;
        let close = -1;
        while (search < n) {
          const idx = block.indexOf(ticks, search);
          if (idx === -1) break;
          if (block[idx - 1] !== "`" && block[idx + ticks.length] !== "`") {
            close = idx;
            break;
          }
          search = idx + 1;
        }
        if (close !== -1) {
          parts.push("\u0000" + protectedSpans.length + "\u0000");
          protectedSpans.push(block.slice(i, close + ticks.length));
          i = close + ticks.length;
          continue;
        }
      }
      parts.push(ch);
      i++;
    }
    let s = parts.join("");

    // 1. Remove spurious space before CJK closing punctuation after inline MD tokens, tokens, or CJK
    s = s.replace(/(\*\*|\*|\]|\)|==|~~|\u0000|[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])[ \t]+([，。！？；：、）》」』】〉])/g, "$1$2");
    // 2. Remove spurious space after CJK opening punctuation before inline MD tokens, tokens, or CJK
    s = s.replace(/([（《「『【〈])[ \t]+(\*\*|\*|\[|==|~~|\u0000|[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])/g, "$1$2");
    // 3. Remove spurious space between CJK and [CJK...](...) links
    s = s.replace(/([\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])[ \t]+(\[(?=[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff《「『【（]))/g, "$1$2");
    s = s.replace(/(\]\([^)]*\))[ \t]+([\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])/g, (m, link, cjk, offset, str) => {
      // Only tighten when the link text itself ends with CJK or CJK closing punct
      const before = str.slice(Math.max(0, offset - 80), offset);
      if (/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff》」』】）]$/.test(before)) return link + cjk;
      return m;
    });
    // 4. Remove spurious space between CJK and **CJK...** / *CJK...* (preserve spacing around Latin/English words)
    s = s.replace(/([\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])[ \t]+(\*\*|\*)(?=[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])/g, "$1$2");
    s = s.replace(/([\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])(\*\*|\*)[ \t]+(?=[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])/g, "$1$2");
    // 5. Unescape unnecessary numbered heading dot: ## 1\. foo → ## 1. foo
    s = s.replace(/^(#{1,6}\s+\d+)\\\.(\s)/gm, "$1.$2");
    // 6. Strip trailing whitespace on blank lines
    s = s.replace(/^[ \t]+$/gm, "");
    // 7. Restore protected inline code / math spans
    s = s.replace(/\u0000(\d+)\u0000/g, (_, idx) => protectedSpans[Number(idx)]);
    return s;
  }

  function polishMarkdown(md) {
    const lines = String(md || "").split("\n");
    const out = [];
    let fenceChar = "";
    let fenceLen = 0;
    let proseBuf = [];

    function flushProse() {
      if (!proseBuf.length) return;
      out.push(polishProseLineBlock(proseBuf.join("\n")));
      proseBuf = [];
    }

    for (const line of lines) {
      const m = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
      if (fenceChar) {
        out.push(line);
        if (m && m[1][0] === fenceChar && m[1].length >= fenceLen && !line.slice(m[0].length).trim()) {
          fenceChar = "";
          fenceLen = 0;
        }
      } else if (m) {
        flushProse();
        fenceChar = m[1][0];
        fenceLen = m[1].length;
        out.push(line);
      } else {
        proseBuf.push(line);
      }
    }
    flushProse();
    return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function normalizeHeadingCompare(s) {
    return String(s || "").replace(/\s+/g, " ").replace(/[#*_`]/g, "").trim().toLowerCase();
  }

  function stripLeadingDuplicateTitle(body, title) {
    const m = body.match(/^(#{1,2})\s+(.+?)\n+/);
    if (!m) return body;
    const hText = normalizeHeadingCompare(m[2]);
    const tText = normalizeHeadingCompare(title);
    if (hText && tText && hText === tText) {
      return body.slice(m[0].length).trimStart();
    }
    return body;
  }

  function extractCodeTextFromFragment(frag, range) {
    const clone = frag.cloneNode(true);
    for (const br of Array.from(clone.querySelectorAll("br"))) {
      br.parentNode.replaceChild(document.createTextNode("\n"), br);
    }
    const text = clone.textContent || "";
    if (text.includes("\n") || !range) return text;
    try {
      const rText = range.toString();
      if (rText) return rText;
    } catch (_) {}
    return text;
  }

  function computeOlStartIndex(ol, firstLi) {
    const baseStart = parseInt(ol.getAttribute("start") || "1", 10) || 1;
    const children = Array.from(ol.children).filter((c) => c.tagName === "LI");
    const firstText = (firstLi.textContent || "").trim();
    for (let i = 0; i < children.length; i++) {
      if ((children[i].textContent || "").trim() === firstText) {
        return baseStart + i;
      }
    }
    return baseStart;
  }

  function clipSelection(libs) {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;

    const box = document.createElement("div");
    let hasContent = false;

    for (let i = 0; i < sel.rangeCount; i++) {
      const r = sel.getRangeAt(i);
      const frag = r.cloneContents();
      const textCheck = (frag.textContent || "").trim();
      const hasMedia = frag.querySelector && !!frag.querySelector("img, math, .katex, .ztext-math, mjx-container");
      if (!textCheck && !hasMedia) continue;
      hasContent = true;

      const anc = r.commonAncestorContainer.nodeType === 1
        ? r.commonAncestorContainer
        : r.commonAncestorContainer.parentElement;

      const directChildren = Array.from(frag.children || []);
      const hasElement = (tag) => frag.querySelector && !!frag.querySelector(tag);

      // 1. Code block selection inside <pre>
      const livePre = anc && anc.closest ? anc.closest("pre") : null;
      if (livePre && !hasElement("pre")) {
        const lang = detectLangForPre(livePre);
        const pre = document.createElement("pre");
        const code = document.createElement("code");
        if (lang) {
          code.className = "language-" + lang;
          code.setAttribute("data-lang", lang);
        }
        code.textContent = extractCodeTextFromFragment(frag, r);
        pre.appendChild(code);
        box.appendChild(pre);
        continue;
      }

      // 2. List item selection (direct <li> without enclosing <ol>/<ul>)
      const directLis = directChildren.filter((c) => c.tagName === "LI");
      if (directLis.length > 0 && !hasElement("ol") && !hasElement("ul")) {
        const liveList = anc && anc.closest ? anc.closest("ol, ul") : null;
        if (liveList && liveList.tagName === "OL") {
          const ol = document.createElement("ol");
          const start = computeOlStartIndex(liveList, directLis[0]);
          if (start > 1) ol.setAttribute("start", String(start));
          ol.appendChild(frag);
          box.appendChild(ol);
        } else {
          const ul = document.createElement("ul");
          ul.appendChild(frag);
          box.appendChild(ul);
        }
        continue;
      }

      // 3. Table row/cell selection (<tr>/<tbody>/<thead>/<td>/<th> without <table>)
      const hasTableParts = directChildren.some((c) => /^(TR|TBODY|THEAD|TFOOT|TD|TH)$/.test(c.tagName));
      if (hasTableParts && !hasElement("table")) {
        const tbl = document.createElement("table");
        const tbody = document.createElement("tbody");
        let pendingTr = null;
        let hasThead = false;
        let colCount = 0;

        for (const child of Array.from(frag.childNodes)) {
          if (child.nodeType === 1 && (child.tagName === "TD" || child.tagName === "TH")) {
            if (!pendingTr) pendingTr = document.createElement("tr");
            pendingTr.appendChild(child);
          } else if (child.nodeType === 1 && child.tagName === "TR") {
            if (pendingTr) {
              colCount = Math.max(colCount, pendingTr.children.length);
              tbody.appendChild(pendingTr);
              pendingTr = null;
            }
            colCount = Math.max(colCount, child.querySelectorAll("td, th").length);
            tbody.appendChild(child);
          } else if (child.nodeType === 1 && child.tagName === "THEAD") {
            hasThead = true;
            tbl.appendChild(child);
          } else if (child.nodeType === 1 && (child.tagName === "TBODY" || child.tagName === "TFOOT")) {
            for (const tr of child.querySelectorAll("tr")) {
              colCount = Math.max(colCount, tr.querySelectorAll("td, th").length);
            }
            tbl.appendChild(child);
          }
        }
        if (pendingTr) {
          colCount = Math.max(colCount, pendingTr.children.length);
          tbody.appendChild(pendingTr);
        }
        if (tbody.children.length) tbl.appendChild(tbody);

        // Prepend matching <thead> from live table if missing
        const liveTable = anc && anc.closest ? anc.closest("table") : null;
        if (!hasThead && liveTable) {
          const liveThead = liveTable.querySelector("thead");
          const headerRow = liveThead && liveThead.querySelector("tr");
          if (headerRow) {
            const liveHeaderCols = headerRow.querySelectorAll("th, td").length;
            if (!colCount || liveHeaderCols === colCount) {
              tbl.insertBefore(liveThead.cloneNode(true), tbl.firstChild);
            }
          }
        }
        box.appendChild(tbl);
        continue;
      }

      // 4. Blockquote selection
      const liveBq = anc && anc.closest ? anc.closest("blockquote") : null;
      if (liveBq && !hasElement("blockquote")) {
        const bq = document.createElement("blockquote");
        bq.appendChild(frag);
        box.appendChild(bq);
        continue;
      }

      box.appendChild(frag);
    }

    if (!hasContent) return null;

    normalizeImagesSimple(box, location.href);
    normalizeDom(box, document, location.href);

    const body = polishMarkdown(htmlToMarkdown(libs, box.innerHTML, location.href));
    if (!body) return null;

    const canonical = document.querySelector('link[rel="canonical"]');
    const site = firstMeta(document, ['meta[property="og:site_name"]']);
    const info = {
      title: cleanTitle(document.title || "Untitled", site),
      url: (canonical && canonical.href) || location.href,
      author: firstMeta(document, ['meta[name="author"]', 'meta[property="article:author"]']),
      site,
      published: normalizeDate(
        firstMeta(document, [
          'meta[property="article:published_time"]',
          'meta[name="date"]',
          'meta[itemprop="datePublished"]'
        ])
      ),
      description: ""
    };
    return { body, info, isSelection: true };
  }

  function runDefuddle(libs, docClone, options) {
    try {
      const defuddle = new libs.Defuddle(docClone, options);
      return defuddle.parse();
    } catch (e) {
      console.warn("[Baseline clipper] Defuddle failed:", e);
      return null;
    }
  }

  function clipPage(libs) {
    const docClone = document.cloneNode(true);
    // 1. Live-DOM image normalization BEFORE any DOM removals so indices match.
    normalizeImagesWithLive(document, docClone, location.href);
    // 2. Site-specific overrides & noise cleanup on the clone.
    const siteOverrides = detectSiteOverrides(docClone, location.href);
    // 3. Generic modern-web normalizers (math, code blocks, callouts, links).
    normalizeDom(docClone, docClone, location.href);

    const baseOpts = {
      markdown: true,
      url: location.href,
      useAsync: false,
      removeSmallImages: false
    };

    let defRes = null;
    if (siteOverrides.contentSelector) {
      defRes = runDefuddle(libs, docClone, Object.assign({}, baseOpts, {
        contentSelector: siteOverrides.contentSelector
      }));
    }
    if (!defRes || !(defRes.content || "").trim()) {
      defRes = runDefuddle(libs, docClone.cloneNode(true), baseOpts);
    }

    const bodyTextLen = (document.body && document.body.innerText ? document.body.innerText.trim().length : 0);
    let body = defRes && defRes.content ? polishMarkdown(defRes.content) : "";
    let article = null;

    // Fallback to Readability if Defuddle failed or returned near-empty output
    if (!body || (body.length < 20 && bodyTextLen > 200)) {
      try {
        const rdClone = document.cloneNode(true);
        normalizeImagesWithLive(document, rdClone, location.href);
        const rdOverrides = detectSiteOverrides(rdClone, location.href);
        void rdOverrides;
        normalizeDom(rdClone, rdClone, location.href);
        article = new libs.Readability(rdClone).parse();
        if (article && article.content) {
          const parsedDoc = new DOMParser().parseFromString(article.content, "text/html");
          const box = parsedDoc.body || document.createElement("div");
          normalizeImagesSimple(box, location.href);
          normalizeDom(box, parsedDoc, location.href);
          body = polishMarkdown(htmlToMarkdown(libs, box.innerHTML, location.href));
        } else if (rdClone.body) {
          body = polishMarkdown(htmlToMarkdown(libs, rdClone.body.innerHTML, location.href));
        }
      } catch (e) {
        console.warn("[Baseline clipper] Readability fallback failed:", e);
      }
    }

    const canonical = document.querySelector('link[rel="canonical"]');
    const site =
      siteOverrides.site ||
      (defRes && defRes.site) ||
      firstMeta(document, ['meta[property="og:site_name"]']);

    const rawTitle =
      siteOverrides.title ||
      (defRes && defRes.title) ||
      (article && article.title) ||
      document.title ||
      "Untitled";

    const info = {
      title: cleanTitle(rawTitle, site),
      url: (canonical && canonical.href) || location.href,
      author:
        siteOverrides.author ||
        (defRes && defRes.author) ||
        (article && article.byline) ||
        firstMeta(document, ['meta[name="author"]', 'meta[property="article:author"]']),
      site: site || "",
      published: normalizeDate(
        siteOverrides.published ||
        (defRes && defRes.published) ||
        (article && article.publishedTime) ||
        firstMeta(document, [
          'meta[property="article:published_time"]',
          'meta[name="date"]',
          'meta[itemprop="datePublished"]'
        ])
      ),
      description: ""
    };

    const rawDesc =
      siteOverrides.description ||
      (defRes && defRes.description) ||
      (article && article.excerpt) ||
      firstMeta(document, ['meta[name="description"]', 'meta[property="og:description"]']);
    info.description = cleanDescription(rawDesc, info);

    body = stripLeadingDuplicateTitle(body, info.title);
    return { body, info, isSelection: false };
  }

  self.__bswClip = function (mode) {
    try {
      const libs = self.BaselineClipperLibs;
      if (!libs) {
        return { ok: false, error: "clipper libs missing — reload the extension" };
      }
      const got = (mode === "selection" && clipSelection(libs)) || clipPage(libs);
      if (!got || !got.body) {
        return { ok: false, error: "nothing to clip on this page" };
      }
      const { body, info, isSelection } = got;
      const bodyAlreadyHasH1 = isSelection && /^#\s+/.test(body);
      const heading = bodyAlreadyHasH1 ? "" : "# " + info.title + "\n\n";
      const markdown =
        buildFrontmatter(info, isSelection) + "\n\n" + heading + body + "\n";
      const name = (info.title || "clipping")
        .replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").trim()
        .slice(0, 120) + ".md";
      return { ok: true, markdown, name, title: info.title, url: info.url };
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  };
})();
