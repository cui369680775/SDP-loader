# Repository Hygiene And Versioning

## 目标

保持仓库只保存可复现的源码、配置、测试、文档和必要的交付资产；运行结果、构建输出、缓存、临时调试文件不进入版本管理。

## 应纳入 Git

- Go / Rust / TypeScript 源码和测试。
- 构建脚本、发布脚本、验证脚本。
- `docs/` 下的产品设计、开发计划、验收说明。
- GUI 图标、Logo、静态资产。
- `samples/users_base_info.csv` 默认样例用户数据。
- 必要的离线依赖资产，例如 `tools/linux-rpms/wireguard-tools-1.0.20210914-1.el8.x86_64.rpm`。

## 不应纳入 Git

- 构建输出：`dist/`、`gui-modern/dist/`、`target/`。
- 运行结果：`result/`、`results/`、`remote-jobs/`、`exports/`。
- 本地状态：`manager-data/`、`manager-data-*`。
- 依赖缓存：`gui-modern/node_modules/`、Go/Rust 缓存。
- 生成信息：`gui-modern/public/build-info.json`、`*.tsbuildinfo`。
- 临时文件：`.tmp-*`、日志、根目录 `*.exe`、`*.dll`、`*.pdb`。

## 当前改动建议拆分

当前工作区包含多阶段历史改动，不建议做一个大提交。建议按以下顺序拆分提交：

1. `chore: clean repository outputs and ignore generated files`
   - `.gitignore`
   - `docs/REPOSITORY_HYGIENE_AND_VERSIONING.md`
   - `tools/linux-rpms/wireguard-tools-1.0.20210914-1.el8.x86_64.rpm`

2. `feat: add seed loader and default sample csv`
   - `cmd/seed-loader/**`
   - `samples/users_base_info.csv`
   - 铺底数据相关脚本和调用改动。

3. `feat: support ssh managed agents`
   - `cmd/quic-agent-manager/**`
   - `gui-modern/src/managerClient.ts`
   - SSH 托管 Agent GUI 和自动恢复逻辑。

4. `feat: stabilize real business scenario execution`
   - `cmd/quic-remote-agent/**`
   - `cmd/quic-loader/**`
   - 真实业务场景调度、Ready 诊断、结果汇总相关测试。

5. `feat: refine desktop gui workflows and reporting`
   - `gui-modern/src/**`
   - `gui-modern/src-tauri/**`
   - 图标、结果展示、专项配置、运行观测相关改动。

6. `docs: capture real business simulation design`
   - `docs/REAL_BUSINESS_*.md`
   - `docs/superpowers/**`
   - HTML 原型文件如需保留，应确认其仍有产品设计价值。

## 提交前检查

每个提交至少运行对应范围的验证：

- Go 改动：`go test ./cmd/quic-loader ./cmd/quic-remote-agent ./cmd/quic-agent-manager ./cmd/business-loader ./cmd/seed-loader -count=1`
- GUI 改动：在 `gui-modern` 下运行 `npm run build`
- 发布脚本改动：运行 `scripts/verify-release.ps1` 或对应轻量验证脚本

## 版本号建议

- 当前这批功能属于大版本级别演进，建议验收通过后打 `v2.0.0`。
- 后续修复使用 `v2.0.1`、`v2.0.2`。
- 新增压测模型、执行引擎或结果体系能力使用 `v2.1.0`。
