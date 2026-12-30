<div align="center">

<img src="public/sapphire-icon.png" alt="Sapphire Logo" width="88" />

# Sapphire（蓝宝石）

**面向 macOS 与 Windows 的本地优先图文笔记本**  
像写日记一样顺手 · 所见即所得 `.md` 阅读编辑 · 原生内置 MacBrush 无限矢量画板

![Electron](https://img.shields.io/badge/Electron-36-47848F?logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![Storage](https://img.shields.io/badge/Storage-Markdown%20Vault-16a34a?logo=markdown&logoColor=white)

</div>

---

## 界面预览

### 浅色写作模式（图文混排 + 矢量画板 + 自动时间戳）
![Sapphire 浅色编辑界面](docs/screenshots/editor-light.png)

### 深色写作模式（多主题切换 + 极简亮绿选中高亮）
![Sapphire 深色编辑界面](docs/screenshots/editor-dark.png)

### 内置 MacBrush 无限矢量画板（Retina 实时重绘 + 定位小地图）
![MacBrush 矢量画板](docs/screenshots/macbrush-canvas.png)

---

## 核心特性

### 1. 顺手纯粹的本地图文笔记本
- **无限层级分组树**：支持新建笔记、新建画板笔记（顶栏/侧边栏一键直达）、子分组管理、拖拽排序与**防误删分组**（安全上移子项）。
- **独立手动排序锁死（`sort_order`）**：编辑正文、改名、加图、置顶绝不打乱位置；排序操作不篡改 `updated_at`。
- **分组置顶 & 系统时间记录**：支持单篇笔记在分组内置顶；所有笔记标题右侧自动以只读浅色字体显示 **`创建 · 更新`** 时间。
- **多标签页、左右分屏与 Chrome 式独立窗口**：
  - 标签支持 **120fps 左右平滑拖拽排序**（宽窄标签精准换位）。
  - 向下轻拉脱离为**独立精简窗口**（实时迷你窗口预览卡、松手标题栏居中落在光标下），拖回主窗口顶部标签栏即可**磁吸归位**。
  - 支持**窗口内左右分屏**（可拖动调宽、左右独立切换笔记/画板、窄栏标题自动换行）。
  - 自动记住窗口大小、位置与最大化状态。
- **TipTap v3 富文本核心**：
  - 多色荧光笔（自动根据背景亮度切换黑/白字色）、多色文字、加粗/斜体/下划线/删除线/行内代码/待办清单/引用/表格/一键插入时间戳。
  - **回车不残留格式**、**选区保护**、划词悬浮工具栏。
- **一排并排多张截图 + 独立落盘**：
  - 支持粘贴（`⌘V` / `Ctrl+V`）、拖入或多选上传图片，图片独立保存在 `附件/`（绝不往正文塞 base64）。
  - 支持 **小图 / 适中 / 大图** 全局三档记忆 + 单图右下角拖拽调宽（小缩略图自动收起按钮文字防遮挡）。
  - 单击进入全屏灯箱预览（支持触控板捏合/滚轮缩放、拖拽平移、`⌘/Esc` 关闭）。
- **纯 `.md` 文件夹库（与 Obsidian 互通）+ 7 天自动清理回收站**：
  - 每篇笔记都是真实 OS 目录下的独立 `.md` 文件（YAML frontmatter + 富文本/Markdown + `附件/` 相对路径图片），**无数据库锁**，可放心放入 iCloud / OneDrive / 坚果云 / Syncthing / Git 同步。
  - 自动识别外部放入目录的 `.md` 文档；旧版 SQLite 笔记库启动时会自动无损迁移并完整保留原备份。
  - 侧栏折叠文件夹右侧自动对齐显示包含的笔记数量；「重点笔记」采用 `28px` 极简单行紧凑视图（右侧浅色分组名 + 双向省略保护长标题）。
  - 删除的笔记先进入 `.trash/` 回收站，展示剩余天数倒计时，**超过 7 天自动彻底清理**；支持单条直接删除及一键「清空」。
  - 设置中实时显示当前笔记库磁盘占用（**笔记与画板 / 附件图片 / 备份与旧档**明细），支持一键新建/切换笔记库、迁移数据、在访达打开及安全移到废纸篓。

### 2. 所见即所得 `.md` 阅读编辑 & Obsidian Excalidraw 矢量导入
- 直接拖入或打开本地 `.md` 文档，立即呈现排版后的标题、加粗、表格、待办清单与本地图片（不看源码）。
- **支持直接拖入 / 打开 Obsidian Excalidraw（`.excalidraw` / `.excalidraw.md`）**：自动解压 `compressed-json`，无损转换画笔、多行文本、箭头与吸附绑定、矩形/椭圆、以及 `附件/` 中的图片与非破坏裁剪比例为原生可编辑 MacBrush 画板。
- 支持直接修改并回写原 `.md` 文件，或一键导入当前笔记库沉淀。
- 任意笔记均支持导出：
  - **PDF / 独立 HTML（图片内嵌）**：与编辑器严格对齐图片尺寸档位、自定义宽度、`1116px` 版心与创建/更新时间头。
  - **Markdown（附带 `_assets/` 图片文件夹）**。

### 3. 内置 MacBrush 无限矢量画板
- **12 种工具 & 9 预设色 + 色板矩阵**：速度感应压感毛笔（起笔入锋/收笔出锋）、荧光笔、燕尾箭头与直线（**实线 / 虚线 / 点线**、**三点弧线调节**、**自动吸附绑定图形/文字/图片并随动**）、圆角矩形、`Alt` 填充、椭圆、**多行文字胶囊**（`Enter` 换行、`⌘+Enter` 提交、提交后自动切回选择工具）、**按颜色独立计数的序号徽章（`1,2,3...`）**、隐私马赛克、**自由套索圈选（`V`）**、抓手拖动画布、**局部矢量路径橡皮擦（`E`，擦哪里消哪里、不伤底图点阵、`[`/`]` 调大小）**。
- **画板内贴图 & 8 点非破坏裁剪**：支持在画板内直接 `⌘V` 粘贴或拖入截图，四角等比缩放，双击或点悬浮栏进入 8 控制点非破坏裁剪（带三分线与半透明原图预览，支持一键重置）。
- **`⌘+拖拽` 快速复制**：按住 `⌘`（`Ctrl`）拖拽文本框、图形或整组套索选区，立即克隆一份并保留组内箭头绑定。
- **真正的 Retina 无限矢量缩放（`10% – 3200%`）**：
  - 非 CSS 位图拉伸——缩放与平移直接通过 Canvas2D 矩阵实时重绘，放大到 `1800%+` 边缘依旧锐利。
  - 自适应无限点阵背景（白板 / 黑板一键切换）。
- **MacBrush 交互手感**：
  - 悬停图形/箭头/文字直接滚轮调粗细或字号；空白处/马赛克/抓手滚轮以指针为中心缩放画布。
  - 右下角半透明定位小地图（点击跳转 / 拖拽平移 / 适应全部内容 / 归位）。
- **紧凑无遮挡工具条 + 防误丢保护**：
  - 空白画板四边全屏铺满，工具条独立停靠在底部不压内容。
  - 紧贴实际笔画紧凑裁剪导出（安全限幅 `4096px` / `1200 万`像素，杜绝超大无限画布导出空图）。
  - 清空画板弹窗二次确认；关闭画板标签、点右上角 `×`、点红灯关窗或 `⌘Q` 退出时，如有未保存绘制均会弹出清晰提示保护。

---

## 隐私与本地优先承诺

- **所有笔记、图片、画板矢量数据、自动备份快照与可选 AI API Key 均只存储在你自己的电脑本地**，无任何云端同步或遥测上传。
- 本开源仓库不含任何个人笔记、数据库、构建产物或密钥（详见 `.gitignore`）。

---

## 本地运行与打包

环境要求：**Node.js 22+（支持 `node:sqlite`）**。

```bash
# 1. 安装依赖
npm install

# 2. 开发构建并启动桌面端
npm run build
npm start

# 3. 打包 macOS（Apple Silicon .app / .dmg / .zip）
npm run pack:mac
```

> **macOS 提示**：本地 Ad-hoc 构建产物如遇系统 Gatekeeper 提示，可在打包后执行：
> ```bash
> xattr -cr "release/mac-arm64/Sapphire.app"
> codesign --force --deep --sign - "release/mac-arm64/Sapphire.app"
> ```

---

## 数据目录结构（Vault）

默认位于系统应用数据目录下的 `inkbrush-notebook/data/`（可在「设置 → 本地存储」自定义或通过环境变量 `INKBRUSH_DATA_DIR` 指定）：

- `<分组目录>/*.md` — 每篇笔记独立的 Markdown 文件（含 YAML frontmatter 与相对路径图片引用）
- `附件/` — 粘贴截图与 MacBrush 画板导出的 PNG 预览图（与 Obsidian 默认目录一致）
- `drawings/` — MacBrush 画板的可编辑矢量 JSON 源文件（`drw_*.json`）
- `.trash/` — 回收站（7 天自动清理，随时还原）
- `.sapphire/` — 轻量设置与分组顺序元数据（`settings.json` / `folders.json`）
- `backups/` — 历史备份快照（若由旧版 SQLite 迁移而来，自动保留 `user_notes.db.pre-vault.bak`）

---

## 技术栈

- **桌面壳**：Electron 36 + macOS `hiddenInset` 一体化标题栏
- **前端**：React 19 + TypeScript + Vite 6 + Lucide Icons
- **编辑器**：TipTap v3 / ProseMirror
- **存储与本地服务**：纯 `.md` 文件库引擎 `VaultStore`（`electron/vault.cjs`，原子写入 + 自动兼容旧版 SQLite 迁移）+ 本地 HTTP 服务（ETag / 304 缓存）
- **画板引擎**：自研 Canvas2D 矢量渲染引擎（`src/components/macbrush/engine.ts`）

---

## 声明

仓库代码按现有状态开源分享，欢迎 Star、Fork 或提 Issue 交流改进建议。
