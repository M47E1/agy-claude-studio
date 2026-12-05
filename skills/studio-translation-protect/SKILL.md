---
name: studio-translation-protect
description: >-
  Claude Studio 翻译保护名单管理助手。当用户说「某插件/某区域被 Claude Studio 误翻了」「把 XX 加入翻译保护名单」「查看或移除翻译保护名单」「不要翻译 XX」时触发。交互式定位精准 DOM 选择器并安全写入 i18nIgnoreSelectors。
---

# Claude Studio 翻译保护名单助手 (`studio-translation-protect`)

把容易被误翻的第三方插件或特定 UI 区域加入/移出 `config.json` 的 `i18nIgnoreSelectors`。

## 选择器原则

- 优先最窄、最稳定的插件根选择器（专属 ID、专属 `data-testid`、唯一容器类或自定义元素名）；宽泛/全页选择器会被 `src/cdp.js` 自动拦截。
- 落盘前向用户展示目标选择器与作用范围并确认（若用户指令已明确且选择器唯一，可直接写入并告知可随时撤销）。

## 标准流程

1. **确认目标**：若用户未说明具体插件/区域或动作（新增/查看/移除），用简短问题或 `ask_question` 问清。
2. **定位选择器**：只读查看 `~/.gemini/antigravity/plugin_data/agy-claude-studio/config.json` 的 `i18nIgnoreSelectors` 及插件内置 `i18n-compat.json`（不改内置文件）；通过 `~/.gemini/config/plugins/` 下目标插件源码（或用户允许时经本机 CDP 只读检查）找到精准根选择器并去重。
3. **写入并热生效**：调用 `src/cdp.js` 的 `updateConfigSetting('i18nIgnoreSelectors', nextList)` 原子写入，再运行 `node src/inject.js` 立即恢复原文并汇报结果。
