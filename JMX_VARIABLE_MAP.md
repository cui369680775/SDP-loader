# JMX 接口与变量传递梳理（控制层 QUIC）

来源文件：

- `D:\性能脚本优化\quic-control-optimized.jmx`
- `D:\性能脚本优化\登录场景-quic-梯度加压.jmx`（内容链路一致，仅中文显示有编码问题）

## 1) 变量来源分层

### A. CSV 输入变量（`CSVDataSet.variableNames`）

`username, ipPrivate, agentVersion, NginxIP, acePort, ipPublic, osVersion, osName, os, devType, devName, brand, isRoot, mac, authType, isSecondAuth, code, cpuArchitecture, brandName, brandModel, devId, osTypeDetails`

### B. 固定/运行时变量

- 用户定义变量（JMX Arguments）：
  - `IP`
  - `ControllerPort`
  - `PublicKey`
  - `devInfos`
- 随机变量：
  - `sessionId`（`RandomVariableConfig`）

### C. 响应提取变量（接口返回后写入）

- `preTicket`：来自 `mfa` 响应 `data.preTicket`
- `token`：来自 `login` 响应 `data.token`

> 结论：核心依赖链是 `mfa -> preTicket -> login -> token -> 后续接口`。

## 2) 接口调用顺序与依赖

1. `/controller/authn/authInfo`  
   依赖：CSV + `IP/ControllerPort/sessionId`

2. `/controller/authn/getSpaKey`（JMX中通常禁用）  
   依赖：与 `authInfo` 类似

3. `/controller/authn/mfa`  
   依赖：CSV + `authType` + `sessionId`  
   提取：`preTicket`

4. `/controller/authn/login`  
   依赖：CSV + `authType/isSecondAuth/code/cpuArchitecture/brandName/brandModel` + `preTicket`  
   提取：`token`

5. `/controller/strategy/accessPolicy`  
   依赖：`token` + `PublicKey` + 设备信息

6. `/controller/admin/getDistributeServer`  
   依赖：`token` + 设备信息 + `osTypeDetails`

7. `/controller/strategy/collectPolicy`  
   依赖：设备信息（该 JMX 脚本未强制 token）

8. `/controller/authn/getUserInfo`  
   依赖：`token` + 设备信息

9. `/controller/strategy/deviceList`  
   依赖：`token` + `preTicket` + 登录字段

10. `/controller/strategy/accessPolicy`（再次调用）
    依赖：`token` + `PublicKey`

11. `/controller/strategy/appList`  
    依赖：`token`

12. `/controller/strategy/appLabelList`  
    依赖：`token`

13. `/controller/strategy/deviceUpload`  
    依赖：`devInfos` + 设备信息

14. `/controller/authn/refreshToken`  
    依赖：`token`

15. `/controller/authn/logout`  
    依赖：`token`

## 3) 对压测工具模型的落地要求

要完整覆盖你业务场景，工具需支持：

1. **接口库（Interface）**
   - method/path/headers/body 模板
   - 变量占位：`${var}`
   - 成功码配置、是否跳过业务码校验
   - 响应提取：`extract: { "token": "data.token" }`

2. **场景（Scenario）**
   - 接口按顺序编排
   - 同一场景内上下文变量自动传递（`ctx`）
   - 可设置步骤失败策略（继续/中断）

3. **阶段（Phase）**
   - 仅做压测参数编排（duration/concurrency/rps）
   - 引用场景，不重复定义接口细节

## 4) 当前代码能力对照（quic-loader）

`D:\性能脚本优化\quic-loader\cmd\quic-loader\main.go` 已具备关键机制：

- 模板变量渲染：`renderTemplateAny` / `renderTemplateString`
- 响应提取：`extract` + `applyExtracts`（支持 `data.token` 路径）
- 自定义步骤：`ScenarioStepDef`
- 内置链路：`authInfo -> mfa(提取 preTicket) -> login(提取 token) -> accessPolicy`

后续要补的是 **GUI 侧分层建模**（接口库/场景/阶段分离）与可视化编排，不是底层执行器能力缺失。
