#!/usr/bin/env python3
"""Compare user-visible string literals between two production JavaScript bundles."""

from __future__ import annotations

import argparse
from collections import Counter
from pathlib import Path
import re
import sys


CHINESE_RE = re.compile(r"[\u3400-\u9fff]")


def literals(path: Path) -> Counter[str]:
    content = path.read_text(encoding="utf-8")
    values: list[str] = []
    index = 0
    while index < len(content):
        quote = content[index]
        if quote not in "'\"`":
            index += 1
            continue
        start = index + 1
        index = start
        while index < len(content):
            if content[index] == "\\":
                index += 2
                continue
            if content[index] == quote:
                raw = content[start:index]
                if CHINESE_RE.search(raw) and "${" not in raw and len(raw) <= 180:
                    values.append(raw.replace(r"\\n", " ").replace(r"\\t", " "))
                index += 1
                break
            index += 1
        else:
            break
    return Counter(values)


def print_section(title: str, values: Counter[str], limit: int) -> None:
    print(f"{title}: {sum(values.values())} occurrences / {len(values)} unique")
    for value, count in values.most_common(limit):
        print(f"  [{count}] {value[:240]}")


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--limit", type=int, default=120)
    args = parser.parse_args()

    reference = literals(args.reference)
    candidate = literals(args.candidate)
    print(f"reference: {args.reference} ({args.reference.stat().st_size} bytes)")
    print(f"candidate: {args.candidate} ({args.candidate.stat().st_size} bytes)")
    print_section("Only in reference", reference - candidate, args.limit)
    print_section("Only in candidate", candidate - reference, args.limit)


if __name__ == "__main__":
    main()
