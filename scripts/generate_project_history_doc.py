from __future__ import annotations

from pathlib import Path
from datetime import datetime

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.shared import Cm, Pt
from docx.oxml import OxmlElement
from docx.oxml.ns import qn


ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / "docs"
DOCX_PATH = DOCS / "SDP压测工具建设历史与需求设计素材.docx"
MD_PATH = DOCS / "SDP压测工具建设历史与需求设计素材.md"


def today() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def set_cell_shading(cell, fill: str) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:fill"), fill)
    tc_pr.append(shd)


def set_cell_text(cell, text: str, bold: bool = False) -> None:
    cell.text = ""
    p = cell.paragraphs[0]
    r = p.add_run(text)
    r.bold = bold
    r.font.name = "Microsoft YaHei"
    r._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
    r.font.size = Pt(9)
    cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER


def add_table(doc: Document, headers: list[str], rows: list[list[str]]) -> None:
    table = doc.add_table(rows=1, cols=len(headers))
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.style = "Table Grid"
    hdr = table.rows[0].cells
    for i, h in enumerate(headers):
        set_cell_text(hdr[i], h, bold=True)
        set_cell_shading(hdr[i], "D9EAF7")
    for row in rows:
        cells = table.add_row().cells
        for i, value in enumerate(row):
            set_cell_text(cells[i], value)
    doc.add_paragraph()


def add_code_block(doc: Document, text: str) -> None:
    p = doc.add_paragraph()
    p.paragraph_format.left_indent = Cm(0.4)
    p.paragraph_format.space_before = Pt(3)
    p.paragraph_format.space_after = Pt(8)
    r = p.add_run(text)
    r.font.name = "Consolas"
    r._element.rPr.rFonts.set(qn("w:eastAsia"), "Consolas")
    r.font.size = Pt(8)


def add_bullets(doc: Document, items: list[str]) -> None:
    for item in items:
        p = doc.add_paragraph(style="List Bullet")
        p.add_run(item)


SECTIONS: list[dict] = [
    {
        "title": "1. 项目背景与最初目标",
        "paragraphs": [
            "本项目起点是零信任 SDP 产品的性能压测需求。产品链路分为两层：控制层负责认证、MFA、登录、访问策略等请求，底层使用 QUIC 协议承载；业务访问层通过 WireGuard 隧道进行真实业务流量传输。",
            "最初已有 JMeter JMX 脚本，目标集中在 QUIC 控制层。早期方案使用 flupke-0.6.jar 在 JMeter 中代理生成 QUIC 请求，但并发请求能力不理想，压测并发量无法提升，且业务访问层 WireGuard 隧道链路还没有形成可自动化、可视化、多节点执行的压测方案。",
            "用户明确提出：不要只做一个临时脚本，而是要长期建设成测试组内部可使用的性能测试工具，支持自定义接口、服务 IP 和端口、测试场景配置、远程 Linux 压测端、本地桌面 GUI、结果展示、报告导出，并最终覆盖控制层和隧道链路两类压测。"
        ],
        "bullets": [
            "控制层目标：摆脱 JMeter/flupke 并发瓶颈，能够按真实接口链路发起 QUIC 控制层压测。",
            "接口目标：从现有 JMX 中导入接口路径、请求体、变量提取和变量传递关系，避免凭空造数据导致后端参数校验失败。",
            "场景目标：接口库独立维护，多个接口按依赖关系组合成场景；执行计划选择场景并配置并发、时长、拉取频率等参数。",
            "远程目标：Linux 上运行无需 Go 环境的二进制 agent，Windows GUI 可远程启动、停止、拉取数据。",
            "隧道目标：集成 WireGuard 隧道打流能力，关注吞吐、丢包、Jitter、稳定性，最终引入 iperf3。",
            "交付目标：打包成可复制目录，测试人员拿到目录即可运行，不再依赖开发环境。"
        ],
    },
    {
        "title": "2. 需求沟通时间线与关键决策",
        "paragraphs": [
            "整个工具经历了多轮需求澄清、实现、验证和返工。需求从最初的 QUIC 单链路压测，逐步扩展为控制层压测、接口库、场景编排、变量传递、远程 Agent、结果可视化、历史任务、报告导出、隧道链路测试、便携式桌面交付。",
            "过程中用户多次强调：不要做看起来有功能但实际不可用的页面；不要牺牲执行链路；不要把锦上添花放在最初目标之前。后续开发以“能发压、可停止、有结果、可导出、可复制交付”为验收核心。"
        ],
        "table": {
            "headers": ["阶段", "核心沟通", "关键决策", "结果"],
            "rows": [
                ["JMeter 阶段", "已有 JMX 和 flupke-0.6.jar，但并发上不去", "放弃继续强压 JMeter 插件路线，转向单独发压器", "形成 Go 发压器方向"],
                ["MVP 阶段", "先支持现有 JMX 接口、CSV 用户、真实服务器", "严格参考 JMX 和 CSV，不凭空构造请求", "控制层链路初步跑通"],
                ["GUI 阶段", "PowerShell GUI 老旧、控件遮挡、无法停止、结果弱", "转向现代化 Web/Tauri 桌面 GUI", "形成 V5/V7 等多轮 GUI 演进"],
                ["接口/场景阶段", "接口不应直接写在步骤里，接口库组合成场景", "接口库、场景编排、执行计划三层拆分", "支持接口导入、编辑、场景组装"],
                ["变量阶段", "登录场景存在 token/preTicket 依赖", "支持提取变量、变量绑定、自动推断、接口调试", "调试链路可执行上游并检查变量"],
                ["远程阶段", "GUI 需要控制 Linux 压测机", "agent-manager + remote-agent 模式", "支持远程 Agent 注册、刷新、诊断、分压"],
                ["结果阶段", "结果为空、running 重复、没有报告", "统一状态机、轮询、summary 来源优先级", "结果页拆分控制层/隧道/原始数据"],
                ["隧道阶段", "需要 WireGuard 隧道吞吐、丢包、稳定性", "集成 iperf3 二进制，而非要求用户安装", "支持本地/远程隧道测试和图表"],
                ["交付阶段", "单独复制 exe 到新机器失败", "发布目录规范化，根目录 sdp_perfload.exe，tools 放依赖", "可复制整个目录直接运行"],
            ],
        },
    },
    {
        "title": "3. 产品定位与使用对象",
        "paragraphs": [
            "该工具定位不是通用 JMeter 替代品，而是面向 SDP 零信任产品控制层和隧道链路的专项性能测试平台。它面向测试组内部使用，既要保留工程可调试能力，又要降低非开发人员使用门槛。",
            "工具的核心价值在于把 SDP 登录认证链路、访问策略链路、WireGuard 隧道流量链路封装成可配置、可远程执行、可持续观测的压测流程。"
        ],
        "bullets": [
            "测试人员：通过 GUI 配置接口、场景、并发、时长、Agent 和报告导出。",
            "性能工程师：通过命令行、日志、原始 JSON、Agent 诊断定位问题。",
            "开发/后端人员：通过接口调试、请求报文、响应报文、变量提取检查业务错误。",
            "环境运维人员：通过 Agent 手册、安装命令、服务状态、版本号和 health 检查维护压测节点。"
        ],
    },
    {
        "title": "4. 领域模型设计",
        "paragraphs": [
            "经过多轮沟通，最终形成的核心模型是：接口库是原子能力，场景是接口的有序组合，执行计划是对场景施加压测参数，结果展示按总览、场景、接口、Agent、隧道链路分层展示。",
            "这一模型解决了早期“接口直接在步骤里配置导致页面混乱”和“勾选场景但实际跑的接口不一致”的问题。"
        ],
        "table": {
            "headers": ["对象", "含义", "关键字段/能力", "设计原因"],
            "rows": [
                ["接口模板", "单个业务接口定义", "名称、方法、路径、请求 Body、提取变量 JSONPath", "接口大概率稳定，但不同项目可能增加字段，需要可编辑"],
                ["变量提取", "从响应中提取 token、preTicket 等", "变量名、JSONPath、来源接口", "支持登录链路上下游依赖"],
                ["变量绑定", "把上游变量传给下游接口", "from、to、自动推断、人工修正", "避免参数为空导致业务校验失败"],
                ["场景", "多个接口按顺序组合", "步骤顺序、接口引用、依赖关系", "登录场景、访问策略场景等均由接口组合而来"],
                ["执行计划", "压测运行参数", "场景勾选、顺序、并发、时长、拉取频率、本地/远程", "把业务链路与压测参数解耦"],
                ["Agent", "执行压测的节点", "名称、地址、状态、版本、iperf3 可用性", "支持本地和多远端分布式压测"],
                ["结果", "执行后的统计与明细", "总览、场景、接口、失败、趋势、原始数据", "用于验收、排查和报告导出"],
            ],
        },
    },
    {
        "title": "5. 总体架构设计",
        "paragraphs": [
            "工具最终采用桌面 GUI + 本地 Manager + 本地/远程 Agent + Go 发压器的结构。GUI 只负责配置、编排、展示和调用 API；真正的压测由 quic-loader 和 remote-agent 执行，避免浏览器/桌面前端承担高并发工作。",
            "本地模式下，桌面端会自动拉起 quic-agent-manager 和 quic-remote-agent；远程模式下，GUI 通过 manager 代理访问远端 agent。"
        ],
        "code": """架构关系：

Windows 桌面端 sdp_perfload.exe
  |
  |-- 调用本地 Tauri command ensure_local_services
  |
  +-- quic-agent-manager.exe :18081
        |
        |-- 本地 Agent: 127.0.0.1:18080
        |     |
        |     +-- quic-loader.exe 执行控制层压测
        |     +-- iperf3.exe 执行隧道链路测试
        |
        +-- 远程 Agent: http://<linux-ip>:18080
              |
              +-- quic-loader Linux 二进制
              +-- quic-remote-agent Linux 二进制
              +-- iperf3 Linux 二进制/系统 iperf3""",
    },
    {
        "title": "6. 用户操作主流程",
        "paragraphs": [
            "用户最终认可的主流程是：目标 - 配置接口 - 配置场景和参数 - 开始执行 - 结果展示 - 导出报告。GUI 保留引导感，但不做串行向导，而是采用树形菜单/模块化页面，便于随时进入接口库、场景编排、执行计划、结果展示和 Agent 管理。"
        ],
        "code": """主流程：

1. 准备目标
   - 填写服务 IP、端口、模式、TLS 校验等基础参数
   - 上传或指定 CSV 用户数据

2. 配置接口库
   - 从 JMX 导入默认接口模板
   - 编辑路径、Body、提取变量
   - 单接口调试并查看请求/响应

3. 配置场景
   - 创建场景
   - 从接口库添加接口
   - 调整顺序
   - 配置变量依赖和绑定

4. 配置执行计划
   - 勾选要执行的场景
   - 配置并发、时长、日志拉取频率
   - 选择本地或远程 Agent
   - 可单独启动隧道链路测试

5. 执行与停止
   - 启动压测
   - 运行中轮询状态和结果
   - 可停止全部任务

6. 查看结果
   - 控制层结果
   - 隧道链路结果
   - 原始数据

7. 导出报告
   - CSV
   - JSON
   - HTML""",
    },
    {
        "title": "7. 控制层压测设计",
        "paragraphs": [
            "控制层压测最初从 JMeter JMX 迁移而来。核心难点不是简单 HTTP 请求，而是后端对请求参数、用户状态、变量传递有严格校验。早期曾出现“请求参数不正确”，原因就是模拟数据和真实 JMX/CSV 不一致。",
            "因此工具设计要求从登录场景 JMX 中导入真实接口信息，包括路径、报文、变量占位符、响应变量提取规则。用户提供的管理平台已有账号 CSV 和默认密码 Trusfort@20151010 也成为调试基准数据。"
        ],
        "bullets": [
            "接口不凭空创建，优先从 `登录场景-quic-梯度加压.jmx` 导入。",
            "CSV 字段必须参考真实用户文件，避免后端参数校验失败。",
            "登录链路通常包括 authInfo、mfa、login、accessPolicy 等步骤。",
            "mfa 响应中提取 preTicket，login 请求中使用 preTicket。",
            "login 响应中提取 token，后续 accessPolicy 使用 token。",
            "执行结果中要能定位到失败接口、错误码、请求报文和响应报文。"
        ],
    },
    {
        "title": "8. 接口调试与变量编排设计",
        "paragraphs": [
            "接口调试经历了多次返工。用户明确指出：调试不是压测，只请求一次，用于查看接口是否正常、返回是否正常、变量是否能提取，并辅助配置上下游依赖。",
            "最终设计是：当用户选择场景中的某个接口进行调试时，如果该接口依赖上游变量，工具会按场景顺序执行必要上游接口，提取变量后执行当前接口；界面展示接口名称、请求报文、接收报文、提取变量和错误信息。"
        ],
        "table": {
            "headers": ["问题", "用户反馈", "设计修正"],
            "rows": [
                ["调试走成压测", "用户指出调试只应请求一次", "调试 payload 使用 duration=1s、iterations=1、concurrency=1，并按调试结果展示"],
                ["执行了不属于场景的接口", "选择登录场景 4 个接口，但实际执行更多接口", "调试和压测均使用所选场景快照生成 scenario_content"],
                ["preTicket 为空", "login 请求中 preTicket 没传递", "增加变量提取/绑定检查，并在调试结果中提示变量是否为空"],
                ["错误展示杂乱", "返回内容太杂乱", "按接口名、请求报文、响应报文、请求错误结构化展示"],
                ["变量无配置入口", "下游变量不顺滑", "增加变量设置、自动推断、最近上游优先、黄色告警可修正"],
            ],
        },
    },
    {
        "title": "9. 远程 Agent 与分布式压测设计",
        "paragraphs": [
            "远程模式的目标是让 Windows GUI 控制 Linux 压测机执行真实压力。用户不希望生产环境依赖 SSH 私钥，也不希望复杂部署。因此最终采用 GUI/manager 提供安装脚本下载地址，用户在 Linux 上执行 curl 安装命令的方式。",
            "Agent 安装后向 manager 注册，GUI 可以刷新 Agent 列表、手动添加 Agent、探测健康、查看版本和 iperf3 可用性。执行计划中开启远程模式后，显示 Agent 列表，用户勾选节点并配置分压比例。"
        ],
        "code": """远程执行流程：

GUI
  |
  +-- quic-agent-manager :18081
        |
        +-- /api/bundle/install.sh 提供安装脚本
        +-- /api/agent/register 注册节点
        +-- /api/agent/refresh 刷新状态
        +-- /api/agent/proxy 代理调用远程节点
              |
              +-- remote-agent :18080
                    |
                    +-- /api/run/start
                    +-- /api/run/{jobId}/status
                    +-- /api/run/{jobId}/stop
                    +-- /api/tunnel/iperf3/start""",
        "bullets": [
            "默认不选中远程 Agent，避免误发压。",
            "选中 1 个 Agent 默认 100%，2 个默认 50/50，多个均分，允许手工修改。",
            "分压比例总和必须为 100%，否则提示剩余或超出。",
            "Agent 列表展示名称、地址、状态、版本、iperf3 状态、诊断入口。",
            "远程不可达错误必须中文化，包含节点、URL、HTTP 状态或网络异常。"
        ],
    },
    {
        "title": "10. 执行状态机与轮询设计",
        "paragraphs": [
            "执行链路稳定性是第一轮验收冲刺的核心。早期出现过点击开始无响应、按钮一直转圈、停止无响应、完成后没有结果、结果页显示多条 running、轮询频率不生效等问题。",
            "为此明确了单一状态机：idle -> starting -> running -> stopping -> done/failed/stopped。开始后必须拿到 jobId；没有 jobId 直接失败并展示原因。停止要有反馈，终态后进入结果补拉窗口，避免 summary 落盘延迟导致页面空白。"
        ],
        "table": {
            "headers": ["状态", "含义", "允许操作", "关键校验"],
            "rows": [
                ["idle", "未执行", "开始压测、导入结果", "按钮可用"],
                ["starting", "正在启动任务", "禁止重复开始", "必须获取 jobId"],
                ["running", "任务运行中", "停止、查看实时结果", "按日志拉取频率轮询"],
                ["stopping", "停止中", "等待状态回写", "停止超时后再次拉取状态"],
                ["done", "正常结束", "查看结果、导出报告", "补拉 summary"],
                ["failed", "启动或执行失败", "查看错误、重试", "保留失败节点和响应"],
                ["stopped", "用户停止", "查看已有数据、重试", "按钮恢复可用"],
            ],
        },
    },
    {
        "title": "11. 结果展示与报告设计",
        "paragraphs": [
            "用户明确质疑过“场景统计、接口明细、趋势分析这些菜单是不是假的”。最终将结果页收敛为三个真实页签：控制层结果、隧道链路结果、原始数据。场景统计、接口明细、趋势分析不再作为独立假菜单，而是控制层结果内部的真实数据区块。",
            "控制层不混入隧道内容，隧道链路也单独展示。这样避免概念混乱，也符合 SDP 产品两层链路的业务结构。"
        ],
        "table": {
            "headers": ["页签", "内容", "说明"],
            "rows": [
                ["控制层结果", "总览、响应时间趋势、并发/TPS 趋势、场景与接口分层统计、接口明细、失败明细、趋势采样", "只展示认证/登录/策略等控制层数据"],
                ["隧道链路结果", "吞吐总览、吞吐趋势、丢包/Jitter 趋势、采样明细、最终汇总", "只展示 iperf3/WireGuard 隧道测试数据"],
                ["原始数据", "summary.json、隧道原始汇总、执行日志", "用于排错和开发核对"],
            ],
        },
    },
    {
        "title": "12. 隧道链路测试设计",
        "paragraphs": [
            "隧道链路测试需求来自 WireGuard 业务访问层。用户希望观察通过隧道的流量大小、丢包率和稳定性，之前通过 iperf3 手工测试。经过讨论，最终选择将 iperf3 作为工具内置能力，而不是完全自研流量发生器。",
            "原因是 iperf3 在 TCP/UDP 吞吐、丢包、Jitter、长时间稳定性方面成熟可靠，自研成本高且容易偏离主要目标。工具负责统一编排、启动、轮询、展示和报告。"
        ],
        "bullets": [
            "隧道链路测试作为执行计划内独立卡片，不依赖下方控制层压测按钮。",
            "远程模式开启时在所选 Agent 上执行；远程关闭时使用本地 Agent 执行。",
            "本地和远程 Agent 都需要能找到 iperf3；Windows 发布目录内置 iperf3.exe 和 DLL。",
            "结果按日志拉取频率追加采样行，最终有汇总行。",
            "结果页单独放在“隧道链路结果”，不混入控制层。",
            "长时间压测要求 Agent 端持续输出/落盘，不在前端积压大量日志，避免统计错误和界面闪动。"
        ],
    },
    {
        "title": "13. GUI/UE 演进",
        "paragraphs": [
            "GUI 从早期 PowerShell WinForms 版本演进到现代化 Web/Tauri 版本。早期问题包括控件遮挡、下拉框过长、语言切换遮盖、端口不可编辑、页面卡死、按钮无响应、结果展示弱、布局滚动过多等。",
            "用户明确希望工具像一个真正的 App，而不是老旧脚本界面。因此后续转向现代化布局：左侧树形菜单、顶部状态条、模块化卡片、结果图表、分层表格和可复制发布目录。"
        ],
        "table": {
            "headers": ["问题", "表现", "调整方向"],
            "rows": [
                ["控件遮挡", "场景下拉、语言下拉、远程地址显示不完整", "重排布局，避免窄区域塞过多输入项"],
                ["页面卡死", "执行压测、写入指标时界面卡住", "异步执行、轮询、终态补拉"],
                ["功能丢失", "切版本后 Agent 管理、执行计划消失", "固定入口 AppShellJmxV5，并在构建脚本校验 marker"],
                ["结果弱", "不像 JMeter 汇总报告", "加入总览表、场景/接口分层、趋势图"],
                ["菜单误导", "假菜单无真实数据", "结果页只保留真实页签，内部展示真实区块"],
            ],
        },
    },
    {
        "title": "14. 便携式交付包设计",
        "paragraphs": [
            "用户在其他系统测试时，单独复制 quic-loader-gui-modern.exe 运行，报错：网络请求失败 http://127.0.0.1:18081/api/local-agent/ensure。原因是 GUI 只是桌面壳，本地模式还需要 quic-agent-manager、quic-remote-agent、quic-loader 等运行时。",
            "因此最新交付方式改为规范的可复制目录。根目录只放主程序 sdp_perfload.exe，依赖进程放 tools，结果输出放 result，辅助脚本放 scripts，配置和日志目录预留。"
        ],
        "code": """发布目录结构：

desktop-windows-amd64
  |
  +-- sdp_perfload.exe
  +-- README.txt
  +-- tools
  |     +-- quic-agent-manager.exe
  |     +-- quic-remote-agent.exe
  |     +-- quic-loader.exe
  |     +-- iperf3.exe
  |     +-- msys-2.0.dll
  |     +-- msys-crypto-3.dll
  |
  +-- result
  |     +-- remote-jobs
  |     +-- exports
  |
  +-- scripts
  |     +-- start.bat
  |     +-- stop-local-runtime.bat
  |
  +-- config
  +-- logs""",
        "bullets": [
            "用户复制整个 desktop-windows-amd64 目录即可使用。",
            "不要只复制 sdp_perfload.exe。",
            "桌面端启动时自动尝试拉起本地 manager/agent。",
            "Tauri 后端支持从 tools 目录查找运行时程序。",
            "导出文件和运行结果应进入 result 目录。"
        ],
    },
    {
        "title": "15. 典型问题与踩坑记录",
        "paragraphs": [
            "项目迭代中遇到大量真实工程问题，这些问题是后续维护和推广时必须保留的经验。下面记录主要问题、原因和处理方式。"
        ],
        "table": {
            "headers": ["问题/报错", "原因", "处理方式"],
            "rows": [
                ["flupke 并发上不去", "JMeter 插件方式难以满足 QUIC 高并发目标", "转为 Go 单独发压器"],
                ["请求参数不正确", "模拟数据与真实 CSV/JMX 字段不一致", "严格从 JMX 和真实用户 CSV 导入"],
                ["invalid character 'ï'", "JSON 文件带 BOM 或编码问题", "场景文件读取兼容 UTF-8 BOM"],
                ["unsupported scenario debug_xxx", "调试场景名未被执行端识别", "调试场景使用 full/scenario_content 路径"],
                ["Client sent HTTP request to HTTPS server", "协议/端口配置不匹配", "调试和执行明确展示目标 host/port 和错误"],
                ["accessPolicy business code 错误", "业务参数/变量/权限状态不满足后端校验", "失败明细展示错误码、请求/响应上下文"],
                ["停止压测无响应", "状态机和 stop 轮询不完整", "加入 stopping 状态和终态拉取"],
                ["结果为空", "summary 落盘延迟或来源不统一", "status.summary > live_summary > summary.json"],
                ["running 重复多行", "轮询日志直接堆叠而非状态更新", "按任务状态快照更新"],
                ["远程 Agent 在线但执行失败", "浏览器直连/CORS/网络/manager proxy 混用", "统一通过 manager proxy 调用"],
                ["health check failed at register", "Agent 注册时 manager 回探失败或地址不正确", "支持手动添加、刷新、诊断"],
                ["Text file busy", "Linux 覆盖正在运行的 agent", "安装脚本改为下载到临时文件、停服务、mv 替换、重启"],
                ["iperf3 not found", "目标机器未安装 iperf3", "Windows 发布包内置 iperf3，远程 Agent health 展示 iperf3 状态"],
                ["隧道结果页闪动", "轮询期间数据键不稳定或空数据覆盖", "使用采样行和最终汇总分开管理"],
                ["start_desktop.bat 旧版本", "入口文件或构建缓存导致旧 AppShell 被打包", "构建脚本校验 AppShellJmxV5 marker 并清理 Vite 缓存"],
                ["文案乱码", "文件编码/PowerShell 输出编码混乱", "统一 UTF-8，修复关键配置文案"],
                ["specstrings_strict.h 缺失", "Windows SDK 10.0.22621.0 不完整", "构建脚本自动选择完整 SDK 10.0.18362.0"],
                ["Couldn't find a .ico icon", "Tauri bundle.icon 为空", "配置 icons/icon.ico"],
                ["WiX light.exe 打包失败", "MSI 打包链对中文路径/环境不稳定", "bundle target 改为 app，先稳定产出 exe"],
                ["单独复制 exe 失败", "缺少 manager/agent/loader 运行时", "生成规范便携目录，tools 存放依赖"],
            ],
        },
    },
    {
        "title": "16. 当前功能清单",
        "paragraphs": [
            "截至当前阶段，工具已经从单一 QUIC 脚本演进为 SDP 性能测试工具。当前功能以内部推广试用为目标，重点在执行链路、结果链路和交付链路可用。"
        ],
        "bullets": [
            "现代化桌面 GUI，主程序名为 sdp_perfload.exe。",
            "接口库：支持 JMX 导入、接口编辑、Body 格式化、响应变量配置。",
            "场景编排：支持创建场景、添加接口、排序、依赖和变量绑定。",
            "接口调试：支持按场景上游依赖执行，展示请求报文、响应报文和变量提取。",
            "执行计划：支持本地/远程模式、场景勾选、并发、时长、日志拉取频率。",
            "远程 Agent：支持手动添加、刷新状态、诊断、版本号、iperf3 状态。",
            "分布式执行：支持多 Agent 选择和分压比例配置。",
            "控制层结果：总览、响应时间趋势、并发/TPS 趋势、场景与接口分层统计、失败明细。",
            "隧道链路结果：吞吐、丢包、Jitter、采样明细、最终汇总。",
            "原始数据：summary.json、隧道原始汇总、执行日志。",
            "历史任务和导出报告：支持 CSV/JSON/HTML 方向的报告闭环。",
            "发布目录：可复制 desktop-windows-amd64 整个目录到其他 Windows 机器使用。"
        ],
    },
    {
        "title": "17. 当前交付目录与主要文件",
        "paragraphs": [
            "当前项目主要代码和交付文件如下。后续维护时，应优先确认这些入口没有退化。"
        ],
        "table": {
            "headers": ["路径", "作用"],
            "rows": [
                ["gui-modern/src/AppShellJmxV5.tsx", "当前桌面 GUI 主入口，包含接口、场景、执行、结果、Agent 管理等主要页面"],
                ["gui-modern/src/main.tsx", "前端入口，应指向 AppShellJmxV5"],
                ["gui-modern/src-tauri/src/main.rs", "Tauri 后端命令，负责本地 manager/agent 自启动、导出文件等"],
                ["cmd/quic-loader/main.go", "控制层压测执行器"],
                ["cmd/quic-remote-agent/main.go", "本地/远程执行端 Agent，提供 run/tunnel API"],
                ["cmd/quic-agent-manager/main.go", "Agent 管理与代理层，提供注册、刷新、部署脚本、历史任务等 API"],
                ["scripts/build_desktop.ps1", "桌面发布构建脚本，生成 dist/desktop-windows-amd64"],
                ["scripts/desktop_env.ps1", "加载 VS/SDK 构建环境，规避 Windows SDK 不完整问题"],
                ["dist/desktop-windows-amd64", "当前可复制发布目录"],
                ["docs", "阶段验收文档和本建设历史文档"],
            ],
        },
    },
    {
        "title": "18. 验收口径",
        "paragraphs": [
            "阶段性验收不以绝对 TPS 数值为唯一标准，而以流程稳定可复现为核心。因为性能指标会受服务器限制、账号状态、连接数上限、网络环境和业务策略影响。"
        ],
        "bullets": [
            "关闭远程模式，本地执行控制层压测，能自动启动本地运行时，能获得 jobId，能停止，能显示结果。",
            "开启远程模式，选择在线 Agent，能启动、轮询、停止，错误时显示节点和 HTTP/网络信息。",
            "勾选场景后，实际执行接口必须与场景内容一致。",
            "接口调试只请求一次，并展示结构化请求/响应，不伪装成压测。",
            "结果页必须有真实数据来源，不再出现假菜单。",
            "隧道链路测试能单独启动，不依赖控制层压测。",
            "导出报告前做空数据校验，不生成空报告。",
            "发布目录复制到新机器后，运行 sdp_perfload.exe 可直接使用本地模式。"
        ],
    },
    {
        "title": "19. 后续优化建议",
        "paragraphs": [
            "工具已经具备内部推广试用基础，但要达到更成熟的平台级工具，还需要继续补齐稳定性、可观测性和可维护性。"
        ],
        "table": {
            "headers": ["优先级", "方向", "建议"],
            "rows": [
                ["P0", "执行可靠性", "继续做端到端冒烟脚本，覆盖本地控制层、远程控制层、本地隧道、远程隧道、停止流程"],
                ["P0", "错误可诊断", "业务错误码建立字典，失败明细展示请求、响应、变量上下文"],
                ["P1", "报告质量", "HTML 报告加入图表、场景层级、Agent 层级、隧道采样表"],
                ["P1", "长稳压测", "Agent 端结果分片落盘，前端只取窗口数据和聚合数据"],
                ["P1", "发布升级", "增加版本检查、自动覆盖安装、升级说明"],
                ["P2", "权限与安全", "远程 Agent 增加 token 或访问控制，避免裸 HTTP 被误调用"],
                ["P2", "项目模板", "支持不同项目的接口库/场景模板导入导出"],
                ["P2", "自动化验收", "把真实环境冒烟步骤做成一键验收脚本"],
            ],
        },
    },
]


def build_markdown() -> str:
    lines: list[str] = []
    lines.append("# SDP 压测工具建设历史与需求设计素材")
    lines.append("")
    lines.append(f"生成日期：{today()}")
    lines.append("")
    lines.append("本文档根据项目长期需求沟通、设计讨论、实现迭代、问题排查和当前代码状态整理，用作 Word 方案、项目复盘、内部推广说明和后续维护交接素材。")
    lines.append("")
    for sec in SECTIONS:
        lines.append(f"## {sec['title']}")
        lines.append("")
        for p in sec.get("paragraphs", []):
            lines.append(p)
            lines.append("")
        if "bullets" in sec:
            for b in sec["bullets"]:
                lines.append(f"- {b}")
            lines.append("")
        if "code" in sec:
            lines.append("```text")
            lines.append(sec["code"])
            lines.append("```")
            lines.append("")
        if "table" in sec:
            table = sec["table"]
            headers = table["headers"]
            lines.append("| " + " | ".join(headers) + " |")
            lines.append("| " + " | ".join(["---"] * len(headers)) + " |")
            for row in table["rows"]:
                safe = [str(cell).replace("\n", "<br>") for cell in row]
                lines.append("| " + " | ".join(safe) + " |")
            lines.append("")
    return "\n".join(lines)


def configure_doc(doc: Document) -> None:
    section = doc.sections[0]
    section.top_margin = Cm(1.8)
    section.bottom_margin = Cm(1.8)
    section.left_margin = Cm(2.0)
    section.right_margin = Cm(2.0)

    styles = doc.styles
    normal = styles["Normal"]
    normal.font.name = "Microsoft YaHei"
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
    normal.font.size = Pt(10.5)

    for style_name, size in [("Title", 20), ("Heading 1", 15), ("Heading 2", 13)]:
        style = styles[style_name]
        style.font.name = "Microsoft YaHei"
        style._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
        style.font.size = Pt(size)


def build_docx() -> None:
    DOCS.mkdir(parents=True, exist_ok=True)
    doc = Document()
    configure_doc(doc)

    title = doc.add_paragraph()
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = title.add_run("SDP 压测工具建设历史与需求设计素材")
    run.bold = True
    run.font.name = "Microsoft YaHei"
    run._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
    run.font.size = Pt(22)

    subtitle = doc.add_paragraph()
    subtitle.alignment = WD_ALIGN_PARAGRAPH.CENTER
    subtitle.add_run(f"生成日期：{today()}").font.size = Pt(10)

    doc.add_paragraph(
        "本文档根据项目长期需求沟通、设计讨论、实现迭代、问题排查和当前代码状态整理，"
        "用作 Word 方案、项目复盘、内部推广说明和后续维护交接素材。"
    )
    doc.add_paragraph()

    toc = doc.add_paragraph()
    toc.add_run("目录").bold = True
    for sec in SECTIONS:
        doc.add_paragraph(sec["title"], style="List Number")
    doc.add_page_break()

    for sec in SECTIONS:
        doc.add_heading(sec["title"], level=1)
        for p in sec.get("paragraphs", []):
            doc.add_paragraph(p)
        if "bullets" in sec:
            add_bullets(doc, sec["bullets"])
        if "code" in sec:
            add_code_block(doc, sec["code"])
        if "table" in sec:
            table = sec["table"]
            add_table(doc, table["headers"], table["rows"])

    doc.add_heading("20. 附录：推荐交付说明", level=1)
    doc.add_paragraph("对测试组交付时，建议压缩并分发整个 dist/desktop-windows-amd64 目录。用户只需要运行根目录 sdp_perfload.exe。")
    add_code_block(
        doc,
        "交付命令参考：\n"
        "1. 执行 scripts/build_desktop.ps1 生成发布目录\n"
        "2. 压缩 dist/desktop-windows-amd64\n"
        "3. 在目标 Windows 机器解压\n"
        "4. 运行 sdp_perfload.exe\n"
        "5. 如需停止本地运行时，可执行 scripts/stop-local-runtime.bat",
    )

    doc.save(DOCX_PATH)


def main() -> None:
    DOCS.mkdir(parents=True, exist_ok=True)
    MD_PATH.write_text(build_markdown(), encoding="utf-8")
    build_docx()
    print(f"wrote markdown: {MD_PATH}")
    print(f"wrote docx: {DOCX_PATH}")


if __name__ == "__main__":
    main()
