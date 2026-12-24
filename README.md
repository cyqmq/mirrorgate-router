# MirrorGate 自动路由模块（mirrorgate-router）

**附属仓库**：本仓库是 [`cyqmq/mirrorgate`](https://github.com/cyqmq/mirrorgate) 主仓库的**自动路由模块附属仓库**
（独立 Worker + 独立 KV + 独立子域 `router.<域名>`）。它与静态路由页（主仓库控制台）**解耦**：
页面负责展示/交互，本模块负责**按实时监测基线做动态路由决策**。

体系分治为「**引擎 / 主仓库（路由控制台）/ 监测站 / 自动路由**」四个仓库：

| 仓库 | 角色 | 子域 |
| --- | --- | --- |
| [`cyqmq/mirrorgate-go`](https://github.com/cyqmq/mirrorgate-go)（引擎） | Go 引擎：`core/`（路由/评分/探测）+ CLI + `cmd/sitegen` + 网关 + C ABI + 移动绑定 + 权威 `core.js` | —（库/CLI，无子域） |
| [`cyqmq/mirrorgate`](https://github.com/cyqmq/mirrorgate)（主） | 路由控制台 + `go.` 短链 Worker + 数据管线（sitegen 来自引擎仓库） | `mirror.<域名>`、`go.<域名>` |
| [`cyqmq/mirrorgate-monitor`](https://github.com/cyqmq/mirrorgate-monitor)（监测站） | Cron 探测 + D1 实时 + MySQL 归档 + 仪表盘 | `ms.<域名>` |
| **本仓库** `cyqmq/mirrorgate-router`（自动路由） | 动态路由 Worker（读实时基线选镜像） | `router.<域名>` |

> **域名原则**：所有镜像相关子域挂在**同一个主域名**（如 `clc.ccwu.cc`），其余域名不挂镜像子域。

## 它做什么

`mirrorgate-router` 是一个零依赖 Cloudflare Worker，把 GitHub URL 302 到**当前最佳镜像**，
判断依据是**监测站的实时权威基线**（`ms.<域名>/api/baseline`，Worker 每 5 分钟探测），
并在 KV 里短缓存（120s）。路由决策复用 mirrorgate 引擎仓库的**共享决策库**（`src/core.cjs`，
同步自 [`cyqmq/mirrorgate-go`](https://github.com/cyqmq/mirrorgate-go) 的权威 `core.js`，UMD 纯函数：
`parseGitHubInput` + `mirrorURL` + `rankCandidates`），因此评分/排序/熔断语义与路由页、`go.` Worker **完全一致**。

## 接口

```
GET /r/<owner>/<repo>/<path>      302 → 最佳镜像（github.com/<path>）
GET /r/<github-host>/<path>       302 → 最佳镜像（raw./codeload./gist. 等）
GET /r?url=<encoded>[&via=...]    302 → 最佳镜像（或 ?via=direct 走 GitHub 直连 / ?via=<id> 强制指定）
GET /api/route?url=<encoded>      JSON 决策 { ok, kind, target, mirror, rows[12] }
GET /_health                      JSON { ok, mirrors, baselineAge, stale }
```

- 只接受 GitHub 白名单主机（`github.com`、`raw.githubusercontent.com`、`codeload.github.com`、
  `gist.github.com`、`api.github.com`、`objects.githubusercontent.com`、`release-assets...`、`github-releases...`），
  其余一律 400。
- 重定向目标总是由可信镜像目录构造的 **https** URL（无凭据、无用户输入注入）。
- `via=direct` 或未知 `via` 回退 GitHub 直连；`strategy=latency|speed|balanced` 可覆盖 `auto`。

## 目录

- `src/index.js` Worker：`/r`、`/api/route`、`/_health`，拉取并缓存实时基线
- `src/routing.mjs` 决策包装：`applyBaseline` + `parseURL` + `route` + `findByVia`
- `src/core.cjs` 共享决策库（同步自 `cyqmq/mirrorgate-go` 的权威 `core.js`，UMD 纯函数）
- `src/mirrors.json` 镜像**定义**（由 `scripts/sync-mirrors.mjs` 从 mirrorgate 生成；不含实时基线）
- `scripts/sync-mirrors.mjs` 从 mirrorgate 同步镜像目录
- `test/` 决策库 + 全镜像 URL 构造单测
- `wrangler.toml` Worker 配置（含 KV `RTR_CACHE`）

## 本地跑

```powershell
npm ci
npm test          # 8 个单测：目录/基线合并/路由/URL 构造
npm run dev       # wrangler dev（需 .dev.vars，从 .dev.vars.example 复制）
npm run sync      # 从 ../mirrorgate/site/data/mirrors.json 重新同步镜像定义
npm run deploy    # wrangler deploy（需 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID 环境变量）
```

## 数据流

```
monitor 站 Cron (每5min/每小时) 探测全部镜像 → /api/baseline (权威, source=monitor)
        │
        ▼
router Worker ──(KV 缓存 120s)──> applyBaseline(mirrors.json, baseline) → rankCandidates
        │                                                                    │
        └── /r/... 302 到最佳镜像         /api/route 返回决策 JSON <────────┘
```

镜像**定义**（host/style/base/template/kinds）提交在本仓库 `src/mirrors.json`；
**实时状态**（status/latency/speed/reliability）每次请求从监测站拉取。两者解耦：镜像增删走
`npm run sync`，状态变化无需发版。

> 自托管部署（KV / Worker / GitHub Actions secrets / 域名绑定 / 基线源）见本仓库
> [`SELF-HOSTING.md`](SELF-HOSTING.md)；主仓库 [`cyqmq/mirrorgate`](https://github.com/cyqmq/mirrorgate)
> 的 `SELF-HOSTING.md` 覆盖控制台、`go.` Worker 与 sitegen。
