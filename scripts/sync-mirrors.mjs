#!/usr/bin/env node
/*
 * Sync the mirror catalog from the main mirrorgate repo into src/mirrors.json.
 *
 * The router needs the mirror *definitions* (id/host/style/base/template/kinds/
 * priority) to build URLs and score candidates. It reads the live *baseline*
 * (status/latency/speed/reliability) from the monitor station at request time;
 * only the definitions are committed here.
 *
 * Usage:
 *   node scripts/sync-mirrors.mjs [--from <path-to-mirrorgate>/site/data/mirrors.json]
 *
 * The default source is ../mirrorgate/site/data/mirrors.json (a sibling
 * checkout of cyqmq/mirrorgate). Without it, the script reads the already
 * committed src/mirrors.json and just re-emits it (no-op).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(REPO, "src/mirrors.json");
const argIdx = process.argv.indexOf("--from");
const src = argIdx >= 0 && process.argv[argIdx + 1]
  ? path.resolve(process.argv[argIdx + 1])
  : path.join(REPO, "..", "mirrorgate", "site", "data", "mirrors.json");

if (!fs.existsSync(src)) {
  console.error(`sync-mirrors: source not found: ${src}`);
  console.error("  pass --from <path-to-mirrors.json> or check out mirrorgate alongside this repo");
  process.exit(2);
}

const data = JSON.parse(fs.readFileSync(src, "utf8"));
const mirrors = (data.mirrors || []).map((m) => ({
  id: m.id,
  name: m.name,
  host: m.host,
  homepage: m.homepage || "",
  style: m.style,
  base: m.base || "",
  template: m.template || "",
  kinds: [...(m.kinds || [])],
  priority: m.priority || 0,
  sources: [...(m.sources || [])],
  tags: [...(m.tags || [])],
  network: m.network || "",
  offlineSince: m.offlineSince || "",
}));

const out = {
  schema: 1,
  syncedFrom: data.generator || "mirrorgate",
  syncedAt: new Date().toISOString(),
  probeUrls: data.probeUrls || {},
  mirrors,
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
console.log(`sync-mirrors: wrote ${mirrors.length} mirrors -> src/mirrors.json`);
