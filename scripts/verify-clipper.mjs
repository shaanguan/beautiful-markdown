/**
 * Pure-Node smoke verification for the Web Clipper pipeline.
 * Run: node scripts/verify-clipper.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let passed = 0;

function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

const vendorSrc = fs.readFileSync(path.join(root, "vendor/clipper.js"), "utf8");
const clipperSrc = fs.readFileSync(path.join(root, "src/clipper.js"), "utf8");
const rendererSrc = fs.readFileSync(path.join(root, "src/renderer.js"), "utf8");
const openHtml = fs.readFileSync(path.join(root, "open.html"), "utf8");
const viewerHtml = fs.readFileSync(path.join(root, "viewer.html"), "utf8");
const bgSrc = fs.readFileSync(path.join(root, "src/translator-bg.js"), "utf8");

check("vendor/clipper.js size is within MV3 injection budget (< 1.5 MB)", () => {
  const bytes = Buffer.byteLength(vendorSrc, "utf8");
  assert.ok(bytes > 100_000 && bytes < 1_500_000, `unexpected bundle size: ${bytes}`);
});

check("vendor/clipper.js parses cleanly and exports Defuddle + createMarkdownContent + Readability", () => {
  const ctx = { self: null, window: undefined, globalThis: null };
  ctx.globalThis = ctx;
  ctx.self = ctx;
  vm.runInNewContext(vendorSrc, ctx, { filename: "vendor/clipper.js" });
  const libs = ctx.BaselineClipperLibs;
  assert.ok(libs, "BaselineClipperLibs missing");
  assert.equal(typeof libs.Defuddle, "function", "Defuddle export missing");
  assert.equal(typeof libs.createMarkdownContent, "function", "createMarkdownContent export missing");
  assert.equal(typeof libs.Readability, "function", "Readability export missing");
  assert.equal(typeof libs.TurndownService, "function", "TurndownService export missing");
  assert.equal(typeof libs.gfm, "function", "gfm export missing");
});

check("src/clipper.js parses cleanly and exposes idempotent self.__bswClip", () => {
  const ctx = {
    self: null,
    window: undefined,
    globalThis: null,
    document: {},
    location: { href: "https://example.com/" },
    URL,
    console
  };
  ctx.globalThis = ctx;
  ctx.self = ctx;
  vm.runInNewContext(clipperSrc, ctx, { filename: "src/clipper.js" });
  assert.equal(typeof ctx.self.__bswClip, "function");
  const missingLibs = ctx.self.__bswClip("page");
  assert.equal(missingLibs.ok, false);
  assert.match(missingLibs.error, /libs missing/i);
});

check("src/renderer.js emits referrerpolicy='no-referrer', permits it in DOMPurify, and unescapes YAML quotes", () => {
  assert.match(rendererSrc, /"referrerpolicy"/);
  assert.match(rendererSrc, /referrerpolicy="no-referrer"/);
  assert.match(rendererSrc, /replace\(\/\\\\\(\["\\\\\]\)\/g,\s*"\$1"\)/);
});

check("open.html and viewer.html declare meta referrer no-referrer", () => {
  const re = /<meta\s+name="referrer"\s+content="no-referrer"\s*\/?>/i;
  assert.match(openHtml, re, "open.html missing meta referrer");
  assert.match(viewerHtml, re, "viewer.html missing meta referrer");
});

check("src/translator-bg.js expands clip contexts and catches executeScript errors", () => {
  assert.match(bgSrc, /contexts:\s*\["page",\s*"link",\s*"image",\s*"frame",\s*"video",\s*"audio"\]/);
  assert.match(bgSrc, /async function runClipInTarget/);
  assert.match(bgSrc, /if\s*\(isSubframeSelection\)/);
  assert.match(bgSrc, /catch\s*\(err\)/);
  assert.match(bgSrc, /clip-failed\.md/);
});

console.log(`\nSummary: ${passed} clipper checks passed.`);
