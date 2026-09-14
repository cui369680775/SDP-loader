"""运行页（view === "run"）机械改造：Card size="small" -> Section、
Space direction="vertical" -> Stack、Table 收进 dataTable()。

与上一版脚本的区别：属性按 JSX 语义逐个解析，只删「本层」的属性，
并且每次只改写一处后重新扫描，避免外层 Table 的替换把嵌套 Table 已完成的改写覆盖回去。
"""
import re
import sys

PATH = "src/AppShellJmxV5.tsx"
START = '{view === "run" && ('
END = '{view === "agents" && ('


def block_range(text: str) -> tuple[int, int]:
    start = text.index(START)
    end = text.index(END, start)
    return start, end


def tag_end(text: str, i: int) -> int:
    """返回开始标签顶层 `>` 的下标。i 指向标签名之后。"""
    depth = 0
    quote = None
    while i < len(text):
        ch = text[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "\"'`":
            quote = ch
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
        elif ch == ">" and depth == 0:
            return i
        i += 1
    raise ValueError("unterminated tag")


def value_end(text: str, i: int) -> int:
    """属性值结束位置（不含）。i 指向 `=` 之后第一个字符。"""
    ch = text[i]
    if ch in "\"'":
        j = i + 1
        while text[j] != ch:
            j += 2 if text[j] == "\\" else 1
        return j + 1
    if ch == "{":
        depth = 0
        quote = None
        j = i
        while j < len(text):
            c = text[j]
            if quote:
                if c == "\\":
                    j += 2
                    continue
                if c == quote:
                    quote = None
            elif c in "\"'`":
                quote = c
            elif c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
                if depth == 0:
                    return j + 1
            j += 1
    raise ValueError("unterminated attribute value")


def attributes(attrs: str):
    """本层属性列表：(name, value_text, start, end)。start/end 为 attrs 内下标。"""
    out = []
    i = 0
    while i < len(attrs):
        if attrs[i].isspace():
            i += 1
            continue
        if attrs[i] == "{":  # {...spread}
            i = value_end(attrs, i)
            continue
        m = re.compile(r"[A-Za-z][A-Za-z0-9.\-]*").match(attrs, i)
        if not m:
            i += 1
            continue
        name = m.group(0)
        j = m.end()
        k = j
        while k < len(attrs) and attrs[k].isspace():
            k += 1
        if k < len(attrs) and attrs[k] == "=":
            k += 1
            while attrs[k].isspace():
                k += 1
            end = value_end(attrs, k)
            out.append((name, attrs[k:end], i, end))
            i = end
        else:
            out.append((name, None, i, j))
            i = j
    return out


def drop(attrs: str, spans) -> str:
    for start, end in sorted(spans, reverse=True):
        while start > 0 and attrs[start - 1] in " \t":
            start -= 1
        attrs = attrs[:start] + attrs[end:]
    attrs = re.sub(r"[ \t]+\n", "\n", attrs)
    return re.sub(r"\n[ \t]*\n", "\n", attrs)


def indent_of(text: str, pos: int) -> str:
    line_start = text.rfind("\n", 0, pos) + 1
    return " " * (pos - line_start)


def convert_tables(text: str) -> int:
    """Table -> {...dataTable()}；每轮只改一处，改完重新扫描。"""
    count = 0
    while True:
        start, end = block_range(text)
        hit = None
        for m in re.finditer(r"<Table(<[A-Za-z]+>)?(?=[\s>])", text[start:end]):
            pos = start + m.start()
            open_end = tag_end(text, start + m.end())
            attrs = text[start + m.end():open_end]
            props = attributes(attrs)
            if not any(n == "size" and v == '"small"' for n, v, *_ in props):
                continue
            hit = (pos, start + m.end(), open_end, attrs, props, m.group(1) or "")
            break
        if not hit:
            return count
        pos, attrs_start, open_end, attrs, props, generic = hit
        spans = []
        scroll_x = None
        for name, value, a, b in props:
            if name == "size" and value == '"small"':
                spans.append((a, b))
            elif name == "pagination" and value == "{false}":
                spans.append((a, b))
            elif name == "scroll" and value:
                sx = re.search(r"x:\s*(\d+)", value)
                if sx and "y:" not in value:
                    scroll_x = sx.group(1)
                    spans.append((a, b))
        opts = f"{{ scrollX: {scroll_x} }}" if scroll_x else ""
        new_attrs = drop(attrs, spans)
        pad = indent_of(text, pos)
        if "\n" in attrs:
            spread = f"\n{pad}  {{...dataTable{generic}({opts})}}"
        else:
            spread = f" {{...dataTable{generic}({opts})}}"
        replacement = f"<Table{generic}{spread}{new_attrs}"
        text_new = text[:pos] + replacement + text[open_end:]
        globals()["SOURCE"] = text_new
        text = text_new
        count += 1


def match_close(text: str, open_start: int, tag: str) -> tuple[int, int]:
    """从开始标签处向后找配对的闭合标签，返回 (start, end)。"""
    depth = 0
    i = open_start
    pat = re.compile(rf"<{tag}(?=[\s>/])|</{tag}>")
    while True:
        m = pat.search(text, i)
        if not m:
            raise ValueError(f"no closing </{tag}>")
        if m.group(0).startswith("</"):
            depth -= 1
            if depth == 0:
                return m.start(), m.end()
            i = m.end()
        else:
            close = tag_end(text, m.end())
            if text[close - 1] == "/":  # 自闭合，不影响层级
                i = close + 1
                continue
            depth += 1
            i = close + 1


def convert_cards(text: str) -> int:
    """Card size="small" -> Section（带 style 的跳过，Section 不接受 style）。"""
    count = 0
    while True:
        start, end = block_range(text)
        hit = None
        for m in re.finditer(r"<Card(?=[\s>])", text[start:end]):
            pos = start + m.start()
            open_end = tag_end(text, start + m.end())
            attrs = text[start + m.end():open_end]
            props = attributes(attrs)
            names = {n for n, *_ in props}
            if not any(n == "size" and v == '"small"' for n, v, *_ in props):
                continue
            if "style" in names or "bodyStyle" in names:
                continue
            hit = (pos, open_end, attrs, props)
            break
        if not hit:
            return count
        pos, open_end, attrs, props = hit
        spans = [(a, b) for n, v, a, b in props if n == "size" and v == '"small"']
        new_attrs = drop(attrs, spans)
        close_start, close_end = match_close(text, pos, "Card")
        text = text[:close_start] + "</Section>" + text[close_end:]
        text = text[:pos] + f"<Section{new_attrs}>" + text[open_end + 1:]
        globals()["SOURCE"] = text
        count += 1


SIZE_TO_GAP = {"4": "xs", "6": "xs", "8": "sm", "10": "sm", "12": "md", "14": "md", "16": "lg"}


def convert_spaces(text: str) -> int:
    """Space direction="vertical" -> Stack。"""
    count = 0
    while True:
        start, end = block_range(text)
        hit = None
        for m in re.finditer(r"<Space(?=[\s>])", text[start:end]):
            pos = start + m.start()
            open_end = tag_end(text, start + m.end())
            attrs = text[start + m.end():open_end]
            props = attributes(attrs)
            if not any(n == "direction" and v == '"vertical"' for n, v, *_ in props):
                continue
            hit = (pos, open_end, attrs, props)
            break
        if not hit:
            return count
        pos, open_end, attrs, props = hit
        gap = "md"
        spans = []
        for name, value, a, b in props:
            if name in {"direction", "style", "className"}:
                spans.append((a, b))
            elif name == "size" and value:
                num = re.fullmatch(r"\{(\d+)\}", value)
                gap = SIZE_TO_GAP.get(num.group(1), "md") if num else "md"
                spans.append((a, b))
        rest = drop(attrs, spans).strip()
        rest = f" {rest}" if rest else ""
        close_start, close_end = match_close(text, pos, "Space")
        text = text[:close_start] + "</Stack>" + text[close_end:]
        text = text[:pos] + f'<Stack gap="{gap}"{rest}>' + text[open_end + 1:]
        globals()["SOURCE"] = text
        count += 1


def main() -> None:
    global SOURCE
    SOURCE = open(PATH, encoding="utf-8").read()
    cards = convert_cards(SOURCE)
    spaces = convert_spaces(SOURCE)
    tables = convert_tables(SOURCE)
    with open(PATH, "w", encoding="utf-8", newline="") as handle:
        handle.write(SOURCE)
    print(f"Card -> Section: {cards}")
    print(f"Space -> Stack: {spaces}")
    print(f"Table -> dataTable(): {tables}")


if __name__ == "__main__":
    sys.exit(main())
