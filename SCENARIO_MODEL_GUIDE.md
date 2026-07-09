# 场景模型说明（GUI v6）

GUI 场景设计页支持三层模型：

1. `interfaces`：接口库（请求定义、提取变量、成功码、失败策略）
2. `scenarios`：场景（按顺序引用接口）
3. `phases`：阶段（时长、并发、RPS、可填写 `scenarioRef`）

## 兼容执行器

当前执行器最终仍消费 `steps`。  
GUI 在保存和执行前会自动把 `interfaces + scenarios` 展开为 `steps`（兼容旧格式）。

## 阶段-场景联动（已生效）

- `phases[].scenarioRef` 已在执行器中生效：每个阶段会按自己的 `scenarioRef` 选择对应场景执行。
- 如果阶段未填写 `scenarioRef`，会回退到全局 `scenarioRef`。
- 若全局也未填写，回退到 `scenarios` 中按名称排序后的第一项。
- 配置了不存在的 `scenarioRef` 时会直接报错，避免误跑。

## 说明

- `scenarioRef` 用于指定当前要展开的场景。
- 若未配置 `scenarioRef`，默认使用 `scenarios` 第一项。
- 旧格式 `steps` 仍可直接运行。

## GUI 使用补充

- 执行参数页新增 `Scenario Ref` 下拉，会从场景 JSON 自动读取可选值。
- 运行时会把该值写入临时运行文件，并按该 `scenarioRef` 展开 `steps`。
- 场景编辑器新增“依赖检查”按钮：
  - 检查 `scenarios` 中接口顺序是否引用了未定义变量（`${token}` 等）。
  - 保存时若存在依赖风险，会弹窗提示并允许你选择是否继续保存。
