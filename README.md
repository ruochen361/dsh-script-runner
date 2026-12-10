# dsh-script-runner

[![npm version](https://img.shields.io/npm/v/dsh-script-runner?color=cb3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/dsh-script-runner)
[![npm downloads](https://img.shields.io/npm/dm/dsh-script-runner?color=cb3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/dsh-script-runner)
[![dsh](https://img.shields.io/badge/dsh-0.2.3--alpha.2%20~%200.2.x-4D6BFE)](#安装)
[![dshfind](https://dshfind.com/api/badge/ruochen361/dsh-script-runner?lang=zh)](https://dshfind.com/zh/plugins/ruochen361/dsh-script-runner?ref=badge)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)

![登记脚本、填参数，深色终端实时输出，历史运行可回放](docs/preview.svg)

把本机脚本变成带参数表单的按钮：填参数 → 运行 → 实时看输出 → 留下可回放的运行记录。人和 agent 共用同一个 runner。

- 参数在宿主侧校验，只进 `argv`，永远不过 shell
- 输出按编码判定后逐段流式返回，支持断线重连（按流 offset 续传，最多 4 次退避）与历史重放（从每流末尾 512KB 起播）
- 登记、改参数、归档、工作区导入都能在页面完成，也能用 `script_add` / `script_update` 工具

设计文档见 [`docs/DESIGN.md`](docs/DESIGN.md)，安装位置与数据目录见 [`docs/DETAIL.md`](docs/DETAIL.md)。

## 安装

```bash
dsh plugin --profile web add dsh-script-runner
```

插件会从 npm 安装到 profile。

## 使用

打开侧栏「脚本」：

1. 选脚本，表单按参数类型生成（`string` / `text` / `number` / `switch` / `enum` / `date` / `path`）
2. 点「运行」，输出逐行出现，运行中可中断；`Ctrl/⌘ + Enter` 也能运行
3. 历史条目可重放，也可把当时的参数填回表单
4. 面板变窄时左列收成抽屉：`Ctrl/⌘ + K` 聚焦搜索，`↑/↓` 选脚本，`Enter` 打开，`Esc` 关闭；`Esc` 也会关掉导入/编辑面板
5. `settings.json` 里 `enabled: false` 时页面只读：清单、历史和输出仍可查看，运行、编辑、导入、归档停用

> 页面保存只改元数据与参数（`cwd` 可改）；`command`/`env` 不能从页面改，换脚本请用 `script_add` / `script_update`。工作区导入需要 `/import/scan` 返回的 `scanId`（10 分钟内有效），只接受那次扫描结果里的路径。

参数也可以手写进 `~/.dsh/dsh-script-runner/registry.json`：

```json
{
  "version": 1,
  "revision": 1,
  "scripts": [
    {
      "id": "web-build",
      "name": "构建本站",
      "command": ["pnpm", "run", "build"],
      "cwd": "D:\\work\\site",
      "params": [{ "name": "mode", "type": "enum", "values": ["dev", "prod"], "default": "dev", "position": 0 }]
    }
  ]
}
```

| 字段 | 说明 |
| --- | --- |
| `id` | `^[a-z0-9][a-z0-9-]{1,48}$`，历史与 URL 都用它 |
| `command` | argv 数组，第一项是可执行文件，不过 shell |
| `cwd` | 绝对路径；不存在时运行记 `failed/bad-cwd` |
| `env` | 叠加在清洗后的宿主环境上（`DSH_*` 与 `*KEY*` / `*PASSWORD*` / `*SECRET*` / `*TOKEN*` 会被剥掉） |
| `encoding` | `auto`（默认）/ `utf8` / `gbk` / `big5` |
| `timeoutMs` | 默认 300000，夹在 `[1000, 3600000]` |

参数键：`name`、`type`、`flag`、`position`、`required`、`default`、`values`。空值会被跳过；`switch` 只在 true 时输出 flag。

> 参数追加在 `command` 后。`node -e "<code>"` 会把参数当成 Node 自己的选项，需要参数时请用脚本文件。

## Agent 工具

- `script_add`：按 `name` + `path`（或 `argv`）入库，按扩展名补解释器并推断参数
- `script_update`：改名、换脚本、改参数、归档
- `script_list`：只返回 id、名称、说明、参数摘要和最近一次运行状态
- `script_describe`：返回完整 manifest（含 `command`、`cwd`、编码、超时），env 只给键名
- `script_run`：默认立即返回 `runId`；`wait:true` 最多等 120 秒，结束时只回 tail（默认 4KB）
- `script_read`：按字节偏移分页读 stdout/stderr，用 `nextOffset` 续读

`settings.enabled=false` 时只保留 `script_list` / `script_describe` / `script_read`，运行与写库工具不可用。

## 编码

`auto` 先放行 ASCII，遇到首个非 ASCII 字节时严格试 UTF-8，失败转 GBK；显式 `encoding` 跳过判定。

- PowerShell：建议开头加 `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)`
- Python：设 `PYTHONIOENCODING=utf-8`、`PYTHONUTF8=1`
- Node / 多数 CLI：UTF-8，无需配置

## 开发

```powershell
npm test        # 参数、编码、清单、运行生命周期、HTTP、推断、写入、工具、表单
npm run check   # node --check index.js / client.js
```

测试会启动真实子进程，在 DSH 沙箱里需要完整访问权限。

## 已知限制

- Windows Store 版 `pwsh` 是 `WindowsApps` 别名，DSH 子进程环境可能解析不到；入库时会提示，可改用 `powershell.exe` 或 MSI 版 PowerShell 7
- 浏览器拿不到本机真实路径，`path` 类型只能手填
- 页面输出只保留最近 40 万字符，更早的部分会丢弃并在顶部提示；完整日志在 `runs/<id>/stdout.log` / `stderr.log`
- 断线后最多自动重连 4 次（0.5/1/2/4s）；宿主长时间停机后需要手动点历史重放
- 同时最多跑 2 个，队列 8 个
