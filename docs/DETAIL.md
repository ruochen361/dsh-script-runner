# dsh-script-runner 安装与运维

## 装到哪里

- 源码仓库：`F:\dsh_plugins\dsh-script-runner`
- 安装方式：`plugin_manager` 的 `install_bundle`，`target` 给本仓库的绝对目录；它会以 `link:` 写进当前 DSH profile 的 `package.json` 并加进 `bundles`。本地 link 改完代码用 `set_plugin(enabled: true)` 重新组合即可，不必重启。
- 宿主要求：DSH `^0.3.0-rc.1`，Node `>=20`。

插件本身不监听端口，只往 DSH 已有的 `webServer` 注册路由；页面通过 `slots` 挂到侧栏和 main 区域。

## 数据目录

默认 `~/.dsh/dsh-script-runner/`，设了 `DSH_HOME` 时用 `$DSH_HOME/dsh-script-runner/`。

```text
dsh-script-runner/
├── registry.json        手写清单（M1 只读）
├── settings.json        可选，缺字段用默认值
├── last-values.json     每个脚本上次成功运行的参数
└── runs/
    ├── index.json       运行索引，最新的在前
    └── r-YYYYMMDDTHHMMSS-xxxx/
        ├── meta.json    argv、cwd、状态、退出码、耗时、字节数
        ├── stdout.log   UTF-8 文本
        └── stderr.log   UTF-8 文本
```

`registry.json` 结构：

```json
{
  "version": 1,
  "revision": 1,
  "scripts": [
    {
      "id": "echo-demo",
      "name": "回显参数",
      "command": ["node", "scripts/echo.mjs"],
      "cwd": "F:\\demo",
      "params": [
        { "name": "message", "type": "string", "flag": "--message" }
      ]
    }
  ]
}
```

写完保存即可，插件按 mtime 重新读取；坏掉的单条脚本只会在清单里留一条 `problems`，不影响其他脚本。`version` 不是 `1` 时整份不加载。

## 运行状态

| 状态 | 含义 |
| --- | --- |
| `queued` | 在 FIFO 队列里，最多 8 个 |
| `running` | 子进程正在跑，最多同时 2 个 |
| `exited` | 正常退出，`exitCode` 是退出码 |
| `killed` | 被中断；`reason` 是 `manual` / `timeout` / `reload` / `shutdown` / `cancel` / `output-limit` |
| `failed` | 没跑起来：`spawn-error` / `bad-cwd`；或宿主退出后遗留的 `orphaned` |

每次运行只允许一条终态。中断一个已经结束的运行返回 `409 run_not_running`；指定不存在的 runId 返回 `404 unknown_run`。

## 保留策略

- 最近 200 条运行，超出按最旧整条删。
- 全部运行日志总量上限 1024MB，超了也按最旧整条删。
- 单个流的日志落盘上限 16MB：超出部分不再落盘，`meta.truncated = true`，进程继续跑到结束。
- 单个运行累计输出超过 256MB 会直接中断，记 `killed / output-limit`。

可在 `settings.json` 覆盖：

```json
{
  "enabled": true,
  "runs": {
    "maxConcurrent": 2,
    "queueLimit": 8,
    "hardKillBytes": 268435456,
    "keep": 200,
    "maxTotalMB": 1024
  },
  "stream": { "maxClients": 32 },
  "form": { "rememberLast": true }
}
```

## 页面

侧栏「脚本」→ 打开列表页：

- 左列：脚本清单和搜索框，运行中的条目会显示状态；选中后右侧出参数表单。
- 右列：勾选脚本后按 manifest 的 `params` 生成控件——
  - `string` 单行输入，超过 `maxLength`（默认 4096）当场标红；
  - `text` 多行输入，上限 65536；
  - `number` 数字输入，`integer` 要求整数，`min` / `max` 超界标红；
  - `switch` 复选框，只有勾上才追加 flag；
  - `enum` 下拉，只列 `values`；
  - `date` 日期输入，只接受真实存在的 `YYYY-MM-DD`（也接受 `YYYY-MM-DDTHH:mm`）；
  - `path` 文本框：浏览器拿不到真实路径，只能手填或粘贴，页面不校验存在性。
- 必填项标星号；有 `inferred: true` 的参数带「推断」角标，可展开「编辑参数」改标签、默认值、必填和顺序；有推断参数时表单顶部有提示条。
- 有任一字段校验失败时「运行」按钮禁用并显示错误原因；点「重置为默认」回到 `default` 值。
- 输出面板把 stdout / stderr 按到达顺序拼接，stderr 标红；运行中按钮变成「中断」。
- 下方：该脚本的运行历史；点一条可以重放当时的输出，「填入」把当时的参数填回表单但不执行。
- 运行成功（`exited` 且退出码 0）后，这次的值写进 `last-values.json`，下次打开表单预填；`settings.form.rememberLast: false` 可关。
- 键盘：`Ctrl/⌘ + Enter` 运行，`Ctrl/⌘ + K` 聚焦搜索，搜索框里 `↑/↓` 选脚本、`Enter` 打开；`Esc` 依次关闭导入、抽屉、编辑面板。
- 窄屏（面板宽度 < 760px）：左列收成「☰」抽屉，选中脚本后自动收起；表单、输出、历史按单列排。
- `settings.json` 的 `enabled: false` 时页面只读：顶部显示「只读模式」横幅，清单、历史、输出仍可查看，运行/编辑/导入/归档/中断按钮禁用；改回 `true` 后点横幅里的「重新检查」即可恢复，无需重启。

## Agent 工具

- `script_list`：只给摘要（id、名称、说明、参数、最近一次运行），不返回 command，省上下文。
- `script_describe`：给完整 manifest；`envKeys` 是键名列表，不返回值。
- `script_run`：默认立即返回 `runId`，`wait: true` 最多等 120 秒；只回 tail（默认 4KB，最大 64KB），完整输出用 `script_read`。
- `script_read`：`offset` 是字节偏移，用返回的 `nextOffset` 续读；`eof` 只表示当前文件读完，`status` 才是运行状态。
- 归档脚本对四个工具都不可见；`agent-only` 只挡页面，不挡工具。
- `enabled: false` 时只有 list/describe/read 可用，run/add/update 返回 503。

## 编码

默认 `auto`：ASCII 立刻按 UTF-8 落盘；遇到第一个非 ASCII 字节时严格试 UTF-8，失败改用 GBK。判定只发生在每个流的开头一次，之后不再改。

- PowerShell：一般不用配；要确定就加 `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)`。
- Python：在脚本的 `env` 里写 `{ "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1" }`。
- Node：不用配。

写死在脚本上的 `encoding` 会跳过判定，适合 `auto` 判不出的混合编码输出。`big5` 只认显式指定，不参与猜测。

## 排错

**页面 401 / 403**：所有路由 `auth: 'required'`，必须从已登录的 DSH 页面访问；直接 curl 会被拒，这是预期行为。

**页面空白或侧栏没有「脚本」**：确认 profile 的 `bundles` 里有 `dsh-script-runner` 且已重启；`cordis.patch.yml` 里的 `id` 必须和包名一致。

**`409 stale_registry`**：M1 不会返回它；M2 改清单时会用到，含义是内存里的清单和磁盘上的不一致。

**日志乱码**：先看 `meta.encoding` 和原始字节。PowerShell 输出被重定向时可能是 UTF-16 或 GBK；优先在脚本里显式设为 UTF-8，或在清单里指定 `encoding`。

**运行一直 `queued`**：并发上限是 2，检查是否有卡住的 `running`；宿主重启后遗留的 `running` 会变成 `failed/orphaned`，不会永久占位。

**`failed/bad-cwd`**：`cwd` 必须是绝对路径且存在；网络盘断开也会落到这里。
