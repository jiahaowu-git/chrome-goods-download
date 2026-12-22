# AGENTS.md

chrome-goods-download 是一个 Chrome Manifest V3 扩展：在淘宝/天猫商品详情页提取主图与详情图，在侧边栏中预览、勾选并批量转换为 JPG 后打包为 ZIP 下载。纯客户端、无构建步骤、无 npm 依赖。

## ⚠️ 每次更新完成必须执行（最高优先级）

每次完成任何更新（代码、图标、manifest、依赖或文档变更）后、结束回复前，**必须**重新生成本地打包文件：

- **固定输出路径**：`E:/个人项目/个人开发/vibecoding/chrome-goods-download/dist/chrome-goods-download-1.1.0.zip`（仓库内即 `dist/chrome-goods-download-1.1.0.zip`）。
- **生成命令**：`powershell -ExecutionPolicy Bypass -File scripts/package-extension.ps1`
- 包内只包含运行时文件：`manifest.json`、`background.js`、`content.js`、`sidepanel.html`、`sidepanel.js`、`icons/`、`vendor/jszip.min.js`、`vendor/file-saver.min.js`、`vendor/iconify.min.js`、`vendor/iconify-offline.js`；`manifest.json` 必须直接位于 zip 根目录。
- 保持 zip 内路径使用正斜杠 `/`；**不要**用 PowerShell `Compress-Archive` 直接打包（会生成反斜杠且丢失 `vendor/` 目录层级），统一用上面的脚本（内部调用系统 `tar.exe` 并做条目校验）。
- 即使用户可见版本升级，也保持这个固定文件名并覆盖写入；生成后在回复中报告输出路径、大小、条目数与 manifest 版本。
- 该 zip 供用户解压到干净目录后在 `chrome://extensions` →「打包扩展程序」生成 `.crx`（方式二），也用于 Chrome Web Store 上传。
- `dist/` 已在 `.gitignore` 中，不要提交打包产物。

## 常用命令

- 无需安装依赖 / 无需构建；扩展页面直接加载根目录文件。
- 语法检查：`node --check background.js; node --check content.js; node --check sidepanel.js; node --check vendor\iconify-offline.js`
- 打包（必做）：`powershell -ExecutionPolicy Bypass -File scripts/package-extension.ps1`
- 没有自动化测试套件。验证方式：用本地 mock/无头 Chrome 测试提取与侧边栏逻辑，或在 `chrome://extensions` 加载已解压扩展并在真实 Tmall/Taobao 商品页实测（真实站点可能触发登录/风控验证）。

## 项目结构

- `manifest.json` — MV3 配置（名称「淘宝天猫商品图片下载」，Chrome 114+，权限 sidePanel/activeTab/scripting，host 权限含 taobao/tmall 与 alicdn/tbcdn/taobaocdn）
- `background.js` — Service Worker：`getPageData` 代理与 URL 平台预判；缺少内容脚本时用 `chrome.scripting.executeScript` 注入 `content.js` 重试；广播 `tabUpdated` / `tabActivated`
- `content.js` — IIFE 内容脚本（带重复注入防护）：响应 `extractPageData`，校验平台/详情页，提取主图与详情图（懒加载属性、剥离 `_430x430q90.jpg` 等缩略图后缀还原原图、合并可访问 iframe、`auctionImages` / `og:image` 兜底），清洗商品标题
- `sidepanel.html` / `sidepanel.js` — 侧边栏 UI 与状态机：loading/error/success 状态栏、Toast、分区折叠、图片选择、预览模态框；`syncActiveTab` 跟随当前标签页；下载链路（每批 4 张 `Promise.allSettled`、单张超时、白底画布转 JPG 0.92、`主图/` `详情图/` 各自从 `001.jpg` 连续编号、下载锁与进度）
- `icons/` — `logo.png`（512px 源图）与 `icon16/32/48/128.png`（方向 A「橙盒白箭」橙白图标）
- `vendor/` — JSZip 3.10.1、FileSaver.js、Iconify 2.2.0 与 `iconify-offline.js`（侧边栏用到的 Material Symbols 离线子集）
- `design/` — Ardot 设计稿导出预览，非运行所需，不进入打包
- `scripts/package-extension.ps1` — 固定路径打包与校验脚本
- `.planning/` — 历史 GSD 规划文档，可能过期；以当前代码与 README 为准

## 消息协议与关键约束

- 消息：`{type:'getPageData', tabId}` → background → content `{type:'extractPageData'}`；成功返回 `{status:'ok', data:{platform, mainImages, detailImages, productTitle, pageTitle, url, error:false}}`，失败返回 `{status:'error', reason, message}`（reason：`unsupportedPlatform` / `notDetailPage` / `notConnected` / `emptyResponse` / `noTab` / `extractFailed` / `unknown`）。
- Background 向扩展页面广播 `tabUpdated` 与 `tabActivated`；Chrome 侧边栏跨标签页保持打开，`sidepanel.js` 必须继续跟随当前活动标签页并刷新（下载中延后同步）。
- 仅 Chrome（Side Panel API）；纯客户端；所有下载图片统一为 JPG；所有图标来自 Iconify 且离线渲染（新增图标时把对应数据补进 `vendor/iconify-offline.js`，不要依赖 `api.iconify.design`；注意 `material-symbols:chevron-down` 不存在，折叠箭头用 `material-symbols:keyboard-arrow-down`）。
- 品牌：橙白「橙盒白箭」——主渐变 `#FF9430 → #ED5400`，主色 `#FF6A00`，箭头橙 `#F25C00`，深色面板 `#1a1a1a`。

## 代码风格与约定

- 原生 JS，无框架/打包器；`sidepanel.html` 中按顺序加载本地脚本，遵守 MV3 CSP（不写内联脚本）。
- 不可信内容一律用 `textContent` / DOM API 写入，不用 `innerHTML` 拼接动态数据（现有 `innerHTML` 仅用于静态占位模板）。
- Shell 为 Windows PowerShell 5.1：不要用 `&&`，用 `;` 并检查 `$LASTEXITCODE`。
- Git：分支 `master`，远程名 `chrome-goods-download`（`https://github.com/jiahaowu-git/chrome-goods-download.git`），推送用 `git push chrome-goods-download master`，仅在用户要求时提交/推送；提交信息用约定式提交（如 `feat: ...` / `fix: ...`）中文概述。
- 行为变化时同步更新 `README.md` 的说明与版本历史，并按需升级 `manifest.json` 的 `version`；每次结束前重新生成固定 zip（见顶部要求）。

## 完成前检查清单

1. `node --check` 检查所有改动过的 JS。
2. `manifest.json` 可被 JSON 解析，引用的图标/脚本/页面文件均存在。
3. 逻辑或界面变更后做本地验证（无头浏览器 mock 或加载已解压扩展实测），说明已验证与未验证项。
4. 运行 `scripts/package-extension.ps1`，确认固定 zip 路径已更新且无校验报错。
