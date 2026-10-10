package main

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"encoding/xml"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// 一个 1x1 透明 PNG，用来验证图片真的写进了包。
const tinyPNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

const exportTemplateDocument = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
	`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>1 概述</w:t></w:r></w:p>` +
	`<w:p><w:r><w:t>模板原有概述段落。</w:t></w:r></w:p>` +
	`<w:p><w:r><w:t>模板原有第二段。</w:t></w:r></w:p>` +
	`<w:tbl><w:tr><w:tc><w:p><w:r><w:t>模板表格</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>嵌套表格</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:tc></w:tr></w:tbl>` +
	`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>2 详细结果</w:t></w:r></w:p>` +
	`<w:p><w:r><w:t>模板原有结果段落。</w:t></w:r></w:p>` +
	`<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>` +
	`</w:body></w:document>`

const exportTemplateRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
	`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
	`<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
	`<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>` +
	`<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image7.png"/>` +
	`</Relationships>`

const exportTemplateContentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
	`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
	`<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
	`<Default Extension="xml" ContentType="application/xml"/>` +
	`<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
	`</Types>`

// buildExportTemplate assembles a minimal but structurally complete .docx:
// body 元素下标 0/4 是标题（对应前端的 s0/s4），1/2/5 是模板自有段落，
// 3 是模板固定表格（含嵌套表格），末尾是 w:sectPr；rels 已用掉 rId1-3，
// media 已有 image7.png —— 新增项必须从 rId4 / image8 起步。
func buildExportTemplate(t *testing.T) []byte {
	t.Helper()
	buffer := new(bytes.Buffer)
	writer := zip.NewWriter(buffer)
	files := map[string]string{
		"[Content_Types].xml":          exportTemplateContentTypes,
		"word/_rels/document.xml.rels": exportTemplateRels,
		"word/document.xml":            exportTemplateDocument,
		"word/media/image7.png":        tinyPNG,
	}
	for name, content := range files {
		entry, err := writer.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

func readZipEntry(t *testing.T, blob []byte, name string) string {
	t.Helper()
	reader, err := zip.NewReader(bytes.NewReader(blob), int64(len(blob)))
	if err != nil {
		t.Fatalf("导出结果不是有效的 zip：%v", err)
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
	t.Fatalf("导出结果缺少条目 %s", name)
	return ""
}

func zipHasEntry(blob []byte, name string) bool {
	reader, err := zip.NewReader(bytes.NewReader(blob), int64(len(blob)))
	if err != nil {
		return false
	}
	for _, file := range reader.File {
		if file.Name == name {
			return true
		}
	}
	return false
}

func baseRequest() reportExportRequest {
	return reportExportRequest{
		HeadingIndex:       map[string]int{"s0": 0, "s4": 4},
		HeadingIndexes:     []int{0, 4},
		DefaultBodyStyleID: "Normal",
	}
}

// assertWellformed 确认回填后的 document.xml 仍是合法 XML（结构错乱会在这里
// 暴露，而不是等到用户用 Word 打开时）。
func assertWellformed(t *testing.T, document string) {
	t.Helper()
	decoder := xml.NewDecoder(strings.NewReader(document))
	for {
		_, err := decoder.Token()
		if err == io.EOF {
			return
		}
		if err != nil {
			t.Fatalf("导出的 document.xml 不是合法 XML：%v", err)
		}
	}
}

func TestFillReportDocxReplacesBodyAndKeepsTemplateAssets(t *testing.T) {
	req := baseRequest()
	req.Sections = []reportExportSection{
		{
			ID:   "s0",
			Mode: "replace",
			Blocks: []reportExportBlock{
				{Type: "paragraph", Text: "生成的概述第一段。\n生成的概述第二段。"},
				{Type: "table", Caption: "表 5-1 执行结果", Headers: []string{"指标", "数值"}, Rows: [][]string{{"TPS", "150"}}},
				{Type: "figure", Caption: "图 5-1 TPS 趋势"},
			},
			Images: map[string]string{"s0#2": "data:image/png;base64," + tinyPNG},
		},
		{
			ID:     "s4",
			Mode:   "append",
			Blocks: []reportExportBlock{{Type: "paragraph", Text: "追加的结果说明。"}},
		},
	}

	blob, err := fillReportDocx(buildExportTemplate(t), req)
	if err != nil {
		t.Fatalf("fillReportDocx 失败：%v", err)
	}
	document := readZipEntry(t, blob, "word/document.xml")
	assertWellformed(t, document)

	// 标题与模板固定内容原样保留。
	for _, keep := range []string{"1 概述", "2 详细结果", "模板表格", "嵌套表格"} {
		if !strings.Contains(document, keep) {
			t.Errorf("模板固定内容丢失：%s", keep)
		}
	}
	// replace 模式吃掉了概述节的模板自有段落。
	if strings.Contains(document, "模板原有概述段落") || strings.Contains(document, "模板原有第二段") {
		t.Errorf("replace 模式未替换模板自有段落")
	}
	if !strings.Contains(document, "生成的概述第一段。") || !strings.Contains(document, "生成的概述第二段。") {
		t.Errorf("生成内容缺失")
	}
	// append 模式保留模板原文，并把生成内容接在其后。
	before := strings.Index(document, "模板原有结果段落。")
	after := strings.Index(document, "追加的结果说明。")
	if before < 0 || after < 0 || after < before {
		t.Errorf("append 模式未把生成内容接在模板原文之后（before=%d after=%d）", before, after)
	}
	// 表格：表题在表上方，表头加粗底纹。
	if !strings.Contains(document, "<w:jc w:val=\"center\"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val=\"21\"/></w:rPr><w:t xml:space=\"preserve\">表 5-1 执行结果") {
		t.Errorf("表题段落缺失或格式不对")
	}
	if !strings.Contains(document, `<w:shd w:val="clear" w:fill="D9E2F3"/>`) {
		t.Errorf("表头底纹缺失")
	}
	// 图片：关系编号避开模板已用的 rId1-3，媒体编号避开 image7。
	rels := readZipEntry(t, blob, "word/_rels/document.xml.rels")
	if !strings.Contains(rels, `Target="media/image7.png"`) {
		t.Errorf("模板图片关系丢失")
	}
	if !strings.Contains(rels, `Target="media/image8.png"`) {
		t.Errorf("新增图片关系缺失或编号未顺延：%s", rels)
	}
	if strings.Contains(document, `r:embed="rId1"`) || strings.Contains(document, `r:embed="rId2"`) || strings.Contains(document, `r:embed="rId3"`) {
		t.Errorf("图片引用了模板已占用的 rId")
	}
	if !strings.Contains(document, `r:embed="rId4"`) {
		t.Errorf("图片未引用新分配的 rId4")
	}
	if !zipHasEntry(blob, "word/media/image8.png") {
		t.Errorf("新增图片条目缺失")
	}
	// 图题在图片下方。
	if !strings.Contains(document, "图 5-1 TPS 趋势") {
		t.Errorf("图题缺失")
	}
	// w:sectPr 仍是正文最后一个节点。
	sectAt := strings.LastIndex(document, "<w:sectPr>")
	closingAt := strings.LastIndex(document, "</w:body>")
	if sectAt < 0 || sectAt > closingAt {
		t.Errorf("w:sectPr 不在正文末尾")
	}
	// 图片扩展名补进 Content_Types。
	if !strings.Contains(readZipEntry(t, blob, "[Content_Types].xml"), `Extension="png"`) {
		t.Errorf("[Content_Types].xml 缺少 png Default")
	}
}

func TestFillReportDocxKeepModeLeavesTemplateUntouched(t *testing.T) {
	req := baseRequest()
	req.Sections = []reportExportSection{{
		ID:     "s0",
		Mode:   "keep",
		Blocks: []reportExportBlock{{Type: "paragraph", Text: "不应该出现的内容。"}},
	}}
	blob, err := fillReportDocx(buildExportTemplate(t), req)
	if err != nil {
		t.Fatal(err)
	}
	document := readZipEntry(t, blob, "word/document.xml")
	if strings.Contains(document, "不应该出现的内容") {
		t.Errorf("keep 模式写入了生成内容")
	}
	if !strings.Contains(document, "模板原有概述段落。") {
		t.Errorf("keep 模式破坏了模板正文")
	}
}

// 图块缺图片数据时仍要输出图题（文字降级），只是没有图片。
func TestFillReportDocxFigureWithoutImageKeepsCaption(t *testing.T) {
	req := baseRequest()
	req.Sections = []reportExportSection{{
		ID:     "s0",
		Mode:   "replace",
		Blocks: []reportExportBlock{{Type: "figure", Caption: "图 5-2 无数据"}},
	}}
	blob, err := fillReportDocx(buildExportTemplate(t), req)
	if err != nil {
		t.Fatal(err)
	}
	document := readZipEntry(t, blob, "word/document.xml")
	if !strings.Contains(document, "图 5-2 无数据") {
		t.Errorf("缺图片数据时图题丢失")
	}
	if strings.Contains(document, "r:embed=") {
		t.Errorf("缺图片数据时不应写出图片引用")
	}
	if zipHasEntry(blob, "word/media/image8.png") {
		t.Errorf("缺图片数据时不应新增媒体条目")
	}
}

// 模板把 w:sectPr 放在中间（Word 里常见于手工模板）时，导出后必须移回末尾。
func TestFillReportDocxMovesSectPrToEnd(t *testing.T) {
	document := `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
		`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>1 概述</w:t></w:r></w:p>` +
		`<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>` +
		`<w:p><w:r><w:t>尾部段落。</w:t></w:r></w:p>` +
		`</w:body></w:document>`
	buffer := new(bytes.Buffer)
	writer := zip.NewWriter(buffer)
	for name, content := range map[string]string{
		"[Content_Types].xml":          exportTemplateContentTypes,
		"word/_rels/document.xml.rels": exportTemplateRels,
		"word/document.xml":            document,
	} {
		entry, err := writer.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}

	req := baseRequest()
	req.Sections = []reportExportSection{{
		ID:     "s0",
		Mode:   "replace",
		Blocks: []reportExportBlock{{Type: "paragraph", Text: "新正文。"}},
	}}
	out, err := fillReportDocx(buffer.Bytes(), req)
	if err != nil {
		t.Fatal(err)
	}
	got := readZipEntry(t, out, "word/document.xml")
	assertWellformed(t, got)
	sectAt := strings.LastIndex(got, "<w:sectPr>")
	closingAt := strings.LastIndex(got, "</w:body>")
	if sectAt < 0 || sectAt > closingAt {
		t.Errorf("w:sectPr 未被移回正文末尾")
	}
}

func TestDataURLToBase64RejectsUnsupported(t *testing.T) {
	if _, _, err := dataURLToBase64("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="); err == nil {
		t.Errorf("SVG 应被拒绝")
	}
	base64Data, extension, err := dataURLToBase64("data:image/jpeg;base64," + tinyPNG)
	if err != nil || extension != "jpg" || base64Data != tinyPNG {
		t.Errorf("jpeg 转换错误：%q %q %v", base64Data, extension, err)
	}
	if _, _, err := dataURLToBase64("不是 data URL"); err == nil {
		t.Errorf("非法 data URL 应报错")
	}
}

func TestHandleAnalysisReportExportEndToEnd(t *testing.T) {
	s := &Server{}
	req := baseRequest()
	req.Sections = []reportExportSection{{
		ID:     "s0",
		Mode:   "replace",
		Blocks: []reportExportBlock{{Type: "paragraph", Text: "端到端导出。"}},
	}}
	payload := map[string]any{
		"template_base64":       base64.StdEncoding.EncodeToString(buildExportTemplate(t)),
		"heading_index":         req.HeadingIndex,
		"heading_indexes":       req.HeadingIndexes,
		"default_body_style_id": "Normal",
		"sections":              []reportExportSection{req.Sections[0]},
	}
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	s.handleAnalysisReportExport(rec, analysisRequest(http.MethodPost, "/api/analysis/report/export", bytes.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("导出端点失败：%d %s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != docxContentType {
		t.Errorf("Content-Type 不对：%s", got)
	}
	blob := rec.Body.Bytes()
	if !strings.Contains(readZipEntry(t, blob, "word/document.xml"), "端到端导出。") {
		t.Errorf("端到端导出内容缺失")
	}

	// 缺模板 / 坏 base64 都是 400。
	rec = httptest.NewRecorder()
	s.handleAnalysisReportExport(rec, analysisRequest(http.MethodPost, "/api/analysis/report/export", strings.NewReader(`{"sections":[]}`)))
	if rec.Code != http.StatusBadRequest {
		t.Errorf("缺模板应返回 400，实际 %d", rec.Code)
	}
	rec = httptest.NewRecorder()
	s.handleAnalysisReportExport(rec, analysisRequest(http.MethodPost, "/api/analysis/report/export", strings.NewReader(`{"template_base64":"!!!not base64!!!"}`)))
	if rec.Code != http.StatusBadRequest {
		t.Errorf("坏 base64 应返回 400，实际 %d", rec.Code)
	}
	// 非 loopback 被主机策略拦下。
	remote := httptest.NewRequest(http.MethodPost, "/api/analysis/report/export", strings.NewReader("{}"))
	remote.RemoteAddr = "203.0.113.7:40000"
	rec = httptest.NewRecorder()
	s.handleAnalysisReportExport(rec, remote)
	if rec.Code != http.StatusForbidden {
		t.Errorf("远程调用应返回 403，实际 %d", rec.Code)
	}
}
