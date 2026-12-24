/*
 * MirrorGate auto-router Worker.
 *
 * A zero-dependency Cloudflare Worker that routes GitHub URLs to the best
 * mirror using the LIVE monitor-station baseline (ms.<domain>/api/baseline),
 * cached in KV for a short TTL. It is the "routing module" repo, decoupled
 * from the static routing page in mirrorgate.
 *
 *   GET /r/<owner>/<repo>/<path>    302 to the best mirror for github.com/<path>
 *   GET /r/<host>/<path>            302 to the best mirror for <github-host>/<path>
 *   GET /r?url=<encoded>&via=...    302 (or ?via=direct for GitHub direct)
 *   GET /api/route?url=<encoded>    JSON decision ({ok, url, via, mirror, rows})
 *   GET /_health                    JSON {ok, mirrors, cachedAt, baselineAge}
 *
 * Security: only GitHub whitelist hosts, no credentials, https only, GET only.
 * The redirect target is always a mirror URL built from the trusted catalog.
 */
import mirrorsJson from "./mirrors.json";
import { applyBaseline, parseURL, route, findByVia, core } from "./routing.mjs";

const MIRRORS = mirrorsJson.mirrors || [];
const CACHE_KEY = "baseline";
const CACHE_TTL = 120; // seconds; the monitor probes every 5 min
const UA = "MirrorGateRouter/1.0";

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function redirect(url, extra = {}) {
  return new Response(null, {
    status: 302,
    headers: {
      location: url,
      "cache-control": "public, max-age=300",
      "referrer-policy": "no-referrer",
      ...extra,
    },
  });
}

/** Fetch the live monitor baseline, KV-cached for CACHE_TTL seconds. */
async function loadBaseline(env) {
  const api = (env.MONITOR_API || "https://ms.clc.ccwu.cc").replace(/\/+$/, "");
  const now = Date.now();
  let cached = null;
  try {
    if (env.RTR_CACHE) {
      const raw = await env.RTR_CACHE.get(CACHE_KEY, "json");
      if (raw && raw.at && now - raw.at < CACHE_TTL * 1000) cached = raw;
    }
  } catch (e) {
    /* KV read failure is non-fatal; fall through to a live fetch */
  }

  if (!cached) {
    try {
      const res = await fetch(`${api}/api/baseline`, {
        headers: { "user-agent": UA, accept: "application/json" },
      });
      if (res.ok) {
        const body = await res.json();
        const map = {};
        for (const e of body.baseline || []) {
          if (e && e.id) map[e.id] = e;
        }
        cached = { at: now, map };
        if (env.RTR_CACHE) {
          await env.RTR_CACHE.put(CACHE_KEY, JSON.stringify(cached), { expirationTtl: CACHE_TTL * 2 });
        }
      }
    } catch (e) {
      /* fall through to stale cache */
    }
  }

  // Stale fallback: reuse whatever we have even past TTL so a monitor blip
  // does not turn the router into direct-only for a whole TTL window.
  if (!cached) {
    try {
      const raw = await env.RTR_CACHE.get(CACHE_KEY, "json");
      if (raw && raw.map) cached = { ...raw, stale: true };
    } catch (e) {
      /* no cache at all */
    }
  }
  return cached || { at: 0, map: {}, stale: true };
}

function resolveURL(requestURL, pathname) {
  // /r?url=... and /?url=... (compat with the go. Worker's query form).
  const u = requestURL.searchParams.get("url");
  if (u) return u;
  const segs = pathname.split("/").filter(Boolean);
  if (segs.length === 0) return null;
  // /r/<host>/<path> for a GitHub host, else github.com/<path>.
  const first = segs[0];
  if (core.isGitHubHost(first)) {
    return "https://" + first + "/" + segs.slice(1).join("/");
  }
  return "https://github.com/" + segs.join("/");
}

export default {
  async fetch(request, env) {
    const method = request.method;
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (method !== "GET" && method !== "HEAD") {
      return new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    }

    if (pathname === "/_health") {
      const b = await loadBaseline(env);
      return json({
        ok: true,
        mirrors: MIRRORS.length,
        baselineAge: b.at ? Math.round((Date.now() - b.at) / 1000) : -1,
        stale: !!b.stale,
      });
    }

    const isApi = pathname === "/api/route";
    if (pathname !== "/r" && !pathname.startsWith("/r/") && !isApi && pathname !== "/") {
      return new Response("not found", { status: 404 });
    }

    const raw = resolveURL(url, pathname);
    if (!raw) return json({ ok: false, error: "missing url" }, 400);

    const info = parseURL(raw);
    if (!info) return json({ ok: false, error: "not a routable GitHub URL" }, 400);

    const { at, map, stale } = await loadBaseline(env);
    const withBaseline = applyBaseline(MIRRORS, map);
    const via = url.searchParams.get("via") || "";
    const strategy = url.searchParams.get("strategy") || "auto";
    const region = url.searchParams.get("region") || "全国";
    const viaMirror = findByVia(withBaseline, via);
    let target = null;
    let picked = null;

    if (via === "direct" || !viaMirror) {
      // direct fallback (or an unknown via -> direct), unless a via mirror matched.
      if (!viaMirror) {
        const r = route({ mirrors: withBaseline, info, strategy, region });
        picked = r.best;
        if (picked) target = picked.url;
      }
    }
    if (viaMirror) {
      const murl = core.mirrorURL(viaMirror, info);
      if (murl) {
        target = murl;
        picked = { mirror: viaMirror, url: murl, via: viaMirror.id };
      }
    }
    if (!target) target = info.full;

    if (isApi) {
      const r = route({ mirrors: withBaseline, info, strategy, region });
      const rows = (r.rows || []).slice(0, 12).map((row) => ({
        id: row.mirror && row.mirror.id,
        host: row.mirror && row.mirror.host,
        status: row.health || row.baseStatus || "unknown",
        latencyMs: row.lat || 0,
        speedBps: row.speed || 0,
        reliability: row.rel || 0,
        usable: !!row.usable,
        score: typeof row.score === "number" ? Math.round(row.score * 1000) / 1000 : 0,
        url: row.url,
      }));
      return json({
        ok: true,
        url: raw,
        kind: info.kind,
        target,
        via: picked ? (picked.via || picked.mirror.id) : "direct",
        mirror: picked ? (picked.mirror && picked.mirror.id) : "direct",
        baselineAt: at || 0,
        stale: !!stale,
        rows,
      });
    }

    return redirect(target, { "x-mirrorgate-via": picked ? (picked.mirror && picked.mirror.id) || "direct" : "direct" });
  },
};
