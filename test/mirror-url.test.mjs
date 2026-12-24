import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import core from "../src/core.cjs";

const data = JSON.parse(readFileSync(new URL("../src/mirrors.json", import.meta.url), "utf8"));
const MIRRORS = data.mirrors;

test("every mirror builds a valid URL for its supported kinds", () => {
  const cases = [
    ["release", "https://github.com/o/r/releases/download/v1.0/app.zip"],
    ["archive", "https://github.com/o/r/archive/refs/tags/v1.0.tar.gz"],
    ["raw", "https://raw.githubusercontent.com/o/r/main/README.md"],
    ["web", "https://github.com/o/r"],
    ["git", "https://github.com/o/r.git"],
    ["codeload", "https://codeload.github.com/o/r/zip/refs/heads/main"],
  ];
  for (const m of MIRRORS) {
    for (const [kind, url] of cases) {
      if (!m.kinds.includes(kind)) continue;
      const res = core.parseGitHubInput(url);
      assert.ok(res && res.ok, m.id + " parse " + kind);
      const built = core.mirrorURL(m, res.info);
      assert.ok(built && /^https:\/\/[^/\s]+/.test(built), m.id + " " + kind + " -> " + built);
    }
  }
});

test("core is the shared decision library", () => {
  assert.equal(typeof core.parseGitHubInput, "function");
  assert.equal(typeof core.rankCandidates, "function");
  assert.equal(typeof core.mirrorURL, "function");
  assert.ok(Object.keys(core.STRATEGIES || {}).length > 0);
});
