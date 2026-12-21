/**
 * Shared Design System primitives, host theme capture, prompt hints,
 * and sandbox HTML/CSP sanitization helpers for Beautiful Markdown's
 * Intelligent UI surfaces (AI Slides, AI Report, AI Dashboard, and
 * inline AI Interactive Visualizer widgets).
 *
 * UMD/IIFE — compatible with browser pages, content scripts,
 * MV3 Service Worker importScripts, and Node verification scripts.
 */
(function (root) {
  "use strict";

  var FONT_SANS_FALLBACK =
    "'AlibabaPuHuiTi','PingFang SC','Noto Sans SC','Hiragino Sans GB','Microsoft YaHei',system-ui,-apple-system,sans-serif";
  var FONT_SERIF_FALLBACK =
    "Georgia,'Songti SC','STSong','Noto Serif SC','SimSun','Times New Roman',serif";
  var FONT_MONO_FALLBACK =
    "'JetBrains Mono',ui-monospace,'SF Mono',Menlo,Consolas,monospace";

  var PRESET_PALETTES = {
    default: {
      label: "Vibe",
      light: {
        bg: "#fafafa",
        surface: "#f2f2f0",
        surface2: "#eaeae6",
        ink: "#191a1b",
        muted: "#525257",
        faint: "#787880",
        border: "rgba(25,26,27,0.12)",
        borderStrong: "rgba(25,26,27,0.22)",
        accent: "#2451b2",
        accentSoft: "rgba(36,81,178,0.10)",
        good: "#15803d",
        warn: "#b45309",
        bad: "#be123c",
        codeBg: "#f2f2f0",
        codeInk: "#1d3557",
        radius: "10px",
        fontSans: FONT_SANS_FALLBACK,
        fontSerif: FONT_SERIF_FALLBACK,
        fontMono: FONT_MONO_FALLBACK
      },
      dark: {
        bg: "#1d1d1c",
        surface: "#262624",
        surface2: "#30302d",
        ink: "#f0efeb",
        muted: "#b8b6af",
        faint: "#8a8880",
        border: "rgba(240,239,235,0.13)",
        borderStrong: "rgba(240,239,235,0.24)",
        accent: "#6b9bff",
        accentSoft: "rgba(107,155,255,0.16)",
        good: "#34d399",
        warn: "#fbbf24",
        bad: "#fb7185",
        codeBg: "#262624",
        codeInk: "#a5c4ff",
        radius: "10px",
        fontSans: FONT_SANS_FALLBACK,
        fontSerif: FONT_SERIF_FALLBACK,
        fontMono: FONT_MONO_FALLBACK
      }
    },
    claude: {
      label: "Claude",
      light: {
        bg: "#FAF9F5",
        surface: "#F5F4ED",
        surface2: "#ECEAE0",
        ink: "#141413",
        muted: "#3D3D3A",
        faint: "#73726C",
        border: "rgba(31,30,29,0.15)",
        borderStrong: "rgba(31,30,29,0.28)",
        accent: "#D97757",
        accentSoft: "rgba(217,119,87,0.13)",
        good: "#1f6f4a",
        warn: "#a85c1b",
        bad: "#a63232",
        codeBg: "#F5F4ED",
        codeInk: "#8A2424",
        radius: "11px",
        fontSans: FONT_SANS_FALLBACK,
        fontSerif: FONT_SERIF_FALLBACK,
        fontMono: FONT_MONO_FALLBACK
      },
      dark: {
        bg: "#30302E",
        surface: "#262624",
        surface2: "#1f1f1d",
        ink: "#FAF9F5",
        muted: "#C2C0B6",
        faint: "#9A9C92",
        border: "rgba(222,220,209,0.15)",
        borderStrong: "rgba(222,220,209,0.28)",
        accent: "#D97757",
        accentSoft: "rgba(217,119,87,0.18)",
        good: "#4ade80",
        warn: "#fbbf24",
        bad: "#f87171",
        codeBg: "#262624",
        codeInk: "#FE8181",
        radius: "11px",
        fontSans: FONT_SANS_FALLBACK,
        fontSerif: FONT_SERIF_FALLBACK,
        fontMono: FONT_MONO_FALLBACK
      }
    },
    paper: {
      label: "Paper",
      light: {
        bg: "#FBF8F1",
        surface: "#F4F0E5",
        surface2: "#ECE6D8",
        ink: "#372F24",
        muted: "#6B6152",
        faint: "#8E8170",
        border: "rgba(55,47,36,0.15)",
        borderStrong: "rgba(55,47,36,0.28)",
        accent: "#8A6D46",
        accentSoft: "rgba(138,109,70,0.12)",
        good: "#2f6b47",
        warn: "#9c621c",
        bad: "#9b342b",
        codeBg: "#F3EAD6",
        codeInk: "#7A4A2B",
        radius: "8px",
        fontSans: FONT_SERIF_FALLBACK,
        fontSerif: FONT_SERIF_FALLBACK,
        fontMono: FONT_MONO_FALLBACK
      },
      dark: {
        bg: "#211E1B",
        surface: "#262320",
        surface2: "#302C28",
        ink: "#E6DFD2",
        muted: "#B9B1A2",
        faint: "#8A8375",
        border: "rgba(230,223,210,0.15)",
        borderStrong: "rgba(230,223,210,0.28)",
        accent: "#C2A478",
        accentSoft: "rgba(194,164,120,0.18)",
        good: "#68b684",
        warn: "#d9a557",
        bad: "#d9736b",
        codeBg: "#2C2823",
        codeInk: "#D8A87C",
        radius: "8px",
        fontSans: FONT_SERIF_FALLBACK,
        fontSerif: FONT_SERIF_FALLBACK,
        fontMono: FONT_MONO_FALLBACK
      }
    },
    "stone-gnome": {
      label: "Stone",
      light: {
        bg: "#FAFAFB",
        surface: "#EBEBED",
        surface2: "#E1E1E5",
        ink: "#2E2E33",
        muted: "#5C5C62",
        faint: "#85858B",
        border: "rgba(46,46,51,0.14)",
        borderStrong: "rgba(46,46,51,0.25)",
        accent: "#3584E4",
        accentSoft: "rgba(53,132,228,0.12)",
        good: "#26a269",
        warn: "#c64600",
        bad: "#c01c28",
        codeBg: "#EBEBED",
        codeInk: "#4E57BA",
        radius: "10px",
        fontSans: FONT_SANS_FALLBACK,
        fontSerif: FONT_SERIF_FALLBACK,
        fontMono: FONT_MONO_FALLBACK
      },
      dark: {
        bg: "#1E1E22",
        surface: "#28282E",
        surface2: "#32323A",
        ink: "#ECECEC",
        muted: "#B8B8BA",
        faint: "#8E8E90",
        border: "rgba(236,236,236,0.14)",
        borderStrong: "rgba(236,236,236,0.25)",
        accent: "#62A0EA",
        accentSoft: "rgba(98,160,234,0.18)",
        good: "#57e389",
        warn: "#ffa348",
        bad: "#f66151",
        codeBg: "#28282E",
        codeInk: "#99C1F1",
        radius: "10px",
        fontSans: FONT_SANS_FALLBACK,
        fontSerif: FONT_SERIF_FALLBACK,
        fontMono: FONT_MONO_FALLBACK
      }
    },
    minimal: {
      label: "Minimal",
      light: {
        bg: "#FFFFFF",
        surface: "#F6F6F6",
        surface2: "#EEEEEE",
        ink: "#0F0F0F",
        muted: "#555555",
        faint: "#7A7A7A",
        border: "rgba(15,15,15,0.12)",
        borderStrong: "rgba(15,15,15,0.24)",
        accent: "#111111",
        accentSoft: "rgba(17,17,17,0.08)",
        good: "#166534",
        warn: "#92400e",
        bad: "#991b1b",
        codeBg: "#F6F6F6",
        codeInk: "#111111",
        radius: "6px",
        fontSans: FONT_SANS_FALLBACK,
        fontSerif: FONT_SERIF_FALLBACK,
        fontMono: FONT_MONO_FALLBACK
      },
      dark: {
        bg: "#181818",
        surface: "#222222",
        surface2: "#2C2C2C",
        ink: "#EAEAEA",
        muted: "#A6A6A6",
        faint: "#7A7A7A",
        border: "rgba(234,234,234,0.14)",
        borderStrong: "rgba(234,234,234,0.26)",
        accent: "#E5E5E5",
        accentSoft: "rgba(229,229,229,0.14)",
        good: "#4ade80",
        warn: "#fbbf24",
        bad: "#f87171",
        codeBg: "#222222",
        codeInk: "#E5E5E5",
        radius: "6px",
        fontSans: FONT_SANS_FALLBACK,
        fontSerif: FONT_SERIF_FALLBACK,
        fontMono: FONT_MONO_FALLBACK
      }
    }
  };

  var INNER_SANDBOX_CSP =
    "default-src 'none'; " +
    "script-src 'unsafe-inline' 'unsafe-eval' blob:; " +
    "style-src 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src data: blob: chrome-extension: https://fonts.gstatic.com; " +
    "img-src data: blob:; " +
    "connect-src 'none'; " +
    "media-src 'none'; " +
    "object-src 'none'; " +
    "form-action 'none'; " +
    "frame-src 'none';";

  var UNSAFE_CSS_RE = /[;{}]|<\/|url\s*\(|expression\s*\(|@import|[\r\n]/i;

  function sanitizeCssValue(val, fallback) {
    if (typeof val !== "string") return fallback;
    var s = val.trim();
    if (!s || s.length > 240 || UNSAFE_CSS_RE.test(s)) return fallback;
    return s;
  }

  function safeInlineStyle(css) {
    return String(css || "").replace(/<\/(style)/gi, "<\\/$1");
  }

  function normalizeTheme(theme) {
    var src = theme && typeof theme === "object" ? theme : {};
    var rawPreset = typeof src.preset === "string" ? src.preset.trim() : "default";
    var preset = Object.prototype.hasOwnProperty.call(PRESET_PALETTES, rawPreset)
      ? rawPreset
      : "default";
    var mode = src.mode === "dark" ? "dark" : "light";
    var bundle = PRESET_PALETTES[preset];
    var base = bundle[mode];
    var out = {
      preset: preset,
      label: sanitizeCssValue(src.label, bundle.label),
      mode: mode
    };
    var keys = [
      "bg", "surface", "surface2", "ink", "muted", "faint",
      "border", "borderStrong", "accent", "accentSoft",
      "good", "warn", "bad", "codeBg", "codeInk",
      "radius", "fontSans", "fontSerif", "fontMono"
    ];
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      out[k] = sanitizeCssValue(src[k], base[k]);
    }
    return out;
  }

  function readCssVar(csList, name) {
    for (var i = 0; i < csList.length; i++) {
      var cs = csList[i];
      if (!cs) continue;
      try {
        var v = cs.getPropertyValue(name);
        if (v && v.trim() && v.trim().indexOf("var(") === -1) {
          return v.trim();
        }
      } catch (_) {}
    }
    return "";
  }

  function captureHostTheme(doc) {
    var d = doc || (typeof document !== "undefined" ? document : null);
    if (!d || !d.documentElement || !d.body) {
      return normalizeTheme(null);
    }
    var preset = d.documentElement.getAttribute("data-bsw-preset") || "default";
    var mode = d.body.classList && d.body.classList.contains("theme-dark") ? "dark" : "light";
    var base = normalizeTheme({ preset: preset, mode: mode });

    if (typeof getComputedStyle !== "function") return base;
    var preview = null;
    try { preview = d.querySelector(".markdown-preview-view"); } catch (_) {}
    var csList = [];
    if (preview) {
      try { csList.push(getComputedStyle(preview)); } catch (_) {}
    }
    try { csList.push(getComputedStyle(d.body)); } catch (_) {}
    try { csList.push(getComputedStyle(d.documentElement)); } catch (_) {}

    var bg = readCssVar(csList, "--background-primary");
    var surface = readCssVar(csList, "--background-secondary");
    var ink = readCssVar(csList, "--text-normal");
    var muted = readCssVar(csList, "--text-muted");
    var faint = readCssVar(csList, "--text-faint");
    var border = readCssVar(csList, "--background-modifier-border");
    var accent = readCssVar(csList, "--interactive-accent");
    var codeBg = readCssVar(csList, "--code-background");
    var codeInk = readCssVar(csList, "--code-normal");

    return normalizeTheme({
      preset: preset,
      label: base.label,
      mode: mode,
      bg: bg || base.bg,
      surface: surface || base.surface,
      surface2: base.surface2,
      ink: ink || base.ink,
      muted: muted || base.muted,
      faint: faint || base.faint,
      border: border || base.border,
      borderStrong: base.borderStrong,
      accent: accent || base.accent,
      accentSoft: base.accentSoft,
      good: base.good,
      warn: base.warn,
      bad: base.bad,
      codeBg: codeBg || base.codeBg,
      codeInk: codeInk || base.codeInk,
      radius: base.radius,
      fontSans: base.fontSans,
      fontSerif: base.fontSerif,
      fontMono: base.fontMono
    });
  }

  function buildDesignPrimitivesCss(theme, opts) {
    var t = normalizeTheme(theme);
    var options = opts && typeof opts === "object" ? opts : {};
    var isWidget = options.scope === "widget";
    var css =
      ":root{\n" +
      "  color-scheme:" + t.mode + ";\n" +
      "  --bm-bg:" + t.bg + ";\n" +
      "  --bm-surface:" + t.surface + ";\n" +
      "  --bm-surface-2:" + t.surface2 + ";\n" +
      "  --bm-ink:" + t.ink + ";\n" +
      "  --bm-muted:" + t.muted + ";\n" +
      "  --bm-faint:" + t.faint + ";\n" +
      "  --bm-border:" + t.border + ";\n" +
      "  --bm-border-strong:" + t.borderStrong + ";\n" +
      "  --bm-accent:" + t.accent + ";\n" +
      "  --bm-accent-soft:" + t.accentSoft + ";\n" +
      "  --bm-good:" + t.good + ";\n" +
      "  --bm-warn:" + t.warn + ";\n" +
      "  --bm-bad:" + t.bad + ";\n" +
      "  --bm-code-bg:" + t.codeBg + ";\n" +
      "  --bm-code-ink:" + t.codeInk + ";\n" +
      "  --bm-radius:" + t.radius + ";\n" +
      "  --bm-font-sans:" + t.fontSans + ";\n" +
      "  --bm-font-serif:" + t.fontSerif + ";\n" +
      "  --bm-font-mono:" + t.fontMono + ";\n" +
      "}\n" +
      ".bm-stack{display:flex;flex-direction:column;gap:14px;}\n" +
      ".bm-row{display:flex;flex-wrap:wrap;align-items:center;gap:10px;}\n" +
      ".bm-grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;}\n" +
      ".bm-grid-3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;}\n" +
      ".bm-grid-auto{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;}\n" +
      ".bm-split{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:18px;align-items:start;}\n" +
      (isWidget
        ? "@media(max-width:480px){.bm-grid-2,.bm-grid-3,.bm-split{grid-template-columns:1fr;}}\n"
        : "@media(max-width:760px){.bm-grid-2,.bm-grid-3,.bm-split{grid-template-columns:1fr;}}\n") +
      ".bm-card{background:var(--bm-surface);border:1px solid var(--bm-border);border-radius:var(--bm-radius);padding:16px 18px;color:var(--bm-ink);}\n" +
      ".bm-panel{background:var(--bm-surface-2);border:1px solid var(--bm-border);border-radius:var(--bm-radius);padding:14px 16px;color:var(--bm-ink);}\n" +
      ".bm-callout{background:var(--bm-surface);border:1px solid var(--bm-border);border-left:3px solid var(--bm-border-strong);border-radius:var(--bm-radius);padding:12px 15px;font-size:0.94em;line-height:1.6;color:var(--bm-ink);}\n" +
      ".bm-callout.is-accent{border-left-color:var(--bm-accent);background:var(--bm-accent-soft);}\n" +
      ".bm-callout.is-good{border-left-color:var(--bm-good);}\n" +
      ".bm-callout.is-warn{border-left-color:var(--bm-warn);}\n" +
      ".bm-callout.is-bad{border-left-color:var(--bm-bad);}\n" +
      ".bm-divider{height:1px;border:0;background:var(--bm-border);margin:14px 0;}\n" +
      ".bm-kicker{font-size:11.5px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:var(--bm-muted);margin:0 0 6px;}\n" +
      ".bm-kpi{background:var(--bm-surface);border:1px solid var(--bm-border);border-radius:var(--bm-radius);padding:14px 16px;display:flex;flex-direction:column;gap:4px;min-width:0;}\n" +
      ".bm-kpi-label{font-size:12px;color:var(--bm-muted);line-height:1.3;}\n" +
      ".bm-kpi-value{font-size:clamp(1.35rem,2.4vw,1.95rem);font-weight:700;line-height:1.15;letter-spacing:-0.02em;font-variant-numeric:tabular-nums;color:var(--bm-ink);}\n" +
      ".bm-kpi-delta{font-size:12px;font-variant-numeric:tabular-nums;color:var(--bm-muted);}\n" +
      ".bm-kpi-delta.is-up{color:var(--bm-good);}\n" +
      ".bm-kpi-delta.is-down{color:var(--bm-bad);}\n" +
      ".bm-badge,.bm-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:500;line-height:1.25;background:var(--bm-surface-2);color:var(--bm-muted);border:1px solid var(--bm-border);white-space:nowrap;}\n" +
      ".bm-badge.is-accent,.bm-pill.is-accent{background:var(--bm-accent-soft);color:var(--bm-accent);border-color:transparent;}\n" +
      ".bm-table-wrap{width:100%;overflow-x:auto;border:1px solid var(--bm-border);border-radius:var(--bm-radius);}\n" +
      ".bm-table{width:100%;border-collapse:collapse;font-size:0.9em;font-variant-numeric:tabular-nums;color:var(--bm-ink);}\n" +
      ".bm-table th,.bm-table td{padding:9px 12px;text-align:left;border-bottom:1px solid var(--bm-border);vertical-align:top;}\n" +
      ".bm-table th{font-size:12px;font-weight:600;color:var(--bm-muted);background:var(--bm-surface-2);white-space:nowrap;}\n" +
      ".bm-table tr:last-child td{border-bottom:0;}\n" +
      ".bm-controls{display:flex;flex-direction:column;gap:12px;background:var(--bm-surface);border:1px solid var(--bm-border);border-radius:var(--bm-radius);padding:14px 16px;}\n" +
      ".bm-field{display:flex;flex-direction:column;gap:6px;min-width:0;}\n" +
      ".bm-field-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:12.5px;color:var(--bm-muted);}\n" +
      ".bm-field-head strong,.bm-field-head output{color:var(--bm-ink);font-weight:600;font-variant-numeric:tabular-nums;}\n" +
      "input[type='range'].bm-slider{-webkit-appearance:none;appearance:none;width:100%;height:5px;border-radius:999px;background:var(--bm-border-strong);outline:none;cursor:pointer;accent-color:var(--bm-accent);}\n" +
      "input[type='range'].bm-slider::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:16px;height:16px;border-radius:50%;background:var(--bm-accent);border:2px solid var(--bm-bg);box-shadow:0 1px 4px rgba(0,0,0,0.25);cursor:pointer;}\n" +
      ".bm-tabs{display:inline-flex;flex-wrap:wrap;gap:4px;padding:3px;border-radius:calc(var(--bm-radius) + 1px);background:var(--bm-surface-2);border:1px solid var(--bm-border);}\n" +
      ".bm-tab{appearance:none;border:0;background:transparent;color:var(--bm-muted);font:inherit;font-size:12.5px;font-weight:500;padding:6px 12px;border-radius:calc(var(--bm-radius) - 2px);cursor:pointer;transition:background 0.14s ease,color 0.14s ease;}\n" +
      ".bm-tab:hover{color:var(--bm-ink);}\n" +
      ".bm-tab.is-active,.bm-tab[aria-selected='true']{background:var(--bm-bg);color:var(--bm-ink);box-shadow:0 1px 2px rgba(0,0,0,0.08);}\n" +
      ".bm-btn,.bm-btn-primary,.bm-chip{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;font:inherit;font-size:12.5px;font-weight:500;line-height:1.2;padding:7px 13px;border-radius:var(--bm-radius);border:1px solid var(--bm-border);background:var(--bm-surface);color:var(--bm-ink);cursor:pointer;transition:background 0.14s ease,border-color 0.14s ease,color 0.14s ease;}\n" +
      ".bm-btn:hover,.bm-chip:hover{background:var(--bm-surface-2);border-color:var(--bm-border-strong);}\n" +
      ".bm-btn-primary{background:var(--bm-accent);border-color:var(--bm-accent);color:#fff;}\n" +
      ".bm-btn-primary:hover{filter:brightness(1.06);}\n" +
      ".bm-chip{border-radius:999px;padding:5px 11px;font-size:12px;color:var(--bm-muted);}\n" +
      ".bm-chip.is-active{background:var(--bm-accent-soft);border-color:var(--bm-accent);color:var(--bm-accent);}\n" +
      ".bm-toggle{display:inline-flex;align-items:center;gap:8px;font-size:12.5px;color:var(--bm-ink);cursor:pointer;user-select:none;}\n" +
      ".bm-toggle input{accent-color:var(--bm-accent);width:15px;height:15px;cursor:pointer;}\n" +
      ".bm-progress{width:100%;height:7px;border-radius:999px;background:var(--bm-surface-2);overflow:hidden;border:1px solid var(--bm-border);}\n" +
      ".bm-progress-bar{height:100%;background:var(--bm-accent);border-radius:999px;transition:width 0.2s ease;}\n" +
      ".bm-step-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}\n" +
      ".bm-step-bar>*{flex:0 0 auto;}\n";

    return safeInlineStyle(css);
  }

  function buildThemePromptHint(theme, target) {
    if (!theme && !target) return "";
    var t = normalizeTheme(theme);
    var head =
      "当前阅读器主题参考：" + t.label + "（" + t.preset + " / " + t.mode +
      "）— bg " + t.bg + ", surface " + t.surface + ", ink " + t.ink +
      ", muted " + t.muted + ", border " + t.border + ", accent " + t.accent + "。\n";
    if (target === "widget") {
      return (
        head +
        "运行时已预注入 `--bm-*` 主题变量与 `.bm-*` 语义原语（`.bm-card`、`.bm-panel`、`.bm-callout`、`.bm-grid-2/3`、`.bm-split`、`.bm-kpi`、`.bm-controls`、`.bm-field`、`.bm-slider`、`.bm-tabs`、`.bm-tab`、`.bm-btn`、`.bm-chip`、`.bm-table`、`.bm-badge`、`.bm-progress`）。\n" +
        "请优先直接使用 `--bm-*` 与 `.bm-*` 让微组件与当前阅读页明暗模式自然融合，减少样板 CSS。"
      );
    }
    return (
      head +
      "运行时已预注入上述主题的 `--bm-*` 变量与零样板 `.bm-*` 原语（`.bm-card`、`.bm-kpi`、`.bm-grid-2/3`、`.bm-table`、`.bm-controls`、`.bm-slider`、`.bm-tabs`、`.bm-chip`、`.bm-callout`），" +
      "可按需直接复用以节省样式代码，也可自由覆盖以打造专属视觉气质。"
    );
  }

  function buildInnerSandboxCspMeta() {
    return '<meta http-equiv="Content-Security-Policy" content="' + INNER_SANDBOX_CSP + '"/>';
  }

  function sanitizeGeneratedHtmlForSandbox(html) {
    var s = String(html || "");
    if (!s) return "";
    // Remove <meta http-equiv="refresh" ...>
    s = s.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh\b[^>]*>/gi, "");
    // Remove <base ...> tags to prevent relative URL hijacking
    s = s.replace(/<base\b[^>]*>/gi, "");
    // Strip <link> tags unless explicitly pointing to Google Fonts CSS/preconnect
    s = s.replace(/<link\b[^>]*>/gi, function (tag) {
      var hrefMatch = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      if (!hrefMatch) return "";
      var href = String(hrefMatch[1] || hrefMatch[2] || hrefMatch[3] || "").trim();
      if (/^https:\/\/fonts\.(?:googleapis|gstatic)\.com(?:\/|$)/i.test(href)) {
        return tag;
      }
      return "";
    });
    return s;
  }

  function stripDisallowedCssImports(css) {
    return String(css || "").replace(/@import\b[^;]*;/gi, function (rule) {
      if (/https:\/\/fonts\.googleapis\.com\//i.test(rule)) return rule;
      return "";
    });
  }

  root.BaselineDesignPrimitives = {
    PRESET_PALETTES: PRESET_PALETTES,
    INNER_SANDBOX_CSP: INNER_SANDBOX_CSP,
    sanitizeCssValue: sanitizeCssValue,
    normalizeTheme: normalizeTheme,
    captureHostTheme: captureHostTheme,
    buildDesignPrimitivesCss: buildDesignPrimitivesCss,
    buildThemePromptHint: buildThemePromptHint,
    buildInnerSandboxCspMeta: buildInnerSandboxCspMeta,
    sanitizeGeneratedHtmlForSandbox: sanitizeGeneratedHtmlForSandbox,
    stripDisallowedCssImports: stripDisallowedCssImports
  };
})(typeof globalThis !== "undefined" ? globalThis : (typeof self !== "undefined" ? self : this));
