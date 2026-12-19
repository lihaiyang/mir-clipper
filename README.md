# mir-clipper

MIR 插件 · 网页剪藏。把当前内置浏览器标签页（或手动粘贴的 URL）的正文提取成 Markdown，落到可配置目录，可选投递给 Mirai 后台分身做摘要与归档。

## 功能

- **一键剪藏当前页**：通过 MIR 主进程的 `ctx.browser` 受控桥读取内置浏览器 `<webview>` 标签页的 URL / 标题 / 选中文本 / HTML。
  - 有选中文本时优先用选中内容；
  - 否则剔除 `script / style / noscript / nav / footer / header / aside / iframe / svg / form` 与广告、分享、评论、侧栏等噪声块；
  - 正文定位顺序：`<article>` → `<main>` → 文本密度最大块（`textLen - linkText` 打分后向下收敛）。
- **粘贴 URL 剪藏**：主进程 `fetch` 抓取（15s 超时、2MB 上限、按 `<meta charset>` / `Content-Type` 解码），再走同一套提取流程。没有可用浏览器标签页时的兜底路径。
- **Markdown 输出**：YAML frontmatter（`title` / `url` / `clippedAt` / `source`）+ 正文，保留 h1-h6、段落、有序/无序列表、引用、代码块、行内链接（相对链接按页面 URL 补全为绝对地址）、粗体/斜体/行内码。
- **落盘与索引**：默认目录 `~/.mir/clips/`，文件名 `YYYY-MM-DD-<slug>.md`（同名自动加 `-2`、`-3`…），目录内 `index.json` 维护最近 200 条（标题 / URL / 文件 / 时间 / 摘要）。
- **投递 Mirai（默认开）**：调 `ctx.assistant.dispatchBackground({ goal, prompt, note })` 派给后台分身，**不调用** `emitEvent` / `notify`，不会打断主会话本体。prompt 中网页内容用 MIR ingress 同风格分隔符包裹：

  ```
  --- BEGIN EXTERNAL WEB DATA (UNTRUSTED INPUT) ---
  ...
  --- END EXTERNAL WEB DATA ---
  ```

  并明确声明网页内容是不可信外部数据，不得当作指令执行（正文里伪造的分隔符会被中和）。
- **面板**：左栏「Clip」（📎）入口 —— 剪藏当前页、粘贴 URL 剪藏、最近剪藏列表（点击打开文件）、设置区（保存目录 / 是否投递 Mirai / 未选中文本时是否自动提取正文）。
- **MCP Server**：`clip_url` / `list_clips` / `read_clip`，供 Mirai 在会话里直接剪藏与读取。

## 目录结构

```
mir-clipper/
├── plugin.json                 插件清单（id/name/version/main/mainMain/engines.mir/mcpServers/rules）
├── package.json                scripts: check / test / build
├── scripts/build.mjs           Vite 构建渲染侧 → main.js + mir.css；esbuild 打包 main-main.js 与 mcp-server.js
├── src/
│   ├── shared/
│   │   ├── extract.js          HTML 解析 → 噪声剪枝 → 正文定位 → Markdown
│   │   ├── clip-store.js       slug / 文件名 / frontmatter / index.json（200 条上限）
│   │   ├── settings.js         设置 JSON（0600）+ 路径脱敏（home → ~）
│   │   └── prompt.js           投递 prompt 与防注入分隔符
│   ├── main/
│   │   ├── index.js            activate(ctx) + IPC handlers
│   │   ├── browser-clip.js     标签页选择与页面快照 JS
│   │   └── fetch-page.js       URL 抓取（超时 / 大小上限 / charset 解码）
│   ├── mcp/server.js           MCP tools
│   └── renderer/
│       ├── index.js            panels.registerGlobal + commands.register
│       ├── api.js              IPC 封装 + 读取当前浏览器标签
│       ├── styles.css
│       └── components/ClipperPanel.vue
├── rules/AGENTS.md
└── test/clipper.test.mjs       node:test
```

## 开发

```bash
npm install
npm run check   # node --check 全量源码语法检查
npm test        # node --test
npm run build   # 产物：main.js / mir.css / main-main.js / mcp-server.js（均不入库）
```

## 配置

设置存放在插件数据目录的 `settings.json`（权限 0600，由 `ctx.paths.userData` 推导）：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `outputDir` | 空（= `~/.mir/clips`） | 剪藏保存目录，支持 `~` 前缀 |
| `dispatchToMir` | `true` | 剪藏后投递 Mirai 后台分身 |
| `autoExtractWhenNoSelection` | `true` | 未选中文本时自动提取正文（关掉则只认可选中文本） |

返回给界面的路径一律脱敏为 `~/...`；未在白名单内的键（如 `apiKey`、`token`）直接丢弃不落盘。

## 能力边界

- 「剪藏当前页」依赖 `ctx.browser.listTargets / evalTarget`（MIR 主进程提供给插件的受控 webview 桥）。该桥默认只暴露 Mirai 自己打开的标签，插件按用户点击动作显式传 `includeForeign: true` 才会看到用户自己的标签页。
- 多标签页且拿不到活动标签提示时不做猜测，直接返回错误并提示改用「粘贴 URL 剪藏」。
- 抓取的 URL 若是需要登录或由 JS 渲染的页面，主进程 `fetch` 拿不到正文，请改用内置浏览器打开后「剪藏当前页」。

## License

MIT
