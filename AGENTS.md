# AGENTS.md

给在本仓库里干活的编码 agent 的说明。面向人的用法见 [README](README.md)，设计细节见 [docs/DESIGN.md](docs/DESIGN.md)。

## 项目概览

DSH 插件：把本机脚本登记成带参数表单的按钮，人和 agent 共用同一个 runner。宿主侧跑进程、管注册表、发 SSE；浏览器侧只做表单与输出展示。

- Node ESM，无第三方依赖，没有构建步骤
- 宿主入口 `index.js`，客户端 `client.js`，核心逻辑在 `lib/`
- 数据目录 `$DSH_HOME/dsh-script-runner/`（默认 `~/.dsh/dsh-script-runner/`）

```
index.js          插件入口：HTTP 路由、SSE、6 个 agent 工具（add/update/list/describe/run/read）
client.js         浏览器入口：sidebar.panellist + main 两个 slot，单文件
lib/
  argv.mjs        参数归一化、校验、argv 构造（唯一实现，不过 shell）
  infer.mjs       ps1/py/sh 参数推断、解释器映射、id 生成
  catalog.mjs     写入层：save/update/archive/restore、revision、体检
  registry.mjs    registry 归一化与容错读取
  import.mjs      工作区扫描
  runs.mjs        run 生命周期：队列、并发、落盘、超时、prune
  utf8.mjs        ASCII/UTF-8/GBK 流式解码
  http.mjs        JSON 请求/响应与错误码
  settings.mjs    settings.json 默认值与校验
test/             node:test 测试，按模块分文件
examples/         PowerShell / Python / Bash 三个可跑示例
```

## 开发命令

```powershell
npm test          # 全量测试：argv、编码、清单、设置、run、路由、推断、写入、导入、工具、表单
npm run check     # node --check index.js client.js
```

测试会启动真实子进程。在 DSH 沙箱（workspace-write）里 `node --test` 会因管道被拒而 EPERM；需要完整访问权限运行。只想快速验证不 spawn 的测试时，可以逐个文件跑（`node test/catalog.test.mjs`），单个文件不需要 test runner 的子进程。

插件是宿主加载的。以 `link:` 装进当前 profile 时（`install_bundle` 指向本目录），改完 `index.js`、`client.js` 或 `lib/` 后对 `dsh-script-runner` 调一次 `set_plugin(enabled: true)` 会重新组合、热加载，不必重启；装机后的 profile 是本机 `desktop`，宿主版本 DSH `0.3.0-rc.1`（`engines.dsh` 用 `^0.3.0-rc.1`）。

发版一条命令：`npm run release -- --current "一句话说明"`（版本已升好；不带 `--current` 默认升 patch）。脚本验证语法 + `npm test`、写 `docs/CHANGELOG.md`（缺失会自动建）、commit + tag，不自动 push；加 `--publish` 才发 npm，`--dry-run` 只看流程，`--skip-tests` 跳过测试（沙箱里跑不动 `node --test` 时用）。

## 硬规则

- **参数只进 argv**：不拼 shell、不做引号转义；`buildArgv` 是唯一构造点
- **写入先读盘**：每次写只改一条，`revision` +1，tmp 文件 + `rename` 原子替换；页面写入必须带 revision，不一致返 `409 stale_registry`
- **`/run` 只接受 `scriptId` 与 `values`**：请求体带 command/argv/cwd 直接 400
- **子进程环境要清洗**：剥掉 `DSH_*` 与 `*KEY*` / `*PASSWORD*` / `*SECRET*` / `*TOKEN*`
- **路径**：registry 里 `cwd` 和脚本 `path` 一律绝对路径；相对 path 按 cwd 解析，解析后要给出警告
- **日志是纯文本**：不解析 HTML，v0.1 剥 ANSI
- 错误统一用 `HttpError(status, code, message)`，响应 `{ error, message, details? }`

## 客户端约定

- `client.js` 用 `window.__ModuleLoader__.load({ id, factory })` 包装，`require('react')` 只能在 factory 里拿
- 注册 `sidebar.panellist`（`id`、`order`、`label`）和 `main`（`key`）
- 样式用内联 style + 宿主 CSS 变量（`--dsw-alias-*`），深浅色都要成立；不引宿主私有包
- `__test` 暴露纯函数给 `test/client.test.mjs`，不要把 React 状态塞进去

## 测试约定

- 用 `node:test` + `node:assert/strict`，临时目录用 `mkdtemp`，结束 `rm`
- 涉及写盘的测试自己起 `Catalog`/`RunManager`，不要碰真实 `~/.dsh`
- 路由测试用假 `ctx` + `FakeReq/FakeRes`，不需要真的监听端口
- 新行为先补测试；修 bug 时把复现写进测试再修

## 常见坑

- Windows Store 版 `pwsh` 是 `WindowsApps` 别名，DSH 子进程环境可能解析不到；入库体检会提示，可改用 `powershell.exe`
- `node -e "<code>"` 后面的参数会被 Node 当成自己的选项，需要参数时用脚本文件
- SSE 的响应头必须在第一次 `write()` 之前设置好，否则会被 gzip filter 改坏；不能凭 EOF 发 `end`，要等终态且 offset 追上文件大小
- 流式解码不能把半个 UTF-8 字符判成 GBK：尾部不完整时继续等
- `main` slot 拿不到会话，cwd 只能来自 registry

## 里程碑

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| M1 | run 内核、路由、最小页面、SSE | 已完成并验收 |
| M2 | 入库工具、导入扫描、参数推断、归档恢复 | 已完成并验收 |
| M3 | 七种参数表单、校验、记住上次值 | 代码完成，待页面真机验收 |
| M4 | 运行页体验：窄屏抽屉、只读横幅、键盘操作 | 代码完成，待页面真机验收 |
| M5 | `script_list` / `script_run` / `script_read` / `script_describe` | 代码完成，待真机验收 |
