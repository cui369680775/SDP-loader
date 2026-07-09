from __future__ import annotations

import sys
from pathlib import Path

from docx import Document


path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("docs/SDP压测工具公众号系列写作素材库.docx")
doc = Document(path)
texts = [p.text.strip() for p in doc.paragraphs if p.text.strip()]
print(f"docx={path.resolve()}")
print(f"paragraphs={len(doc.paragraphs)}")
print(f"non_empty_paragraphs={len(texts)}")
print(f"tables={len(doc.tables)}")
for item in texts[:18]:
    print(item)
