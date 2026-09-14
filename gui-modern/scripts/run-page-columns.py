"""运行页表格列规范：数值列右对齐（numCol）、状态列居中（tagCol）。

只处理单行写完的列定义（占绝大多数），并且跳过已经显式写了 align 的列，
避免覆盖作者的刻意选择。
"""
import re

PATH = "src/AppShellJmxV5.tsx"
START = '{view === "run" && ('
END = '{view === "agents" && ('

NUM_WORDS = (
    "序号", "数量", "动作数", "步骤数", "节点数", "并发", "权重", "占比", "成功率", "成功", "失败", "跳过",
    "轮次", "样本", "时长", "耗时", "间隔", "延迟", "速率", "吞吐", "峰值", "总数", "总量", "累计",
    "TPS", "RPS", "QPS", "P50", "P90", "P95", "P99", "Ready", "CPU", "内存", "带宽", "重传",
)
NUM_EXACT = ("用户", "客户端", "会话", "连接")
TAG_WORDS = ("状态", "结果", "判定", "健康")


def is_numeric(title: str) -> bool:
    if any(w in title for w in NUM_WORDS):
        return True
    return any(title.endswith(w) and ("数" in title or "量" in title) for w in NUM_EXACT)


def main() -> None:
    source = open(PATH, encoding="utf-8").read()
    start = source.index(START)
    end = source.index(END, start)
    head, block, tail = source[:start], source[start:end], source[end:]

    lines = block.split("\n")
    num = tag = 0
    for i, line in enumerate(lines):
        stripped = line.strip()
        m = re.match(r'^\{ title: "([^"]+)",(.*)\},?$', stripped)
        if not m:
            continue
        if stripped.count("{") != stripped.count("}"):
            continue
        if "align:" in stripped or "numCol(" in stripped or "tagCol(" in stripped:
            continue
        title, rest = m.group(1), m.group(2)
        helper = None
        if is_numeric(title):
            helper = "numCol"
        elif any(w in title for w in TAG_WORDS) and "render:" in rest:
            helper = "tagCol"
        if not helper:
            continue
        indent = line[: len(line) - len(line.lstrip())]
        body = stripped[:-1] if stripped.endswith(",") else stripped
        suffix = "," if stripped.endswith(",") else ""
        if helper == "tagCol" and re.search(r"width: \d+", body):
            # tagCol 自带 width: 110，已有 width 时保留原值（展开在后）
            pass
        lines[i] = f"{indent}{helper}({body}){suffix}"
        if helper == "numCol":
            num += 1
        else:
            tag += 1

    open(PATH, "w", encoding="utf-8", newline="").write(head + "\n".join(lines) + tail)
    print(f"numCol: {num}, tagCol: {tag}")


if __name__ == "__main__":
    main()
