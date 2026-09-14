import sqlite3
import sys
from pathlib import Path


def read_varint(data, offset):
    value = 0
    shift = 0
    while True:
        byte = data[offset]
        offset += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, offset
        shift += 7


def fields(data):
    offset = 0
    while offset < len(data):
        key, offset = read_varint(data, offset)
        field_number = key >> 3
        wire_type = key & 7
        if wire_type == 0:
            value, offset = read_varint(data, offset)
        elif wire_type == 1:
            value = data[offset : offset + 8]
            offset += 8
        elif wire_type == 2:
            length, offset = read_varint(data, offset)
            value = data[offset : offset + length]
            offset += length
        elif wire_type == 5:
            value = data[offset : offset + 4]
            offset += 4
        else:
            raise ValueError((field_number, wire_type, offset))
        yield field_number, wire_type, value


def dump_nested(data, depth=0):
    if depth > 3:
        return
    try:
        nested = list(fields(data))
    except (IndexError, ValueError):
        return
    if not nested:
        return
    indent = "  " * depth
    for number, wire, value in nested:
        if wire != 2:
            continue
        decoded = value.decode("utf-8", "ignore")
        print(indent, "nested", number, "len", len(value), "head", repr(decoded[:180]))
        dump_nested(value, depth + 1)


def find_large_strings(data, path="root", depth=0):
    if depth > 8:
        return
    try:
        nested = list(fields(data))
    except (IndexError, ValueError):
        return
    for position, (number, wire, value) in enumerate(nested):
        if wire != 2:
            continue
        child_path = f"{path}.{number}[{position}]"
        decoded = value.decode("utf-8", "ignore")
        if len(value) >= 100000:
            print(
                "LARGE",
                child_path,
                "len",
                len(value),
                "export",
                decoded.find("export default"),
                "source_markers",
                {marker: decoded.count(marker) for marker in ("AppShellJmxV5", "import {", "\r\n", "\n")},
                "head",
                repr(decoded[:220]),
            )
        if 1205000 <= len(value) <= 1205300:
            print("TARGET CHILDREN", child_path)
            for child_index, (child_number, child_wire, child_value) in enumerate(fields(value)):
                if child_wire == 2:
                    child_text = child_value.decode("utf-8", "ignore")
                    print(
                        " child",
                        child_index,
                        child_number,
                        "len",
                        len(child_value),
                        "head",
                        repr(child_text[:300]),
                        "markers",
                        [(marker, child_text.find(marker)) for marker in ("export default", "import {", "AppShellJmxV5") if marker in child_text],
                    )
                else:
                    print(" child", child_index, child_number, "wire", child_wire, "value", child_value)
        if len(value) >= 1000:
            find_large_strings(value, child_path, depth + 1)


def field_values(data, field_number):
    return [value for number, wire, value in fields(data) if number == field_number]


def nth_field_value(data, field_number, occurrence):
    values = field_values(data, field_number)
    if occurrence >= len(values):
        raise ValueError(
            f"missing field {field_number} occurrence {occurrence}; "
            f"found {len(values)}"
        )
    return values[occurrence]


def field_at_position(data, field_number, position):
    values = list(fields(data))
    if position >= len(values):
        raise ValueError(
            f"missing field position {position}; found {len(values)}"
        )
    actual_number, wire, value = values[position]
    if actual_number != field_number:
        raise ValueError(
            f"field position {position} is {actual_number}, expected {field_number}"
        )
    if wire != 2:
        raise ValueError(f"field {field_number} at position {position} is not bytes")
    return value


def extract_source(payload):
    # This path is stable in the Antigravity step payload identified during
    # investigation. The final repeated field-3 values are the source lines.
    value = nth_field_value(payload, 140, 0)
    value = field_at_position(value, 2, 10)
    value = field_at_position(value, 6, 1)
    value = field_at_position(value, 2, 1)
    value = field_at_position(value, 10, 3)
    value = field_at_position(value, 2, 1)
    value = field_at_position(value, 1, 0)
    value = field_at_position(value, 2, 0)

    line_stream = next(
        (
            line_stream
            for number, wire, line_stream in fields(value)
            if number == 3 and wire == 2
        ),
        None,
    )
    if line_stream is None:
        raise ValueError("source line stream is missing")

    line_contents = []
    for number, wire, line_payload in fields(line_stream):
        if number != 3 or wire != 2:
            continue
        if line_payload in (b"\x10\x02", b"\x10\x03"):
            line_contents.append(b"")
            continue
        line_key, line_start = read_varint(line_payload, 0)
        if line_key != 10:
            raise ValueError("unexpected source line field: " + repr(line_payload[:32]))
        line_length, line_start = read_varint(line_payload, line_start)
        line_end = line_start + line_length
        if line_end + 2 != len(line_payload) or line_payload[line_end:] not in (
            b"\x10\x02",
            b"\x10\x03",
        ):
            raise ValueError(
                "source line length does not match framing: "
                + repr(line_payload[:32])
            )
        line_contents.append(line_payload[line_start:line_end])
    if not line_contents:
        raise ValueError("no source lines found")
    lines = [line.decode("utf-8") for line in line_contents]
    # The records preserve the original mixed line endings in their content;
    # the separator between records is LF, with no extra final separator.
    source = b"\n".join(line_contents).decode("utf-8")
    return source, lines


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    database = sys.argv[1]
    step_index = int(sys.argv[2])
    connection = sqlite3.connect("file:" + database + "?mode=ro", uri=True)
    payload = connection.execute(
        "select step_payload from steps where idx = ?", (step_index,)
    ).fetchone()[0]
    if len(sys.argv) >= 4 and sys.argv[3] == "extract":
        if len(sys.argv) < 5:
            raise SystemExit("extract mode requires an output path")
        source, lines = extract_source(payload)
        output = Path(sys.argv[4])
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_bytes(source.encode("utf-8"))
        print(
            "extracted",
            output,
            "lines",
            len(lines),
            "bytes",
            len(source.encode("utf-8")),
            "first",
            repr(lines[0]),
            "last",
            repr(lines[-1]),
        )
        return
    print("payload", len(payload))
    markers = [
        "TargetContent",
        "ReplacementContent",
        "AppShellJmxV5.tsx",
        "export default",
        "import {",
    ]
    for number, wire, value in fields(payload):
        if wire == 2:
            decoded = value.decode("utf-8", "ignore")
            locations = [(marker, decoded.find(marker)) for marker in markers if marker in decoded]
            print(
                "field",
                number,
                "len",
                len(value),
                "head",
                repr(decoded[:240]),
                "markers",
                locations,
            )
            for marker in (b"TargetContent", b"ReplacementContent"):
                position = value.find(marker)
                if position >= 0:
                    start = max(0, position - 48)
                    print("context", marker.decode(), position, value[start : position + len(marker) + 96].hex())
            for marker in (b"export default", b"AppShellJmxV5.tsx", b"import { CapacityPlannerCard"):
                positions = []
                cursor = 0
                while True:
                    cursor = value.find(marker, cursor)
                    if cursor < 0:
                        break
                    positions.append(cursor)
                    cursor += 1
                if positions:
                    print("positions", marker.decode(), positions[:30], "count", len(positions))
                    for position in positions[:5]:
                        start = max(0, position - 80)
                        print("source-context", marker.decode(), position, value[start : position + len(marker) + 160].hex())
            if len(value) > 100000:
                dump_nested(value)
                find_large_strings(value, f"field{number}")
        else:
            print("field", number, "wire", wire, "value", value)


if __name__ == "__main__":
    main()
