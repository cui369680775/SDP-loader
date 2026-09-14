# Result fixtures

这些文件冻结当前结果解析与报告导出的关键输入，供 P0 回归测试使用。

- `single-agent-summary-v1.json`：单 Agent 汇总结果；
- `multi-agent-summaries-v1.json`：两个 Agent 的可合并汇总；
- `partial-failure-summary-v1.json`：包含接口失败与失败样本；
- `invalid-agent-jobs-v1.json`：Agent 任务失败且没有有效汇总。

这些 fixture 描述的是当前兼容格式，不代表未来统一结果合同。新的测试有效性、评估状态和结论字段将在 P5 统一设计后另行版本化。
