/*
 * Shared routing decision library for the MirrorGate auto-router.
 *
 * This wraps the pure routing core copied from mirrorgate's site/assets/core.js
 * (parseGitHubInput + mirrorURL + rankCandidates) and feeds it LIVE monitor
 * baselines from the monitor station (ms.<domain>/api/baseline). The same
 * scoring/ranking the console uses is therefore driven by the freshest
 * measurements instead of a static snapshot.
 *
 * Pure module: no fetch, no KV, no DOM. The Worker (index.js) is responsible
 * for fetching/caching the baseline and calling these functions.
 */
import core from "./core.cjs";

/**
 * Merge a live monitor baseline map ({id: {status, latencyMs, speedBps,
 * reliability, checkedAt}}) onto a catalog of mirror definitions. Returns a new
 * array where each mirror carries `baseline` (source="monitor"). Mirrors with no
 * monitor data keep an empty baseline (ranked as unknown).
 */
export function applyBaseline(mirrors, baselineMap) {
  return (mirrors || []).map((m) => {
    const b = baselineMap && baselineMap[m.id];
    const baseline = b && b.status
      ? {
          source: "monitor",
          ok: b.status === "ok",
          status: b.status,
          latencyOk: b.status === "ok" && (b.latencyMs || 0) > 0,
          latencyMs: b.latencyMs || 0,
          speedOk: b.status === "ok" && (b.speedBps || 0) > 0,
          speedBps: b.speedBps || 0,
          reliability: typeof b.reliability === "number" ? b.reliability : 0,
          checkedAt: b.checkedAt,
        }
      : { source: "monitor", status: "unknown", reliability: 0 };
    return { ...m, baseline };
  });
}

/** Parse a GitHub URL into the routing `info` shape (or null if not routable). */
export function parseURL(raw) {
  const res = core.parseGitHubInput(raw);
  if (!res || !res.ok || !res.info || !res.info.github) return null;
  return res.info;
}

/**
 * Rank every usable mirror for `info` using the monitor baseline.
 * Returns { info, rows, best, direct } where `rows` is best-first and `best`
 * is the top usable row (or null). `direct` is the original GitHub URL.
 */
export function route({ mirrors, info, strategy, region, useLocal = false }) {
  const ranked = core.rankCandidates({
    mirrors,
    info,
    probes: {},
    region: region || "全国",
    strategy: strategy || "auto",
    useLocal,
  });
  const rows = (ranked && ranked.items) || [];
  const best = rows.find((r) => r && r.usable && r.url) || null;
  return { info, rows, best, direct: info && info.full ? info.full : null };
}

/** Find a mirror by id or host (for `?via=`), or null. */
export function findByVia(mirrors, via) {
  if (!via || via === "auto" || via === "direct") return null;
  const v = String(via).toLowerCase();
  return (
    (mirrors || []).find((m) => m.id && m.id.toLowerCase() === v) ||
    (mirrors || []).find((m) => m.host && m.host.toLowerCase() === v) ||
    null
  );
}

/**
 * Resolve the raw GitHub URL from a request: /r/<owner>/<repo>/<path> or
 * /r/<github-host>/<path>, or ?url=<encoded> (compat with the go. Worker).
 * Returns the https GitHub URL string, or null.
 */
export function resolveURL(requestURL, pathname) {
  const u = requestURL.searchParams.get("url");
  if (u) return u;
  let segs = pathname.split("/").filter(Boolean);
  if (segs.length === 0) return null;
  // /r/<host>/<path> and /r/<owner>/<repo>/<path>: drop the literal "r".
  if (segs[0] === "r") segs = segs.slice(1);
  if (segs.length === 0) return null;
  // /r/<github-host>/<path> keeps the original host (raw./codeload./gist.).
  const first = segs[0];
  if (core.isGitHubHost(first)) {
    return "https://" + first + "/" + segs.slice(1).join("/");
  }
  return "https://github.com/" + segs.join("/");
}

export { core };
