> [!IMPORTANT]
> 请基于 `dev` 分支开发并将本 PR 的目标分支（base）设为 `dev`（由 `pr-guard` 自动检查）。

## 关联 Issue / Related Issue

Closes #

## 变更摘要 / Summary

<!-- 简述改了什么、为什么改；涉及 UI 变化请附前后对比截图或录屏 -->

## 变更类型 / Type of Change

- [ ] `feat` / `fix` / `perf` / `i18n` / `refactor` / `docs` / `chore`

## 自检清单 / Verification Checklist

- [ ] 已运行 `npm run lint && npm test` 且全部通过（改动 `.cs` 时已验证 `npm run build:installer`）
- [ ] 涉及运行时 UI / CSS / CDP / Sidecar 的改动已在本机真实 Antigravity 窗口完成端到端实测，关闭开关与停用插件后可无损还原
- [ ] 已遵守 [AGENTS.md](../AGENTS.md) 中的许可证来源、React DOM 无损与界面克制原则，且 diff 不含个人路径、凭据或临时文件

## AI 辅助编写声明 / AI-Assisted Contribution

- [ ] 未使用 AI 辅助编写
- [ ] 使用了 AI 辅助编写，且我已审阅全部 diff 并完成真实环境验证
