from pathlib import Path

from docx import Document


ROOT = Path(__file__).resolve().parents[1]
DOCX_PATH = ROOT / "docs" / "SDP压测工具建设历史与需求设计素材.docx"


doc = Document(DOCX_PATH)
texts = [p.text.strip() for p in doc.paragraphs if p.text.strip()]
print(f"docx={DOCX_PATH}")
print(f"paragraphs={len(doc.paragraphs)}")
print(f"non_empty_paragraphs={len(texts)}")
print(f"tables={len(doc.tables)}")
for item in texts[:20]:
    print(item)
