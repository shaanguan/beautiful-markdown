#!/usr/bin/env node
/**
 * Repeatable automated verification & static security audit for
 * Beautiful Markdown's Intelligent UI stack.
 *
 * Run: node scripts/verify-intelligent-ui.mjs
 */
"use strict";

import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  [PASS] " + name);
  } catch (err) {
    console.error("  [FAIL] " + name);
    console.error("         " + (err && err.stack ? err.stack : err));
    process.exitCode = 1;
  }
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

console.log("1. Syntax checking JS files...");
const JS_FILES = [
  "vendor/idiomorph.min.js",
  "src/design-primitives.js",
  "src/slides-runtime.js",
  "src/editorial-runtime.js",
  "src/slides-player.js",
  "src/editorial-page.js",
  "src/inline-visualizer.js",
  "src/selection-menu.js",
  "src/baseline-surface.js",
  "src/viewer.js",
  "src/translator-bg.js"
];
for (const rel of JS_FILES) {
  check("node --check " + rel, () => {
    execFileSync(process.execPath, ["--check", path.join(ROOT, rel)], { stdio: "pipe" });
  });
}

console.log("\n2. Auditing manifest.json & MV3 CSP invariants...");
const manifest = JSON.parse(read("manifest.json"));
check("manifest.sandbox.pages contains all 3 sandboxes", () => {
  const pages = manifest.sandbox && manifest.sandbox.pages;
  assert(Array.isArray(pages));
  for (const p of ["slides-sandbox.html", "editorial-sandbox.html", "widget-sandbox.html"]) {
    assert(pages.includes(p), "missing sandbox page: " + p);
  }
});

check("manifest.content_security_policy.sandbox hardened", () => {
  const csp = String((manifest.content_security_policy && manifest.content_security_policy.sandbox) || "");
  assert(csp.includes("sandbox "), "must include sandbox directive");
  assert(!csp.includes("allow-same-origin"), "must NOT allow-same-origin");
  assert(!csp.includes("allow-top-navigation"), "must NOT allow-top-navigation");
  assert(!csp.includes("about:"), "must NOT include about:");
  assert(csp.includes("default-src 'none'"), "must include default-src 'none'");
  assert(csp.includes("connect-src 'none'"), "must include connect-src 'none'");
  assert(csp.includes("img-src 'self' data: blob:"), "must restrict img-src");
  assert(csp.includes("form-action 'none'"), "must include form-action 'none'");
  assert(csp.includes("object-src 'none'"), "must include object-src 'none'");
  assert(csp.includes("base-uri 'none'"), "must include base-uri 'none'");
});

check("web_accessible_resources exposes widget-sandbox.html and not vendor JS leaks", () => {
  const res = manifest.web_accessible_resources.flatMap((entry) => entry.resources || []);
  assert(res.includes("widget-sandbox.html"), "widget-sandbox.html must be web accessible");
  assert(!res.includes("vendor/idiomorph.min.js"), "idiomorph must NOT be web accessible");
  assert(!res.includes("vendor/chart.umd.min.js"), "chart.js must NOT be web accessible");
  assert(!res.includes("vendor/lucide.min.js"), "lucide must NOT be web accessible");
  assert(!res.includes("vendor/rough.js"), "rough.js must NOT be web accessible");
  assert(!res.includes("vendor/highlight.min.js"), "highlight.js must NOT be web accessible");
  assert(!res.includes("vendor/katex.min.js"), "katex.min.js must NOT be web accessible");
});

check("content_scripts[1] loads design-primitives and inline-visualizer in order", () => {
  const js = manifest.content_scripts[1].js;
  const dpIdx = js.indexOf("src/design-primitives.js");
  const bsIdx = js.indexOf("src/baseline-surface.js");
  const ivIdx = js.indexOf("src/inline-visualizer.js");
  const smIdx = js.indexOf("src/selection-menu.js");
  assert(dpIdx >= 0 && bsIdx > dpIdx, "design-primitives.js must load before baseline-surface.js");
  assert(ivIdx >= 0 && smIdx > ivIdx, "inline-visualizer.js must load before selection-menu.js");
});

check("open.html, viewer.html, slides-player.html, editorial.html load required scripts", () => {
  assert(read("open.html").includes("src/design-primitives.js"));
  assert(read("open.html").includes("src/inline-visualizer.js"));
  assert(read("viewer.html").includes("src/design-primitives.js"));
  assert(read("viewer.html").includes("src/inline-visualizer.js"));
  assert(read("slides-player.html").includes("src/design-primitives.js"));
  assert(read("editorial.html").includes("src/design-primitives.js"));
  assert(fs.existsSync(path.join(ROOT, "prompts/inline-visualizer.md")));
  assert(fs.existsSync(path.join(ROOT, "widget-sandbox.html")));
});

console.log("\n3. Testing runtime modules in VM sandbox...");
const sandboxGlobal = {
  console,
  URL,
  setTimeout,
  clearTimeout
};
sandboxGlobal.globalThis = sandboxGlobal;
sandboxGlobal.self = sandboxGlobal;
sandboxGlobal.window = sandboxGlobal;
const vmCtx = vm.createContext(sandboxGlobal);

for (const rel of [
  "src/design-primitives.js",
  "src/slides-runtime.js",
  "src/editorial-runtime.js",
  "src/inline-visualizer.js"
]) {
  vm.runInContext(read(rel), vmCtx, { filename: rel });
}

const DP = vmCtx.BaselineDesignPrimitives;
const SR = vmCtx.BaselineSlidesRuntime;
const ER = vmCtx.BaselineEditorialRuntime;
const IV = vmCtx.BaselineInlineVisualizer;
const idiomorphCode = read("vendor/idiomorph.min.js");

check("Idiomorph exports morph()", () => {
  const ctx = {};
  vm.runInNewContext(idiomorphCode, ctx);
  assert(ctx.Idiomorph && typeof ctx.Idiomorph.morph === "function");
});

check("All 5 presets × 2 modes emit clean primitives CSS & prompt hints", () => {
  const presets = ["default", "claude", "paper", "stone-gnome", "minimal"];
  for (const preset of presets) {
    for (const mode of ["light", "dark"]) {
      const t = DP.normalizeTheme({ preset, mode });
      assert.strictEqual(t.preset, preset);
      assert.strictEqual(t.mode, mode);
      const css = DP.buildDesignPrimitivesCss(t, { scope: "widget" });
      assert(css.includes("--bm-bg:" + t.bg), "missing --bm-bg for " + preset + "/" + mode);
      assert(css.includes(".bm-card{"), "missing .bm-card");
      assert(css.includes(".bm-slider"), "missing .bm-slider");
      assert(css.includes(".bm-tabs"), "missing .bm-tabs");
      assert(!css.includes("!important"), "primitives CSS must not use !important");
      const hint = DP.buildThemePromptHint(t, "widget");
      assert(hint.includes(t.bg) && hint.includes("--bm-*"));
    }
  }
});

check("sanitizeCssValue blocks CSS injection payloads", () => {
  const evil = DP.normalizeTheme({
    preset: "claude",
    mode: "dark",
    bg: "#000; } body{background:url(https://evil.com/leak)}",
    accent: "red\n@import 'https://evil.com/x.css'",
    ink: "</style><script>alert(1)</script>"
  });
  assert.strictEqual(evil.bg, DP.PRESET_PALETTES.claude.dark.bg);
  assert.strictEqual(evil.accent, DP.PRESET_PALETTES.claude.dark.accent);
  assert.strictEqual(evil.ink, DP.PRESET_PALETTES.claude.dark.ink);
  const css = DP.buildDesignPrimitivesCss(evil);
  assert(!css.includes("evil.com"));
  assert(!css.includes("</style>"));
  assert(!css.includes("<script>"));
});

check("parseStreamingSlidesDeck marks completed slides progressively", () => {
  const s1Only = "=== DECK ===\n<title>My Deck</title>\n<style>.x{color:red}</style>\n=== SLIDE 1 ===\n<section class=\"slide\"><h1>First</h1>";
  const p1 = SR.parseStreamingSlidesDeck(s1Only, false);
  assert.strictEqual(p1.deckHeadComplete, true);
  assert.strictEqual(p1.totalDetected, 1);
  assert.strictEqual(p1.readySlides.length, 0);
  assert.strictEqual(p1.hasActiveStreamingSlide, true);

  const s1DoneS2Open = s1Only + "</section>\n=== SLIDE 2 ===\n<section class=\"slide\"><h1>Second</h1><p>half";
  const p2 = SR.parseStreamingSlidesDeck(s1DoneS2Open, false);
  assert.strictEqual(p2.title, "My Deck");
  assert.strictEqual(p2.readySlides.length, 1);
  assert.strictEqual(p2.readySlides[0].title, "First");
  assert.strictEqual(p2.totalDetected, 2);

  const s3Open = s1DoneS2Open + "</p></section>\n=== SLIDE 3 ===\n<section class=\"slide\"><h1>Third</h1>";
  const p3 = SR.parseStreamingSlidesDeck(s3Open, false);
  assert.strictEqual(p3.readySlides.length, 2);
  assert.strictEqual(p3.readySlides[1].title, "Second");

  const pFinal = SR.parseStreamingSlidesDeck(s3Open + "</section>", true);
  assert.strictEqual(pFinal.readySlides.length, 3);
  assert.strictEqual(pFinal.hasActiveStreamingSlide, false);
});

check("extractStreamingSnapshot strips complete/unclosed scripts, unsafe tags, and broken trailing tag", () => {
  const partial =
    "```html\n<!DOCTYPE html><html><head><title>Live Q4 Report</title>" +
    "<style>@import url(https://evil.example/a.css); body{color:#111;}</style>" +
    "<style>body{background:red</style_unclosed" +
    "</head><body><h1>Revenue Overview</h1>" +
    "<meta http-equiv=\"refresh\" content=\"0;url=https://evil.example\">" +
    "<base href=\"https://evil.example/\">" +
    "<link rel=\"stylesheet\" href=\"https://evil.example/x.css\">" +
    "<script>window.__EVIL__=1;</script>" +
    "<div class=\"bm-card\">Safe Content</div>" +
    "<script>var broken = \"unclosed";
  const snap = ER.extractStreamingSnapshot(partial, "Fallback");
  assert.strictEqual(snap.hasContent, true);
  assert.strictEqual(snap.title, "Live Q4 Report");
  assert(snap.css.includes("color:#111"));
  assert(!snap.css.includes("evil.example"));
  assert(!snap.css.includes("background:red"));
  assert(snap.bodyHtml.includes("Revenue Overview"));
  assert(snap.bodyHtml.includes("Safe Content"));
  assert(!snap.bodyHtml.includes("__EVIL__"));
  assert(!snap.bodyHtml.includes("var broken"));
  assert(!snap.bodyHtml.includes("http-equiv"));
  assert(!snap.bodyHtml.includes("<base"));
  assert(!snap.bodyHtml.includes("evil.example"));

  const brokenTail = ER.extractStreamingSnapshot("<div><h1>Hi</h1><div class=\"pending", "FB");
  assert(brokenTail.bodyHtml.includes("<h1>Hi</h1>"));
  assert(!brokenTail.bodyHtml.includes("pending"));
});

check("compileSlideDocument, compileEditorialDocument, compileWidgetDocument sanitize & order CSS properly", () => {
  const maliciousDoc =
    "<!DOCTYPE html><html><head><meta charset=\"UTF-8\"/>" +
    "<title>Test Doc</title>" +
    "<meta http-equiv=\"refresh\" content=\"0;url=https://evil.example\"/>" +
    "<base href=\"https://evil.example/\"/>" +
    "<link rel=\"stylesheet\" href=\"https://evil.example/leak.css\"/>" +
    "<link rel=\"stylesheet\" href=\"https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap\"/>" +
    "<style>.custom{color:#222;}</style>" +
    "</head><body><div class=\"bm-card\"><canvas id=\"c\"></canvas></div></body></html>";

  const theme = { preset: "paper", mode: "light" };

  // Editorial (extension mode)
  const edExt = ER.compileEditorialDocument({
    rawHtml: maliciousDoc,
    mode: "extension",
    editorialType: "report",
    title: "Test Doc",
    theme,
    restoreScrollY: 420,
    vendorAssets: { chart: "/*chart*/" }
  });
  assert(edExt.includes('http-equiv="Content-Security-Policy"'), "editorial ext must have CSP meta");
  assert(edExt.includes('id="bm-design-primitives"'), "editorial ext must have primitives style");
  assert(edExt.indexOf('id="bm-design-primitives"') < edExt.indexOf(".custom{color:#222;}"), "primitives must appear before model CSS");
  assert(edExt.includes("fonts.googleapis.com"), "Google Fonts link must be preserved");
  assert(!edExt.includes("evil.example"), "malicious tags/links must be stripped");
  assert(edExt.includes("RESTORE_SCROLL_Y=420"), "scroll restoration target must be wired");

  // Editorial (standalone mode)
  const edStandalone = ER.compileEditorialDocument({
    rawHtml: maliciousDoc,
    mode: "standalone",
    editorialType: "dashboard",
    title: "Test Doc",
    theme
  });
  assert(edStandalone.includes("BM_STANDALONE_EDITORIAL"));
  assert(edStandalone.includes('id="bm-design-primitives"'));

  // Slides (extension mode)
  const slExt = SR.compileSlideDocument({
    slide: { raw: "<section class=\"slide\"><h1>Hi</h1></section>", html: "<section class=\"slide\"><h1>Hi</h1></section>", title: "Hi", isFullDoc: false },
    deckHead: "<link rel=\"stylesheet\" href=\"https://evil.example/s.css\"/><link rel=\"stylesheet\" href=\"https://fonts.googleapis.com/css2?family=Newsreader\"/><style>.slide{background:#fff;}</style>",
    mode: "extension",
    theme
  });
  assert(slExt.includes('http-equiv="Content-Security-Policy"'));
  assert(slExt.indexOf('id="bm-design-primitives"') < slExt.indexOf(".slide{background:#fff;}"));
  assert(slExt.includes("fonts.googleapis.com"));
  assert(!slExt.includes("evil.example"));

  // Slides (standalone player)
  const slStandalone = SR.buildStandalonePlayerHtml(
    "=== DECK ===\n<title>Deck</title>\n=== SLIDE 1 ===\n<section class=\"slide\"><h1>S1</h1></section>",
    "Deck",
    theme
  );
  assert(slStandalone.includes("BM_STANDALONE_SLIDES"));
  assert(slStandalone.includes("primitivesCss"));
  assert(slStandalone.includes("--bm-bg:#FBF8F1"));

  // Widget (extension mode)
  const wgExt = IV.compileWidgetDocument({
    rawHtml: maliciousDoc,
    mode: "extension",
    title: "Test Widget",
    theme,
    vendorAssets: { chart: "/*chart*/" }
  });
  assert(wgExt.includes('http-equiv="Content-Security-Policy"'));
  assert(wgExt.indexOf('id="bm-design-primitives"') < wgExt.indexOf(".custom{color:#222;}"));
  assert(wgExt.includes("window.bmAskFollowup"));
  assert(!wgExt.includes("evil.example"));
  assert(wgExt.includes("fonts.googleapis.com"));
});

check("buildStreamingShellDocument embeds idiomorph safely without breaking script tag", () => {
  const shell = ER.buildStreamingShellDocument({
    editorialType: "report",
    theme: { preset: "claude", mode: "dark" },
    idiomorphJs: idiomorphCode,
    title: "Stream Test",
    isWidget: false
  });
  assert(shell.includes('http-equiv="Content-Security-Policy"'));
  assert(shell.includes('id="bm-design-primitives"'));
  assert(shell.includes('id="bm-stream-root"'));
  assert(shell.includes("Idiomorph"));
  assert(shell.includes("stream-shell-ready"));
  assert(shell.includes("#30302E"));
});

console.log("\nSummary: " + passed + " checks passed.");
if (process.exitCode && process.exitCode !== 0) {
  process.exit(process.exitCode);
}
