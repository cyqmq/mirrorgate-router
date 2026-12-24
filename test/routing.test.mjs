import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyBaseline, parseURL, route, findByVia, resolveURL } from "../src/routing.mjs";

const data = JSON.parse(readFileSync(new URL("../src/mirrors.json", import.meta.url), "utf8"));
const MIRRORS = data.mirrors;

const baseline = Object.fromEntries(
  MIRRORS.map((m, i) => [
    m.id,
    {
      status: i % 5 === 4 ? "failed" : "ok",
      latencyMs: 100 + i,
      speedBps: 1_000_000 + i * 1000,
      reliability: 0.9,
      checkedAt: Date.now(),
    },
  ])
);

test("catalog has mirrors with URL fields", () => {
  assert.ok(MIRRORS.length >= 30);
  for (const m of MIRRORS) {
    assert.ok(m.id && m.host && m.style && Array.isArray(m.kinds), m.id + " basic fields");
    if (m.style === "url" || m.style === "host") assert.ok(m.base.startsWith("https://"), m.id + " base");
    if (m.style === "template") assert.ok(m.template.startsWith("https://"), m.id + " template");
  }
});

test("applyBaseline merges monitor data, source=monitor", () => {
  const merged = applyBaseline(MIRRORS, baseline);
  assert.equal(merged.length, MIRRORS.length);
  const ok = merged.find((m) => baseline[m.id].status === "ok");
  assert.equal(ok.baseline.source, "monitor");
  assert.equal(ok.baseline.latencyOk, true);
  const failed = merged.find((m) => baseline[m.id].status === "failed");
  assert.equal(failed.baseline.status, "failed");
});

test("route picks a usable mirror for a release URL", () => {
  const merged = applyBaseline(MIRRORS, baseline);
  const info = parseURL("https://github.com/o/r/releases/download/v1/app.zip");
  assert.ok(info);
  const r = route({ mirrors: merged, info, strategy: "auto" });
  assert.ok(r.best && r.best.url, "best mirror selected");
  assert.match(r.best.url, /^https:\/\//);
  assert.ok(r.rows.every((row) => row.url), "all ranked rows have a url");
});

test("failed mirrors are not usable", () => {
  const merged = applyBaseline(MIRRORS, baseline);
  const info = parseURL("https://github.com/o/r/archive/refs/tags/v1.tar.gz");
  const r = route({ mirrors: merged, info, strategy: "auto" });
  const usable = r.rows.filter((row) => row.usable);
  assert.ok(usable.length > 0);
  for (const row of usable) {
    const b = baseline[row.mirror.id];
    assert.ok(!b || b.status !== "failed", row.mirror.id + " marked failed must not be usable");
  }
});

test("findByVia matches id and host", () => {
  const merged = applyBaseline(MIRRORS, baseline);
  const m = MIRRORS[0];
  assert.equal(findByVia(merged, m.id).id, m.id);
  assert.equal(findByVia(merged, m.host).id, m.id);
  assert.equal(findByVia(merged, "nope"), null);
});

test("parseURL accepts GitHub hosts, rejects others", () => {
  assert.ok(parseURL("https://raw.githubusercontent.com/o/r/main/f.txt"));
  assert.ok(parseURL("https://codeload.github.com/o/r/zip/refs/heads/main"));
  assert.ok(parseURL("https://gist.github.com/user/id"));
  assert.equal(parseURL("https://example.com/x"), null);
  assert.equal(parseURL("not a url"), null);
});

test("resolveURL builds github URLs from /r/<path> and query forms", () => {
  const q = (s) => new URL("https://router.test" + s);
  assert.equal(resolveURL(q("/r/owner/repo/releases/download/v1/app.zip"), "/r/owner/repo/releases/download/v1/app.zip"),
    "https://github.com/owner/repo/releases/download/v1/app.zip");
  assert.equal(resolveURL(q("/r/raw.githubusercontent.com/o/r/main/f.txt"), "/r/raw.githubusercontent.com/o/r/main/f.txt"),
    "https://raw.githubusercontent.com/o/r/main/f.txt");
  assert.equal(resolveURL(q("/r?url=" + encodeURIComponent("https://github.com/o/r")), "/r"),
    "https://github.com/o/r");
  assert.equal(resolveURL(q("/r"), "/r"), null);
});
