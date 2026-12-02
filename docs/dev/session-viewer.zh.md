# Session viewer — validated rendering base (from prototype)

> 中文版 · 英文原文：[session-viewer.md](session-viewer.md)

原型分支：`prototype/session-viewer`（commit 3066ec5）。已在真实浏览器中用一个
620 条消息、含 mermaid 图和工具块的会话验证。

## 结论

渲染基座 = **直接 import pi 的 `export-html` 模块**并传入 `themeName` ——
而不是 `pi --export` CLI。

```
import { exportFromFile } from "<pi>/dist/core/export-html/index.js";
await exportFromFile(sessionJsonl, { outputPath, themeName: "light" });
// then string-inject two patches before </head> / </body>
```

为什么不用 CLI：`pi --theme <light.json> --export` 并没有把主题接进
`exportFromFile`（`dist/main.js:566` 只传了输入/输出路径），所以 CLI 的输出
永远是硬编码暗色。在 1.7.0 上确认，值得上报上游。自写渲染器的变体
（pi-web 气泡 / agentsview 复刻）也原型过并否决：pi 的模板自带树导航、
fork/leaf 深链、thinking 折叠、工具块、hljs、marked —— 我们的注入面严格更小。

## 注入层（我们唯一新增的东西）

1. **主题** — `themeName`（任何 pi 主题，含用户自定义主题）经
   `generateThemeVars` 注入模板的 `{{THEME_VARS}}`；不需要手维护 token 映射表。
   原型里只剩 3 行微调：`--toolPendingBg/--toolSuccessBg/--toolErrorBg`。
2. **Mermaid** — `mermaid@11` ESM，轮询扫描 `pre code[class*="mermaid"]`，
   渲染成 SVG 并替换 `<pre>`；失败以红字显示，不吞错。
3. **Picker overlay**（`overlay.ts`，一个自包含的注入脚本）——
   web-picker 式可拖动 FAB（显示 pick 数量）+ 可展开面板：target
   `<select>`、clear、✕、note 输入、`SEND`。交互照搬 web picker 的拾取模式：
   页面默认是普通浏览态，点一下 FAB 进入拾取模式（十字光标、顶部居中的模式
   提示块、悬停显示虚线预览），Esc 退出——若有 note 卡片或面板开着，Esc 先关
   它们。拾取模式下点击 `[id^="entry-"]` 即为 pick（条目内存在非折叠选区时用
   选区文本作摘录，否则用条目文本，上限 200 字）；再次点击已 pick 的条目不再
   取消，而是打开该 pick 的 note 卡片，卡片的 `remove`、✕ 或面板里的 `remove`
   才会丢弃该 msgId。已 pick 的条目带 2px 强调色描边。面板由 FAB 右键或悬停
   扇出的两行（`panel`、`picks <count>`）打开，面板本身不进入拾取模式。
   落在页面自身可交互元素上的点击（链接、按钮、行内 onclick 展开块）交给
   页面处理，因此 tool 块照常展开。发送遵循 `src/core/wire.ts` 的 broker 契约 —— `hello` → `targets.list` →
   `annotation.submit` → `ack{handoff_id}` —— 结果（或
   `broker not reachable (is it running?)`）写在面板状态行，从不弹模态框。
   pick 依旧是 `{sessionId, msgId, excerpt}` 的 Pick coordinate
   （见 CONTEXT.md "Session Snapshot Viewer"）。

## 稳定性风险（需要 adapter）

`exportFromFile` 位于 pi 的 `dist/` 下 —— 不是文档化 API。实现必须把
import 隔离在一个 adapter 后面：

- 解析 pi 安装路径（从 `import.meta` / pi 自身路径推导）
- 探测 `exportFromFile`；不存在或签名变化时，降级到 `pi --export` CLI
  **外加** 暗→亮 token 映射表（原型删掉的那张表可从原型分支找回）

## 承接自设计轮的非目标

Mesh 投递、活会话 tail、page-tool 取证、目标会话绑定 ——
见会话历史中的设计轮决策表；术语见 CONTEXT.md（"Session Snapshot Viewer"）。
