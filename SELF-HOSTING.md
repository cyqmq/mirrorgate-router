# MirrorGate 自动路由模块 — 自托管

把 `mirrorgate-router` 从零部署到自己的 Cloudflare 账户与域名。

## 前置

- Cloudflare 账户 + **Zone**（如 `clc.ccwu.cc`）；一个 **API Token**，权限：
  `Workers Scripts:Edit`（或 `Workers Scripts:Write`）+ `Workers KV Storage:Edit`
  （绑定 namespace 需要）`Account` 级别；以及 `Zone.Zone:Read` / `Zone.DNS:Edit`（如需绑 zone route）。
- 一个可用的监测站（`cyqmq/mirrorgate-monitor`），提供 `/api/baseline`（默认
  `https://ms.clc.ccwu.cc`，可用 `MONITOR_API` 覆盖）。
- Node ≥ 22.19（wrangler 4.177 要求）。

## 1. 仓库

```bash
git clone https://github.com/cyqmq/mirrorgate-router.git
cd mirrorgate-router
npm ci
npm test          # 8 个单测应全过
```

## 2. KV 命名空间

Worker 用 KV `RTR_CACHE` 缓存实时基线（120s）。

```bash
# 用你的 API Token / Account ID
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... npx wrangler kv namespace create RTR_CACHE
```

把返回的 `id` 填入 `wrangler.toml` 的 `[[kv_namespaces]]` → `id = "..."`。

## 3. 本地预览

```powershell
Copy-Item .dev.vars.example .dev.vars   # 改 MONITOR_API 指向你的监测站
npm run dev
# http://localhost:8787/r/owner/repo/releases/download/v1/app.zip → 302
# http://localhost:8787/api/route?url=https%3A%2F%2Fgithub.com%2Fo%2Fr → JSON
```

## 4. 部署

```bash
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... npx wrangler deploy
```

## 5. 域名绑定（子域）

在 Zone 的 DNS 里加一条 **CNAME**（`router` → `mirrorgate-router.<account>.workers.dev`，代理开），
再绑 **zone route**（`router.clc.ccwu.cc/*`）到 Worker `mirrorgate-router`：

```bash
# 或用 Dashboard: Workers & Pages → mirrorgate-router → Settings → Domains & Routes → Add route
npx wrangler routes add router.clc.ccwu.cc/*
```

或按主仓库的实践（API Token 对账户级 `workers/domains` 返回 405），直接 Dashboard 绑。

## 6. GitHub Actions secrets（自动部署）

仓库 → Settings → Secrets and variables → Actions 添加：

| Secret | 值 |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | 部署用 API Token |
| `ACCOUNT_ID` | Cloudflare Account ID |

推送 `main`（`src/**` / `wrangler.toml` / `package.json`）即触发 `Deploy Router`；
`test.yml` 每次 push/PR 跑 8 个单测。

## 7. 验证

```bash
curl -I https://router.clc.ccwu.cc/r/owner/repo/releases/download/v1/app.zip   # 302 + location 镜像
curl -s https://router.clc.ccwu.cc/api/route?url=https%3A%2F%2Fgithub.com%2Fo%2Fr | jq .rows[0]
curl -s https://router.clc.ccwu.cc/_health   # {ok, mirrors:39, baselineAge:<120}
```

## 常见问题

- **`_health` 显示 `baselineAge: -1` / `stale: true`**：Worker 连不上 `MONITOR_API` 或监测站
  `/api/baseline` 不可用。确认 `MONITOR_API` 环境变量（`wrangler.toml` `[vars]` 或
  `wrangler secret put MONITOR_API`）与监测站健康。
- **所有请求都直连**：基线全 `unknown`（监测站尚未探测），或 Worker 的 KV 未创建导致
  `RTR_CACHE` 未绑定。确认 namespace id 已填 `wrangler.toml` 并重新部署。
- **更新镜像清单**：`npm run sync`（需 `../mirrorgate` 同级存在）后提交 `src/mirrors.json`；
  deploy workflow 会自动重新部署。
