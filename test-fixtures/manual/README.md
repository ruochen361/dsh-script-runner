# 手动验收脚本

给 plan v2 里剩下的人工验收项准备的脚本，都在本目录。全部是纯 ASCII 输出，不依赖第三方模块。

## 先决条件

- 插件代码已经同步到 `main`（当前 `c2b493a`），并且**完全退出 DSH 再启动**（刷新页面不会重载插件）。
- 如果入库体检提示 `pwsh` 解析不到（Windows Store 的 `WindowsApps` 别名），改用 `powershell.exe` 手动登记，或直接在页面「导入」后等体检警告。

## 脚本一览

| 文件 | 用途 | 参数 |
| --- | --- | --- |
| `stream-slow.ps1` | 持续输出，测 B1/B2/B3 | `Label` 默认 A、`Seconds` 默认 90、`IntervalMs` 默认 300 |
| `stream-10mb.ps1` | 一次性输出约 10MB，测 B4/C2 | `Megabytes` 默认 10、`LineBytes` 默认 120 |
| `endless.ps1` | 无限输出，测 C1 | 每行约 1KB，每 200 行 flush 一次 |
| `alt-one.ps1` / `alt-two.ps1` | 换 path 的两条脚本，测 A2 | `Tag` |
| `make-corpus.ps1` | 生成 N 条小脚本，测 D3/D4 | `Count` 默认 40、`Dir` 默认 `corpus` |
| `corpus/s01.ps1`…`s40.ps1` | 已生成的 40 条，测 D3/D4 | `Name`/`Count`/`Verbose` |
| `scan-demo/` | 扫描跳过 `node_modules` 的样例 | `app/visible.ps1` 应出现，`node_modules/ignored.ps1` 不应出现 |

## 逐项操作

### A1 · 页面保存不能改命令

1. 页面里把 `stream-slow` 改名/改说明并保存，打开 `~/.dsh/dsh-script-runner/registry.json`，确认 `command`/`env` 没变。
2. 用同源 `fetch` 或 curl 带 `command` 再保存一次：当前页面端口见 DSH 地址栏（`http://127.0.0.1:<port>/dsh-script-runner/scripts/save`），body 形如
   `{"revision":<当前 revision>,"script":{"id":"stream-slow","name":"改名","command":["cmd","/c","calc"]}}`。
   预期 200 但 `command` 仍是原值；把 `id` 换成不存在的值应返回 404 `unknown_script`。

### A2 · 改 path 不丢 visibility

1. 页面归档 `alt-one`。
2. 让 agent 调 `script_update`：`{ "id": 归档后 alt-one 的 id, "path": "<绝对路径>/alt-two.ps1" }`。
3. 回页面看「已归档」列表：它应该还在归档里；恢复后运行输出 `alt script two`。

### A3 · 历史淘汰

把 `settings.runs.keep` 调成 10（需要重启宿主），用 `script_run` 连续跑 12 次任意脚本，历史里应只保留最近 10 条；再跑一条大的（`stream-10mb -Megabytes 1`）验证总量超限只淘汰最旧的。

### B2 · 断线重连

1. 运行 `stream-slow -Seconds 120`，等输出滚动起来。
2. 浏览器 DevTools → Network → 勾选 Offline，保持 2~3 秒再取消。
3. 预期：输出自动续上、不重复；超过 4 次失败后「运行」按钮恢复可用，错误提示可读。
4. 另测不可重试路径：对已结束的 run 先删掉它的 `runs/<id>` 目录，再点历史重放，应提示「运行记录已被清理，可点历史重放」。

### B4 · 历史重放从末尾开始

1. 运行 `stream-10mb -Megabytes 5` 到结束。
2. 点这条历史，预期 1 秒内出末尾内容，顶部显示「已省略前 N 字」；`runs/<id>/stdout.log` 里有完整 5MB。

### C1 · 输出硬限额

1. `settings.runs.hardKillBytes` 改为 `1048576`（1MB），完全退出 DSH 再启动。
2. 运行 `endless`，预期几秒内变「已中断（output-limit）」，`runs/<id>/stdout.log` 远小于 1MB（最多再一个 chunk）。
3. 把 `hardKillBytes` 调回默认 256MB 或删除该键再重启。

### C2 · 10MB 输出不卡

用 `stream-10mb` 默认 10MB 跑满，页面滚动、切换脚本应保持可响应；结束后输出头显示省略提示。

### D3 · 导入扫描

1. 页面「导入」，目录填本目录，深度 2。
2. 预期候选：`stream-slow`、`stream-10mb`、`endless`、`alt-one`、`alt-two`、`make-corpus`、`corpus/s01..s40`、`scan-demo/app/visible`；不应出现 `scan-demo/node_modules/ignored`。
3. 候选顺序按路径稳定排序；全选入库应全部成功，再导入一次应全部走 `已登记` 跳过。

### D4 · 40 条脚本的键盘滚动

1. 导入 `corpus` 的 40 条（或全部）。
2. 面板宽度 < 760px 打开抽屉，`Ctrl/⌘ + K` 聚焦搜索，按 `↓` 一路到底：选中项必须始终在视口内；`Enter` 打开、`Esc` 关闭。

## 清理

验收后可在页面逐条归档 `corpus/*`；`runs/` 与历史会按 keep/总量自动淘汰。`make-corpus.ps1 -Clean` 可重建 corpus。

## 已知限制

- `pwsh` 是 Store 别名时，DSH 子进程环境可能解析不到；体检会警告。
- C1 改 `settings.json` 必须重启宿主（运行管理器在 bootstrap 时读取设置）。
- 导入的 scanId 只有 10 分钟有效期，超时重新扫描即可。
