# 复刻计划：pi TUI → Pi Agent Desktop

目标：把 `pi` 终端 TUI 的能力搬到桌面端，做到「日常不用开终端」，然后发 v0.1.0。

判定标准不是"功能列表一样"，而是**同样一件事，桌面端能做完**。

---

## 一、能力对照表

`●` 已具备 · `◐` 部分 · `○` 缺失（v0.1.0 必须补）· `×` RPC 模式不支持（不追）

| 能力 | TUI | 桌面端现状 | 计划 |
| --- | --- | --- | --- |
| 发消息 / 流式渲染 | ● | ● | — |
| 思考过程折叠 | ● | ● | — |
| 工具调用卡片 + 结果 | ● | ● | — |
| 停止 / 打断（Esc） | ● | ● | — |
| 会话列表 + 搜索 | ● | ● | — |
| 新建 / 切换会话 | ● | ● | — |
| 切换模型 | ● | ● | — |
| 思考级别循环 | ● | ● | — |
| 上下文占用 / token 统计 | ● | ● | — |
| 压缩上下文 | ● | ● | — |
| 自动重试提示 | ● | ● | — |
| 工作区选择 | ● | ● | — |
| **扩展对话框**（select/confirm/input/editor） | ● | ◐ | 组件已写，点击穿透误取消待修 |
| **扩展 notify / setTitle / set_editor_text** | ● | ● | — |
| 扩展 setStatus / setWidget | ● | ○ | v0.1.0 显示到底部状态条 |
| **斜杠命令 `/`**（命令面板 + 补全） | ● | ○ | v0.1.0 必做，占位符已经承诺 |
| **`@` 引用文件** | ● | ○ | v0.1.0 必做，同上 |
| 会话重命名 | ● | ○ | v0.1.0 侧边栏右键/dblclick |
| 导出 HTML | ● | ○ | v0.1.0 顶栏按钮 |
| fork / clone 会话 | ● | ○ | v0.2 |
| 会话树 / 分支可视化 | ● | ○ | v0.2 |
| 直接跑 bash（`!cmd`） | ● | ○ | v0.2 |
| 图片粘贴输入 | ● | ○ | v0.2 |
| 主题切换 | ● | ◐ | CSS 有 `html.dark`，v0.1.0 接上开关 |
| 设置界面 | ● | ○ | v0.2（先直接编辑 settings.json） |
| MCP 管理 | ● | × | 走扩展命令 `/mcp` |
| 自定义 TUI 组件 | ● | × | RPC 不支持，跳过 |

---

## 二、v0.1.0 范围（本次推进）

1. **修 bug**：扩展对话框被遮罩层 `mousedown` 误取消（实测 confirm 87ms 就返回 false）。
   改为「只认 Esc 和显式取消按钮」+ 挂载后 250ms 内忽略外部点击。
2. **斜杠命令面板**：`get_commands` 拉扩展命令 / 提示模板 / 技能，`/` 触发，↑↓ 选择，⏎ 执行。
3. **`@` 文件引用**：新增 Rust `list_files`（走工作区，忽略 `.git`/`node_modules`/`dist`，上限 5000），
   `@` 触发过滤，选中插入相对路径。
4. **会话重命名** + **导出 HTML**（`set_session_name` / `export_html`）。
5. **主题开关**（浅/深，localStorage 持久化）。
6. **扩展状态条**：`setStatus` / `setWidget` 落到底部，不再丢弃。
7. release 打包 dmg + app，README 补范围与已知限制。

## 三、发布前检查清单（v0.1.0 实际结果）

- [x] `tsc --noEmit` 干净
- [x] `vite build` 干净（19.29 kB CSS / 254.75 kB JS）
- [x] `cargo build --release` 干净，无 error
- [x] `cargo test --lib` 2 passed（`walk_files` 忽略目录 + 上限）
- [x] 扩展四类阻塞对话框的协议往返已验证（`/tmp/pi-ext-probe.ts`，
      confirm/select/input/editor 全部带客户端回答返回，notify 不回包）
- [x] 遮罩点击误取消已修（挂载 250ms 内忽略外部点击，Esc/取消按钮仍可用）
- [x] 斜杠命令面板：`get_commands` 实测返回扩展命令（dsh-parity / opencode-pool /
      llama / mcp …），渲染与接受路径已接
- [x] `@` 文件索引：Rust `list_files` 单测覆盖忽略规则与截断
- [x] 会话重命名：`set_session_name` 实测 `success: true`
- [x] 导出 HTML：`export_html` 实测可用，空会话返回
      `Nothing to export yet - start a conversation first`（UI 已在无消息时禁用按钮）
- [x] 深浅主题切换 + localStorage 持久化
- [x] 扩展 `setStatus` / `setWidget` 落到底部状态条
- [x] 进程启动 → release app 拉起 pi 子进程，RPC 通道建立
- [x] dmg 1.73 MiB / app 3.68 MiB 打包完成

### 未验证（如实记录）

- 没有截图：当前会话拿不到屏幕（`screencapture` 报 `could not create image from display`），
  UI 只做了编译期与协议层验证，像素级外观需人工过一次。
- 斜杠命令面板与 `@` 补全的键盘交互（↑↓/⏎/Esc）未做自动化测试。
- 空会话导出之外的正常导出路径未跑（需要有真实对话，避免无意义花费）。

## 四、明确不做（v0.1.0）

- 复刻 TUI 自绘组件（`custom()` 在 RPC 模式返回 `undefined`）
- 图形化 MCP 管理（交给 `/mcp` 扩展命令）
- 自动更新（手工发 dmg）

## 五、v0.2 待办

fork / clone 会话、会话树可视化、`!cmd` 直接跑 bash、图片粘贴输入、设置界面。
