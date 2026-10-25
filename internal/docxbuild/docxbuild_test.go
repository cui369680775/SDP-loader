package docxbuild

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"io"
	"strings"
	"testing"
)

func readPart(t *testing.T, blob []byte, name string) string {
	t.Helper()
	reader, err := zip.NewReader(bytes.NewReader(blob), int64(len(blob)))
	if err != nil {
		t.Fatalf("not a zip: %v", err)
	}
	for _, file := range reader.File {
		if file.Name != name {
			continue
		}
		rc, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		defer rc.Close()
		data, err := io.ReadAll(rc)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	t.Fatalf("missing part %s", name)
	return ""
}

func TestBuildProducesRequiredParts(t *testing.T) {
	doc := New("测试报告")
	doc.Title("测试报告")
	doc.Heading(1, "一、结论")
	doc.Paragraph("103 环境最大隧道吞吐 612.9 Mbps。")
	blob, err := doc.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	for _, part := range []string{"[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/_rels/document.xml.rels", "docProps/core.xml"} {
		content := readPart(t, blob, part)
		if strings.TrimSpace(content) == "" {
			t.Fatalf("part %s is empty", part)
		}
	}
}

func TestDocumentXMLIsWellFormed(t *testing.T) {
	doc := New("报告")
	doc.Title("报告")
	doc.Table([]string{"环境", "CPU"}, [][]string{{"103", "16C"}, {"104", "8C"}})
	doc.Bullet("结论一")
	blob, err := doc.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	content := readPart(t, blob, "word/document.xml")
	decoder := xml.NewDecoder(strings.NewReader(content))
	for {
		_, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("document.xml is not well-formed: %v", err)
		}
	}
}

func TestStylesXMLIsWellFormed(t *testing.T) {
	doc := New("报告")
	doc.Paragraph("x")
	blob, err := doc.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	decoder := xml.NewDecoder(strings.NewReader(readPart(t, blob, "word/styles.xml")))
	for {
		_, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("styles.xml is not well-formed: %v", err)
		}
	}
}

func TestTextIsEscaped(t *testing.T) {
	doc := New("报告")
	doc.Paragraph(`A&B <script> "quoted" 'single'`)
	blob, err := doc.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	content := readPart(t, blob, "word/document.xml")
	if strings.Contains(content, "<script>") {
		t.Fatal("raw markup leaked into document")
	}
	if !strings.Contains(content, "A&amp;B") {
		t.Fatalf("ampersand not escaped: %s", content)
	}
}

func TestControlCharactersAreStripped(t *testing.T) {
	doc := New("报告")
	// A stray control byte from a captured log would make Word refuse to open
	// the file, so it must be dropped rather than escaped.
	doc.Paragraph("before\x00\x07after")
	blob, err := doc.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	content := readPart(t, blob, "word/document.xml")
	if strings.ContainsAny(content, "\x00\x07") {
		t.Fatal("control characters survived")
	}
	if !strings.Contains(content, "beforeafter") {
		t.Fatalf("text mangled: %s", content)
	}
}

func TestImageAddsMediaAndRelationship(t *testing.T) {
	doc := New("报告")
	doc.Image(Media{FileName: "cpu.png", Data: []byte{0x89, 'P', 'N', 'G'}, Caption: "图 1 CPU"})
	blob, err := doc.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	rels := readPart(t, blob, "word/_rels/document.xml.rels")
	if !strings.Contains(rels, "media/image1.png") {
		t.Fatalf("image relationship missing: %s", rels)
	}
	if len(readPart(t, blob, "word/media/image1.png")) == 0 {
		t.Fatal("image part missing")
	}
	content := readPart(t, blob, "word/document.xml")
	if !strings.Contains(content, "rIdImg10") {
		t.Fatalf("image reference missing: %s", content)
	}
	if !strings.Contains(content, "图 1 CPU") {
		t.Fatal("caption missing")
	}
}

func TestMultipleImagesGetDistinctIDs(t *testing.T) {
	doc := New("报告")
	doc.Image(Media{FileName: "a.png", Data: []byte{1}})
	doc.Image(Media{FileName: "b.png", Data: []byte{2}})
	blob, err := doc.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	rels := readPart(t, blob, "word/_rels/document.xml.rels")
	if !strings.Contains(rels, "rIdImg10") || !strings.Contains(rels, "rIdImg11") {
		t.Fatalf("relationship ids collide: %s", rels)
	}
	content := readPart(t, blob, "word/document.xml")
	if strings.Count(content, `r:embed="rIdImg10"`) != 1 {
		t.Fatal("first image referenced more than once")
	}
	if !strings.Contains(content, `r:embed="rIdImg11"`) {
		t.Fatal("second image missing")
	}
}

func TestEmptyDocumentIsRejected(t *testing.T) {
	if _, err := New("空").Bytes(); err == nil {
		t.Fatal("empty document must be rejected")
	}
}

func TestTableRowsArePaddedToHeaderWidth(t *testing.T) {
	doc := New("报告")
	doc.Table([]string{"A", "B", "C"}, [][]string{{"1"}})
	blob, err := doc.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	content := readPart(t, blob, "word/document.xml")
	if strings.Count(content, "<w:tc>") != 6 {
		t.Fatalf("short row not padded: %d cells", strings.Count(content, "<w:tc>"))
	}
}

func TestTableWidthsEmitMatchingGridAndCells(t *testing.T) {
	doc := New("报告")
	doc.TableWidths([]string{"项目", "取值"}, [][]string{{"Run ID", "real-103"}}, []int{2600, 6400})
	blob, err := doc.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	content := readPart(t, blob, "word/document.xml")
	for _, want := range []string{`<w:gridCol w:w="2600"/>`, `<w:gridCol w:w="6400"/>`, `<w:tcW w:w="2600" w:type="dxa"/>`, `<w:tcW w:w="6400" w:type="dxa"/>`} {
		if !strings.Contains(content, want) {
			t.Fatalf("missing %s in: %s", want, content)
		}
	}
	if !strings.Contains(content, `<w:tblLayout w:type="fixed"/>`) {
		t.Fatal("fixed layout missing: Word would re-flow columns and ignore widths")
	}
}

func TestTableWidthsFallBackWhenMismatched(t *testing.T) {
	doc := New("报告")
	// A caller passing the wrong number of widths must not produce a table
	// whose grid and cells disagree; it falls back to equal widths.
	doc.TableWidths([]string{"A", "B"}, [][]string{{"1", "2"}}, []int{100})
	blob, err := doc.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	content := readPart(t, blob, "word/document.xml")
	if strings.Count(content, "<w:gridCol") != 2 {
		t.Fatalf("grid column count wrong: %s", content)
	}
	if strings.Contains(content, `<w:gridCol w:w="100"/>`) {
		t.Fatal("mismatched widths were applied")
	}
}
