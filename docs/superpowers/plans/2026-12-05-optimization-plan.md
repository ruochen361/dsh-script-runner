# dsh-script-runner 优化项实施方案

**Goal:** 修掉 6 个 P1（安全边界、数据正确性），补齐运行流的连接生命周期，让输出限额与设计一致，并完成一轮低风险性能与清理；`/run` 只收 `scriptId` + `values` 的契约不变，`registry.json` 字段语义不变（仅 `/scripts/save` 的「不存在即新增」改为 404，见 A1）。

**版本：** v2 · 2026-12-05（方案审查后修订，变更见文末「修订记录」）。

**Architecture:** 保持「宿主校验 + argv 唯一构造 + 文件即流」不变。每项先补一条会失败的回归测试，再改实现；服务端改动集中在 `lib/catalog.mjs`、`lib/runs.mjs`、`index.js`，客户端改动集中在 `client.js` 的 App 状态与 SSE 生命周期。纯逻辑（截断、重连退避、lastValues 合并）抽成 `__test` 可测函数，React 部分只做手工验收。

**Tech Stack:** Node ESM（无第三方依赖）、`node:test`、宿主注入的 React 18、SSE、Windows/POSIX 双平台。

---

## 0. 基线与约束

- 工作树：`F:\dsh_plugins\dsh-script-runner\.agents\worktrees\dsh-3951d624-7187`（分支当前 HEAD `f7dfc13`）。
- `npm test` 会起真实子进程；在 DSH 沙箱（workspace-write）里 `node --test` 因管道被拒而 EPERM，**必须用完整访问权限跑**。沙箱内只能跑不开子进程的单文件：`node test/argv.test.mjs`、`node test/catalog.test.mjs` 等。
- 每个 Phase 结束跑一次 `npm run check` + 相关测试文件，全部通过再进下一 Phase；每个 Phase 建议一个独立 commit。
- 不新增运行时依赖；不修改 `registry.json` 的字段语义与 `revision` 单调性；不改变 `/run` 只收 `scriptId` + `values` 的契约。
- 客户端没有 DOM 测试环境（`test/client.test.mjs` 用假 React，`createElement` 返回 `undefined`），因此 UI 行为靠「纯函数测试 + 手工验收清单」两段式覆盖，**不要试图在测试里渲染组件**。
- 测试里凡是要设到 `lib/settings.mjs` 钳制区间之外的值（`keep` 最小 10、`maxTotalMB` 最小 64、`hardKillBytes` 最小 1MB），都必须先 `normalizeSettings()` 再直接改 `settings.runs.*` 字段，不能走 `makeManager` 的 overrides（会被钳制，测试必红）。

## 1. 范围

| 优先级 | 条目 | 本方案 |
|---|---|---|
| P1-0 | `/import/add` 不校验路径来自 `/import/scan`，可登记任意绝对路径 | A0 |
| P1-1 | `/scripts/save` 可改 `command`/`env` 并新建脚本 | A1 |
| P1-2 | `catalog.update` 带 path/argv 时丢 `visibility` | A2 |
| P1-3 | `prune` 的 `maxTotalMB` 记账多删历史 | A3 |
| P1-4 | 切脚本不切断旧 SSE、不复位 `busy` | B1 |
| P1-5 | 断线不重连、失败不复位 `busy` | B2 |
| P2-6 | 运行中输出头的字节/耗时/状态是旧值 | B3 |
| P2-7 | 历史重放恒 `from=0`，长日志要等很久 | B4 |
| P2-8 | `hardKillBytes` 不可达，超限进程被背压卡到超时 | C1 |
| P2-9 | 输出逐事件全量重渲染、同流不合并 | C2 |
| P2-10 | 400k 截断静默丢开头 | C3 |
| P2-11 | 「记住上次值」不更新 + 刷新清空表单 | D1 |
| P2-12 | `persistIndex` 整份重写且 `complete` 等它落盘 | D2 |
| P2-13 | 导入扫描串行 + `idsOf` O(n²) | D3 |
| P2-14 | 搜索 ↑/↓ 不滚动到视口 | D4 |
| P3 | 推断双重解析、`formatDuration` 边界、导入 Enter 并发、快捷键盘活归档脚本、测试补齐、文档对齐 | E1–E5 |

**本次不做（记录为后续）：** SSE 每 120ms `open/read/close` 改事件驱动、`send()` 背压、`last-values.json` 并发串行化、三份 `atomicWrite` 合并、`inferFromFile` 返回全文、`healthCheck` 每次重读脚本。理由：收益小于回归面，等上面稳定后单独一轮。

## 2. 待拍板的决策（默认按推荐执行）

| # | 决策 | 推荐 | 理由 |
|---|---|---|---|
| D1 | 页面保存是否允许改 `cwd` | **允许**，但 `command`/`env`/`argv`/`path`/`file`/`source`/`id` 一律丢弃；同步改 DESIGN §7.1 措辞 | `cwd` 不改变可执行体，页面本来就有输入框；真正越权的是 `command`/`env` |
| D2 | `hardKillBytes` 语义 | 改为**观测字节**（含被截断不写盘的部分），写盘仍 16MB/流 | 现有实现下总写盘 ≤32MB，256MB 永不触发；只有观测值才能杀掉 `yes` |
| D3 | 断线重连 | 最多 4 次，退避 0.5s/1s/2s/4s，按每流 offset 续传；失败提示「可点历史重放」 | 无限重连会在宿主重启时打满日志；4 次约 8 秒能覆盖一次宿主重载 |
| D4 | 输出上限展示 | 保留 40 万字符预算，合并同流 chunk，截断时顶部显示「已省略前 N 字」；**不实现** DESIGN P6 的 200KB 折叠 | 折叠是另一个交互特性；先把实际行为说清楚，P6 验收口径改为「有省略提示、不白屏」 |
| D5 | `persistIndex` | 100ms 防抖 + `init` 时扫描目录补齐缺失条目（自愈）+ `shutdown` 强制 flush | 防抖会让崩溃窗口内的 run 不在 index 里；启动补扫让历史自愈 |
| D6 | `/import/add` 如何证明路径来自扫描 | **服务端 scanId 快照**：`/import/scan` 返回 `scanId`，宿主内存 `Map<scanId, { paths:Set, expiresAt }>`（TTL 10 分钟、最多 5 份），`/import/add` 必带 `scanId` 且 items 的 path 全部在集合内；集合用完不删，允许重复入库同一批 | 比「按公共根重扫」便宜、比「不校验」安全；也顺带解决页面刷新后重复入库 |

如果以上任一项要改，先改本文件再动代码。

## 3. Files to Create/Modify

| Action | Path | Purpose |
|---|---|---|
| Modify | `lib/catalog.mjs` | A1 保存字段白名单与未知 id 404、A2 visibility 保留、D3 `idsOf` 复用 |
| Modify | `lib/runs.mjs` | A3 prune 记账、C1 观测字节硬杀、D2 索引防抖与启动补扫 |
| Modify | `lib/import.mjs` | D3 扫描并发化、BFS 去掉 `shift()`；A0 的 scanId 快照仍放 `index.js` |
| Modify | `lib/infer.mjs` | E1 去掉重复解析与死代码 |
| Modify | `client.js` | A0 导入对话框带 `scanId`、B1–B4 连接生命周期、C2/C3 输出、D1 表单、D4 滚动、E2/E3 边界 |
| Modify | `index.js` | A0 `scanId` 快照与校验、B4 起始 offset 对齐行首 |
| Modify | `test/catalog.test.mjs` | A1/A2 回归用例 |
| Modify | `test/runs.test.mjs` | A3/C1/D2 回归用例 |
| Modify | `test/import.test.mjs` | A0 `createScanStore`、D3 顺序与并发正确性 |
| Modify | `test/infer.test.mjs` | E1 行为不变 |
| Modify | `test/routes.test.mjs` | A0 伪造路径/过期 scanId、A1 enabled 下的 save、B4 offset 对齐 |
| Modify | `test/client.test.mjs` | 纯函数：截断、合并、退避、lastValues、active 选择；spy `apply` 断言 slot 注册 |
| Modify | `docs/DESIGN.md` | §4.4（save 404、import scanId）、§7.1、P6、§11 验收项、D10 与新行为对齐 |
| Modify | `README.md` | 断线重连、输出上限、页面保存边界、导入 scanId 说明 |
| Create | `docs/superpowers/plans/2026-12-05-optimization-plan.md` | 本方案 |

## 4. 步骤

### Phase 0 · 基线（约 0.5h）

- [ ] **Step 0.1:** 用完整权限跑 `npm test` 与 `npm run check`，把结果记在下方「基线记录」；若有既存失败，先单独 commit 修测试或标为已知失败。
- [ ] **Step 0.2:** 复跑两条探针（不动源码，直接改 `settings` 字段绕过钳制）：`catalog.update(path)` 后 `visibility` 变 `normal`；`prune` 在 keep=2、4×400KB、1MB 上限时只剩 1 条。确认本机仍能复现，再转成 Phase 1 的测试。

基线记录：
- `npm run check`：待填
- `npm test`：待填（通过数 / 失败数 / 失败用例）

### Phase A · 安全与数据正确性（约 4h）

#### A0 · `/import/add` 只接受扫描过的路径

- 现状：`index.js:508-526` 的 `importAddHandler` 只校验 `revision`，然后 `catalog.addMany({ items: body.items })`；`lib/catalog.mjs:467-513` 逐项 `prepareSpec`，而 `prepareSpec`（`:355-429`）只要求扩展名受支持、`cwd` 绝对，文件不存在也只记 warning 仍会入库。于是任何同源 POST 都能把任意 `.ps1/.py/.sh` 登记成可运行脚本，违反 DESIGN §7.1「新增只有 `script_add` 或 `/import/add` 里已经过扫描的路径」。
- 改动：
  - `lib/import.mjs` 新增纯逻辑 `createScanStore({ ttlMs = 10 * 60 * 1000, maxEntries = 5, now = Date.now })`，返回 `{ put(paths) -> scanId, get(scanId) -> Set|null }`：`put` 用 `randomUUID()` 生成 id、存 `{ paths:Set, expiresAt }`，超过 `maxEntries` 淘汰最旧；`get` 过期返回 `null` 并顺手删除。**不要**把 store 放模块顶层单例，避免测试串状态；在 `index.js` 的 `export function apply(ctx)`（:238）闭包里创建一份，插件重载后旧 scanId 自然失效（前端提示重新扫描即可）。
  - `index.js` 的 `/import/scan` 响应增加 `scanId`（同时保留 `candidates`）；`/import/add` 要求 `body.scanId` 是非空字符串，`items` 里每个 `path` 必须 `store.get(scanId)?.has(path)`，否则 `400 path_not_scanned`（`details` 列出越界 path）；scanId 未知或过期分别 `400 unknown_scan` / `400 scan_expired`。
  - `client.js` 的 `ImportDialog`：`scan()` 把 `data.scanId` 存进 state，`addPicked` 请求体加 `scanId`；`scan_expired` 时提示「候选已过期，请重新扫描」并清空候选。
- 测试：
  - `test/import.test.mjs`：`createScanStore` 的 `put/get`、TTL 过期（注入假 now）、超过 5 份淘汰最旧。
  - `test/routes.test.mjs`：正常 scan→add 成功；缺 `scanId` → 400；items 放一条集合外路径 → 400 且 registry 的 `revision` 不变；过期 scanId → 400。
- 验收：页面导入流程照常可用；手工 `POST /import/add` 带任意路径被 400 拒绝；`node test/import.test.mjs`、`node test/routes.test.mjs` 通过。

#### A1 · `/scripts/save` 字段白名单

- 现状：`index.js:465` 把 `body.script` 原样交给 `catalog.save`；`lib/catalog.mjs:233-241` 用 `{...(existing ?? {}), ...script}` 合并，`id` 缺省或未知时走 `allocateId` 新建（218 行注释也写明「不存在即新增」）。于是同源 POST 能改 `command`/`env`/`argv`，或凭空注册一条命令再 `/run`，违反 DESIGN §7.1 与 D10。
- 改动：
  - `lib/catalog.mjs` 增加 `PAGE_SAVE_FIELDS = ['name','description','tags','params','encoding','cwd']` 与 `pickPageFields(script)`。**不要**放 `visibility`：页面有专用的 `/scripts/delete`、`/scripts/restore`，而 `lib/registry.mjs:113-115` 会把非法 visibility 静默改成 `normal` 只记 problem，不会报 400，放进白名单反而制造「以为校验了」的假象。
  - `save()` 改为：`script.id` 必填，且必须能在 `raw.scripts` 里找到，否则 `HttpError(404,'unknown_script',...)`；`merged = {...existing, ...pickPageFields(script), id, ...}`；`command`/`env`/`argv`/`path`/`file`/`source`/`visibility`/`timeoutMs` 一律沿用 `existing`。
  - 更新 `save` 的 JSDoc 与 `:218` 行「不存在即新增」注释：页面保存只能改元数据与参数。
  - 这是 HTTP 契约变更（未知 id 从「新建」变 404），在 `docs/DESIGN.md §4.4` 与 `README` 的接口说明里同步。
- 测试（`test/catalog.test.mjs` + `test/routes.test.mjs`）：
  - 保存时带 `command: ['cmd','/c','calc']`、`env:{X:'1'}` → 保存后 `script.command`/`script.env` 与原来逐元素相等。
  - 带未知 `id` → `404 unknown_script`；带 `visibility:'normal'` 的已归档脚本 → 保存后仍是 `archived`（页面传的 visibility 被忽略）。
  - **路由层**：在 `enabled=true` 的 fake ctx 下 `POST /scripts/save` 带 `command` → 200 且 registry 里 command 未变（现有 `test/routes.test.mjs:214-221` 只有 disabled 分支，必须补这条）。
  - 现有「页面保存可改名改参数」用例保持通过。
- 验收：`node test/catalog.test.mjs`、`node test/routes.test.mjs` 通过；`git diff` 里 `save()` 不再引用 `script.command`。

#### A2 · `catalog.update` 保留 visibility

- 现状：`lib/catalog.mjs:273-292` 在 `patch.path || patch.argv` 时走 `prepareSpec`，其 `raw.visibility` 恒为 `'normal'`（422 行 `spec.visibility ?? 'normal'`），285 行展开后覆盖 `existing.visibility`；302-307 行再把 `archived` 置 false。探针已复现。
- 改动：`merged` 构造后、`archived` 派生之前加一行 `merged.visibility = patch.visibility ?? existing.visibility`（`patch.visibility` 仅 agent 工具会传，枚举不含 archived）。同时删除 `preparedPatch` 里不应参与合并的 `archived`/`archivedAt`。
- 测试（`test/catalog.test.mjs`）：
  - `addFromAgent(..., visibility:'agent-only')` → `update({patch:{path: other}})` → 仍是 `agent-only`。
  - `archive()` → `update({patch:{path: other}})` → 仍是 `archived` 且 `archivedAt` 不变。
  - `update({patch:{visibility:'agent-only'}})` 正常生效。
- 验收：两条探针改为测试后全绿。

#### A3 · `prune` 的 maxTotalMB 记账

- 现状：`lib/runs.mjs:612-638`；keep 阶段选出的 victims 仍被计入 `total`，随后只减新增 victim，导致多删。
- 改动：keep 循环结束后用 `Set` 收 victims；`total` 只累加非 victim 的 `bytes.stdout + bytes.stderr`；总量循环里每加一个 victim 就减去它。
- 测试（`test/runs.test.mjs`）：
  - **不要**把 `keep=2`、`maxTotalMB=1` 传给 `makeManager`：`lib/settings.mjs:44-56` 会把它们钳到 `10` 和 `64`，prune 一条都不删，用例必红。正确写法是先 `const { settings } = normalizeSettings()`，再 `settings.runs.keep = 2; settings.runs.maxTotalMB = 1`（绕过钳制），用这份 settings 建 manager。
  - 建 4 条真实 run（`spawnReal` 跑 `node -e ""`），结束后直接把 `manager.runs.get(id).bytes` 改成 `{stdout: 400*1024, stderr: 0}`（不必真写 1.6MB 日志），`manager.order` 应是最新在前；调 `manager.prune()` → 断言 `manager.order.length === 2` 且保留的是较新的两条，被淘汰的两条目录已不存在。
  - 再补一条 `maxTotalMB` 足够大时只按 keep 淘汰的用例。
- 验收：`node test/runs.test.mjs`（需完整权限）通过；磁盘上对应目录被删除。

### Phase B · 运行流的连接生命周期（约 6h）

> 这一阶段全部在 `client.js`。建议先读 987-1200 行现有实现，再动手；改完必须完全退出 DSH 再打开。

#### B1 · 切换脚本：切断旧流、复位 busy、切回重挂

- 现状：`client.js:1009-1013` 只 `loadHistory(selected?.id)` + `setRun(null)` + `setOutput([])`，`stopStream` 要等下一次 `watch`（A 的流在切走后还会继续 `setOutput`）；`end` 用闭包 `selected?.id`（1038）。切回时历史里是 running，但输出区空、`busy=false`，用户会以为 run 丢了。
- 改动：
  - 新增 `activeRef = useRef(null)`，保存 `{ runId, scriptId, controller }`；`selectedRef` 保存当前 script。
  - 切换 effect：`stopStream(); activeRef.current = null; setBusy(false); setRun(null); setOutput([])`（先按当前数组形状；C3 落地时把这里一起改成 `{entries:[],dropped:0}`，C3 已列该改动面）；`loadHistory(selected?.id)` 返回数据后，若最新一条是 `queued`/`running`，自动 `watch(latest.runId, {scriptId, fromStdout:0, fromStderr:0})`，让「切回」等于继续观看。
  - `watch(runId, opts)` 内每个事件先判 `activeRef.current?.runId === runId`，否则丢弃；`end` 用 `opts.scriptId ?? selectedRef.current?.id` 刷历史。
  - busy 语义写死：`busy === true` 仅表示「当前面板正在 watch 或刚发出 run」；服务端还在跑但没在看的 run 只以「历史 running」呈现，`kill` 按钮只在 `activeRef.current.runId` 存在时可用（并额外提供「观看」入口，即 `replay`）。
  - `startRun`/`replay` 调 `watch(runId, { scriptId })`；`startRun` 把本次 `values` 存进 `submittedRef`（D1 用）。
  - `loadHistory` 加序号 ref：响应回来时序号不是最新就丢弃（`historySeqRef`），避免 A/B 切换时 A 的历史覆盖 B。
- 测试（`test/client.test.mjs`）：
  - 纯函数 `shouldAcceptEvent(activeRunId, runId)` → 不同 runId 返回 false。
  - 纯函数 `pickLatestRunning(history)` → 返回最新 queued/running 条目或 `null`（B1 自动重挂用）。
- 手工验收：A 运行中切到 B → 输出区不出现 A 的后续输出、B 的按钮可用；切回 A → 自动续上 A 的实时输出、`busy` 正确；A 结束后切到 B 不会再刷 A 的历史。

#### B2 · 断线重连与失败复位

- 现状：`client.js:1024-1048`；`consumeSSE` 结束（无论是否收到 end）就返回，`catch` 只 `setError`，`busy` 永不复位；URL 只带 `from`（恒 0），`fromStdout/fromStderr` 没用上。
- 改动：
  - `watch` 改为循环：`for (attempt = 0; ; attempt++)`；`offsets = { stdout: fromStdout ?? 0, stderr: fromStderr ?? 0 }`；`consumeSSE(streamUrl(runId, offsets), ...)`。
  - **可重试**：网络错误、`fetch` 失败、5xx、流在没收到 `end` 的情况下结束。`attempt < 4` 时 `await delay(nextReconnectDelay(attempt), controller.signal)` 后重连；`nextReconnectDelay` 返回 500/1000/2000/4000。
  - **不可重试**：`error.status` 为 4xx（400/404/415/429 等）→ 直接 `setError` 并结束；`404` 文案「运行记录已被清理，可点历史重放」，`429` 文案「输出连接过多，稍后重试」。
  - **abort**：`controller.signal.aborted` 为 true 时静默返回，不 `setError`、不 `setBusy(false)`（由调用方决定）。
  - 重连成功并收到第一个 `text`/`status` 后把 `attempt` 归零（避免一次长连接里多次抖动把 4 次配额耗尽）；`end` 后局部 `ended = true` 退出循环。
  - 只有 `end` 或最终失败才 `setBusy(false)`，失败前先强制 flush `pendingRef`（C2），保证最后一段输出已渲染。
  - `text` 事件把 `payload.offset` 写回 `offsets[payload.stream]`（B3 的 `run.bytes` 也用它）。
  - 抽 `streamUrl(runId, offsets)`、`nextReconnectDelay(attempt)`、`isRetryableError(error)` 到 `__test`。
- 测试：`streamUrl` 两个 offset 都在 query；`nextReconnectDelay` 序列与封顶；`isRetryableError` 对 400/404/429 返回 false、网络错误/503 返回 true；重连循环本身与 `busy` 复位属手工验收。
- 手工验收：运行中在宿主端停掉 DSH 再打开 → 8 秒内自动续上、不丢已收内容；连续失败 4 次后按钮恢复可用、错误文案可读；`404`/`429` 不重试、立即提示。

#### B3 · 运行中输出头的字节/状态

- 现状：`client.js:1197-1199` 的 `active` 优先 `history` 里的乐观条目（`bytes:{0,0}`、`status:'queued'`），`status` 事件只更新 `run`；`bytes` 在运行中永远显示 0。
- 改动：
  - `active` 改为：`run?.runId === activeRunId ? run : history.find(...) ?? run`。
  - `text` 时按 `payload.offset` 合并进 `run.bytes`（与 C2 的批量 flush 一起做，避免每个 chunk 一次 setState）。
  - 抽 `pickActiveRun(run, history, activeRunId)` 纯函数 + 用例。
- 验收：运行中输出头字节数增长、耗时增长、状态从「排队中」→「运行中」→ 退出码；结束后与 `/runs` 返回值一致。

#### B4 · 重放从末尾附近开始

- 现状：`client.js:1186-1188` 拿到 meta 后仍 `watch(runId, 0)`；宿主已支持 `fromStdout`/`fromStderr`（`index.js:546-550`），但单 `from` 会同时用于两个流。
- 改动：
  - `replay` 读 `data.run.bytes`，按每流 `REPLAY_TAIL_BYTES = 512 * 1024` 计算 `Math.max(0, bytes.stdout - REPLAY_TAIL_BYTES)`，调 `watch(runId, { scriptId, fromStdout, fromStderr })`；`fromStdout/fromStderr` 同时给，不再用单个 `from`。
  - 宿主 `index.js` 在 `fromStdout/fromStderr > 0` 时把偏移向后对齐到下一个 `\n`（最多 4KB，找不到就用原偏移），避免从半个 UTF-8 字符/半行开始；`from` 参数保留为兼容入口。
  - 客户端 offsets 在收到帧后用 `payload.offset` 回填（B2），所以重连与"切回重挂"都从服务端确认过的字节位置续传。
  - `test/routes.test.mjs` 加一条 `fromStdout` 落在行中间的用例，断言返回文本以完整行开头、不含 `\uFFFD`。
- 验收：几 MB 的旧 run 点历史 1 秒内出末尾内容；开头显示「已省略前 N 字」提示（C3）；重连续传不重复、不丢字节。

### Phase C · 限额与输出（约 2h）

#### C1 · 让 `hardKillBytes` 真正生效

- 现状：`lib/runs.mjs:16` 每流 16MB 即停写，`463` 行按**写盘字节**判 `hardKillBytes`（默认 256MB），永远达不到；超限子进程被管道背压卡住直到 `timeoutMs`。
- 改动：
  - runtime 增加 `seen = 0`；`feed()` **第一件事**就是 `runtime.seen += chunk.length`，这一步必须放在「每流 16MB 截断 `return`」之前——否则截断后 `seen` 不再增长，硬杀永远不触发（这是本项最容易写错的地方）。
  - 紧接着判 `runtime.seen > settings.runs.hardKillBytes && !runtime.reason`：置 `runtime.reason = 'output-limit'`、`terminateHandle(runtime)`、`truncated = true`，并**丢弃当前 chunk**（不再落盘），保证日志不会超过「阈值 + 一个 chunk」。
  - `bytes` 仍只统计**已写入**字节（UI 语义不变）；`seen` 不落 meta。
  - 更新 `docs/DESIGN.md:558` 验收项：`killed/output-limit` 的触发条件是「观测输出超过 `runs.hardKillBytes`（默认 256MB）」，写盘仍受 16MB/流限制。
- 测试（`test/runs.test.mjs`）：
  - `hardKillBytes=4096` 会被钳到 1MB（`lib/settings.mjs:47`）。正确写法：`normalizeSettings()` 后 `settings.runs.hardKillBytes = 64 * 1024`，用这份 settings 建 manager。
  - 脚本 `process.stdout.write('x'.repeat(256 * 1024))` → 等 terminal，断言 `status === 'killed' && reason === 'output-limit'`，且 `stdout.log` ≤ 128KB（证明没有先写满再杀）。
  - 再补一条：`hardKillBytes=1MB` 时写 2MB 仍被杀；写 512KB 正常 `exited`，证明阈值以下不受影响。
- 验收：`yes` 类脚本在 256MB 观测处被杀，磁盘不涨；正常小输出不受影响。

#### C2 · 输出合并与批量渲染

- 现状：`client.js:475-484` 每个 `text` 事件一次 `setOutput`，整体重渲染；相邻同流不合并。
- 改动：
  - `appendOutput` 增加合并：末条同 `stream` 且长度 < 64KB 时拼进去；抽成纯函数并补用例（同流合并、异流不合并、空 text 返回原引用、超 64KB 另起一条）。
  - `watch` 的 `text` 先写入 `pendingRef`（`{stdout:[], stderr:[]}`），用 `requestAnimationFrame`（无 rAF 时 100ms `setTimeout`）flush 一次；flush 里统一 `setOutput` + 更新 `run.bytes`。
  - **必须显式 flush 的时机**：收到 `end`、最终失败、`stopStream`（切脚本/卸载/重新 watch 前）。否则最后一段输出永远不渲染。抽 `flushPending()` 并在这些路径调用，flush 后清空 `pendingRef`，用 `flushedRef` 防重复。
  - 输出区拆成 `OutputView` 并用 `React.memo`，props 只收 `entries`（新数组才重渲染）。
- 验收：10MB 输出跑 30 秒，DevTools Performance 里无长任务堆积；行数与帧率明显好于改前（记录前后截图/数字）；结束时最后一行不丢。

#### C3 · 截断提示

- 现状：`appendOutput` 超 400k 字符 `slice` 掉开头，页面无提示。
- 改动：`appendOutput` 返回 `{ entries, dropped }`；App 里 `output` 状态从数组改为 `{ entries: [], dropped: 0 }`，`dropped > 0` 时在输出头显示「已省略前 N 字（保留最近 40 万字符）」。**形状变更的改动面**（漏一个就会崩）：`watch` 的 text flush、切换脚本/`startRun`/`replay`/卸载的复位、`OutputView` 的 props、空态判断（`entries.length` 而不是 `output.length`）、自动滚动的 effect 依赖、`outputHead` 的字节/耗时显示、`onScroll` 回调。
- 测试：连续 append 超过预算 → `dropped > 0` 且 entries 总长 ≤ 预算；`appendOutput` 对同一输入不修改原数组。
- 验收：长日志顶部有提示，滚动位置不被重置，切脚本后提示清零。

### Phase D · 记忆与性能（约 3.5h）

#### D1 · 「记住上次值」与表单重置

- 现状：`end` 只刷 history（1037-1038），不更新 `scripts[].lastValues`；表单 effect 依赖 `selected?.lastValues` 对象身份（987-994），刷新/保存都会重置正在填的值；`applySaved`（1050-1060）替换 script 后不碰 `values`，参数增删后表单会残留旧键。
- 改动：
  - 表单初始化 effect 依赖收敛为 `[selected?.id, rememberLast]`，用 `selectedRef.current` 读当前对象；`lastValues` 更新不再触发重置。
  - `end` 且 `rememberLast === true`（即 `settings.form.rememberLast`）且 `status === 'exited' && exitCode === 0` 时（与宿主 `rememberValues` 的成功条件一致），把 `submittedRef` 里的 `values` 合并进对应 script 的 `lastValues`：`setScripts(prev => prev.map(...))`，抽 `mergeLastValues(script, values)` 纯函数（空值/`''` 不覆盖旧值）。
  - `applySaved` 里用 `reconcileValues(saved, currentValues)` 收口：保留同名参数的值、删掉已不存在的参数、新参数取默认值（不取 lastValues，避免「保存后突然变值」）。
- 测试：`mergeLastValues` 不覆盖未提交字段、跳过空值、switch=false 也记录；`reconcileValues` 增/删/改名三种情形；手工验收「跑一次 → 切走 → 切回」表单是本次参数；「输入到一半点刷新」值不丢；「保存参数后表单不出现幽灵字段」。

#### D2 · `persistIndex` 防抖 + 启动自愈

- 现状：`lib/runs.mjs:599-610` 每次迁移整份重写；`create/start/complete` 都 `await`，`complete` 里先落索引再 `pump`（515-518）；`loadMetaFromDisk` 只在 index 缺失/损坏/为空时扫描目录（183-193），所以索引一旦滞后，已完成 run 的目录永远不会出现在历史里。
- 改动：
  - 把落盘抽成 `this.writeIndex()`（内部 `atomicWrite`，异步），`persistIndex` 保留为「立即写」的外部入口；测试可以替换 `manager.writeIndex`。
  - 增加 `schedulePersist()`（100ms 防抖、`timer.unref?.()`）与 `flushPersist()`（取消防抖并立即写）；`create`/`start`/`complete`/`kill` 改为 `schedulePersist()` 且不阻塞 `pump()`；`shutdown` 里 `await flushPersist()`；`init` 结束时 flush 一次。
  - `loadMetaFromDisk` 在成功读到 index 后也 `readdir` 一次，把不在 index 里的 `r-*` 目录按 `meta.json` 补进来（按 `queuedAt` 排序）。顺序必须是 **loadMetaFromDisk（含补齐）→ recoverOrphans → prune → flush**，让补进来的 run 也走 orphan/prune；索引损坏时行为不变。
- 测试（`test/runs.test.mjs`）：
  - 4 条 run 结束后 `await manager.flushPersist()` → `index.json` 含 4 条。
  - 手工建一个不在 index 的 run 目录 + `meta.json` → 新 manager `init` 后能 `get()` 到它。
  - 防抖：把 `manager.writeIndex` 换成计数 spy，同步连续调用 `manager.schedulePersist()` 5 次后 `await manager.flushPersist()` → 计数 `=== 1`（flush 前不写、flush 只写一次）。
  - 不阻塞 pump：把 `manager.writeIndex` 换成 `() => new Promise(() => {})`，complete 第 1 条后第 2 条能在 1 秒内进入 `running`（证明 `complete` 不再 await 落盘）。
- 验收：连跑 10 次，`index.json` 与目录一致；强杀宿主后重启，历史里能看到已完成的 run。

#### D3 · 导入扫描并发与 `idsOf` 复用

- 现状：`lib/import.mjs:79` 逐文件 `await inferFromFile`；`48` 行 `queue.shift()`；`lib/catalog.mjs:499` 每次 `idsOf(raw)` 重建（O(n²)）。
- 改动：
  - `import.mjs` 增加 `mapLimit(items, 8, inferFromFile)`，结果按原顺序填充；BFS 用 `let cursor = 0; while (cursor < queue.length) queue[cursor++]`。
  - `addMany` 一次性 `const ids = new Set(idsOf(raw))`，`allocateId(name, ids, shortHash)` 传入并在每次分配后 `ids.add(next)`。
- 测试（`test/import.test.mjs`）：20 个文件扫描结果顺序稳定、跳过 `node_modules` 行为不变；`addMany` 20 条 id 唯一。
- 验收：同目录扫描耗时相对改前下降（记录数字）；结果与改前逐项相等。

#### D4 · 搜索选中项滚动到视口

- 现状：`client.js:1249-1255` 只 `setSelectedId`。
- 改动：列表项用 callback ref 存 `Map<id, node>`；`useEffect` 监听 `selectedId`，`node.scrollIntoView({ block: 'nearest' })`。
- 验收：40 个脚本，按 ↓ 到底部时选中项始终可见；窄屏抽屉同样有效。

### Phase E · 清理、测试与文档（约 2h）

- [ ] **E1 · 推断去重（`lib/infer.mjs:345`）**：`params = inferArgparseParams(text)` 只算一次，`length > 0 ? params : inferClickParams(text)`；删掉 `pythonArgsOf` 里 `seen`/`void seen`。测试：`node test/infer.test.mjs` 全绿且参数结果不变。
- [ ] **E2 · `formatDuration` 边界（`client.js:325-330`）**：定案为 `const total = Math.round(ms / 1000); return total < 60 ? `${total}s` : `${Math.floor(total / 60)}m${total % 60}s``。用例钉死：`59999→60s`、`60000→1m0s`、`119999→2m0s`、`3600000→60m0s`（不引入小时，避免范围膨胀）。
- [ ] **E3 · 小交互边界**：导入 `scan()` 开头 `if (scanning) return` 且 Enter 条件加 `!scanning`（`client.js:673-678`、`755`）；`Ctrl/Cmd+Enter` 守卫加 `!selected.archived`（1285）。
- [ ] **E4 · 测试补齐（`test/client.test.mjs`）**：**不要**改假 React 的 `createElement`，也不要渲染 App（`useState()` 返回 undefined，渲染必崩）。新增 `fakeCtx = { slots: { inject: (name, factory) => factory(), register: spy } }`（`apply` 的写法是 `slots.inject(name, () => slots.register(payload, Component))`，`inject` 必须真的调用 factory，否则 `register` 收不到），调 `mod.apply(fakeCtx)` 后断言 `register` 两次调用的 payload：`sidebar.panellist`（`id:'dsh-script-runner'`、`order:20`、`label:'脚本'`）与 `main`（`key:'dsh-script-runner'`）。把新增纯函数加进 `client.js:1737-1755` 的 `__test` 导出，再补用例：`appendOutput`、`formatDuration`、`pickActiveRun`、`pickLatestRunning`、`mergeLastValues`、`reconcileValues`、`streamUrl`、`nextReconnectDelay`、`isRetryableError`。
- [ ] **E5 · 文档对齐**：`docs/DESIGN.md` 的 §7.1（cwd 可改、command/env 不可改）、第 558 行（256MB 观测）、P6（400k 截断 + 提示）、§11 验收项；`README.md` 的断线重连、输出上限、页面保存边界。`npm run check` 之外再人工读一遍与代码是否一致。

## 5. 验证

### 自动化

```powershell
npm run check
npm test          # 完整权限；沙箱内会 EPERM
```

补充：改动 `lib/` 后必须**完全退出 DSH 再打开**（`plugin_manager` 的 `applied` 不代表代码重载），否则页面验收的是旧 bundle。

### 手工验收清单（每 Phase 结束至少跑对应项）

- [x] A0：页面导入仍可用；`POST /import/add` 不带 scanId、或带一条扫描结果外的路径，返回 400 且 registry 未变。（2026-12-07 路由级实测：scan 返回 scanId 与 1 个候选；缺 scanId → 400 unknown_scan；扫描外路径 → 400 path_not_scanned；合法路径 → 200 added 1；用真实 registry 副本，未动用户数据）
- [x] A1：页面保存脚本后，`registry.json` 里 `command`/`env` 未变；未知 id 保存返回 404；对已归档脚本保存（带 `visibility:'normal'`）后仍是 archived。（2026-12-07 路由级实测：带 command/env/argv 保存返回 200 但 command/env 不变；未知 id → 404 unknown_script；归档脚本带 visibility normal 保存后仍 archived、archivedAt 不变）
- [x] A2：归档 `alt-one` 后用 `script_update`（`catalog.update({id,patch:{path}})`）换成 `alt-two.ps1`，`visibility` 仍为 `archived`、`archivedAt` 未变，`command`/`file` 已指向新脚本。（真机 2026-12-07 通过）
- [x] A3：历史超过 `keep` 或总量超上限时只淘汰最旧的，最近的历史都在。（2026-12-07 实测：keep=2、4×400KB、上限 1MB 时保留最新 2 条、最旧目录已删；修复前只会剩 1 条）
- [x] B1：运行中切脚本，B 面板无 A 的输出、B 的按钮可用；切回 A 自动续上 A 的实时输出；A 结束后 B 的历史不被 A 覆盖。（真机 2026-12-07 通过）
- [x] B2：断开宿主/刷新页面后，运行中输出能续上；失败 4 次后按钮恢复、提示可重放。（真机 2026-12-07 通过）
- [x] B3：运行中字节数/耗时在涨，状态从排队中变运行中。（真机 2026-12-07 通过）
- [x] B4：点几 MB 的历史，1 秒内看到末尾，顶部有省略提示。（真机 2026-12-07 通过）
- [x] C1：`yes` 类脚本 256MB 观测内被杀，`runs/<id>/meta.json` 是 `killed/output-limit`。（真机 2026-12-07 通过；验证时把 `hardKillBytes` 调成 1MB 加速）
- [x] C2：10MB 输出页面不卡、不白屏。（真机 2026-12-07 通过）
- [x] D1：跑一次 → 切走 → 切回，表单是上次参数；填一半点刷新，值不丢。（真机 2026-12-07 通过）
- [x] D2：连跑 10 次后 `runs/index.json` 与目录一致；强杀宿主后重启，历史里能看到已完成的 run。（真机 2026-12-07 通过）
- [x] D3：20 个脚本的目录扫描结果与改前一致。（真机 2026-12-07 通过）
- [x] D4：40 个脚本按 ↓ 时选中项始终在视口内。（真机 2026-12-07 通过；列表容器处理方向键，筛选行加「↑↓ 选择」提示）

验收记录：2026-12-07 真机通过 A2 / B1 / B2 / B3 / B4 / C1 / C2 / D1 / D2 / D3 / D4，路由级通过 A0 / A1 / A3（DSH desktop profile，重启宿主后；B1 首次失败是主仓库未同步新代码，已把 main 快进到 4ffd42d；D4 原先只在搜索框有焦点时响应，已补列表容器方向键与提示）。

## 6. 风险与回滚

| 风险 | 影响 | 缓解 |
|---|---|---|
| A0 的 scanId 过期/宿主重载导致页面导入失败 | 用户点入库报「候选已过期」 | 前端明确提示并保留目录，重点一次扫描；TTL 10 分钟足够一次导入 |
| A1 白名单漏字段导致页面保存失败 | 页面改不了名/参数 | 先补 `save` 路由测试覆盖 EditPanel 全部字段；保留 `params`/`encoding`/`cwd`/`tags`/`description` |
| A1 未知 id 改 404 破坏旧客户端 | 旧页面保存报错 | 页面只保存已存在脚本，不会触发；DESIGN §4.4 / README 写明契约变更 |
| A2 修完仍被 `normalizeOrThrow` 重算 `archived` | 状态回退 | 以 `visibility` 为唯一真源，`archived` 只做派生；测试断言两者一致 |
| C1 观测字节让超大输出更早被杀 | 用户觉得「以前能跑完」 | 默认仍 256MB；DESIGN 与错误文案写明阈值；`runs.hardKillBytes` 可调 |
| C1 `seen` 写在截断判断之后 | 硬杀仍不触发，`yes` 继续卡到超时 | 步骤里明确「feed 第一件事」；测试断言 256KB 输出在 64KB 阈值下被杀 |
| D2 防抖在崩溃窗口丢索引 | 历史少几条 | 启动补扫目录自愈；`shutdown` 强制 flush |
| B1/B2 客户端没有自动化测试 | 回归难发现 | 纯函数全部抽到 `__test`；手工清单每次发布前跑 |
| 改 `client.js` 后页面仍是旧 bundle | 验收误判 | 每次改完完全退出 DSH 再打开；必要时在页面 Console 确认 `client.js` 版本标记 |
| 估时低估（A0 插队 + B 状态机重写） | 延期 | 排期按 18h；A+B 单独留 1.5 天，C/D/E 可顺延 |

回滚：每个 Phase 独立 commit，出问题 `git revert <commit>` 即可；`registry.json`/`runs` 数据格式不变，不需要迁移。

## 7. 排期

| Phase | 内容 | 估时 | 出口 |
|---|---|---|---|
| 0 | 基线 | 0.5h | 测试结果记录 |
| A | 安全与数据（A0 约 2h + A1–A3 约 2h） | 4h | A0–A3 测试绿 + 探针转测试 |
| B | 运行流（状态机 + 重连 + 手工验收） | 6h | B1–B4 手工清单通过 |
| C | 限额与输出 | 2h | C1–C3 测试/性能数字 |
| D | 记忆与性能 | 3.5h | D1–D4 清单通过 |
| E | 清理与文档 | 2h | 全量测试绿 + 文档一致 |

合计约 18h，其中 A+B 单独留 1.5 天；建议按 A → B → C → D → E 顺序，A/B 完成即可发一个修复版本，C/D/E 视时间跟进。

## 8. 修订记录

**v2（2026-12-05，方案审查后修订）：**

- 新增 A0：`/import/add` 的 scanId 快照校验（原方案漏项，属 P1）。
- A1：`visibility` 移出保存白名单；未知 id 改为 404 并注明是契约变更；补 enabled 状态下的 save 路由测试。
- A3 / C1：修正被 `normalizeSettings` 钳制的测试数值（keep≥10、maxTotalMB≥64、hardKillBytes≥1MB），改为 normalize 后直接改字段；C1 明确 `seen` 必须在 16MB 截断判断之前累加，并改为「丢弃超限 chunk」。
- B1：补「切回脚本自动 watch 仍在跑的 run」与 busy/kill 语义。
- B2：区分可重试（网络/5xx）与不可重试（400/404/429），补 abort 语义与重连成功后的计数归零。
- B4：补 `fromStdout`/`fromStderr` 双参数、`payload.offset` 回填与行首对齐的 routes 测试。
- C2/C3：补 output 状态形状变更的完整改动面与强制 flush 时机。
- D1：补 `rememberLast` 开关、`mergeLastValues` 空值规则与 `applySaved` 的 `reconcileValues`。
- D2：落盘抽 `writeIndex`，测试改 spy；明确自愈扫描顺序（loadMetaFromDisk → recoverOrphans → prune → flush）。
- E2：定案 `Math.round` 到秒再拆 m/s（59999→60s）。
- E4：不渲染 App、不改假 React，改为 spy `apply` 断言 slot 注册。
- 排期从 13.5h 调整为 18h。
