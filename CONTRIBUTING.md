# 贡献指南 / Contributing to Claude Studio

感谢参与 **Claude Studio (`agy-claude-studio`)**！

## 1. 分支与提交流程

- **`main`** 仅用于正式发版；日常功能与修复请基于最新 `dev` 开发并将 PR base 设为 `dev`（PR base 与 Conventional Commits 标题由 `.github/workflows/pr-guard.yml` 自动校验）。

```bash
git clone https://github.com/<your-username>/agy-claude-studio.git
cd agy-claude-studio
git remote add upstream https://github.com/eosglyph/agy-claude-studio.git
git fetch upstream dev
git checkout -b feat/your-change upstream/dev
```

## 2. 提交 Issue

请使用仓库内置 Issue 表单（`bug:`、`feat:`、`perf:`、`i18n:`、`RFC:`）。

> [!CAUTION]
> 涉及本地 CDP、Sidecar HTTP、API Key 或本地文件操作的安全漏洞，**请勿公开开 Issue**，请按 [SECURITY.md](SECURITY.md) 私密上报。

## 3. 验证与开发准则

- 提交前在 Node.js `>= 22` 运行 `npm run lint && npm test`（改动 `.cs` 文件时同步运行 `npm run build:installer`）。所有依赖、CSS 性能、C# 5、配置一致性与凭据隔离等硬规则均由 `npm run lint` 自动守护。
- 无法被自动检查覆盖的判断准则（许可证来源、真机 Antigravity E2E 与卸载还原、`:has()` 冷重启压测、React DOM 无损、窄侧栏视觉与文案克制）见 [AGENTS.md](AGENTS.md)。

## 4. AI 辅助贡献

欢迎使用 AI 工具辅助开发：请确保已阅读 [AGENTS.md](AGENTS.md)，在 PR 模板如实勾选 AI 声明，亲自审阅全部 diff 并完成真实 Antigravity 窗口验证；单个 PR 保持聚焦。
