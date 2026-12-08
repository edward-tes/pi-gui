# Pi Agent Desktop

Tauri v2 + React 19 的 **Pi coding agent 桌面工作台**。它通过
`pi --mode rpc` 的 stdin/stdout 与 Pi 通信，把事件流渲染成聊天、项目、笔记与插件面板。

仓库：<https://github.com/edward-tes/pi-gui>

---

## 功能

### 多项目并行
侧边栏项目菜单记住多个工作区，持久化到 `prefs.json`。**每个项目拥有独立的 pi 进程**：
- 切换项目只切前台视图，后台项目正在执行的回合不会被中断；
- 事件统一带 `workspace` 字段，前端按项目路由，各自保留消息、会话、草稿与运行状态；
- 正在处理的任务显示旋转 loading，项目下拉里橙色脉冲 = 处理中，绿色 = 空闲，灰色 = 未启动。

### 会话与消息展示
- 流式渲染、停止（Esc）、新建（⌘N）、切换、全文搜索、双击重命名、删除（移到废纸篓）、导出 HTML。
- 连续的 assistant 步骤合并成一个回合：只保留一个 π 头像；
- 思考过程 + 所有工具调用折叠成一行摘要（如“使用了 42 个 Shell和编辑 · 思考”），
  展开后是紧凑时间线（思考 / Shell 命令 / 读取 / 编辑 …），每行还能看输出、时长、报错态；
- assistant 正文结果直接平铺，不再一步一张卡片。
- 搜索走 transcript 正文，命中显示上下文片段；删除走 macOS 废纸篓，可恢复。

### Build / 计划 / 创造者 三种模式
输入框左侧模式菜单切换，或 `⌘⇧P` 循环：
- **Build**：正常改代码、跑命令；
- **计划**：注入“只读分析、先出方案、不要改文件”的指令；
- **创造**：注入插件开发指令，用对话生成一个带面板的插件。

进入 / 退出创造者模式会**自动新建会话**（旧会话仍在左侧列表），避免插件开发上下文
和项目任务混在一起；切换前若正在流式输出会先 `abort`。

### 重要笔记
- 在聊天里选中文字 → 浮出“＋ 收藏”（或 `⌘⇧S`）。
- 右侧可折叠笔记栏；收起时保留一条 36px 导轨 + 数量角标。
- 默认按**项目**隔离，可切「本项目 / 本次会话 / 全部」，支持搜索、编辑、复制、删除。
- 笔记来源行（`项目 · 会话标题`）可点击**追溯**：自动切回对应项目/会话，
  滚动到当初选中的位置并高亮闪烁。
- 持久化在 localStorage；旧的无归属笔记会归入当前项目。

### 插件市场 & 插件面板
侧边栏「插件市场」是发现 / 创建入口；每个带 `plugin.json` 的插件会在侧边栏生成
**自己的按钮**，点开就是它自己的面板，“← 对话”返回聊天。

插件目录约定：

```
~/.pi/agent/extensions/<name>/        # 全局
<workspace>/.pi/extensions/<name>/    # 仅当前项目

├─ plugin.json     # 清单，决定按钮与面板
├─ panel.md        # 面板内容（markdown）
└─ index.ts        # 可选：Pi 扩展（命令 / 工具 / 事件）
```

`plugin.json` 示例：

```json
{
  "id": "dashboard",
  "title": "Dashboard",
  "icon": "▦",
  "description": "工作区 Markdown 待办 + 本会话统计",
  "panel": { "type": "markdown", "path": "panel.md" }
}
```

- `panel.type` 支持 `markdown` / `json` / `text`。
- 单文件 `.ts` 扩展（没有 `plugin.json`）只在市场里作为 **CLI 扩展**列出，不会生成侧边栏按钮。
- 市场里的「＋ 新建插件」是 UI 表单（名称 / 作用范围 / 需求），提交后进入创造者模式，
  Agent 会生成上面的目录；完成后点「重新加载 Pi」生效。
- 自带示例：`~/.pi/agent/extensions/dashboard/`，扩展会在 `session_start` /
  `agent_settled` / `/dashboard` 时自动重写 `panel.md`。

### 输入
- `/` 唤出命令面板（扩展命令 / 提示模板 / 技能），`@` 唤出文件索引（忽略
  `.git` / `node_modules` / `dist` / `target` 等，上限 5000 条）。
- ↑↓ 选择，⏎/Tab 接受，Esc 关闭。
- 中文输入法组词时按 ⏎ 只上屏、不会误发送：同时检查 `isComposing`、
  `keyCode 229` 与 `compositionend` 后的时间窗。

### 模型与上下文
模型选择器（⌘K）、思考级别循环、上下文占用条、token 统计、压缩上下文。

### 扩展 UI 协议
支持 `select` / `confirm` / `input` / `editor` 四种阻塞对话框；
`notify` 落成消息提示，`setStatus` / `setWidget` 落到底部状态条，
`setTitle` 改窗口标题，`set_editor_text` 填充输入框。

### 其他
- 深浅主题切换（localStorage）。
- 工作区/项目持久化到 `app_config_dir()/prefs.json`。
- 进程崩溃后顶栏提示原因（含最后一行 stderr），可一键重启。
- macOS 关窗不杀 pi 进程，点 Dock 图标恢复窗口。

---

## 安装

### 依赖

| 依赖 | 说明 |
| --- | --- |
| macOS | 目前主要针对 macOS 开发/测试 |
| Node.js | **>= 22.19.0**（Pi 的 engines 要求） |
| Rust / Cargo | `cargo` 在 PATH 中（Tauri 构建需要） |
| Pi CLI | `pi` 在 PATH 中，或设置 `PI_BIN` |
| Xcode CLT | Tauri 在 macOS 上编译需要 |

### 方式一：下载安装包（推荐）

从 [Releases](https://github.com/edward-tes/pi-gui/releases) 下载 `.dmg` 或 `.app`，
拖进 `/Applications`。

本地构建的 app 没有签名；从网络下载的包首次打开前需要去掉 quarantine：

```bash
xattr -dr com.apple.quarantine "/Applications/Pi Agent Desktop.app"
```

首次启动会自动寻找 `pi` 与满足要求的 `node`。找不到时顶栏会给出原因。

### 方式二：本地构建并安装

```bash
git clone git@github.com:edward-tes/pi-gui.git
cd pi-gui
npm install
npm run app:build
```

产物：

```
src-tauri/target/release/bundle/macos/Pi Agent Desktop.app
src-tauri/target/release/bundle/dmg/Pi Agent Desktop_0.1.0_*.dmg
```

安装到 `/Applications`：

```bash
ditto "src-tauri/target/release/bundle/macos/Pi Agent Desktop.app" \
      "/Applications/Pi Agent Desktop.app"
```

> 构建架构跟随本机 Rust target。Apple Silicon 上如果 Rust 默认是
> `x86_64-apple-darwin`，产物会通过 Rosetta 运行；想构建 arm64：
> `rustup target add aarch64-apple-darwin` 后
> `npm run tauri build -- --target aarch64-apple-darwin`。

### 方式三：开发模式

```bash
npm install
npm run app:dev      # tauri dev，热重载
```

首次启动会自动在 `src-tauri/target/debug/pi-desktop` 生成开发二进制。

---

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `⌘N` | 新建会话 |
| `⌘K` | 打开模型选择器 |
| `⌘⇧P` | 循环 Build → 计划 → 创造 |
| `⌘⇧S` | 收藏当前选中的聊天文字 |
| `⏎` | 发送（输入法组词时只上屏） |
| `⇧⏎` | 换行 |
| `Esc` | 停止当前回合 / 关闭面板 |

---

## 配置

配置文件：`~/Library/Application Support/dev.pi.agent.desktop/prefs.json`

```json
{
  "active": "/Users/you/workspace/demo",
  "projects": ["/Users/you/workspace/demo", "/Users/you/workspace/other"],
  "workspace": "/Users/you/workspace/demo"
}
```

环境变量：

| 变量 | 作用 |
| --- | --- |
| `PI_DESKTOP_CWD` | 覆盖/追加工作区 |
| `PI_BIN` | 指定 pi 可执行文件路径 |
| `PI_NODE_BIN` | 指定 node 可执行文件或其所在目录（会校验 >= 22.19.0） |
| `PI_DESKTOP_ARGS` | 追加传给 pi 的参数（按空白拆分） |

---

## 架构

- **Rust 后端**（`src-tauri/src/`）
  - `pi.rs`：`PiState` 持有 `HashMap<workspace, PiProc>`，每个项目一套
    child / stdin / pending / generation；`start` 只重启目标项目，
    `switch_project` 不碰其他进程。
  - `lib.rs`：项目注册表、会话搜索/删除、文件索引、插件清单、图片读取、对话框。
  - `sessions.rs`：transcript 扫描、全文搜索、按 cwd 隔离。
- **前端**（`src/`）
  - `App.tsx`：按项目保存 `ProjectRecord`（blocks / draft / streaming / sessions …），
    后台项目事件实时更新自己的 record。
  - `ChatWindow.tsx`：把连续 assistant 块合并成回合，过程折叠为一行摘要。
  - `Composer.tsx`：`/`、`@`、图片拖放、IME 回车保护、模式菜单。
  - `NotesPanel.tsx`：项目/会话/全部范围、搜索、追溯高亮。
  - `ExtensionsPanel.tsx`：插件市场 + 新建插件表单。
  - `PluginPanel.tsx`：读取插件 manifest 的面板并渲染 markdown/json/text。

几个容易踩的坑：

- **node 解析**：pi 是 JS 入口，shebang 是 `#!/usr/bin/env node`，engines 要求
  node >= 22.19.0。GUI 启动的 app 只有 `/usr/bin:/bin:…` 的 PATH，
  所以 `resolve_node_dir()` 是**按版本挑**而不是按存在挑：`PI_NODE_BIN` →
  `~/.local/share/pi-node/current/bin` → `~/.nvm/versions/node/*/bin` →
  homebrew/usr-local → `~/.local/share/vite-plus/bin`。挑中的目录会放到子进程 PATH 最前面。
- **Tauri 版本锁**：npm `@tauri-apps/api` / `cli` 与 Rust crate 必须同 minor
  （当前 2.12.x）。不要随手升 2.13：`gtk-sys` 版本冲突会导致依赖解析失败。
- **关窗不杀进程**：macOS `CloseRequested` 被拦成隐藏窗口，pi 继续运行；
  Dock 图标 Reopen 时恢复窗口并补发 `ready` / `exited`。
- **删除可恢复**：`delete_session` 先 canonicalize 并校验路径在
  `~/.pi/agent/sessions` 内、扩展名 `.jsonl`，再用 `unique_trash_path` 挑不重名落点。
- **单向写**：`extension_ui_response` 这类 pi 不回包的消息走 `pi_send_raw`，
  不占用 oneshot 表。

---

## 开发与测试

```bash
npm run build                         # tsc --noEmit + vite build
cd src-tauri && cargo test            # Rust 单元测试
cd src-tauri && cargo check
```

覆盖：文件索引的忽略目录/上限、图片 mime 与 base64、废纸篓重名递增与搬运、
删除路径校验、transcript 搜索的大小写与中文边界、node 版本解析等。

---

## 已知限制

- 只复刻 RPC 模式能力：`ctx.ui.custom()` 在 RPC 下返回 `undefined`，自绘 TUI 组件不可复刻；
  `setTheme` 也不支持，主题由桌面端自己管。
- TUI 内置命令（`/settings`、`/hotkeys` 等）不在 RPC 命令面板里，也不会由 RPC 执行。
- 插件面板是**文件驱动**的（`plugin.json` + `panel.md/json/text`）；
  扩展要动态更新面板，需要在事件里重写 panel 文件（示例 dashboard 已这样做）。
- 单文件 `.ts` 扩展没有 `plugin.json`，只在市场里作为 CLI 扩展列出。
- 未做自动更新，发版靠手工构建 dmg。
- macOS 下 `error messaging the mach port for IMKCFRunLoopWakeUpReliable`
  是 WebKit 输入法噪声，不影响功能。

---

## 仓库

- GitHub：<https://github.com/edward-tes/pi-gui>
- Issue / PR 欢迎提。
