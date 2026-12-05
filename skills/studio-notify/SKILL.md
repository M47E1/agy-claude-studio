---
name: studio-notify
description: >-
  Claude Studio 本地手机推送配置与排障向导。当用户想配置任务完成手机提醒（Server酱微信、Bark iOS、ntfy、飞书、钉钉、企业微信、Telegram、Webhook），或排查「为什么没收到手机推送」「开启 Server酱 28KB 全文 Markdown 推送」时触发。
---

# Claude Studio 手机推送配置与排障向导 (`studio-notify`)

引导用户配置或排查 `Claude Studio` 的本地 `Stop` Hook 手机推送。

## 安全底线

- 推送密钥只能通过 `src/notify-core.js` 写入隔离文件 `~/.gemini/antigravity/plugin_data/agy-claude-studio/notify.json`（不写进 `config.json` 或仓库），对话回显必须打码（仅留前 4 位与后 4 位）。
- 28KB 全文 Markdown（`channels.serverchan.fullMarkdown`，含 `noip: 1`）仅限 Server酱通道。

## 场景 A：首次配置向导

1. 未指定渠道时用 `ask_question` 引导选择：Server酱微信（推荐，支持 28KB 全文）、Bark (iOS)、ntfy、飞书/钉钉/企业微信、Telegram/自定义 Webhook。
2. 提供两种填写方式：
   - **推荐**：用户在右侧栏 **Claude Studio → 设置 → 手机推送** 填入凭据、启用并点「发送测试」。
   - **对话代填**：用户主动发来凭据时，通过 `src/notify-core.js` 的 `writeNotifyConfig` 落盘，并调用 `deliverNotification` 发测试消息验证。
3. 对照 `src/notify-core.js` 默认项顺手确认：耗时门槛（`minDurationSec`）、防打扰过滤（`onlyFullyIdle` / `notifyOnError` / `skipUserCanceled`）以及 Server酱全文推送开关。

## 场景 B：未收到推送的只读排障

按顺序排查（不打印明文密钥）：
1. 检查 `PLUGIN_DATA/notify.json` 是否存在、`enabled === true` 且当前通道凭据非空。
2. 检查 `~/.gemini/config/plugins/agy-claude-studio/hooks.json` 是否指向 `scripts/notify-stop.mjs`。
3. 对照 `src/notify-core.js` 判断逻辑检查是否命中 `minDurationSec`、`onlyFullyIdle`、`skipUserCanceled` 或 `cooldownSec` 静默条件。
4. 查看 `PLUGIN_DATA/notify-state.json` 最近一次投递状态或发一条测试推送定位 HTTP 返回码；Windows 非 TUN 环境下海外通道超时时，引导补齐 `HTTP_PROXY`、`HTTPS_PROXY`、`NODE_USE_ENV_PROXY=1` 与 `NO_PROXY=localhost,127.0.0.1,::1`（或开 TUN）。
