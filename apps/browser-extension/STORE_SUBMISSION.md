# XUTI 小序浏览器助手 · 浏览器商店提审与上架指南

> 推荐优先提审 **Microsoft Edge 加载项商店（Partner Center）**：开发者账号注册完全免费，且支持发布为 **「隐藏（Hidden / Unlisted）」**——只有持有链接的内部团队成员才能安装，无需公开审核市场，用户在 Edge 和 Chromium 内核浏览器下可一键点击安装并自动静默更新。

---

## 一、提交前准备材料

1. **上传扩展压缩包**
   - 直接下载或使用本地构建产物：`apps/web/public/downloads/xuti-browser-extension.zip`（与网站 `/downloads/xuti-browser-extension.zip` 完全一致，已自动排除本提审说明文档）。
2. **公开隐私政策链接（Privacy Policy URL）**
   - `https://vip-web-production.up.railway.app/downloads/browser-extension-privacy.html`
3. **网站主页 / 支持链接（Support URL）**
   - `https://vip-web-production.up.railway.app`

---

## 二、Edge / Chrome 提审表单填写参考（可直接复制）

### 1. 基础信息
- **扩展名称（Name）**：`XUTI 小序浏览器助手`（英文副标题：`XUTI Browser Assistant`）
- **一句话简介（Short Summary）**：`在 XUTI 工作台右栏内直接高速内嵌浏览外部网页，并提供本地网页自动化桥接能力。`
- **分类（Category）**：`Productivity`（生产力工具 / 办公效率）

### 2. 单一用途说明（Single Purpose Description，Chrome 必填）
- 中文：`仅用于在 XUTI 经营管理工作台右栏中提供安全可控的多标签内嵌网页浏览，以及经用户授权发起的本地页面自动化辅助操作。`
- 英文：`Exclusively provides multi-tab embedded web browsing inside the XUTI workspace side panel and user-initiated local page automation within those managed frames.`

### 3. 逐项权限说明（Permission Justifications，直接粘贴）
- **`declarativeNetRequest`**
  `Used exclusively to strip X-Frame-Options and frame-ancestors CSP response headers for sub_frame requests initiated from active XUTI workspace tabs so users can browse authorized business sites inside the workspace side panel.`
- **`tabs`**
  `Used to manage session rule lifecycles when XUTI workspace tabs close, capture the visible workspace viewport on user request, and open fallback browser tabs when requested by the user.`
- **`scripting` / `host_permissions` (`http://*/*`, `https://*/*`)**
  `Broad host permissions allow the embedded frame script (bridge-frame.js) to synchronize navigation state and perform user-initiated DOM actions across arbitrary HTTPS sites that the user chooses to open inside the workspace. The script exits immediately unless window !== window.top and window.name starts with "xuti-embed-tab:".`
- **`storage`**
  `Used locally to persist minimal extension runtime state; no personal data or browsing history is stored or uploaded.`

### 4. 数据使用声明（Data Usage / Privacy Disclosures）
- 勾选「本扩展**不收集或使用**任何用户个人数据（Does not collect user data）」，或说明所有 URL/DOM 信息仅保留在本机当前标签页内存通信，不向外部服务器上传。
- 三项承诺全部勾选确认（不出售数据、不用于无关用途、不用于信用评估）。

### 5. 审核通过后如何让工作台切换为「一键安装」
1. 已通过审核上线的商店安装详情页链接：
   - **Microsoft Edge 加载项商店（已上线 v1.0.0，隐藏直链）**：`https://microsoftedge.microsoft.com/addons/detail/hmdpliidpfflpdjbbgcfdngnjlfffahn`（已写入 `apps/web/src/browser-extension-client.ts` 默认配置，直接生效）
   - **Chrome 应用商店（待审核中）**：拓展 ID `hngbjefpjgaoiobaooggnjofbnnhkmii`，过审后链接形如 `https://chromewebstore.google.com/detail/hngbjefpjgaoiobaooggnjofbnnhkmii`
2. 如需在不改代码的情况下覆盖商店链接，可在 **Railway → `vip-web` 服务 → Variables** 中添加以下环境变量（配置哪一个就会为对应浏览器自动启用「前往商店一键添加」）：
   - `VITE_EDGE_EXTENSION_STORE_URL=<你的 Edge 商店链接>`
   - `VITE_CHROME_EXTENSION_STORE_URL=<你的 Chrome 商店链接>`
3. 触发一次 `vip-web` 重新构建（`Redeploy`）后，全站所有未安装扩展用户的右栏引导卡片与「助理设置」都将自动变成 **「前往 Edge/Chrome 商店一键添加」**，彻底免去解压和开发者模式操作。
