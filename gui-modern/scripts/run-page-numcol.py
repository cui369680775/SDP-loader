"""把运行页里手写 `align: "right" as const` 的单行列定义收进 numCol()。

按行号精确处理：跳过 display:none 的死代码块，状态标签列改用 tagCol，
两个内容形态相同的进度列去掉多余的右对齐。
"""
import re
import sys

PATH = "src/AppShellJmxV5.tsx"

NUM_LINES = [
    12715, 12727, 12728, 12741,
    12885, 12886, 12912, 12913,
    12927, 12928, 12929, 12931, 12932, 12933, 12934, 12947,
    13273, 13275, 13278,
    13312, 13313,
    13407,
]
# 同一张表里本就该右对齐、但作者漏写 align 的数值列
ADD_NUM_LINES = [13310, 13311]
TAG_LINES = [13140]
DROP_ALIGN_LINES = [13303]  # 与相邻「创建」列同为进度条，保持一致的左对齐

ALIGN = 'align: "right" as const, '


def wrap(line: str, helper: str) -> str:
    indent = line[: len(line) - len(line.lstrip())]
    body = line.strip()
    suffix = ""
    if body.endswith(","):
        body, suffix = body[:-1], ","
    if not (body.startswith("{ title:") and body.endswith("}")):
        raise SystemExit(f"unexpected column literal: {line!r}")
    return f"{indent}{helper}({body}){suffix}"


def main() -> None:
    lines = open(PATH, encoding="utf-8").read().split("\n")
    for no in ADD_NUM_LINES:
        lines[no - 1] = wrap(lines[no - 1], "numCol")
    for no in NUM_LINES + TAG_LINES + DROP_ALIGN_LINES:
        line = lines[no - 1]
        if ALIGN not in line:
            raise SystemExit(f"line {no} has no right-align: {line.strip()[:80]!r}")
        stripped = line.replace(ALIGN, "")
        if no in DROP_ALIGN_LINES:
            lines[no - 1] = stripped
            continue
        lines[no - 1] = wrap(stripped, "numCol" if no in NUM_LINES else "tagCol")

    open(PATH, "w", encoding="utf-8", newline="").write("\n".join(lines))
    remaining = sum(1 for line in lines if re.search(r'align: "right"', line))
    print(f"numCol: {len(NUM_LINES) + len(ADD_NUM_LINES)}, tagCol: {len(TAG_LINES)}, drop: {len(DROP_ALIGN_LINES)}")
    print(f"remaining hand-written right-align in file: {remaining}")


if __name__ == "__main__":
    sys.exit(main())
