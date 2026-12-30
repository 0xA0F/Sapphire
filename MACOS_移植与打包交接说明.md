# 「蓝宝石 · Sapphire」macOS 移植与打包交接说明

> 本说明面向在 **macOS（Apple Silicon / Intel）** 上接手编译、适配与打包 `.app` / `.dmg` 的 AI 工程师或开发者。文档包含当前源码状态、精确文件/行号定位、macOS 快捷键与复制粘贴适配清单、触控板防暴走方案、图标与打包配置及验收步骤，读完即可直接开工。

---

## 一、项目定位与当前状态

- **产品名称**：蓝宝石 · Sapphire（个人图文富文本 + Markdown 所见即所得阅读编辑 + 原生 MacBrush 绘图 + AI 写作助手笔记本）
- **⚠️ 禁止修改 `package.json` 中的 `"name"` 字段**：必须保持 `"name": "inkbrush-notebook"`，否则 Electron 的 `app.getPath('userData')` 目录会改变，导致已有本地配置与默认数据路径断开。打包 `.app` 时通过 `electron-builder` 的 `"productName": "蓝宝石"` 设置显示名称即可。
- **技术栈与跨平台优势**：
  - **Electron 36**（内置 Node 22，使用原生 **`node:sqlite` / `DatabaseSync`**，见 `electron/db.cjs` L6）
  - **零 C++ 原生编译依赖**：没有 `better-sqlite3`、没有 `node-gyp`，无需 Xcode Command Line Tools 编译数据库模块，macOS 下 `npm install` 即装即跑。
  - **前端**：React 19 + TipTap v3 + Vite 6 + TypeScript 5.8 + Lucide Icons + `marked` + `turndown`。
- **已实现的核心功能（Windows 端已全部实测通过）**：
  1. **无限层级分组树与 Obsidian 风格侧边栏**：左侧 `3+1` 工具条（目录 / 搜索 / 重点 + 折叠按钮）、左下角回收站（带数量角标）/ 帮助 / 设置、独立手动拖拽排序（`sort_order`，不改动 `updated_at`）、选中高亮、分组/笔记/空白区完整右键菜单。
  2. **多标签页与富文本编辑（TipTap v3）**：多色荧光笔与文字色（自动亮度反差）、回车不残留格式、待办清单、可编辑表格、多图并排落盘到 `note_images/`、**图片视口虚拟化**（`src/components/NoteImageNodeView.tsx`：共享 `IntersectionObserver`，视口 ±900px 外自动卸载 `<img>` 并保留精确宽高防跳动，选中/拖拽/打印时保护不卸载）+ `/note-img/` 与 `/api/local-asset` `ETag / 304` 极速复载、灯箱滚轮缩放与拖拽。
  3. **`.md` 文档所见即所得阅读与编辑**：支持拖入或打开外部 `.md`、排版/源码视图切换、回写原文件、导入笔记本，以及导出 Markdown（含 `_assets/`）、独立内嵌 HTML、PDF。
  4. **独立安全标签页 MacBrush 绘图**：绘图作为常驻工作区标签页打开（切走不销毁、按 `Esc` 绝不关闭或丢稿、关闭未保存画板弹确认框、`beforeunload` 退出警告），保存为可二次编辑的矢量 JSON + PNG。
  5. **工具栏 AI 写作助手**：内置 DeepSeek / OpenAI 兼容协议（支持 8 家预设、API Token、流式 SSE 代理，忽略 `reasoning_content`），选区手动点击工具栏 `AI` 调用，支持一键替换（可撤销）或插入下方。
  6. **自定义多笔记库（Multi-Vault）**：设置 → 本地存储支持迁移数据到新目录、新建空白库或切换已有库，记录保存在 `userData/storage-config.json`。
  7. **8 套 M3 内置主题 + 统一关键词高亮徽章**：浅色 4 套 + 深色 4 套；弹窗/空态/设置/Toast 中的 `「...」` 与 `【...】` 通过 `src/components/HighlightText.tsx` 自动渲染为主色/警示红胶囊徽章。

---

## 二、源码包目录说明

本目录从 Windows 开发机干净导出，对应 macOS 路径：`~/Downloads/Sapphire`。

- **已刻意排除**：
  - `node_modules/`（Windows 下是 `win32-arm64` 的 Electron 二进制，不可在 macOS 上直接运行，**请先执行 `npm install`**）
  - `启动蓝宝石.bat`（Windows 批处理脚本）
  - `*.log`、`.git/`
- **重点目录与文件**：
  - `electron/`：主进程 `main.cjs`、本地 HTTP/SSE 服务 `server.cjs`、原生 SQLite 存储 `db.cjs`、预加载桥接 `preload.cjs`
  - `electron/assets/sapphire-icon-1024.png`：`1024×1024` 透明圆角、Obsidian 黑底镂空蓝宝石高清原图（macOS `.icns` 生成源）
  - `electron/assets/sapphire-icon.png`：窗口/页面通用图标
  - `src/`：React 前端源码（`App.tsx`、`components/`、`services/`、`styles/app.css`）
  - `dist/`：当前已构建的前端静态产物（改动代码后需重新运行 `npm run build`）
  - `.agents/rules/ui-design.md`：**Google Material Design 3 UI 规范（修改样式前务必阅读）**
  - `启动蓝宝石.command`：macOS 双击启动脚本（首次运行可 `chmod +x 启动蓝宝石.command`）
  - `scripts/verify_e2e.cjs`：端到端校验脚本

---

## 三、重点专题：macOS 快捷键、复制粘贴与菜单适配清单

### 3.1 已经写好兼容（只需在 macOS 真机复测）
1. **原生 `编辑` 菜单（保证 `⌘C / ⌘V / ⌘X / ⌘A` 生效）**
   - `electron/main.cjs`（L672–721）已实现 `setupMacMenu()`，在 `process.platform === 'darwin'` 时注册了原生应用菜单，其中 `编辑` 子菜单包含：`undo`、`redo`、`cut`、`copy`、`paste`、`pasteAndMatchStyle`、`delete`、`selectAll`。
   - 这解决了 Electron 在 macOS 下默认缺少原生 `Edit` 菜单导致输入框无法 `⌘C / ⌘V / ⌘X / ⌘A` 的经典问题。
2. **代码逻辑层已统一 `const mod = e.ctrlKey || e.metaKey`**
   - `src/App.tsx`（L1016）：全局快捷键 `⌘N`（新建笔记）、`⌘O`（打开 `.md`）、`⌘⇧F`（搜索全部）、`⌘+ / ⌘- / ⌘0`（正文字号缩放）、`⌘,`（打开/关闭设置）
   - `src/components/NoteEditor.tsx`（L557）：`⌘S`（立即保存）、`⌘/`（切换排版/源码）
   - `src/components/MdDocumentView.tsx`（L390）：`⌘S`（写回原 `.md`）、`⌘/`（切换排版/源码）
   - `src/components/BrushModal.tsx`（L1219）：`⌘Z / ⌘⇧Z`（画板撤销/重做）
   - TipTap 富文本内置：`⌘B`（加粗）、`⌘I`（斜体）、`⌘U`（下划线）等均已原生映射到 macOS `⌘`。

### 3.2 ⚠️ 必测与必修坑点 1：`⌘Z / ⌘⇧Z` 原生菜单角色与 MacBrush `<canvas>` 冲突
- **风险**：`electron/main.cjs` L690–691 的 `{ role: 'undo' }` / `{ role: 'redo' }` 会让 macOS 系统菜单优先拦截 `⌘Z / ⌘⇧Z`。
- 当焦点在 **MacBrush 绘图标签页的 `<canvas>`**（而非输入框或富文本编辑器）时，原生菜单命令可能会直接吞掉按键事件，导致 `BrushModal.tsx`（L1230）的 `keydown` 监听器收不到 `⌘Z / ⌘⇧Z`，画板撤销/重做失效。
- **验证方法**：
  1. 在普通笔记编辑器中输入文字并按 `⌘Z / ⌘⇧Z`；
  2. 新建绘图标签页画 2 笔，不点任何输入框，直接按 `⌘Z / ⌘⇧Z`。
- **修复方案（若画板被吞）**：
  - 将 `setupMacMenu()` 里的 `undo` / `redo` 改为自定义 `accelerator: 'CmdOrCtrl+Z'` / `'CmdOrCtrl+Shift+Z'` 的 `click` 回调；
  - 通过 IPC（例如 `webContents.send('menu:undo')` / `'menu:redo'`）通知渲染层；
  - 若当前活跃标签页是 `kind === 'brush'` 且焦点不在 `input/textarea/contenteditable`，执行画板 `doUndo()` / `doRedo()`；否则调用 `focusedWebContents.undo()` / `redo()`。

### 3.3 ⚠️ 必测坑点 2：`⌘V` 粘贴截图
- 在 macOS 上用系统截图复制到剪贴板（`⌘⇧⌃4`）或用第三方截图工具复制图片后，在笔记编辑器按 `⌘V`：
  - 确认 `src/components/NoteEditor.tsx`（L333 `handlePaste`）正常捕获 `clipboardData.items` 中的图片；
  - 确认图片正确落盘到 `note_images/` 目录并可在笔记内正常显示、双击进入画板标注；
  - 确认不会因为原生菜单 `paste` 触发两次而插入重复图片。

### 3.4 ⚠️ 界面快捷键提示文案自适应 `⌘`（目前硬编码了 `Ctrl`）
- `electron/preload.cjs`（L7）已经向前端暴露了 `window.desktopBridge.platform`（macOS 下为 `'darwin'`）。
- **建议做法**：新增 `src/utils/platform.ts`：
  ```ts
  export const isMac =
    typeof window !== 'undefined' &&
    (window.desktopBridge?.platform === 'darwin' || /Mac|iPhone|iPad/i.test(navigator.platform));
  export const MOD_KEY = isMac ? '⌘' : 'Ctrl';
  export const SHIFT_KEY = isMac ? '⇧' : 'Shift';
  ```
- 然后把以下 **9 处硬编码 `Ctrl`** 替换为自适应文案（macOS 显示 `⌘` / `⌘⇧`，Windows 显示 `Ctrl` / `Ctrl+Shift`）：
  1. `src/components/SettingsModal.tsx`：`SHORTCUTS`（L62–68）、`TIPS`（L75、L79）
  2. `src/components/Sidebar.tsx`：搜索（L956）、新建笔记（L997）、打开 `.md`（L1013）、设置（L1209）
  3. `src/components/TabBar.tsx`：缩小（L246）、重置（L255）、放大（L263）
  4. `src/components/NoteEditor.tsx`：切换源码 tooltip（L724）、源码模式底部提示（L865）
  5. `src/components/MdDocumentView.tsx`：切换源码 tooltip（L506）、源码模式提示（L563）、未保存 tooltip（L605）
  6. `src/components/EditorToolbar.tsx`：插图按钮 tooltip（L683）
  7. `src/components/AiAssistantPopover.tsx`：替换成功 Toast（L169）
  8. `src/components/BrushModal.tsx`：清空画布 Toast（L1159）
  9. `electron/db.cjs`：首次初始化欢迎笔记文案（L1355，建议写成 `Ctrl+V / ⌘V` 或按 `process.platform` 区分）

### 3.5 建议补充的 macOS 习惯快捷键与脚本细节
1. **`⌘W` 关闭当前标签页**
   - 在 `src/App.tsx` 的全局快捷键里新增 `⌘W`（拦截默认关闭窗口行为），改为调用 `closeTab(activeTabId)`，确保未保存的画板或 `.md` 会正常弹出安全确认框，避免误关整个窗口丢稿。
   - 若没有任何打开的标签页，则放行关闭/隐藏窗口。
2. **应用菜单增加「设置…」**
   - 在 `electron/main.cjs` 的 `setupMacMenu()` → `蓝宝石` 子菜单中加入 `{ label: '设置…', accelerator: 'Cmd+,', click: () => mainWindow?.webContents.send('menu:open-settings') }`，与 `App.tsx` 的 `⌘,` 对齐（如使用 `menu:open-settings` 需注意不要和渲染层 `keydown` 重复触发两次）。
3. **开发脚本兼容**
   - `package.json` 的 `"start:dev"` 目前使用 Windows 语法 `set ELECTRON_DEV=1 && electron .`。在 macOS 终端启动开发联调请直接运行：
     ```bash
     ELECTRON_DEV=1 npx electron .
     ```

---

## 四、⚠️ 必改坑点：macOS 触控板（Trackpad）滚轮缩放防暴走

目前画板与灯箱的 `wheel` 事件是按 **Windows 离散鼠标滚轮** 调校的，每次 `wheel` 事件固定乘/除 `1.15`；在 macOS 触控板连续高频触发时缩放会非常猛，体验不佳。

涉及位置：
1. **`src/components/BrushModal.tsx`（L808–812）**：画板舞台缩放
2. **`src/components/BrushModal.tsx`（L581–585）**：画笔粗细数值滚轮微调
3. **`src/components/ImageLightbox.tsx`（L71–89）**：全屏图片灯箱缩放

建议适配方案：
- **双指捏合缩放**：macOS Chromium 下触控板双指捏合会触发 `wheel` 事件且 **`e.ctrlKey === true`**（`deltaY` 连续且细腻），使用指数连续缩放：
  ```ts
  const factor = e.ctrlKey
    ? Math.exp(-e.deltaY * 0.01) // 触控板捏合：连续跟手
    : e.deltaY < 0 ? 1.12 : 1 / 1.12; // 普通鼠标滚轮
  ```
- **触控板双指平移（可选增强）**：在 `BrushModal.tsx` 与 `ImageLightbox.tsx` 中，当 `!e.ctrlKey && e.deltaMode === 0 && (Math.abs(e.deltaX) > 0 || Math.abs(e.deltaY) < 40)` 时，可根据手感判定为双指平移（直接更新偏移量 `offset`），保留鼠标滚轮（`deltaMode !== 0` 或大步进 `|deltaY| >= 40`）为缩放，或统一用小阻尼系数 `Math.exp(-e.deltaY * 0.004)`。
- **画笔粗细滚轮微调（`BrushModal.tsx` L581–585）**：增加 `wheelAccumRef` 阈值累加器，累计 `Math.abs(accum) >= 40` 才调用一次 `stepWidth(accum < 0 ? 1 : -1)` 并归零，避免触控板轻轻一划就从最细跳到最粗。

---

## 五、macOS 应用图标（`.icns`）、Dock 与窗口适配

### 5.1 用自带工具一键生成 `.icns`
仓库已提供高清源图 `electron/assets/sapphire-icon-1024.png`（1024×1024 透明圆角黑底镂空蓝宝石）。在 macOS 项目根目录执行：

```bash
ICON_SRC="electron/assets/sapphire-icon-1024.png"
ICONSET="/tmp/sapphire.iconset"
rm -rf "$ICONSET"
mkdir -p "$ICONSET"

sips -z 16 16     "$ICON_SRC" --out "$ICONSET/icon_16x16.png"
sips -z 32 32     "$ICON_SRC" --out "$ICONSET/icon_16x16@2x.png"
sips -z 32 32     "$ICON_SRC" --out "$ICONSET/icon_32x32.png"
sips -z 64 64     "$ICON_SRC" --out "$ICONSET/icon_32x32@2x.png"
sips -z 128 128   "$ICON_SRC" --out "$ICONSET/icon_128x128.png"
sips -z 256 256   "$ICON_SRC" --out "$ICONSET/icon_128x128@2x.png"
sips -z 256 256   "$ICON_SRC" --out "$ICONSET/icon_256x256.png"
sips -z 512 512   "$ICON_SRC" --out "$ICONSET/icon_256x256@2x.png"
sips -z 512 512   "$ICON_SRC" --out "$ICONSET/icon_512x512.png"
sips -z 1024 1024 "$ICON_SRC" --out "$ICONSET/icon_512x512@2x.png"

iconutil -c icns "$ICONSET" -o "electron/assets/sapphire-icon.icns"
rm -rf "$ICONSET"
ls -lh electron/assets/sapphire-icon.icns
```

### 5.2 开发期 Dock 图标
打包后的 `.app` 会自动读取 `.icns`。若希望 `npm start` 开发调试时 Dock 也显示蓝宝石图标，可在 `electron/main.cjs` 的 `app.whenReady()` 中加一句：
```js
if (process.platform === 'darwin' && app.dock) {
  app.dock.setIcon(path.join(__dirname, 'assets', 'sapphire-icon.png'));
}
```

### 5.3 窗口标题栏
- **推荐默认方案**：保持当前原生标题栏（零布局风险，所有按钮不与红绿灯冲突）。
- **可选美化方案**：若改成 `titleBarStyle: 'hiddenInset'`（类似 Obsidian 沉浸式顶栏），必须给侧边栏顶部 `.sidebar-tabs` 左侧预留 `padding-left: 76px` 避开红绿灯按钮，并给空白顶栏加 `-webkit-app-region: drag`、给所有按钮/标签加 `-webkit-app-region: no-drag`。

---

## 六、打包 `.app` / `.dmg` 完整步骤（Apple Silicon `arm64` / `x64`）

### 6.1 安装依赖并冒烟运行
```bash
cd ~/Downloads/Sapphire
npm install
npm run build
npm start
```
确认：窗口正常打开、无黑屏闪烁、本地服务 `http://127.0.0.1:8899/api/health` 返回 `{"ok":true,...}`。

### 6.2 安装 `electron-builder` 并配置打包参数
```bash
npm install -D electron-builder
```

在 `package.json` 中补充 `"build"` 与 `"pack:mac"` 脚本（**再次提醒：保留 `"name": "inkbrush-notebook"` 不变**）：

```json
{
  "scripts": {
    "pack:mac": "npm run build && electron-builder --mac --arm64"
  },
  "build": {
    "appId": "com.tau.sapphire.notebook",
    "productName": "蓝宝石",
    "directories": {
      "output": "release"
    },
    "files": [
      "dist/**/*",
      "electron/**/*",
      "package.json",
      "!electron/assets/*.ico"
    ],
    "mac": {
      "icon": "electron/assets/sapphire-icon.icns",
      "category": "public.app-category.productivity",
      "target": ["dmg", "zip"],
      "identity": null
    }
  }
}
```
> 若是 Intel Mac 请把 `--arm64` 改成 `--x64`，或使用 `--universal`（仅在需要同时分发两种架构时）。

### 6.3 打包后验收 & 防「已损坏」提示
1. 生成的 `release/mac-arm64/蓝宝石.app`（及 `.dmg`）可直接拖入 `/Applications`。
2. 无 Apple Developer 付费证书时（`identity: null`），执行一次本地临时签名与移除隔离属性即可正常打开：
   ```bash
   xattr -cr "release/mac-arm64/蓝宝石.app"
   codesign --force --deep --sign - "release/mac-arm64/蓝宝石.app"
   ```
3. **打包产物必测项**：
   - 双击 `.app` 启动正常加载 `app.asar` 内的 `dist/` 前端资源（无白屏/黑屏）。
   - `node:sqlite` 读写正常，新建/编辑/刷新笔记均持久化。
   - 本地服务 `http://127.0.0.1:8899/api/health` 正常响应。
   - 右上角「浏览器打开」、左下角「打开本地数据目录」、导入 `.md`、导出 PDF 均正常工作。

---

## 七、UI 规范红线 & 跨平台数据互通

- **修改任何 CSS 前务必遵守 `.agents/rules/ui-design.md`**：
  - 严禁在 `@media (hover: hover)` 之外写裸 `:hover`（避免触控端粘滞）
  - 严禁使用 `backdrop-filter`
  - 修改 `src/styles/app.css` 后确认大括号深度配平为 `0`
- **Windows / macOS 数据 100% 互通**：
  - 数据目录包含 `user_notes.db`（SQLite WAL）、`note_images/`、`backups/`。
  - macOS 默认数据目录：`~/Library/Application Support/inkbrush-notebook/data/`。
  - 也可在「设置 → 本地存储」直接指向任意本地文件夹或拷贝过来的 Windows 数据目录。
  - **重要警告**：严禁 Windows 虚拟机与 macOS 宿主机（或两台电脑通过网盘）**同时打开**同一个目录里的 `user_notes.db`，否则 SQLite `-wal / -shm` 临时文件会冲突损坏数据。请确保只在一端打开，或复制成独立副本使用。

---

## 八、给外部 AI 的推荐执行顺序 Checklist

1. [ ] `npm install && npm run build && npm start` 跑通基础启动与本地 `node:sqlite` 服务。
2. [ ] 用 `sips` + `iconutil` 生成 `electron/assets/sapphire-icon.icns`，配置开发期 `app.dock.setIcon`。
3. [ ] 实测 macOS 快捷键与复制粘贴：编辑器 `⌘C / ⌘V / ⌘X / ⌘A`、`⌘V` 粘贴截图、**重点测 MacBrush 画板标签页内 `⌘Z / ⌘⇧Z` 是否被原生菜单吞掉**（若被吞则改为 IPC 转发）。
4. [ ] 新增 `src/utils/platform.ts`，把第 3.4 节列出的 9 处硬编码 `Ctrl` 改为随平台自适应 `⌘` / `Ctrl`，并视需要补上 `⌘W` 关闭当前标签页与菜单「设置…」。
5. [ ] 适配触控板缩放/滚轮（`BrushModal.tsx` L581/808、`ImageLightbox.tsx` L71）。
6. [ ] 运行 `npm run build`、CSS 规范检查及真机全流程冒烟（富文本、`.md` 打开/导入/导出、安全绘图标签页、AI 助手弹窗、自定义存储目录、确认弹窗高亮与 `Esc` 取消）。
7. [ ] 配置 `electron-builder` 打包生成 `蓝宝石.app` 与 `.dmg`，执行自签名与 `xattr -cr`，验收打包产物启动、SQLite、本地 HTTP 服务与图标。
