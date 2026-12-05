---
name: studio-setup
description: >-
  Claude Studio 30 秒新手引导与偏好配置向导。当用户刚安装 Claude Studio、请求「新手引导 / 初始配置 / 快速设置主题与功能偏好 / 一键调教 Claude Studio」时触发。通过原生交互选择卡片一次性收集偏好并热应用，零弹窗打扰。
---

# Claude Studio 新手引导与偏好向导 (`studio-setup`)

用 1 轮 `ask_question` 选择卡片在 30 秒内完成 **Claude Studio (`agy-claude-studio`)** 初始配置并热生效。

## 核心原则

- 用 `ask_question` 一次问完 3 题、一次落盘，不抛长串纯文本问答。
- 若用户勾选手机推送，不把密钥写进 `config.json`，完成后衔接 `studio-notify`。

## 标准流程

### 1. 弹出偏好选择卡片（按用户语言切换文案）

1. **外观与质感（单选）**：
   - `(Recommended) Claude 暖灰（浅色）+ 毛玻璃` → `palette: "claude"`, `glassEffect: true`, `homeLayout: "studio"`
   - `Claude 暖灰（深色）+ 毛玻璃` → `palette: "claude-dark"`, `glassEffect: true`, `homeLayout: "studio"`
   - `黑曜石（浅色）+ 毛玻璃` → `palette: "obsidian"`, `glassEffect: true`, `homeLayout: "studio"`
   - `黑曜石（深色）+ 毛玻璃` → `palette: "obsidian-dark"`, `glassEffect: true`, `homeLayout: "studio"`
   - `保留官方原色（仅用汉化与效率功能）` → `palette: "host"`, `glassEffect: false`, `homeLayout: "off"`
2. **界面语言与翻译（单选）**：
   - `(Recommended) 简体中文 + 技能/插件市场翻译` → `language: "zh-CN"`, `pluginPageTranslate: true`
   - `繁體中文 + 技能/插件市場翻譯` → `language: "zh-TW"`, `pluginPageTranslate: true`
   - `粵語 + 技能/插件市場翻譯` → `language: "yue"`, `pluginPageTranslate: true`
   - `日本語 + マーケットプレイス翻訳` → `language: "ja"`, `pluginPageTranslate: true`
   - `English（原版）` → `language: "en"`, `pluginPageTranslate: false`
3. **增强功能（多选 `is_multi_select: true`，全为独立正向开关，禁放互斥项）**：
   - `(Recommended) 协作模式快捷开关 + 元素周期表选模型` → `orchestratorSwitch: true`, `periodicSelector: true`（未选则 `false`）
   - `(Recommended) /compact 精简预设 + 三栏常驻侧栏与顶栏插件钉选` → `compactPreset: "clean"`, `pinRightPane: "studio"`, `toolbarPluginPin: true`（未选则 `compactPreset: "empty"`, `pinRightPane: "off"`, `toolbarPluginPin: false`）
   - `像素螃蟹 Clawd + 丝滑光标 + 首页波纹` → `mascot: "crab"`, `smoothCaret: true`, `homeRipple: true`（未选则 `mascot: "off"`, `smoothCaret: false`, `homeRipple: false`）
   - `任务完成手机推送提醒` → 标记待衔接 `studio-notify`

> 若选了 `zh-TW` / `yue` / `ja`，提醒用户可在右侧控制室「设置 → 版本更新」一键下载云端语言包。

### 2. 写入配置并热生效

定位插件目录（优先 `~/.gemini/config/plugins/agy-claude-studio`，其次当前工作区），调用 `src/cdp.js`（`updateConfigSetting` / `sanitizeConfig`）安全写入 `~/.gemini/antigravity/plugin_data/agy-claude-studio/config.json`（保留未涉及项），再运行 `node src/inject.js` 热生效。

### 3. 三行速览 + 衔接

简报已生效偏好与常用入口（右侧常驻控制室与顶栏 `📌` 钉选、插件市场/技能页「翻译此页」、以及 `studio-translation-protect` / `studio-doctor` 触发语）；若勾选了手机推送，立即询问是否衔接 `studio-notify`。
