---
name: studio-doctor
description: >-
  Claude Studio 一键诊断、自愈与自然语言调参助手。当用户遇到「主题/汉化没生效」「Antigravity 更新后样式消失」「找不到调试端口」「侧边栏异常」「检查更新/同步词库超时」「Windows 免 TUN / 非 TUN 代理配置与重启白屏」「关闭插件后重启仍注入 / 旧版守护迁移」，或想直接用自然语言切换配色/定制 /compact 预设时触发。
---

# Claude Studio 一键诊断与自愈助手 (`studio-doctor`)

排查并修复 `Claude Studio`（`agy-claude-studio`）的注入、CDP 端口、配置、网络代理或侧边栏问题，并支持自然语言改配置。

## 场景 A：故障诊断与修复

先只读排查定位病因，再动手修复：

1. **安装与配置完整性**：检查 `~/.gemini/config/plugins/agy-claude-studio` 核心文件是否齐全，检查 `~/.gemini/antigravity/plugin_data/agy-claude-studio/config.json` 是否为合法 JSON，必要时用 `src/cdp.js` 的 `sanitizeConfig` 校验（不丢用户配置）。
2. **CDP 端口与探活**：运行插件目录下 `node src/inject.js` 探活并热重注入。若提示未带 `--remote-debugging-port` 启动，引导用户用带调试端口的快捷方式或在侧边栏点击「带调试端口重启」；**绝不未经同意强杀正在运行的 Antigravity 主进程**。
3. **旧版独立守护残留（「关闭插件重启仍注入」）**：只读检查是否存在旧版进程（如 `agy-claude-style-watcher.exe`、`%LOCALAPPDATA%\agy-claude-style` 或非本目录的旧版 `agy-claude-studio-watcher.exe`）。告知用户更新插件源码不会替换旧目录进程，征得同意后引导通过旧版卸载入口停止并取消自启。
4. **侧边栏不同步**：若改了新开关没保存或看不到新功能，提示在插件管理重载 `Claude Studio` 或重启一次 Antigravity 刷新 sidecar。
5. **Windows 非 TUN 代理排查（更新/词库超时或重启白屏）**：
   - 只读检查当前进程与 Windows 环境变量中的 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY`、`NO_PROXY`、`NODE_USE_ENV_PROXY`（含认证信息必须打码）。
   - 说明原因：Windows 仅开系统代理、未开 TUN 时，Antigravity 的 `language_server.exe` 和侧栏 Node.js 22+ `fetch` 默认不走系统代理。
   - 给出两方案供选：(1) 开启代理客户端 **TUN 模式**；(2) 为 Antigravity 进程树配置上述环境变量（`NODE_USE_ENV_PROXY=1` 供侧栏联网，`NO_PROXY=localhost,127.0.0.1,::1` 保本地回环直连），并说明从右侧面板重启时插件会自动透传这 5 项白名单变量。
6. **汇报**：按「问题原因 + 已执行动作 + 当前状态」三行给结论。

## 场景 B：自然语言改配置

1. 直接读取插件目录 `src/cdp.js` 的 `DEFAULT_CONFIG` 与 `CONFIG_VALIDATORS` 核实当前支持的键名与合法取值（不凭记忆猜键名）。
2. 调用 `src/cdp.js` 的 `updateConfigSetting` 原子写入 `config.json`。
3. 运行 `node src/inject.js` 热生效并告知用户可随时撤销。
