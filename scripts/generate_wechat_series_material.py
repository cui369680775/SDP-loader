from __future__ import annotations

from pathlib import Path
from datetime import datetime

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt


ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / "docs"
MD_PATH = DOCS / "SDP压测工具公众号系列写作素材库.md"
DOCX_PATH = DOCS / "SDP压测工具公众号系列写作素材库.docx"


def now_date() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def table_md(headers: list[str], rows: list[list[str]]) -> str:
    out = []
    out.append("| " + " | ".join(headers) + " |")
    out.append("| " + " | ".join(["---"] * len(headers)) + " |")
    for row in rows:
        out.append("| " + " | ".join(str(x).replace("\n", "<br>") for x in row) + " |")
    return "\n".join(out)


def build_markdown() -> str:
    lines: list[str] = []
    a = lines.append

    a("# SDP 压测工具公众号系列写作素材库")
    a("")
    a(f"生成日期：{now_date()}")
    a("")
    a("这份文档不是交付说明，也不是需求规格。它是为了写公众号长篇系列准备的素材库。")
    a("")
    a("它保留工程真实感，保留反复沟通、走错路、报错、返工、决策、验证、再返工的过程。公众号文章最有价值的地方，不是说我们做了一个工具，而是把一个性能测试工具从一个 JMX 脚本，一点点磨成可复制交付的内部产品。")
    a("")
    a("写作时可以把它当成素材池。不要一次全塞进文章里，建议拆成 6 到 10 篇系列长文。")
    a("")

    a("## 1. 系列主线，一句话概括")
    a("")
    a("这个系列可以讲一个非常具体的故事：")
    a("")
    a("> 我们一开始只是想解决一个 QUIC 压测并发上不去的问题，后来发现真正难的不是发请求，而是把真实业务链路、测试数据、变量依赖、远程执行、结果展示、隧道流量和桌面交付全部串起来。最后，它从一个 JMeter 脚本，变成了一个 SDP 零信任性能测试工具。")
    a("")
    a("这个主线的好处是，它不是抽象地讲 AI 编程，也不是泛泛地讲低代码工具，而是一个真实工程过程。里面有产品判断，有技术选择，有用户反馈，有报错，有崩溃，也有最后能跑起来的东西。")
    a("")

    a("## 2. 公众号系列建议标题")
    a("")
    title_rows = [
        ["系列总标题", "我用 Codex 和一个测试工程师，把一个 JMeter 脚本磨成了内部性能测试平台"],
        ["第 1 篇", "故事是从一个并发上不去的 QUIC 压测脚本开始的"],
        ["第 2 篇", "真正难的不是发请求，是别把业务参数编错"],
        ["第 3 篇", "我以为做个 GUI 就行，结果被用户连续打回十几次"],
        ["第 4 篇", "接口库、场景、变量传递，一个压测工具最容易被低估的部分"],
        ["第 5 篇", "远程 Agent 这件事，比我想象中更接近一个小型平台"],
        ["第 6 篇", "结果为空、按钮转圈、停止无响应，性能工具最怕的是假可用"],
        ["第 7 篇", "从 QUIC 到 WireGuard，控制层之外还有一条隧道链路"],
        ["第 8 篇", "最后一个坑，单独复制 exe 到新机器，直接炸了"],
        ["复盘篇", "做一个内部工具，最重要的不是功能多，而是别让使用者替你填坑"],
    ]
    a(table_md(["类型", "标题候选"], title_rows))
    a("")

    a("## 3. 建议的文章结构")
    a("")
    a("这个系列不要写成技术说明书。更好的结构是每篇都有一个具体的现场。比如一个报错、一张截图、用户一句不满、一次构建失败。然后从这个现场展开，讲背后的技术和产品判断。")
    a("")
    structure_rows = [
        ["开头", "从一个具体场景切入，比如用户截图里一句 Failed to fetch，或者一句 你这是偷懒啊"],
        ["冲突", "说明这个问题为什么不是简单 bug，而是产品设计或工程边界没想清楚"],
        ["拆解", "把问题拆成业务、技术、交互、交付几个层面"],
        ["转折", "讲一次方案调整，比如从 PowerShell GUI 切到 Tauri，或从 SSH 部署切到 curl 安装"],
        ["落地", "给出最后的实现方式、目录结构、状态机、流程图或关键代码思路"],
        ["复盘", "写出这次踩坑带来的方法论，不要只写成功经验"],
    ]
    a(table_md(["段落功能", "写法"], structure_rows))
    a("")

    a("## 4. 开篇素材，几个可以直接改写的入口")
    a("")
    a("### 开篇 1，从失败截图开始")
    a("")
    a("> 我把刚编译出来的桌面程序复制到另一台机器上，双击。")
    a("")
    a("> 页面倒是起来了。")
    a("")
    a("> 但是第一条黄底提示直接把我拉回现实：网络请求失败，http://127.0.0.1:18081/api/local-agent/ensure。")
    a("")
    a("> 这句话翻译成人话就是，你以为你复制了一个软件，其实你只复制了一个壳。真正干活的 manager、agent、loader，一个都没带过去。")
    a("")
    a("这个开头适合写第 8 篇，主题是交付。")
    a("")
    a("### 开篇 2，从用户的一句质疑开始")
    a("")
    a("> 做到一半的时候，用户突然问了一句，我看有场景统计、接口明细、趋势分析这些菜单，都是假的吗？")
    a("")
    a("> 这句话挺刺耳。")
    a("")
    a("> 但它是对的。")
    a("")
    a("> 一个性能测试工具最危险的地方，不是功能少，而是页面上看起来什么都有，点进去却没有真实数据。")
    a("")
    a("这个开头适合写结果展示和产品可用性。")
    a("")
    a("### 开篇 3，从 JMeter 的边界开始")
    a("")
    a("> 一开始我们没有想做平台。")
    a("")
    a("> 用户手里已经有 JMeter 脚本，也已经用 flupke-0.6.jar 把 QUIC 请求代理出来了。理论上看，只要继续加线程、调参数、扩机器，就应该能压上去。")
    a("")
    a("> 但现实是，并发上不去。")
    a("")
    a("> 然后问题开始变得不再像一个 JMeter 问题。")
    a("")
    a("这个开头适合写整个系列第一篇。")
    a("")

    a("## 5. 最初需求现场")
    a("")
    a("用户最开始给出的业务背景非常清楚：零信任产品分两层。控制层使用 QUIC 协议做认证请求，业务访问层使用 WireGuard 作为隧道链路进行数据通讯。")
    a("")
    a("当时已经做到的是 QUIC 请求。压测目标也是 QUIC 协议。JMeter 脚本用 flupke-0.6.jar 代理生成 QUIC 请求，但并发请求不理想，并发量无法提升。WireGuard 部分怎么模拟多并发请求，也还没有方案。")
    a("")
    a("这就是整个项目的原点。它不是做一个漂亮页面，也不是做一个通用压测平台，而是解决两个真实问题：")
    a("")
    a("- 控制层，如何绕开 JMeter/flupke 的并发瓶颈，按真实业务链路发压。")
    a("- 业务访问层，如何把 WireGuard 隧道里的吞吐、丢包、稳定性纳入压测工具。")
    a("")
    a("可以用在文章里的判断：")
    a("")
    a("> 很多内部工具一开始都不是产品。它们只是一个疼点。这个疼点如果足够具体、足够频繁、足够影响团队效率，才会慢慢长成产品。")
    a("")

    a("## 6. 需求演进时间线，适合做长图")
    a("")
    timeline_rows = [
        ["阶段", "用户原始诉求/反馈", "背后暴露的问题", "最后形成的设计"],
        ["控制层起点", "先解决 QUIC 控制层问题", "JMeter/flupke 并发能力不足", "Go 单独发压器"],
        ["真实数据", "提示请求参数不正确，说明模拟数据有问题，不要凭空造", "业务接口不是 mock API，后端有严格校验", "从 JMX 和真实 CSV 导入接口与用户数据"],
        ["GUI 初版", "端口不能点、页面遮挡、下拉框显示不出来", "脚本式 GUI 很难支撑复杂产品", "转向现代化 Web/Tauri 桌面端"],
        ["结果页", "性能指标展示不优化，参考 JMeter", "压测工具没有结果页就没有信任感", "总览表、接口明细、趋势图"],
        ["场景设计", "接口集合才是场景，不要都放一个页面里", "接口、场景、执行参数边界混乱", "接口库、场景编排、执行计划分层"],
        ["变量依赖", "接口 1 返回 token，接口 2/3 需要带 token", "压测不是孤立请求，是真实业务链路", "提取变量、变量绑定、自动推断"],
        ["远程执行", "Linux 上启动监听，GUI 远程执行压测", "本机 GUI 不应该承担真实压力", "manager + remote-agent"],
        ["部署策略", "SSH 私钥不靠谱，GUI 启动 HTTP 服务给 curl 下载链接", "生产环境部署权限有限", "curl 安装脚本 + Agent 注册"],
        ["隧道链路", "WireGuard 隧道需要看流量、丢包、稳定性", "控制层之外还有数据面", "集成 iperf3"],
        ["交付包", "单独复制 exe 到其他系统报错", "桌面壳和执行运行时没有一起交付", "规范发布目录，sdp_perfload.exe + tools/result/scripts"],
    ]
    a(table_md(timeline_rows[0], timeline_rows[1:]))
    a("")

    a("## 7. 真实报错素材库")
    a("")
    a("下面这些报错非常适合公众号使用。它们能让文章从抽象经验变成真实现场。建议每篇文章挑 1 到 3 个，不要一次全放。")
    a("")
    error_blocks = [
        ("PowerShell GUI 控件计算错误", "Method invocation failed because [System.Object[]] does not contain a method named 'op_Subtraction'.\nAt D:\\性能脚本优化\\quic-loader\\quic-loader-gui-v2.ps1:69 char:1\n+ $btnCsv.Location = New-Object System.Drawing.Point(740, $y - 1)"),
        ("场景文件 BOM/编码错误", "[ERR] load scenario-file failed: invalid character 'ï' looking for beginning of value\n[ERR] exit status 2\n\n执行失败, ExitCode=1"),
        ("调试场景名不被执行端支持", "[ERR] invalid config: unsupported scenario: debug_1776990448960"),
        ("协议配置错误", "Status: 400 | Time: 09:59:52\n\nClient sent an HTTP request to an HTTPS server."),
        ("远程 Agent 启动失败，JSON 格式问题", "[ERR] 启动失败 | 节点: agent-201 | HTTP: 400 | {\"error\":\"invalid json\"}"),
        ("远程 Agent 网络超时", "[ERR] 启动失败 | 节点: agent-201 | HTTP: 502 | Post \"http://192.168.91.201:18080/api/run/start\": dial tcp 192.168.91.201:18080: connectex: A connection attempt failed because the connected party did not properly respond after a period of time"),
        ("Linux 覆盖安装 Text file busy", "Warning: Failed to create the file quic-remote-agent: 文本文件忙\ncurl: (23) Failure writing output to destination"),
        ("隧道测试本地缺 iperf3", "[ERR] 启动失败: 节点请求失败：http://127.0.0.1:18080/api/tunnel/iperf3/start，HTTP 500，{\"error\":\"iperf3 start failed: exec: \\\"iperf3\\\": executable file not found in %PATH%\"}"),
        ("Windows SDK 头文件缺失", "fatal error C1083: 无法打开包括文件: “specstrings_strict.h”: No such file or directory"),
        ("Tauri 缺图标", "failed to bundle project `Couldn't find a .ico icon`"),
        ("WiX MSI 打包失败", "failed to bundle project `failed to run C:\\Users\\Administrator\\AppData\\Local\\tauri\\WixTools314\\light.exe`"),
        ("只复制 GUI exe 的交付错误", "网络请求失败：http://127.0.0.1:18081/api/local-agent/ensure。请确认 quic-agent-manager 已启动且当前桌面端可访问。原始错误：Failed to fetch"),
    ]
    for title, block in error_blocks:
        a(f"### {title}")
        a("")
        a("```text")
        a(block)
        a("```")
        a("")
        a("可写作角度：这个报错不是孤立 bug，它对应一个没有想清楚的边界。比如编码、协议、部署、打包、运行时依赖、生产环境权限。")
        a("")

    a("## 8. 关键对话转折素材")
    a("")
    dialogue_rows = [
        ["别的瞎搞，我的目标是这个工具能在测试组内使用", "不要为了功能炫技偏离主目标", "这是内部工具最重要的约束，先能用，再好看"],
        ["你别见了芝麻丢了西瓜，测试执行都没了", "UI 重构不能损坏核心链路", "很多工具不是死在技术难点，而是死在重构回退"],
        ["点击上传调试 CSV 没有反应啊，你到底自测没有啊", "用户对自测缺失极其敏感", "任何工具只要进入使用者手里，假按钮都会立刻暴露"],
        ["你这是偷懒啊，调试不是压测", "功能语义不清", "调试是验证单次请求和变量，不是小号压测"],
        ["我看有场景统计、接口明细、趋势分析这些菜单，都是假的吗？", "页面信息架构虚假", "不要用看起来很专业的菜单掩盖没有数据"],
        ["GUI 我期望能够现代化，不要当前这种看着比较老", "内部工具也需要体验", "丑不是原罪，不可信才是"],
        ["SSH 私钥这种不靠谱", "生产环境部署权限现实", "方案不能只在开发机上优雅，要能过生产环境这一关"],
        ["我使用 start_desktop.bat 编译出来的版本是旧的", "构建链不可信", "如果构建不能保证打包的是当前版本，所有修复都等于没修"],
        ["我把 exe 复制到其他系统，报错了", "交付不是编译成功", "真正的交付，是对方把目录拿走也能跑"],
    ]
    a(table_md(["用户反馈", "潜台词", "文章里可以怎么写"], dialogue_rows))
    a("")

    a("## 9. 截图素材清单")
    a("")
    a("下面这些建议补截图。公众号长篇里，截图不只是证明你做过，还能承担叙事节奏。每篇文章可以放 3 到 6 张。")
    a("")
    screenshot_rows = [
        ["截图编号", "建议截图内容", "放在哪篇", "配图说明"],
        ["图 1", "最初 JMeter JMX 或 flupke-0.6.jar 所在 lib 目录", "第 1 篇", "故事从一个已有脚本开始，而不是从零开始"],
        ["图 2", "用户提供的 sample-users.csv 或用户数据 CSV 字段局部打码截图", "第 2 篇", "真实数据比模拟请求更重要"],
        ["图 3", "旧 PowerShell GUI 控件遮挡或报错截图", "第 3 篇", "GUI 不是堆控件"],
        ["图 4", "现代化 Tauri GUI 首页/执行计划页", "第 3 篇", "从脚本面板到应用界面"],
        ["图 5", "接口库编辑页，Body JSON 格式化和提取变量", "第 4 篇", "接口模板是场景编排的基础"],
        ["图 6", "场景编排页，接口顺序和变量绑定", "第 4 篇", "登录链路不是单接口，而是一串依赖"],
        ["图 7", "接口调试结果，展示请求报文/响应报文/提取变量", "第 4 篇", "调试要帮人看到上下游变量是否真的传过去"],
        ["图 8", "Agent 管理页，显示 Agent 名称、状态、版本、iperf3", "第 5 篇", "远程压测端变成了可管理资源"],
        ["图 9", "Linux curl 安装命令和 systemd 服务状态", "第 5 篇", "生产环境更喜欢简单可复制的部署方式"],
        ["图 10", "执行计划顶部状态条，任务 ID、耗时、运行状态", "第 6 篇", "性能测试最怕开始了却不知道它在干什么"],
        ["图 11", "结果展示，控制层结果页总览和趋势图", "第 6 篇", "结果页不是装饰，是信任来源"],
        ["图 12", "隧道链路结果页，吞吐趋势和采样表", "第 7 篇", "WireGuard 隧道测试独立于控制层"],
        ["图 13", "Windows SDK specstrings_strict.h 构建失败终端截图", "第 8 篇", "交付前最后一公里常常是环境坑"],
        ["图 14", "最终 dist/desktop-windows-amd64 目录结构", "第 8 篇", "真正可复制的交付包应该长这样"],
        ["图 15", "单独复制 exe 后 Failed to fetch 的黄底提示", "第 8 篇", "一个截图解释为什么交付不能只给 exe"],
    ]
    a(table_md(["截图编号", "建议截图内容", "放在哪篇", "配图说明"], screenshot_rows))
    a("")

    a("## 10. 可以单独成文的工程故事")
    a("")
    story_rows = [
        ["故事", "冲突", "技术内容", "文章价值"],
        ["JMeter 到 Go 发压器", "已有工具不够用，要不要继续补插件", "QUIC 请求、并发模型、JMeter 限制", "讲清楚为什么工具选型要看目标而不是熟悉度"],
        ["真实参数校验", "请求发出去了但后端不认", "CSV 字段、JMX body、变量占位", "讲性能测试不是 mock，真实业务校验会惩罚想当然"],
        ["GUI 被连续打回", "页面有功能但不好用", "WinForms/PowerShell/Tauri、布局、状态条", "讲内部工具也需要产品体验"],
        ["调试不是压测", "为了省事复用压测流程，结果语义错了", "单次请求、上游依赖、变量提取", "讲功能复用不能破坏用户心智"],
        ["远程 Agent", "本机 GUI 不能承担真实压力", "manager、agent、proxy、注册、刷新", "讲小工具为什么会长出平台架构"],
        ["结果为空", "跑完了却看不到结果", "summary 落盘、轮询频率、结果来源优先级", "讲可观测性是性能工具的生命线"],
        ["WireGuard 隧道测试", "控制层压测不等于业务链路稳定", "iperf3、TCP/UDP、吞吐、丢包、Jitter", "讲压测要分清控制面和数据面"],
        ["桌面交付", "exe 在开发机能跑，换机器就炸", "Tauri、运行时依赖、便携目录", "讲交付不是 build success，而是别人拿走能用"],
    ]
    a(table_md(["故事", "冲突", "技术内容", "文章价值"], story_rows))
    a("")

    a("## 11. 第 1 篇详细素材，故事从 QUIC 并发上不去开始")
    a("")
    a("这一篇建议不要急着展示最终工具，而是从一个很小的卡点开始。")
    a("")
    a("素材要点：")
    a("")
    a("- 用户有 JMX，不是没有方案。")
    a("- flupke-0.6.jar 已经能代理生成 QUIC 请求，不是完全不会发。")
    a("- 问题是并发请求不理想，并发量无法提升。")
    a("- WireGuard 隧道链路还没有自动化方案。")
    a("- 这个时候有两个选择，继续写 JMeter 插件，或者单独做发压器。")
    a("- 最终选择单独发压器，因为长期目标不是跑一次，而是给测试组内部长期使用。")
    a("")
    a("可用段落：")
    a("")
    a("> 当时最诱人的方案其实是继续修 JMeter。因为已有 JMX，已有 CSV，已有 flupke jar，继续往下补，看起来路径最短。")
    a("")
    a("> 但路径最短不等于最后能到。")
    a("")
    a("> 用户真正要的不是这个脚本明天能不能再跑一次，而是测试组以后能不能自己配置接口、配置服务地址、配置场景、配置并发，然后在本地或远程压测机上稳定执行。")
    a("")
    a("> 这时候问题就变了。它不再是一个 JMeter 插件问题，而是一个性能测试工具的问题。")
    a("")

    a("## 12. 第 2 篇详细素材，真实业务参数比发请求更难")
    a("")
    a("这一篇可以围绕用户那句“不要凭空造，后端是有校验的”展开。")
    a("")
    a("真实素材：")
    a("")
    a("```text")
    a("提示请求参数不正确，说明是模拟数据有问题，你可以参考之前的csv字段和数据，不要凭空造，后端是有校验的")
    a("```")
    a("")
    a("这一句非常适合做文章核心。因为很多人写压测脚本的第一反应是构造 JSON，但真实业务系统里，字段、用户状态、密码、token、preTicket、权限策略都可能被校验。")
    a("")
    a("可展开的技术点：")
    a("")
    a("- CSV 用户数据来自管理平台已有账户。")
    a("- 密码大多是默认密码 Trusfort@20151010。")
    a("- 账户必须是启动并且永久账户。")
    a("- 连接数达到系统上限时，是正常限制，不应误判为脚本失败。")
    a("- 请求 body 里的变量哪些来自 CSV，哪些来自上游响应，必须梳理清楚。")
    a("")
    a("可用段落：")
    a("")
    a("> 这件事给我最大的提醒是，性能测试从来不是把 HTTP 包发出去就完了。")
    a("")
    a("> 尤其是登录链路。")
    a("")
    a("> authInfo、mfa、login、accessPolicy，每一步看起来都是一个接口，但它们背后其实是一条业务状态机。上一步没拿到 preTicket，下一步 login 就会错。login 没拿到 token，accessPolicy 就会错。CSV 里的用户状态不对，前面都对，最后还是错。")
    a("")

    a("## 13. 第 3 篇详细素材，GUI 不是把控件堆上去")
    a("")
    a("这一篇冲突很强，因为用户连续反馈了很多 GUI 问题。")
    a("")
    gui_feedback = [
        "端口不能点，不能修改。",
        "页面做成可选语言，默认中文。",
        "场景下拉和语言下拉，都是框太长，被遮盖。",
        "路径有乱码。",
        "执行结果期望像 JMeter 一样看到性能数据。",
        "性能指标展示不优化，参考 JMeter。",
        "执行压测的时候界面会卡死。",
        "停止压测没有响应。",
        "整体布局体验还是不好，需要重新设计。",
        "GUI 我期望能够现代化，不要用当前这种看着比较老。",
    ]
    for item in gui_feedback:
        a(f"- {item}")
    a("")
    a("这一篇可以写出一个内部工具常见误区：开发者觉得能点就行，用户要的是能长期使用。")
    a("")
    a("可用段落：")
    a("")
    a("> 我一开始对 GUI 的理解太简单了。")
    a("")
    a("> 觉得把 IP、端口、并发数、CSV、开始按钮摆出来，用户能点，就算有界面了。")
    a("")
    a("> 但用户不是这么看的。用户看到的是下拉框被遮挡，按钮点了没反应，结果区没有指标，路径还乱码。")
    a("")
    a("> 这不是审美问题，这是信任问题。")
    a("")

    a("## 14. 第 4 篇详细素材，接口库、场景和变量")
    a("")
    a("这一篇适合讲整个工具的产品模型。用户明确指出，接口应该先配置成接口库，多个接口组合成场景，场景再放到执行计划里配置压测参数。")
    a("")
    a("可画流程图：")
    a("")
    a("```text")
    a("接口库")
    a("  |")
    a("  |-- authInfo")
    a("  |-- mfa       提取 preTicket")
    a("  |-- login     使用 preTicket，提取 token")
    a("  |-- accessPolicy 使用 token")
    a("  |")
    a("  v")
    a("场景：登录场景")
    a("  authInfo -> mfa -> login -> accessPolicy")
    a("  |")
    a("  v")
    a("执行计划")
    a("  并发 / 时长 / Agent / 拉取频率")
    a("```")
    a("")
    a("可用段落：")
    a("")
    a("> 最后我们把模型拆成了三层。")
    a("")
    a("> 接口库只关心这个接口长什么样。")
    a("")
    a("> 场景只关心这些接口怎么串起来。")
    a("")
    a("> 执行计划只关心这条链路要怎么压。")
    a("")
    a("> 这三个东西一拆开，页面才开始变得像一个工具，而不是一张越填越乱的配置表。")
    a("")

    a("## 15. 第 5 篇详细素材，远程 Agent")
    a("")
    a("远程 Agent 这部分可以写成一个小型平台化故事。最开始只是想在 Linux 压测机上跑，后来引出了部署、注册、刷新、诊断、版本号、分压比例、安装命令、服务状态等一整套东西。")
    a("")
    a("关键冲突：")
    a("")
    a("- SSH 私钥在实际生产环境不靠谱。")
    a("- 让用户手动下载二进制也麻烦。")
    a("- GUI 可以启动 HTTP 服务，给出 curl 下载链接。")
    a("- Agent 安装后要能回到 GUI 列表里，并显示在线状态。")
    a("- 在线不代表可执行，还要能 proxy start。")
    a("")
    a("可用段落：")
    a("")
    a("> 远程 Agent 这个需求，一开始听起来就是，Linux 上起个监听，GUI 连过去执行一下。")
    a("")
    a("> 但一落到真实测试环境，就没有这么简单。")
    a("")
    a("> 你不能假设测试组有 SSH 私钥，不能假设每台机器都有 Go 环境，不能假设端口一定通，也不能假设 Agent 显示在线就真的能发压。")
    a("")
    a("> 所以这个功能最后长成了一个小型管理面。")
    a("")

    a("## 16. 第 6 篇详细素材，结果为空比执行失败更糟糕")
    a("")
    a("这一篇可以围绕执行状态机和结果页展开。")
    a("")
    a("典型反馈：")
    a("")
    a("- 点击开始压测没有响应。")
    a("- 运行状态栏展示不完整。")
    a("- 执行完成后结果展示没有数据。")
    a("- 页面显示多条 running。")
    a("- 按钮一直转圈，既定压测时长过了也不停止。")
    a("- 结果页里有场景统计、接口明细、趋势分析，但用户质疑是不是假的。")
    a("")
    a("最终状态机：")
    a("")
    a("```text")
    a("idle -> starting -> running -> stopping -> done")
    a("                                      -> failed")
    a("                                      -> stopped")
    a("```")
    a("")
    a("可用段落：")
    a("")
    a("> 做性能工具的时候，有一种失败比报错更糟糕。")
    a("")
    a("> 报错至少告诉你它死了。")
    a("")
    a("> 更糟糕的是，它看起来还活着，按钮还在转，日志还在刷 running，但是结果页是空的。")
    a("")
    a("> 用户不知道任务到底有没有跑，不知道压力有没有打上去，不知道结果是不是丢了。")
    a("")
    a("> 到这个时候，工具就已经失去信任了。")
    a("")

    a("## 17. 第 7 篇详细素材，WireGuard 隧道和 iperf3")
    a("")
    a("这一篇要讲清楚控制层和业务访问层的区别。")
    a("")
    a("控制层压测能回答：认证、登录、访问策略这条链路能承受多少请求。")
    a("")
    a("隧道链路测试回答的是：通过 WireGuard 隧道的实际业务流量吞吐、丢包、Jitter、稳定性怎么样。")
    a("")
    a("技术决策：")
    a("")
    a("- 不自研流量发生器。")
    a("- 引入 iperf3。")
    a("- 工具负责启动、停止、轮询、表格和图表展示。")
    a("- Windows 发布包内置 iperf3.exe 和 DLL。")
    a("- Linux Agent 支持安装/更新时携带或使用系统 iperf3。")
    a("")
    a("可用段落：")
    a("")
    a("> 这个需求把事情又往前推了一步。")
    a("")
    a("> 因为零信任产品不是只有登录。")
    a("")
    a("> 登录成功以后，真正的业务流量是要过隧道的。控制层跑得再漂亮，如果 WireGuard 隧道吞吐上不去、UDP 丢包高、长时间 jitter 抖得厉害，业务侧一样会觉得系统不稳。")
    a("")

    a("## 18. 第 8 篇详细素材，最后一公里是交付")
    a("")
    a("这一篇可以从最新截图开始。用户把 quic-loader-gui-modern.exe 复制到其他系统，页面提示 Failed to fetch。")
    a("")
    a("这个问题非常适合收尾，因为它说明开发机上能跑和可交付是两回事。")
    a("")
    a("最后目录：")
    a("")
    a("```text")
    a("desktop-windows-amd64")
    a("  sdp_perfload.exe")
    a("  README.txt")
    a("  tools")
    a("    quic-agent-manager.exe")
    a("    quic-remote-agent.exe")
    a("    quic-loader.exe")
    a("    iperf3.exe")
    a("    msys-2.0.dll")
    a("    msys-crypto-3.dll")
    a("  result")
    a("  scripts")
    a("    start.bat")
    a("    stop-local-runtime.bat")
    a("  config")
    a("  logs")
    a("```")
    a("")
    a("可用段落：")
    a("")
    a("> 这也是我觉得最值得写的一坑。")
    a("")
    a("> 因为它太真实了。")
    a("")
    a("> 构建成功了，exe 有了，在开发机上也能跑。你以为事情结束了。")
    a("")
    a("> 结果用户把 exe 复制到另一台机器，直接 Failed to fetch。")
    a("")
    a("> 那一刻才发现，我们交付出去的不是一个工具，只是一个入口。真正的运行时都还躺在开发目录里。")
    a("")

    a("## 19. 适合文章里放的技术流程图")
    a("")
    a("### 控制层执行流程")
    a("")
    a("```text")
    a("用户配置执行计划")
    a("  -> 选择场景")
    a("  -> 快照接口和变量绑定")
    a("  -> 生成 scenario_content")
    a("  -> GUI 调用 manager")
    a("  -> manager 代理到 local/remote agent")
    a("  -> agent 启动 quic-loader")
    a("  -> quic-loader 执行业务链路")
    a("  -> agent 持续返回 status/live summary")
    a("  -> GUI 按日志拉取频率刷新结果")
    a("  -> done 后补拉 final summary")
    a("```")
    a("")
    a("### 隧道链路测试流程")
    a("")
    a("```text")
    a("用户开启隧道链路测试")
    a("  -> 选择本地或远程 Agent")
    a("  -> 配置 iperf3 参数")
    a("  -> agent 启动 iperf3")
    a("  -> 按间隔输出 json-stream")
    a("  -> GUI 每次拉取追加一行采样")
    a("  -> 图表展示吞吐、丢包、Jitter")
    a("  -> 结束后生成最终汇总")
    a("```")
    a("")
    a("### 交付包运行流程")
    a("")
    a("```text")
    a("用户双击 sdp_perfload.exe")
    a("  -> Tauri 后端查找 tools")
    a("  -> 自动启动 quic-agent-manager.exe :18081")
    a("  -> manager 启动 quic-remote-agent.exe :18080")
    a("  -> GUI 通过 http://127.0.0.1:18081 调用本地运行时")
    a("  -> 执行结果写入 result")
    a("```")
    a("")

    a("## 20. 人设和叙事角度")
    a("")
    a("这个系列最适合的叙事人设不是站在高处讲架构，而是一个和用户一起把工具磨出来的人。文章里要保留不确定、返工和被用户纠正的过程。")
    a("")
    a("可以反复出现的叙事姿态：")
    a("")
    a("- 我一开始以为这只是一个压测脚本问题。")
    a("- 后来发现每个看起来简单的功能，背后都有一个真实使用场景。")
    a("- 用户的反馈有时候很直接，但基本都是对的。")
    a("- 真正把工具做成熟，不是把页面越做越多，而是把每个按钮背后的链路做实。")
    a("- 最后的交付，不是编译成功，而是别人拿走也能跑。")
    a("")

    a("## 21. 可直接改写的金句")
    a("")
    quotes = [
        "性能测试工具最怕的不是功能少，而是假可用。",
        "发请求只是开始，后端愿不愿意认这个请求，才是业务压测真正的门槛。",
        "内部工具不是不需要体验，只是它的体验首先来自可信。",
        "调试不是压测。调试要帮人看清一个请求为什么对，或者为什么错。",
        "一个按钮点下去，背后没有状态机，就迟早会变成转圈。",
        "远程 Agent 看起来是执行节点，做着做着就会变成一个小型管理平台。",
        "控制层压测回答的是认证链路能不能扛住，隧道链路测试回答的是业务流量能不能稳住。",
        "构建成功不是交付成功。交付成功是别人把目录复制走，双击就能用。",
        "很多工程坑不是技术不会，而是假设太乐观。",
        "用户最刺耳的反馈，往往是最接近真问题的地方。",
    ]
    for q in quotes:
        a(f"- {q}")
    a("")

    a("## 22. 文章系列的整体收束")
    a("")
    a("最后一篇可以落到一个更大的主题：AI 辅助开发不是让工程问题消失，而是让工程迭代速度变快。速度变快以后，真正稀缺的东西反而更明显：目标感、验收标准、用户反馈、真实环境、可交付性。")
    a("")
    a("可用收尾：")
    a("")
    a("> 这个工具到现在也不能说完美。")
    a("")
    a("> 它还有很多可以继续打磨的地方，报告可以更漂亮，错误码可以更智能，远程 Agent 可以更安全，长稳压测的数据模型也还能继续优化。")
    a("")
    a("> 但它已经从一个脚本，变成了一个测试组可以拿去用的工具。")
    a("")
    a("> 这中间最重要的变化，不是用了什么框架，也不是写了多少代码。")
    a("")
    a("> 是我们终于把一个按钮背后的所有事情都认真对待了。")
    a("")
    a("## 23. 后续还可以补充的真实素材")
    a("")
    a("为了让公众号系列更有现场感，建议后续继续补充这些材料：")
    a("")
    a("- 每一轮 GUI 版本截图，尤其是旧版和新版对比。")
    a("- JMX 导入前后的接口模板截图。")
    a("- 登录场景里 preTicket/token 变量传递截图。")
    a("- Agent 管理页，显示 201/202 等节点在线和版本号。")
    a("- Linux 安装 agent 的终端截图。")
    a("- 隧道测试的吞吐趋势截图。")
    a("- 构建失败和构建成功的终端截图。")
    a("- 最终发布目录截图。")
    a("- 用户测试反馈截图，特别是问题被修复前后的对比。")
    a("")

    return "\n".join(lines)


def set_font(run, size=10.5, bold=False, name="Microsoft YaHei"):
    run.font.name = name
    run._element.rPr.rFonts.set(qn("w:eastAsia"), name)
    run.font.size = Pt(size)
    run.bold = bold


def set_cell(cell, text: str, bold=False, fill=None):
    cell.text = ""
    p = cell.paragraphs[0]
    r = p.add_run(text)
    set_font(r, 9, bold)
    cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
    if fill:
        tc_pr = cell._tc.get_or_add_tcPr()
        shd = OxmlElement("w:shd")
        shd.set(qn("w:fill"), fill)
        tc_pr.append(shd)


def add_table(doc: Document, headers: list[str], rows: list[list[str]]):
    table = doc.add_table(rows=1, cols=len(headers))
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    for i, h in enumerate(headers):
        set_cell(table.rows[0].cells[i], h, True, "D9EAF7")
    for row in rows:
        cells = table.add_row().cells
        for i, val in enumerate(row):
            set_cell(cells[i], val)
    doc.add_paragraph()


def add_code(doc: Document, text: str):
    p = doc.add_paragraph()
    p.paragraph_format.left_indent = Cm(0.4)
    r = p.add_run(text)
    set_font(r, 8, False, "Consolas")


def build_docx(markdown: str):
    doc = Document()
    section = doc.sections[0]
    section.top_margin = Cm(1.8)
    section.bottom_margin = Cm(1.8)
    section.left_margin = Cm(2.0)
    section.right_margin = Cm(2.0)

    normal = doc.styles["Normal"]
    normal.font.name = "Microsoft YaHei"
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
    normal.font.size = Pt(10.5)

    lines = markdown.splitlines()
    in_code = False
    code_buf: list[str] = []
    table_buf: list[str] = []

    def flush_table():
        nonlocal table_buf
        if not table_buf:
            return
        raw = [x for x in table_buf if x.strip()]
        table_buf = []
        if len(raw) < 2:
            return
        headers = [x.strip() for x in raw[0].strip("|").split("|")]
        rows = []
        for line in raw[2:]:
            rows.append([x.strip().replace("<br>", "\n") for x in line.strip("|").split("|")])
        add_table(doc, headers, rows)

    for line in lines:
        if line.startswith("```"):
            if in_code:
                add_code(doc, "\n".join(code_buf))
                code_buf = []
                in_code = False
            else:
                flush_table()
                in_code = True
            continue
        if in_code:
            code_buf.append(line)
            continue
        if line.startswith("| "):
            table_buf.append(line)
            continue
        flush_table()
        if line.startswith("# "):
            p = doc.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            r = p.add_run(line[2:])
            set_font(r, 22, True)
        elif line.startswith("## "):
            doc.add_heading(line[3:], level=1)
        elif line.startswith("### "):
            doc.add_heading(line[4:], level=2)
        elif line.startswith("- "):
            p = doc.add_paragraph(style="List Bullet")
            p.add_run(line[2:])
        elif line.startswith("> "):
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.45)
            r = p.add_run(line[2:])
            set_font(r, 10, False)
            r.italic = True
        elif line.strip() == "":
            continue
        else:
            doc.add_paragraph(line)
    flush_table()
    doc.save(DOCX_PATH)


def main():
    DOCS.mkdir(parents=True, exist_ok=True)
    md = build_markdown()
    MD_PATH.write_text(md, encoding="utf-8")
    build_docx(md)
    print(f"wrote markdown: {MD_PATH}")
    print(f"wrote docx: {DOCX_PATH}")


if __name__ == "__main__":
    main()
