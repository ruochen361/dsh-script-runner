# dsh-script-runner · 设计

> 草案 v0.0.1 — 2026-12-03 — 目标 DSH 0.2.3-alpha.2
> 一句话：把本机脚本登记成带参数表单的按钮，每次运行留一份可回放的档案，人和 agent 跑同一个 runner。

插件名 `dsh-script-runner` 是占位，定名后同步改 `package.json`、`cordis.patch.yml`、`locale/*.json` 与路由前缀（本文路由统一写 `/dsh-script-runner/*`）。

---

## 1. 问题

聊天里也能跑脚本（`pwsh -Command "..."`、`python x.py --date ...`），但有三件事聊天给不了：

1. **确定性**：同一条命令、同一份 argv、同一个 cwd，跑一百次都一样，不花 token，不看模型心情，不需要模型在场。
2. **run 是一份档案**：argv、cwd、env 差异、退出码、耗时、完整输出（含被截断的落盘文件）。终端滚屏是一次性的，「上次为什么挂」无从查起。
3. **人和 agent 共用一个契约**：页面点的、agent 调的是同一份清单、同一套参数校验、同一份历史。跑挂了点一下把 runId 交给 agent，它读的就是页面看到的那份输出。
4. **脚本能被沉淀**：会话里为这一次任务写的脚本，下一次往往还要用。但在聊天里它活在一个已经翻过去的轮次里——找不到、不记得改过哪、更不敢直接再跑一次。库把「一次性脚本」变成有名字、有参数、有历史的资产。

第 3、4 条才是它必须是插件、而不是一段 alias 或一个书签页的理由。

## 2. 目标与非目标

**目标**

- 页面上选脚本 → 填参数 → 运行 → 实时看输出 → 留下历史，全程不碰命令行。
- 会话里写出来的脚本，一句话能入库；入库后能在页面上改名、改参数、禁用、归档，也能从工作区扫出来批量导入。
- 一条命令只接受 `scriptId + 参数值`，**不接受命令行字符串**；参数服务端按 schema 校验。
- 运行中可中断；插件重载/宿主重启后，历史里的 run 状态不撒谎（要么 `killed`，要么 `orphaned`）。
- 输出不落进会话日志。

**非目标**（详见 §8）

不做通用终端、不做任意命令输入、不做交互式 stdin、不做远程执行、不做脚本编辑器。

## 3. 用户体验

**入口**：侧栏「脚本」→ `main` 页。

**布局**

```
┌ 脚本 ────────────────────────────────────────────────┐
│ [搜索]  日报采集          │  日报采集                  │
│ ───────────────────       │  从近两天会话采集工作区…    │
│ ▸ 日报                    │                            │
│   · 日报采集              │  日期  [2026-12-03]        │
│   · 推看板                │  跳过会话  [x]             │
│ ▸ 测试                    │  小节  [一 ▾]              │
│   · 跑单测                │                            │
│                           │  [运行]  ⌘⏎               │
│                           │ ─────────────────────────  │
│                           │  stdout | stderr        2.1k│
│                           │  正在采集…                 │
│                           │  发现 3 个工作区           │
│                           │ ─────────────────────────  │
│                           │ 退出 0 · 8.4s · 中断 历史★ │
└───────────────────────────────────────────────────────┘
```

**库的管理**（左列）

- 顶部两个动作：`+ 导入`（扫工作区里的 `.ps1/.py/.sh/.cmd/.bat`）、`搜索/标签筛选`。
- 每行悬停出「⋯」：重命名 / 编辑参数 / 禁用 / 归档 / 复制 / 在资源管理器里打开。**编辑只改元数据**（名字、标签、参数标签与默认值、超时、cwd），`command`/`env` 只读（见 §7）。
- 行尾状态点：正常（灰）/ 脚本文件已变更（黄）/ 路径或 cwd 不存在（红，不可运行）/ 运行中（蓝）。
- 排序：当前工作区的脚本置顶（`script.cwd` 与工作区 `path` 前缀匹配，最长匹配优先），其余按 `updatedAt` 倒序；拿不到当前工作区就只按 `updatedAt` 倒序（§5 第 14 条）。
- 删除是归档：从列表消失、历史仍指得着、可从「已归档」恢复。

**一次运行的流程**

1. 左列点脚本 → 右侧渲染表单（默认值来自 manifest；`required` 未填时运行键禁用并提示）。
2. 点运行 → 前端只发 `{ scriptId, values }` → Host 校验、拼 argv、起进程、返回 `runId`。
3. 页面立刻订阅 `GET /stream?runId=…&from=0`，按帧追加到输出面板；`stderr` 标红但同屏（不切 tab，顺序才是真相）。
4. 结束帧到达：状态条显示退出码/耗时/输出字节；失败（`exited` 且 exitCode≠0 / `killed` / `failed`）时出现「让 agent 看」，生成 ≤4KB 诊断摘要并复制（契约见 §4.10）。
5. 历史里可点任意一次 → 重放该 run 的完整输出；「重跑」用当时的 values 回填表单（不直接执行）。

**状态文案**

- 空库：整页两句话——「还没有脚本。让 agent 帮你写一个，说一句『存进脚本库』；或者从工作区导入一个。」两个按钮：发 prompt（不写文件）/ 打开导入扫描。
- 排队中：`排队第 2 位`，运行键禁用，可取消排队。
- 超时/被中断/宿主重载：分别显示「超时（300s）」「已中断」「宿主重载中止」，历史里保留半截输出。

**窄屏、键盘与只读**

- 面板宽度 < 760px 时左列收成抽屉：header 出「☰」，抽屉带遮罩，选中脚本后自动收起。
- 键盘：`Ctrl/⌘ + Enter` 运行当前脚本；`Ctrl/⌘ + K` 聚焦搜索；搜索框里 `↑/↓` 在筛选结果里移动选中，`Enter` 收起抽屉；`Esc` 依次关闭导入、抽屉、编辑面板。
- 只读：`settings.enabled=false` 时页面顶部出「只读模式」横幅；清单、历史、输出仍可查看，运行、编辑、导入、归档、中断全部禁用，按钮给出原因。
- 只读不等于打不开：`GET /scripts`、`/runs`、`/run?id`、`/stream` 走 `requireLoaded`（只要求插件已加载），只有写操作走 `requireReady`（检查 `enabled`），所以横幅本身能显示出来。
- `/scripts` 的响应带 `settings.enabled` 与 `settings.form.rememberLast`，页面据此进入只读态和决定是否预填上次值。

## 4. 契约

### 4.1 脚本清单 registry.json

位置 `~/.dsh/dsh-script-runner/registry.json`（`$DSH_HOME` 优先）。

**两个写方**：页面上的库管理（导入 / 改名 / 改参数 / 禁用 / 归档），和 agent 的 `script_add` / `script_update` 工具。所以写入不是「拿内存快照整份覆盖」，而是：

- 每次写**先读盘上最新**、只改自己那一条、写 `registry.json.tmp` 再 `rename` 覆盖（同盘 rename 原子）；
- 顶层 `revision` 整数，每次写 +1；页面提交时带它读到的 `revision`，不一致返 **409 `stale_registry`** 并让前端重载——人和 agent 同时改，宁可让人重来一次，不静默覆盖；
- 删除是**归档**（`visibility: 'archived'` + `archivedAt`）：列表与 agent 结果里消失，历史 run 仍指得着，可恢复；
- 加载永远容错：热更新按 mtime（2s 节流）、坏项只影响自己、读取永远不抛；手改把 `revision` 弄丢就按 0 重算，不整份拒。

```json
{
  "version": 1,
  "revision": 7,
  "scripts": [
    {
      "id": "daily-collect",
      "name": "日报采集",
      "description": "从近两天有活动的会话里发现工作区，写当日源数据。",
      "source": "agent",
      "file": { "path": "F:\\dsh_plugins\\dsh-work-summary\\scripts\\collect-day.ps1", "mtimeMs": 1764662400000, "size": 12884 },
      "command": ["pwsh", "-NoProfile", "-NonInteractive", "-File", "F:\\dsh_plugins\\dsh-work-summary\\scripts\\collect-day.ps1"],
      "cwd": "F:\\dsh_plugins\\dsh-work-summary",
      "encoding": "auto",
      "timeoutMs": 300000,
      "tags": ["日报"],
      "params": [
        { "name": "date", "label": "日期", "flag": "-Date", "type": "date", "required": true, "default": "today" },
        { "name": "noSessions", "label": "跳过会话解析", "flag": "-NoSessions", "type": "switch" },
        { "name": "section", "label": "小节", "flag": "-Section", "type": "enum",
          "values": ["一", "二", "三"], "default": "一" }
      ]
    }
  ]
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | `^[a-z0-9][a-z0-9-]{1,48}$`，全 registry 唯一 |
| `name` | 是 | 页面显示名，≤ 40 字 |
| `command` | 是 | argv 数组，`command[0]` 可裸名（走 provider 的 PATH）或绝对路径 |
| `cwd` | 是 | 绝对路径；不存在时该条在页面标红且不可运行（不改 registry） |
| `params` | 否 | 见 §4.2 |
| `env` | 否 | **叠加**在已清洗的宿主环境上（§5 第 13 条）：`*KEY*`/`*PASSWORD*`/`*SECRET*`/`*TOKEN*` 与 `DSH_*` 在基线里已被剥掉，要传给脚本必须在这里显式写；值只能是字符串 |
| `encoding` | 否 | `auto`（默认，按首段非 ASCII 字节判定）/ `utf8` / `gbk` / `big5`；见 §6.3 |
| `timeoutMs` | 否 | 默认 300000，夹在 [1000, 3600000] |
| `tags` | 否 | 左列分组用，≤ 8 个 |
| `visibility` | 否 | `normal`（默认）/ `agent-only`（页面不显示，只给 agent 调）/ `archived`（软删，谁都不显示，历史仍保留） |
| `archivedAt` | 否 | 归档时间，只在 `visibility = archived` 时有意义 |
| `file` | 否 | `{ path, mtimeMs, size }`：文件脚本的指纹，用来提示「脚本已变更」（只提示，不改 manifest） |
| `source` | 否 | `agent` / `import` / `manual`，只用于展示来源 |
| `createdAt` / `updatedAt` | 否 | ISO 时间，页面排序与「最近修改」用 |

`version` 不匹配时整份不加载并在页面顶部提示「registry 版本 2，本插件只认 1」。

### 4.1.1 入库：从会话到库

三条入口，主路径是第一条：

1. **会话里一句话**（主路径）。用户说「这个脚本留着，以后还要跑」，agent 调 `script_add`，返回 `{ id, name, warnings }`，再回一句「已入库 `daily-collect`，侧栏『脚本』里可直接运行」。
2. **从工作区导入**。库页「+ 导入」→ 选目录（默认当前工作区；取不到时用上次导入的目录，再退 `HOME`）→ 扫 `*.ps1|*.py|*.sh|*.cmd|*.bat`（深度 ≤ 3，跳过 `node_modules`、`.git`、`venv`、`__pycache__`）→ 列出候选，带推断出的参数签名与体检结果 → 勾选入库。扫描要防环：用 `realpath` 去重、只收 `dir` 的后代（junction / symlink 指回父目录时直接跳过）、候选上限 500 个、单文件 > 1MB 不做参数推断（只列名字）。
3. **手改 registry**（永远保留）。写错了页面标红，但不影响其他条目。

`script_add` 入参（Host 侧工具）：

```jsonc
{
  "id": "daily-collect",                         // 可选；不给就按 name 生成（见下）
  "name": "日报采集",                            // 必填，≤ 40 字
  "path": "F:\\...\\collect-day.ps1",            // path 与 argv 二选一
  "argv": ["pwsh", "-File", "..."],              // 给 path 时按扩展名补解释器：
                                                 //   .ps1 → pwsh -NoProfile -NonInteractive -File
                                                 //   .py  → python
                                                 //   .sh  → bash
  "cwd": "F:\\dsh_plugins\\dsh-work-summary",    // 必填，绝对路径
  "description": "…",
  "params": [ /* 可选；不给就按下面的规则推断 */ ],
  "encoding": "auto",
  "tags": ["日报"]
}
```

**`id` 怎么来**：`name` 常是中文，不能直接做 id。`id = slug(name)`（非 `[a-z0-9]` 折叠成 `-`、去首尾）；slug 为空（纯中文名）时用 `s-` + `sha1(name)` 前 8 位。与已有 id 撞了自动加 `-2`、`-3`。`script_add` 可以显式传 `id`；显式 id 撞车时返 409 `id_taken`，**不静默改名**——改名会让历史 run 和用户书签一起失效。

**参数推断**（入库时跑一次，猜出来的参数带 `inferred: true`，页面提示「参数是猜的，请核对」）：

| 来源 | 提取 | 映射 |
|---|---|---|
| `.ps1` param 块 | `[Parameter(Mandatory=$true)]`、`[string]$Date`、`[switch]$NoSessions`、`[ValidateSet('a','b')]`、`= 默认值` | `string`/`number`/`switch`/`enum`，flag 用 `-Name` |
| `.py` | `argparse` 的 `add_argument('--x', required=True, type=int, choices=[...])`、`click.option` | 同上；`action='store_true'` → `switch` |
| `.sh` | 只认 `getopts "abc:"` 的字母与冒号 | `switch` / `string`，其余不猜 |
| 其他 / 解析失败 | 只留 `path`，`params: []` | 页面提示「未识别到参数，可手工添加」 |

铁律：**认不出的参数一律丢掉，绝不猜一个可能传错的 flag**。少一个参数最多是一次报错，多一个参数可能是 `rm -rf`。

**入库体检**（不通过照收，但标红并在页面上写明原因）：

1. `path`、`cwd` 存在且是绝对路径；
2. `command[0]` 能被 `resolveExecutable` 解析（解释器确实装了）；
3. 脚本正文里出现 `%TEMP%`、`AppData\Local\Temp`、`$env:TEMP`、`/tmp/`、`mktemp` → 「依赖临时路径，重开会话后可能失效」；
4. `cwd` 落在用户临时目录或 `~/.dsh/sessions` 下 → 「工作目录是临时的，建议换到项目目录」。

理由：会话里现写的脚本，十有八九依赖刚生成的中间文件或临时 cwd。**入库时红一次**，比一周后运行时才发现「文件没了」便宜得多。插件不负责「让 agent 写脚本」，只负责把**已经能跑**的脚本变成**以后还能跑**的条目。

### 4.2 参数 schema

| `type` | 控件 | 值类型 | 校验 |
|---|---|---|---|
| `string` | 单行 | string | 长度 ≤ `maxLength`（默认 4096） |
| `text` | 多行 | string | 长度 ≤ 65536 |
| `number` | 数字 | number | `min`/`max`/`integer` |
| `switch` | 复选框 | boolean | 只有 true 才追加 flag |
| `enum` | 下拉 | string | 必须命中 `values`，缺省取 `default` |
| `date` | 日期 | `YYYY-MM-DD` | 正则 + 真实日期（2026-02-30 拒绝） |
| `path` | 文本 + 文件选择 | string | 非空；不存在只警告不拦 |

公共字段：`name`（唯一，`^[A-Za-z_][A-Za-z0-9_]*$`）、`label`、`description`、`flag`、`position`、`required`、`default`、`placeholder`、`inferred`（布尔，内部字段：该参数是从脚本正文里猜出来的，页面据此提示「请核对」，人为确认保存后置 false）。

`default` 支持三个哨兵：`"today"` / `"now"`（渲染时求值）/ `"last"`（该脚本上次成功的值）。

### 4.3 argv 构造（唯一正确实现，测试逐条覆盖）

```
argv = [...command]
for p of params (按声明顺序):
  v = values[p.name]（缺省 = p.default，switch 缺省 = false）
  if 空值（undefined/null/""）: continue        // required 已在校验拦截
  if p.type == "switch": v && argv.push(p.flag); continue
  if p.flag: argv.push(p.flag, String(v))
  else: positional.push({position: p.position ?? 999, value: String(v)})
argv.push(...positional.sort(by position).map(x => x.value))
```

铁律：

- **永远只产生 argv 数组，任何一层都不拼 shell 字符串、不做引号转义**。值里带空格、`&`、`;`、`"` 都不会被解释。
- 数字用十进制最短表示（`String(v)`），布尔非 switch 用 `"true"/"false"`。
- `flag` 允许以 `--`、`-` 或无前缀开头（无前缀即「值直接追加」，如 `python x.py a b`）。
- **哨兵在 Host 侧求值**：`"today"`/`"now"` 在拼 argv 时取当天/当前时刻，`"last"` 取 `last-values.json`（取不到就当未填，不回落成 today）。客户端可以只显示占位符而不提交该字段。`"last"` 只在 manifest 显式声明时生效，与 `form.rememberLast`（页面自动回填输入框）是两个独立开关。

### 4.4 HTTP 路由

全部 `kind: 'exact'` + `auth: 'required'`；query 在 handler 里自己解析；同一路径重复注册必须容错。

| 方法 | 路径 | 入参 | 出参 |
|---|---|---|---|
| GET | `/dsh-script-runner/scripts` | `?audience=page\|agent&archived=` | `{ scripts: Script[], errors: string[] }` |
| POST | `/dsh-script-runner/run` | `{ scriptId, values }` | `{ runId, argv, startedAt }` |
| GET | `/dsh-script-runner/runs` | `?limit=50&scriptId=&before=` | `{ runs: RunMeta[] }`（`before` 取上一页最旧一条的 `queuedAt`；历史会插入新条目，不能用 offset） |
| GET | `/dsh-script-runner/run` | `?id=` | `{ run: RunMeta }`（同一路径 POST 是起运行） |
| GET | `/dsh-script-runner/run/compare` | `?a=&b=` | `{ a: { run, logs }, b: { run, logs }, limitBytes }`（见 §4.11） |
| POST | `/dsh-script-runner/kill` | `{ runId }` | `{ ok: true, status }` |
| GET | `/dsh-script-runner/stream` | `?runId=&from=` | `text/event-stream` |
| POST | `/dsh-script-runner/scripts/save` | `{ revision, script }` | `{ revision, script, warnings }` |
| POST | `/dsh-script-runner/scripts/delete` | `{ revision, id }` | `{ revision, id }`（该条已转 `archived`） |
| POST | `/dsh-script-runner/scripts/restore` | `{ revision, id }` | `{ revision, id }`（恢复为 `normal`） |
| POST | `/dsh-script-runner/import/scan` | `{ dir, depth? }` | `{ candidates: Candidate[], scanId }` |
| POST | `/dsh-script-runner/import/add` | `{ revision, scanId, items: [{ path, cwd?, tags? }] }` | `{ revision, added: Script[], skipped: [{ path, reason }] }` |

**id 一律走 query 或 body**：`kind: 'exact'` 只比 pathname、而且没有通配符（§5 第 12 条），`/runs/:id` 是一条名叫 `:id` 的字面量路径，注册得上但永远命中不了。

**错误码**（JSON `{ error, message }`，`message` 说明「哪里错、怎么改」）：

| 码 | error | 触发 |
|---|---|---|
| 400 | `invalid_params` | 值不合法，附 `fields: [{name, message}]` |
| 400 | `invalid_script` | 入库/编辑的字段不合法，附 `fields` |
| 400 | `unknown_scan` | `/import/add` 没带 scanId，或扫描快照已过期（10 分钟） |
| 400 | `path_not_scanned` | `/import/add` 里有路径不在本次扫描结果内 |
| 400 | `bad_request` | body 非 JSON / 超 64KB / 未知字段 |
| 404 | `unknown_script` | scriptId 不在 registry（含已归档），或页面保存的 id 不存在 |
| 404 | `unknown_run` | runId 不存在 |
| 404 | `unknown_dir` | 导入扫描的目录不存在或不可读 |
| 405 | `method_not_allowed` | 带 `allow` 头 |
| 409 | `stale_registry` | `revision` 落后，附最新 `revision`，前端重载 |
| 409 | `run_not_running` | kill 一个已结束的 run |
| 409 | `bad_cwd` | 脚本的 `cwd` 不存在或不可读，起进程前就拦 |
| 409 | `id_taken` | `script_add` 显式给的 id 已被占用 |
| 400 | `script_mismatch` | `/run/compare` 的两条 run 不属于同一 `scriptId` |
| 415 | `unsupported_media_type` | POST 的 content-type 不是 `application/json` |
| 429 | `too_many_runs` | 并发 2 已满且队列 8 已满 |
| 503 | `disabled` | 配置里 `enabled=false` |

请求体上限 64KB、读取超时 10s（沿用 work-summary 的 `readJsonBody` 形状，补一条超时）。响应一律 `cache-control: no-store`。

**`/scripts/save` 的合并规则**：保存必须带已存在的 `id`（否则 `404 unknown_script`）；请求里的 `script.command` / `env` / `argv` / `path` / `file` / `visibility` / `source` / `createdAt` / `timeoutMs` 一律忽略、取服务端现值；`name` / `description` / `tags` / `params` / `encoding` / `cwd` 才会合并，`params` 整体替换；`updatedAt` 由服务端写。这样页面把旧对象整体回传也改不坏 `command`，也造不出新脚本来跑（D10 的落地方式）。

**`/import/add` 的路径校验**：`/import/scan` 返回一次性的 `scanId`（内存快照，TTL 10 分钟、最多保留 5 份）；`/import/add` 必须带 `scanId`，且每个 `item.path` 都在该快照里，否则 `400 unknown_scan` / `400 path_not_scanned`。这是「新增脚本只有 script_add 或已扫描路径」的硬约束。

**`visibility` 过滤**：`/scripts` 默认 `audience=page`，只给 `normal`；`audience=page&archived=1` 给 `archived`（库管理的「已归档」视图靠它，否则归档了就再也恢复不了）；`audience=agent` 给 `normal + agent-only`。`agent-only` 永远不出现在页面，`archived` 永远不出现在 agent 结果。

### 4.5 SSE 帧

```
event: text
data: {"stream":"stdout","offset":8192,"text":"发现 3 个工作区\n"}

event: status
data: {"status":"exited","exitCode":0,"durationMs":8412,"bytes":{"stdout":2104,"stderr":0}}

event: end
data: {}
```

- `offset` 是该段文本在对应 `.log` 文件里的**结束字节偏移**；客户端重连时用 `?fromStdout=<offset>&fromStderr=<offset>` 按流续传，服务端 `fs.createReadStream({ start: from })`，起始位置不在行首时向后对齐到下一个 `\n`（最多 4KB），天然不丢不重。
- `text` 帧单条 ≤ 64KB，超出切多条；每 15s 发 `: ping` 注释帧；25s 内无数据视为慢客户端。
- 连接上限 32；v0.1 不检测慢客户端写缓冲，断线由客户端兜底：网络错误/5xx 按 0.5/1/2/4s 退避重连，最多 4 次；`400/404/415/429` 不重试，直接提示。
- **重连不用浏览器自带的 `Last-Event-ID`**：客户端自己 `abort()` 后带最新 `fromStdout`/`fromStderr` 重开，否则 offset 会丢（`dsh-attention-hub` 的同一教训）。
- **什么时候才 `end`**：每轮读到文件末尾后看 run 状态——`queued/running` 就停在这一轮等新字节（100ms 后再看），只有 `exited/killed/failed` **且** `offset >= size` 才发 `end` 并关闭，客户端随后不再重连。不能凭「读到 EOF」就 end，运行中的脚本随时会再写。
- `fromStdout`/`fromStderr` 大于当前文件 size（日志被淘汰或截断）：从当前 size 起继续，先补一帧 `status` 并附 `note` 说明，不报错、不回退到 0。
- 历史重放走同一条路：已结束的 run 用 `from=0`，读到末尾自然 `end`。
- **`Content-Type: text/event-stream` 必须在第一次 `write()` 之前设好**：DSH 的 webServer 内置 gzip 中间件（`compression: 'gzip'` 时生效），它的 filter 对 `text/event-stream` 返回 false、本意是不压 SSE，但判断发生在首次写/flush 那一刻——先 write 再 setHeader 就会被压，`res.flush()` 也救不回来，页面表现是「一直转圈没有字」。

### 4.6 run 状态机

```
queued ──start──> running ──exit──────> exited
  │                  │
  │                  ├──terminate─────> killed  (manual|timeout|reload|shutdown|output-limit)
  │                  └──spawn 失败────> failed  (spawn-error|bad-cwd)
  ├──cancel─────────> killed  (cancel)
  └──起进程前 cwd 没了> failed  (bad-cwd)
启动时发现 running 但宿主已换进程 ──> failed (orphaned)
```

`RunMeta`：

```ts
{
  runId: string            // r-20261203T183900-4f2a
  scriptId: string
  scriptName: string       // 冗余，脚本被删后历史仍可读
  argv: string[]
  cwd: string
  status: 'queued'|'running'|'exited'|'killed'|'failed'
  reason?: 'manual'|'timeout'|'reload'|'shutdown'|'output-limit'|'cancel'|'spawn-error'|'bad-cwd'|'orphaned'
  exitCode: number|null
  signal: string|null
  queuedAt: number
  startedAt: number|null
  endedAt: number|null
  durationMs: number|null   // endedAt - startedAt，不含排队；排队时长 = startedAt - queuedAt
  bytes: { stdout: number, stderr: number }
  truncated: { stdout: boolean, stderr: boolean }
  values: Record<string, unknown>   // 脱敏后回填用；不含 secret（v0.1 无 secret）
}
```

### 4.7 存储

```
~/.dsh/dsh-script-runner/
  registry.json
  settings.json
  runs/
    index.json                 # RunMeta[] 倒序，最近 200 条；写盘 100ms 防抖，损坏/落后时从目录重建补齐
    <runId>/meta.json
    <runId>/stdout.log         # 已解码 utf8 文本
    <runId>/stderr.log
    last-values.json           # scriptId -> 上次成功 values
```

- 保留最近 200 条 run；总量上限 1GB，超出按最旧整条删（先删 log 再删 meta 再删 index 项，任何一步失败跳过该条）。
- 单流落盘上限 16MB，超出即停止写入并置 `truncated.<stream>=true`，输出面板显示「后续输出未保留」；但**读端要继续 `resume()` 丢弃**（`pause()` 会用背压把子进程卡死，表现成「脚本卡住」）。单 run 累计输出超 `runs.hardKillBytes`（默认 256MB）就 `terminate()` 记 `killed/output-limit`——否则一条 `yes` 能同时烧穿 CPU 和磁盘。
- 目录权限：`0o700`；不写进仓库、不进会话日志。
- 写 `meta.json` 必须在 `index.json` 之前，读取以 `meta.json` 为准；`index.json` 写盘 100ms 防抖（启动与关闭时 `flushPersist()` 强制落盘），启动扫描目录把索引漏掉的 run 补回来。

### 4.8 配置 settings.json

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | false 时所有 POST 返 503，页面只读 |
| `runs.maxConcurrent` | `2` | 1–4 |
| `runs.queueLimit` | `8` | 0–32；`0` = 不排队，并发满了直接 429 |
| `runs.hardKillBytes` | `268435456` | 单 run 累计输出硬上限，超过即 kill（`output-limit`） |
| `runs.keep` | `200` | 历史保留条数 |
| `runs.maxTotalMB` | `1024` | 总磁盘上限 |
| `stream.maxClients` | `32` | |
| `form.rememberLast` | `true` | 是否用 last-values 回填 |

读取永远不抛：缺失取默认、坏项只影响自己、数值夹回范围、热更新按 mtime。

`enabled` 与 `form.rememberLast` 在每次 `GET /scripts` 时重读，页面点「重新检查」即可切换只读；`runs.*` / `stream.*` 仍按启动时生效，避免运行中悄悄改队列语义。

### 4.9 agent 工具契约

| 工具 | 入参 | 出参 |
|---|---|---|
| `script_list` | `{ tag?, visibility? }` | `{ scripts: [{ id, name, description, params: [{name,type,required,default}], lastRun?: {status, endedAt} }] }`（不返回完整 manifest，省上下文） |
| `script_run` | `{ scriptId, values?, wait?, maxBytes? }` | `{ runId, status, exitCode?, tail?: string }` |
| `script_read` | `{ runId, stream?, offset?, maxBytes? }` | `{ text, nextOffset, eof, truncated, status, exitCode?, reason?, error? }` |
| `script_describe` | `{ scriptId }` | 完整 manifest 原文（含 `command`），回答「这个脚本到底怎么跑的」 |

- `script_run` 默认 `wait:false`，立刻回 `{ runId, status: 'queued' }`；`wait:true` 最多等 120s，超时仍返 runId 让 agent 自己轮询。**输出不回全量**：结束时只回 tail（默认 4KB，`maxBytes` 夹在 [1024, 65536]），完整输出靠 `script_read` 分页——这是 D8/D13 的落地：工具返回值必然进模型上下文，不能整段灌。
- `script_read` 的 `offset` 是**字节偏移**，与 SSE 的 `offset` 同一套坐标；一次最多 64KB；`eof` 只表示读到当前文件末尾，不代表 run 已结束。`status` 让 agent 不必额外查 `/run` 就能判断是否还要继续读。
- 四个工具都只对 `visibility != 'archived'` 的条目工作；`agent-only` 只挡页面，不挡工具。
- `settings.enabled=false` 时 `script_list` / `script_describe` / `script_read` 仍可用，`script_run` / `script_add` / `script_update` 在执行前返回 `503 disabled`。

### 4.10 失败诊断（R1.1「让 agent 看」）

- **入口**：run 进入 `exited`（`exitCode !== 0`）/ `killed` / `failed`，且当前不是活跃（`running`/`queued`）运行时，结果条出现「让 agent 看」。纯客户端实现，不加路由、不改 `RunMeta`、不写任何运行数据；不点按钮不触发任何诊断读取。
- **读取**：点击后用 `GET /run?id=<runId>` 取 meta，`diagnosticOffsets` 以 `bytes.stdout/stderr` 各减 `DIAGNOSTIC_TAIL_BYTES = 4096` 为起点，再用**独立的 `AbortController`** 走 `GET /stream?runId=…&fromStdout=…&fromStderr=…` 只收 `text` 帧，收到 `end` 立即断开。内容只进局部 `tails`，不追加到当前输出面板。`/stream` 对已结束 run 有效；起点在行中时服务端先对齐行首，可能略少读不足一行（§4.5）。
- **文本**：整段按 UTF-8 字节计 ≤ `DIAGNOSTIC_BYTE_BUDGET = 4096`。首部固定字段 `scriptId` / `scriptName` / `runId` / `status` / `reason` / `exitCode` / `durationMs` / `error` / `bytes`；随后 `[stderr 尾部]` 与 `[stdout 尾部]`，两条流按 4KB 预算分配（用不完的额度让给另一条），截断处附「已截断，共 N 字节，仅保留末尾 K 字节」提示；末行「完整输出请用 `script_read` 按 runId 分页读：runId=…」。字段值过长按字节截断，不切半字符。
- **剪贴板与兜底**：生成后调 `navigator.clipboard.writeText` 复制。不可用或失败时，面板显示只读 `<textarea>`（获焦全选 +「全选」按钮），用户手动复制后自行粘贴给 agent；另有「重试复制」「再复制一次」「关闭」。客户端**不自动发送**、不写会话日志（`main` slot 拿不到当前会话，见 D8）。
- **只读模式**：`enabled=false` 时仍可生成（只走 GET 路由）。
- **竞态与清理**：生成中用 `diagnosticSeqRef` 序号丢弃过期结果；切换选中脚本、开始运行、重放都会递增序号并清空面板。面板只在 `diagnostic.runId === active.runId` 时显示。
- **测试钩子**：`__test` 暴露 `isDiagnosableRun` / `diagnosticOffsets` / `buildDiagnosticText` / `readRunTails` / `compileDiagnostic` / `copyDiagnosticText`。

### 4.11 两次 run 对比（R1.2）

- **只读路由**：`GET /run/compare?a=<runId>&b=<runId>`。缺参数 `400 invalid_params`；任一条不存在 `404 unknown_run`（message 带 runId）；两条的 `meta.scriptId` 不同时 `400 script_mismatch`（message 给出两边的 scriptId，只支持同一脚本内的对比）。`enabled=false` 时仍可读（纯 GET）；不写任何文件、不改 `RunMeta`、不需要新存储。
- **响应**：`{ a: { run: RunMeta, logs: { stdout: LogTail, stderr: LogTail } }, b: { ... }, limitBytes }`，其中 `LogTail = { text, totalBytes, truncated }`。`text` 是每条流**末尾**至多 `COMPARE_STREAM_BYTES = 1 MiB`（按 UTF-8 字节）的日志；`totalBytes` 是文件实际大小；`truncated` 表示文件更大、只取了尾部。起点落在行中时丢到下一行行首（不返回半行）；找不到换行（单行超限）时从 UTF-8 字符边界开始。日志不存在（排队/被清理）给空串、0、false。四条流并行读，响应体最多约 4 MiB。同一 runId 对比自己合法（零差异）。
- **客户端行级 diff**：`diffLines(aText, bText, { maxLines = COMPARE_TAIL_LINES })` 是纯函数（`__test` 暴露）。先把 CRLF 归一为 LF 再切行，每边只取**末尾** `COMPARE_TAIL_LINES = 1000` 行参与比较；返回的 `rows`（`same` / `changed`，每行带 A/B 行号与文本，变化行的缺失一侧为 `null`）、`stats`、`equal`、`truncated`、`omitted`、`totalLines` 标明是否因尾部行数上限省略。算法先剪公共前后缀，再对有界的中段做 LCS DP（m,n ≤ 1000，最坏 4 MB Int32Array）；加上服务端每流 ≤ 1 MiB 的截断，16 MiB 日志也不会把整份内容送进页面或做无界 diff。相同输出 `added = removed = 0` → `equal: true`。
- **呈现**：历史头部「对比」进入选择模式，勾选两条 run 后打开右侧只读对比抽屉。并排展示 A/B 的 `status` / `exitCode` / `reason` / 耗时 / 字节数与 `argv` token 差异（不同项高亮）；stdout / stderr 各自做并排行级 diff：仅 A 有的行（删除）标红、仅 B 有的行（新增）标绿，同位置替换两边分别红/绿并配 `-` / `+` 标记，相同行不高亮。每块附差异计数；服务端截断（>1 MiB/流）或客户端省略（>1000 行）都有明确提示；两边输出都相同要显示「零差异」。查询失败展示服务端可读 message；对比不改当前输出、运行状态与历史，也不改动任何运行记录。
- **测试钩子**：`__test` 暴露 `diffLines` / `diffArgv` / `compareRunFields` / `splitLogLines`。

## 5. 已查证事实（DSH 0.2.3-alpha.2）

1. `ctx.subprocess` 存在，是**抽象服务**（实现是插件，per-context 注册；第二个实现会抛）。
   `spawn(spec): SubprocessHandle`，`SubprocessSpawnSpec = { argv, cwd, stdio, graceMs, signal?, env? }`——**只有 argv，没有 shell 字符串**；不施加任何默认值；预取消或参数非法时同步抛。
   `stdio.stdin = 'ignore'|'pipe'|{data}`，`stdout/stderr = 'pipe'|'inherit'|SubprocessCollect{maxBytes, spill?}`，`control?: 'pipe'`。
   `handle = { stdin?, stdout?: Readable, stderr?: Readable, control?, collected, done: Promise<{exitCode, signal}>, terminate(), waitForExit(signal?) }`。
   服务 dispose 会 terminate 所有在管子进程并等退出；执行世界与挂载的 filesystem provider 共享（路径/可执行文件都过 provider 的沙箱视图）。
   `resolveExecutable(command, env?, signal?)` 解析裸名；`spawnTerminal(spec)` 是真 PTY（本插件不用）。
2. `main` 槽是 root 作用域、keyed by sidebar entry id、keyDomain open（已占 `conversation`）。**root 作用域意味着页面拿不到会话**，`cwd` 必须来自 registry，不能取「当前会话工作目录」。
3. `sidebar.panellist` + `main` 用同一个 id 配对；`dsh-work-summary` 的注册方式可直接复用（`client.js:1483-1496`，`main` props 只有 `{key}`）。
4. 右栏不能塞自定义内容（`dsh-attention-hub` DESIGN §5 第 10 条，真机实测），不要再试。
5. `webServer.register({ kind:'exact', path, resource | handler })` 返回 dispose；`handler(req,res)` 自己 writeHead/end；`resource` 返回 `Response`（`dsh-work-summary/index.js:2096-2146` 已验证）。
6. 客户端用到的服务必须写进 `inject`（`dsh-work-summary` 只用 `['slots']` 即可，见 `client.js:1479`）；缺一个会在属性访问处直接抛 `cannot get property ... without inject`，把它包进 `try` 也没用。页面上要用的 `sessions` / `uiWorkspace` 一并用同样方式声明。
7. `dsh-work-summary/index.js:1284-1309` 的 `runProcess()` 是现成的非流式执行器原型（spawn + 超时 kill + abort + `setEncoding('utf8')` + 错误归因）。
8. `dsh-work-summary/index.js:1319-1341` 记录了一个真机坑：管道重定向下 pwsh 按系统 ANSI(936) 写 stdout，Node 按 utf8 解码会乱码；它用 `-Command` + `[Console]::OutputEncoding = UTF8` 绕过。**P1 实测把它彻底说清了**（pwsh 7.7.0 / Node v24.15.0，探针与报告在 `.probe/p1/`）：

   | 子进程 stdout | 子进程有没有控制台 | 结果 |
   |---|---|---|
   | 管道，`windowsHide: true` | 有（`CREATE_NO_WINDOW` 造出一个隐形控制台） | `WebName = gb2312`，字节是 GBK（「中文」= `d6d0cec4`） |
   | 管道，`windowsHide: false`，父进程无控制台 | 无 | UTF-8 |
   | 文件 fd（不论 windowsHide） | 无 | UTF-8 |
   | 脚本里显式 `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)` | — | UTF-8 |

   `-File` 与 `-Command` 没有差别，Windows PowerShell 5.1 与 7.7 跟随同一条规则。机制是 .NET 的 `Console.OutputEncoding`：**输出到文件、或没有控制台时一律退到 UTF-8**，只有「有控制台 + 管道」才用控制台代码页（936）；而 `windowsHide: true` 在 Windows 上等于 `CREATE_NO_WINDOW`，会给控制台程序造一个隐形控制台，于是又回到 936。
   结论：**默认编码取决于宿主和 provider 怎么起子进程，不能写死**。DSH 工具侧的 pwsh 实测是无控制台、`IsOutputRedirected = True`、utf-8，但 provider 是否传 `windowsHide` 从使用侧确认不了 → 默认用 `auto`（§6.3、D14），两种宿主都对。
9. 官方 `terminal` 可选插件给的是一台可接管的 PTY 终端，能看输出，但没有脚本清单、参数表单、运行历史——不是本需求的替代品。
10. 本机运行时 Node v24.15.0（环境事实，随机器与 Node 版本变，不是 DSH 契约）；`new TextDecoder('gbk').decode(Buffer.from([0xd6,0xd0,0xce,0xc4]))` 返回 `"中文"`，`gbk`/`big5` 解码可用（不是 small-icu 构建）。
11. **进程树收尸是 provider 的责任，而且做得很硬**。Windows 上每次普通启动会再起一个 runner 进程，由它持有 Win32 Job 把目标进程整棵树装进去（`launchWindowsJob` → `spawnCurrentTokenJobProcess`）；`terminate()` 走 `terminateJob(api, job, 1)`，`waitForExit()` 靠 `isJobEmpty` 等到 Job 清空。Job 不可用时降级为 `taskkill /PID <pid> /T /F`（`taskkillProcessTree`），并打一条 warn：「逃出进程组或直系父链的后代不保证被杀或不被等待」。POSIX 走 detached 进程组、TERM 之后按 `graceMs` 补 KILL；**Windows 没有这个两段式**，任何信号都直接映射成强杀（源码注释：`Windows paths terminate immediately`）。
   推论：kill / 超时 / dispose 会连带清掉脚本自己起的后台进程；代价是 Windows 上脚本没有优雅退出窗口，UI 文案用「终止」而不是「停止」，也别指望脚本能在收到中断时落盘。
12. **路由只按 pathname 匹配，query 不参与**（源码实证，`webServer` 的 `[Service.init]` 与 `match()`）：
    ```js
    const target = new URL(req.url ?? '/', 'http://x')
    const responder = this.responderFor(target.pathname)   // match(pathname)
    ```
    `match()` 先查 `exact` 表（`this.exact.get(pathname)`，整条 pathname 全等），未命中再在 `prefixes` 里按「pathname 等于 prefix 或以 `prefix/` 开头」取最长前缀。所以 `/stream?runId=&from=`、`/runs?before=` 这类 query 参数**不影响命中**；反过来 `exact` 也没有通配符，`/runs/:id` 是字面量。`register()` 对重复 `(kind, path)` 直接抛 `webserver: duplicate exact route "..."`。
    两个附带约束：handler 拿到的是**原生 `IncomingMessage`**（`req.url` 是含 query 的原始字符串，要自己 `new URL(req.url, 'http://x')`）；`resource` 只答 GET/HEAD，其它方法统一 405 + `Allow: GET, HEAD`。
13. **`env` 是叠加，不是替换；而且宿主环境先被清洗过**（源码实证，`dsh-subprocess-local` 的 `spawn()` → `targetEnvironment()` → `childEnv()`）：
    ```js
    function childEnv(extra) {
      const env = scrubbedParentEnv()
      if (process.platform !== 'win32') return { ...env, ...extra }
      // Windows：环境名大小写不敏感，extra 里同名的会先 filter 掉再 push
    }
    function scrubbedParentEnv() { /* 丢掉 /KEY|PASSWORD|SECRET|TOKEN/i 和所有 DSH_*，再补代理变量 */ }
    ```
    三点推论：(a) 不传 `env` 时脚本拿到的是宿主环境减去凭据形状的名字与全部 `DSH_*`，`PATH`/`HOME`/locale/代理变量保留；(b) `env` 里显式写的同名变量**能**盖回去，连被剥掉的凭据也能转发——这是有意的「显式转发」，不是漏洞；(c) Windows 上按大写比较，manifest 里写 `path` 也能覆盖 `PATH`，但值整体替换、不是拼接。
14. **「当前工作区」能拿到，但来源是两个 TS `private` 字段**（`client/ui-workspace` 的 `UiWorkspaceService`）：
    ```ts
    private readonly selection = createSnapshotStore<MainSelection>({}, { persist: { name: 'dsh.sessions.current' } })  // { sessionId?, subagentAddress? }
    private mainReference: SessionReference | undefined   // { sessionId, release() }
    private readonly workspaces: WorkspaceController      // 公开：workspaces.list → { phase, items: [{ workspaceId, path, title, sessionIds, ... }] }
    ```
    可行读法：`uiWorkspace.selection.getSnapshot().sessionId`（拿不到再退 `uiWorkspace.mainReference?.sessionId`）→ 在 `workspaces.list.getSnapshot().items` 里找 `sessionIds.includes(sid)` → 取 `item.path`，与 `script.cwd` 做前缀匹配。`selection` 是快照、可订阅，`mainReference` 不是（导航时不触发重渲染）；`workspaces` 是独立服务，`workspaces.list` 是公开快照。
    因为前两个字段是 TS `private`（运行时仍在，但**不是契约**），页面只能把它当增强：拿不到就退回「最近使用」排序，导入对话框默认目录退回上次导入目录、再退 `HOME`。

## 6. 关键实现点

### 6.1 进程层：`ctx.subprocess` + `pipe`，不用 collect 模式

用服务层而不是 `child_process`：执行世界与文件沙箱统一、dispose 会收尸、`resolveExecutable` 走 provider 的 PATH。**不用 `SubprocessCollect` 的原因**：它要的是 provider 私有目录里的 spill 文件且按 utf8 假解码，而我们需要（a）按 `encoding` 自己解码、（b）稳定的 `.log` 路径给历史和重放、（c）自己控淘汰。`pipe` 模式三条都满足。

```
handle = subprocess.spawn({
  argv, cwd,
  stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
  graceMs: 1000,
  env: { ...process.env, ...script.env },
  signal: shutdownSignal
})
handle.stdout.pipe(autoDecoder('stdout')).pipe(fs.createWriteStream(stdoutPath, { flags: 'a' }))
handle.stderr.pipe(autoDecoder('stderr')).pipe(fs.createWriteStream(stderrPath, { flags: 'a' }))
handle.done.then(outcome => ...)
```

超时不依赖 `signal` 的语义（provider 只记录了「预取消会同步抛」，没写 abort 等不等同于 terminate）：自己 `setTimeout(timeoutMs)`，到点先记 `timeout` 再 `handle.terminate()`。`signal` 只接宿主关闭。

`terminate()` 调用于 kill 路由、超时、dispose（记 `reason`）、宿主 shutdown。它杀的是**整棵进程树**（§5 第 11 条），脚本里 `Start-Process` 起的后台进程会一起走；副作用是 Windows 上没有优雅退出阶段——`graceMs` 只是「等 Job 变空」的上限，脚本收不到可处理的中断，所以按钮文案写「终止」，不写「停止」。

### 6.2 输出分发

不设内存环形缓冲：**文件即流**。写 stream 落盘后 `stat().size` 就是最新 offset；SSE 尾巴每 100ms 从 `lastOffset` 读到当前 size，发 `text` 帧。这样断线重连、多客户端、历史重放、agent 读取走同一条路径（都是「从某个 offset 读文件」）。

前端**只保留最近 40 万字符**（超出从头部丢弃，并在输出头提示「已省略前 N 字」），不做「加载更早」的回读；同流 chunk 合并、rAF/100ms 批渲染，否则一次 16MB 的测试输出足以把页面拖死。`stderr` 与 `stdout` 共用一条时间线，靠颜色区分。

列表的「可运行」健康检查（`cwd` 在不在、`file.mtimeMs` 变没变）惰性做：只 stat 当前可见的 20 条，其余显示「未检查」，选中时再查。网络盘上 200 次 stat 会让首屏卡两秒，而绝大多数条目根本不会被点开。

### 6.3 编码

`encoding` 默认 `auto`：**先看字节，再定解码器**。P1 证明同一份脚本在不同宿主里字节不同（§5 第 8 条），所以静态默认值不成立。

`auto` 的判定规则（stdout / stderr 各判各的，互不影响）：

1. 原始字节先攒进 ≤64KB 的缓冲；全是 ASCII（`< 0x80`）就直接按 utf8 落盘——ASCII 在两种编码里完全相同，不必等。
2. 遇到第一个 `≥ 0x80` 的字节时，用 `new TextDecoder('utf-8', { fatal: true })` 严格解一遍缓冲（从该多字节序列的起点开始）；成功 → 锁 utf8，抛错 → 锁 gbk。`big5` 只认显式指定，不参与猜测。
3. 锁定后把缓冲整段解出写 `.log`，之后用流式 `TextDecoder`（`{ stream: true }`）处理后续 chunk，跨 chunk 的多字节截断由它自己拼。
4. 一个流一生命只有一次判定，中途不改判——半截 utf8 半截 gbk 的日志没法读也没法检索。

显式 `"encoding": "utf8" | "gbk" | "big5"` 跳过判定直接锁死，给「一个脚本混着输出两种编码」这种 `auto` 判不出的情况兜底。

落盘的 `.log` 一律是 utf8 文本，之后所有读取（SSE、历史重放、agent）都按 utf8，offset 也是 utf8 字节偏移（§4.5、§4.7）。

推荐配方（写进 README，别让每个脚本重踩）：

- PowerShell 脚本：不用配，`auto` 会判对（子进程有没有控制台由宿主和 provider 决定，§5 第 8 条）；想彻底确定就在脚本开头加 `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)`。
- Python 脚本：`"env": { "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1" }`——Python 管道输出默认跟 locale 走（cp936），注入这两个变量比猜更稳，`auto` 只是兜底。
- Node / 大多数 CLI：utf8，无需配置。

`auto` 的代价：纯 ASCII 段立刻落盘，见到非 ASCII 前最多压 64KB 或压到运行结束；日志看起来会「跳一下」，但不会丢字节。

### 6.4 排队与并发

`maxConcurrent=2`，FIFO 队列上限 8，满了返 429。排队中的 run 允许 cancel（出队即 `killed/reason:cancel`，从未启动故 `startedAt=null`）。

### 6.5 重载与重启

插件 `apply` 时先 `dispose()` 旧实例：terminate 在跑的 run → 记 `killed/reason:reload`。启动时扫 `runs/index.json`，把仍标 `running` 的改成 `failed/reason:orphaned`（它们属于上一个宿主进程）。**不追求跨进程续跑**：一个静默半死的 run 比一条明确的 `orphaned` 更难查。

## 7. 安全与信任边界

1. **能力边界就是 registry**。**运行接口**（`/run`）的请求体里永远没有 `command`/`argv`/`cwd`，传了直接 400——客户端只能给 `scriptId` + `values`。**写清单**是另一类接口：`/scripts/save` 只改元数据与参数，`command`/`cwd`/`env` 在那里只读（要改走 agent 工具或手改文件）；新增脚本只有两条路——`script_add`，或 `/import/add` 里已经过扫描的路径。页面没有「随手输一条命令就能跑」的口子。
2. **argv 不过 shell**：所有值都是 argv 元素，不做引号拼接，不给注入留面儿。
3. `auth: 'required'` 全部路由；CSRF 靠同源 + 非 GET 的 JSON content-type 校验（非 `application/json` 返 415）。
4. 输出不改 DOM：日志面板按纯文本渲染（`white-space: pre-wrap`），不解析 HTML/Markdown；v0.1 连 ANSI 都剥掉（v0.2 再做极简 SGR）。
5. 历史里的 `values` 会落盘。未来若加 `secret` 类型，必须不进 `values`/`last-values`/日志，只在本次 argv 里出现。
6. **脚本环境 ≠ 你的 shell 环境**：凭据形状的名字（`*KEY*`/`*PASSWORD*`/`*SECRET*`/`*TOKEN*`）和所有 `DSH_*` 不会自动继承（§5 第 13 条）。需要的话在 manifest 的 `env` 里显式写——但注意那会把值落进 registry.json，属于「用户自己决定把密钥放在哪」，页面与 agent 工具都不做「从环境偷偷取一个」这种魔法。

## 8. 不做

- **任意命令输入框**：那是终端，不是本插件；装了终端插件直接用。
- **交互式 stdin / 真 PTY**：v0.1 明确不支持。需要交互走 `spawnTerminal`（v0.3 再议）。
- **页面里凭空造一条命令**：页面能改元数据、能从扫描结果勾选入库，但不能手输 argv/cwd 就执行——那等于绕过清单，退化成终端。
- **定时执行**：用 DSH 计划任务，不重复造。
- **远程 / SSH / 容器内执行**：先做本机。
- **依赖安装、虚拟环境管理、环境变量 UI**：不做。
- **把 run 输出写进会话日志**：不做，也不允许「自动回传 agent」。

## 9. 未决与待实测

| # | 问题 | 怎么验 |
|---|---|---|
| P1 ✅ | **已解决：编码取决于「stdout 是管道还是文件」×「子进程有没有控制台」**——只有「管道 + 有控制台」是 936；文件句柄、无控制台都是 UTF-8。宿主/provider 是否传 `windowsHide` 决定落在哪一边 | `.probe/p1/` 四组实测（含 windowsHide 开关与 PowerShell 5.1 对照），结论见 §5 第 8 条，实现见 §6.3 |
| P2 ✅ | **已解决：`terminate()` 杀整棵进程树**——Windows 由 runner 持有 Win32 Job（`terminateJob`），Job 不可用时降级 `taskkill /PID <pid> /T /F` 并打 warn | 源码实证（`.probe/p2/provider-slice.txt`）+ 反向实测：只对根做 `child.kill('SIGKILL')`，pwsh 起的 node 孙子在 2s 后仍存活（`.probe/p2/tree-kill.mjs` single 模式） |
| P3 ✅ | **已解决：`env` 叠加在「清洗过的宿主环境」上**——基线 = 宿主环境 − `*KEY*`/`*PASSWORD*`/`*SECRET*`/`*TOKEN*` − `DSH_*` + 代理变量，再按平台合并 `env`（Windows 大小写不敏感） | 源码实证（`childEnv` / `scrubbedParentEnv` / `SENSITIVE_ENV_PATTERN`），结论见 §5 第 13 条 |
| P4 ✅ | **能拿，但只算增强**：`uiWorkspace.selection`（persist `dsh.sessions.current`）→ `workspaces.list` 的 `items[].path`；两个来源都是 TS `private` 字段，页面必须可降级 | 源码实证（`UiWorkspaceService` 字段声明与 `startSession` 里同一段推导），结论见 §5 第 14 条 |
| P5 ✅（先例） | **不需要单独验**：同一个界面里 `dsh-attention-hub` 已经在用 `new EventSource(...)` + 手动重连（`onerror` 里先 `close()` 再 3s→30s 退避重建），真机跑通；本插件同样不依赖浏览器自动重连（客户端永远自己带 `?from=` 重开） | 先例见 `dsh-attention-hub/client.js:520`、`:547-568`；设计上已绕开自动重连 |
| P6 → 验收项（M3） | **改成验收，不做探针**：10MB 输出的 CPU 由「服务端 64KB 切帧 + 客户端同流合并 + rAF/100ms 批渲染 + 40 万字符上限」四点构造性消解，只能等页面写出来再量 | §11：跑 `yes` 类脚本 30s，看掉帧与内存曲线 |
| P7 ✅ | **已解决：只按 pathname 匹配，query 不参与**——`new URL(req.url,'http://x')` 取 `pathname`，先查 exact 全等表，未命中再取最长前缀；exact 没有通配符 | 源码实证（`webServer` 的 `[Service.init]`、`match()`、`register()`），结论见 §5 第 12 条 |

P1–P5 已结或已由先例规避（§5 第 8、11、12、13、14 条），P6 转 M3 验收。§9 不再有任何阻塞 M1 的未决项。

## 10. 里程碑

| 阶段 | 内容 | 出口判据 |
|---|---|---|
| M0 | —（探针已全部结案） | P1–P4/P7 见 §5 第 8/11/12/13/14 条；P5/P6 留到 M3 前 |
| M1 | run 内核 + 路由（清单/运行/历史/详情/中断/流）+ 最小页面（无表单，参数用 JSON 编辑） | 手写 registry，页面上跑通一个真实脚本并看到流式输出 |
| M2 | 入库与库管理：`script_add` / `script_update` 工具、工作区导入扫描、参数推断、入库体检、归档与恢复 | 会话里让 agent 写一个 `.ps1`、一句话入库，库页看到、改名改参数、页面上跑通；导入跳过 `node_modules` |
| M3 | 参数表单（7 种类型）+ 校验 + 记住上次值 | 三个不同类型的真实脚本零手改 JSON 可跑 |
| M4 | 运行页体验：窄屏抽屉、只读横幅、键盘操作 | 面板缩到手机宽度仍能选脚本/运行；`enabled=false` 时横幅与禁用态正确；`Ctrl/⌘+Enter`、`Ctrl/⌘+K`、`Esc`、`↑/↓` 可用 |
| M5 | agent 工具补齐 `script_list` / `script_run` / `script_read` / `script_describe` | agent 能独立发现、运行、解释失败 |
历史、重放与「重跑回填」已在 M1–M3 落地；原 M4 计划里的「让 agent 看」在 R1.1 补齐为纯客户端的失败诊断摘要（§4.10）：生成 ≤4KB 文本并复制，由用户手动粘贴给 agent，不自动写入会话。

## 11. 验收标准

- [ ] 同一条脚本连跑两次，argv 完全一致（快照测试）。
- [ ] 参数含空格、`&`、`;`、中文、引号时，进程收到的 argv 与预期逐元素相等（真子进程断言）。
- [ ] 未知 scriptId、非法枚举、缺失必填、超大 body、GET 到 POST 路由，各自返回上表的码与中文说明。
- [ ] 运行中 kill：进程树消失（含脚本自己 `Start-Process` 起的后台进程），历史记 `killed/manual`，半截输出可重放。
- [ ] 脚本能读到 `$env:PATH`、`$env:HOME`，读不到 `$env:DSH_HOME`（被清洗）；manifest 里显式写的 `OPENAI_API_KEY` 在子进程里能读到（显式转发生效）。
- [ ] 运行中订阅：读到当前末尾不 `end`，新输出到来自动续上；已结束的 run 用 `from=0` 读完整段并收到 `end`。
- [ ] 带 query 的路由全部命中（`/stream?runId=&fromStdout=&fromStderr=`、`/runs?before=`、`/scripts?audience=`），且 `/stream` 的响应头是 `text/event-stream`、**没有** `content-encoding`（gzip 没插进来）。
- [ ] 同一 `(kind, path)` 重复注册抛出的错误被接住并记日志，插件不会因此起不来。
- [ ] `yes` 类脚本的观测输出超过 `runs.hardKillBytes`（默认 256MB）被打断，历史记 `killed/output-limit`；落盘仍受 16MB/流限制，磁盘不爆。
- [ ] 10MB 输出跑满 30s：页面不白屏、滚动不卡死，超过 40 万字符后有「已省略前 N 字」提示、内存不随输出线性增长（P6）。
- [ ] 同一个打印中文的 `.ps1`，在「终端启动的 DSH」（子进程有控制台 → GBK）与「GUI 启动的 DSH」（无控制台 → UTF-8）两种宿主下，页面都显示「中文」，不是方块或替换符。
- [ ] 一个先输出 50KB ASCII、再输出中文的脚本，`auto` 在中文出现时判对编码，且前半段不重复、不丢字节。
- [ ] 断线重连：网络中断/宿主重启后客户端按 `fromStdout`/`fromStderr` 自动续传（最多 4 次，0.5/1/2/4s 退避），拼起来的文本与 `.log` 逐字节相等；`404/429` 不重试。
- [ ] 重载插件：在跑的 run 变 `killed/reload`；重启宿主：残留 `running` 变 `failed/orphaned`。
- [ ] 历史超过 200 条 / 总量超 1GB 时按最旧淘汰，不误删在用 run。
- [ ] 页面无 registry、脚本 cwd 失效、脚本超时、脚本退出 1，四种状态下都有可读文案且页面不白屏。
- [ ] 拿不到 `uiWorkspace.selection` / `workspaces` 时（或被升级删掉这两个 `private` 字段后），库页仍正常渲染，排序退回「最近使用」，导入对话框退回上次目录。
- [ ] 会话里让 agent 写一个 `.ps1` → 一句话入库 → 库页出现、能跑、能改名改参数；agent 与页面同时改同一条时，后写的拿到 409 并看到「清单已更新，请重载」。
- [ ] agent 只拿到 `script_list` 的摘要时，能靠 `script_describe` 查到 `command`/`cwd`；`envKeys` 只给键名，不泄露值。
- [ ] `script_run` 默认立刻返回 `queued`；`wait:true` 能等到 `exited` 并拿到 tail；超过 120 秒返回 `running` + 已有输出，run 继续。
- [ ] `script_read` 用 `nextOffset` 从任意字节位置续读，跨页拼起来与 `.log` 原文一致；中途 `eof:true` 时 `status` 仍是 `running`。
- [ ] 只读模式（`enabled:false`）下 list/describe/read 可用，run 返回 `503 disabled`；归档脚本对四个工具都不可见。
- [ ] 导入扫描一个含 `node_modules` 的工作区，候选项里不出现它们的脚本；推断出的参数与 `param()` 块一一对应，认不出的一个都不生成。
- [ ] 失败 run（`exited` 且 exitCode≠0 / `killed` / `failed`）结果条出现「让 agent 看」；生成的文本 ≤4096 字节、含 runId 与两流尾部、不含全量日志；读取只走 `GET /run` 与带 from 偏移的 `/stream`，不追加输出面板、不改运行数据；剪贴板不可用时出现可全选复制的文本框；不点按钮不触发诊断读取；运行中或成功的 run 没有入口（§4.10）。

## 12. 测试

- 纯逻辑（无 ctx、无文件）：argv 构造、参数校验、registry 归一化、index 淘汰、run 状态机迁移。`lib/*.mjs` 保持无副作用，可注入 `now()`。
- 假 ctx（复刻 cordis：`inject`、`webServer.register`、假 req/res、假 subprocess）：路由、错误码、SSE 帧、并发上限、kill 竞态。
- 真子进程集成：`node -e` 脚本回显 argv 并打印多字节文本，覆盖 argv 透传、`auto` 编码判定（喂 utf8 与 gbk 两种字节都必须解对）、kill 树（即 P1/P2 的自动化部分）。
- 一律 `mkdtemp` 到 `test/` 下，不写真实 `~/.dsh`；`DSH_HOME` 在 import `index.js` 之前重定向（顺序不能换）。

## 13. 决策记录

| # | 决策 | 理由 |
|---|---|---|
| D1 | 参数元数据走手写 manifest，不解析 `--help` | help 文本随 locale/版本/折行变形，解析出来的是幻觉；agent 可起草 manifest，人来确认 |
| D2 | registry 全局放在 `~/.dsh`，不写进用户仓库 | 不污染仓库；跨机器同步用导出/导入（v0.2），不做 `node_modules` 式分发 |
| D3 | 进程层用 `ctx.subprocess` 而非 `child_process` | 与文件沙箱同一个执行世界，dispose 自动收尸，PATH 解析统一；代价是只有 argv、无 shell（正合本意） |
| D4 | 用 `pipe` + 自管落盘，不用 `SubprocessCollect` | 编码要自己控，历史路径要稳定，淘汰要自己做 |
| D5 | 文件即流，SSE 从 offset 读文件 | 重连、多客户端、历史重放、agent 读取共用一条路径 |
| D6 | `main` 页而不做会话内卡片 | 页面要跨会话复用；会话内卡片留给 v0.3（`tool.call.toolview`） |
| D7 | dispose 即 terminate + 记 `reload` | 明确死掉的 run 比静默半死的 run 好查 |
| D8 | run 输出不进会话日志 | 会话日志是模型上下文，几 MB 测试输出会污染上下文与费用 |
| D9 | 入库主路径是 agent 工具（会话里一句话），不靠扫会话事件自动发现 | 不依赖未查证的运行期事件 API；「这个值得复用」本来就是用户的一句话判断；扫工作区只做兜底 |
| D10 | 页面只能改元数据，`command`/`cwd`/`env` 只读 | 把「造脚本」和「用脚本」分开：运行接口永远只收 `scriptId`+`values`，页面被 XSS 也拿不到任意命令 |
| D11 | 删除做成归档（`visibility: 'archived'`），手改文件才算真删 | 历史 run 与「我刚才误删了什么」都能救回来；少一个确认弹窗 |
| D12 | 用 `visibility` 三态替代 `hidden` + `archived` 两个布尔 | 两个布尔会出现「既隐藏又归档」这种无意义组合，三态一次说清；页面、工具、历史只看一个字段 |
| D13 | `script_run` 只回 tail（默认 4KB，上限 64KB），完整输出走 `script_read` 分页 | 让 D8 可执行：工具返回值必然进模型上下文，几 MB 输出会直接烧钱；agent 要细节就自己翻页 |
| D14 | 编码默认 `auto`（首个非 ASCII 字节处严格试 utf8，失败落 gbk），不做静态默认 | P1 实测：同一脚本在有无控制台的宿主下字节不同，静态 `gbk` 会在一半环境里乱码；`auto` 让两种宿主都能直接跑，`encoding` 留作逃生口 |
