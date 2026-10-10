package main

// 报告导出：把生成的章节回填进模板并打包成 .docx。
//
// 原来这段装配（zip + OOXML 手术）在浏览器里做：模板字节、所有 PNG 与最终
// zip 全程压在 WebView 堆上，模板大、图多时是 OOM 来源。crates.io 在本环境
// 不可达，Rust 侧无法新增 zip 依赖，因此改由 Manager 装配：archive/zip 是
// 标准库，零新依赖，装配完全离开 WebView；SVG→PNG 光栅化仍在浏览器（现有已
// 验证的渲染路径），最终 docx 字节以二进制返回前端保存。前端保留 TS 装配
// 作为降级路径（Manager 不可达/版本旧时自动回退）。

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const docxContentType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

const nsW = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
const nsR = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const nsWP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
const nsA = "http://schemas.openxmlformats.org/drawingml/2006/main"
const nsPIC = "http://schemas.openxmlformats.org/drawingml/2006/picture"
const nsREL = "http://schemas.openxmlformats.org/package/2006/relationships"
const nsCT = "http://schemas.openxmlformats.org/package/2006/content-types"
const relImageType = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"

const (
	emuPerPixel      = 9525
	imageWidthPixels = 567
)

var imageWidthEMU = imageWidthPixels * emuPerPixel

// ------------------------------------------------------------ wire types

type reportExportRequest struct {
	// TemplateBase64 是原始 .docx；解析结果（标题下标/正文样式）由前端随
	// 请求带回，保证装配与预览解析的是同一批字节的同一套下标。
	TemplateBase64     string                `json:"template_base64"`
	FileName           string                `json:"file_name"`
	HeadingIndex       map[string]int        `json:"heading_index"`
	HeadingIndexes     []int                 `json:"heading_indexes"`
	DefaultBodyStyleID string                `json:"default_body_style_id"`
	Sections           []reportExportSection `json:"sections"`
}

type reportExportSection struct {
	ID     string              `json:"id"`
	Mode   string              `json:"mode"`
	Blocks []reportExportBlock `json:"blocks"`
	Images map[string]string   `json:"images"` // `${sectionId}#${blockIndex}` → data URL
}

type reportExportBlock struct {
	Type    string     `json:"type"`
	Text    string     `json:"text"`
	Caption string     `json:"caption"`
	Headers []string   `json:"headers"`
	Rows    [][]string `json:"rows"`
}

// ------------------------------------------------------------ handler

func (s *Server) handleAnalysisReportExport(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		writeJSON(w, map[string]string{"error": "method not allowed"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 96<<20)
	var req reportExportRequest
	if err := decodeJSON(w, r, &req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	if strings.TrimSpace(req.TemplateBase64) == "" {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "缺少模板内容（template_base64）"})
		return
	}
	template, err := base64.StdEncoding.DecodeString(strings.TrimSpace(req.TemplateBase64))
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "模板 base64 解码失败: " + err.Error()})
		return
	}
	started := time.Now()
	blob, err := fillReportDocx(template, req)
	if err != nil {
		log.Printf("[analysis] report export failed: %v", err)
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	log.Printf("[analysis] report export done (sections=%d images=%d bytes=%d elapsed=%s)",
		len(req.Sections), countExportImages(req.Sections), len(blob), time.Since(started).Round(time.Millisecond))
	w.Header().Set("Content-Type", docxContentType)
	w.Header().Set("Content-Disposition", "attachment; filename=report.docx")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(blob)
}

func countExportImages(sections []reportExportSection) int {
	total := 0
	for _, section := range sections {
		total += len(section.Images)
	}
	return total
}

// ------------------------------------------------------------ fill

type docxPackage struct {
	order       []string             // 原始条目顺序，重打包时保持
	originals   map[string]*zip.File // 原样拷贝的条目（CreateRaw）
	contents    map[string][]byte    // 需要修改或新增的条目
	pendingRels []string             // 待追加的 Relationship XML
	media       []docxMediaEntry
	nextImage   int
	nextRelID   int
}

type docxMediaEntry struct {
	path      string
	base64    string
	extension string
}

// fillReportDocx mirrors the browser implementation (docxTemplate.ts): align
// by body element index, splice generated fragments after each heading, keep
// template tables/sectPr handling and image relationships intact.
func fillReportDocx(template []byte, req reportExportRequest) ([]byte, error) {
	pkg, err := openDocxPackage(template)
	if err != nil {
		return nil, err
	}
	document, ok := pkg.contents["word/document.xml"]
	if !ok {
		return nil, fmt.Errorf("模板缺少 word/document.xml")
	}
	// 先摸清模板已用的 rId 编号与图片序号，避免新增项与包内既有资源撞号。
	pkg.prepareRelIDs()
	pkg.prepareMediaIndex()
	newDocument, err := fillDocumentXML(string(document), req, pkg)
	if err != nil {
		return nil, err
	}
	pkg.contents["word/document.xml"] = []byte(newDocument)

	if err := pkg.rewriteRelationships(); err != nil {
		return nil, err
	}
	pkg.ensureContentTypeDefaults()
	return pkg.write()
}

func openDocxPackage(template []byte) (*docxPackage, error) {
	reader, err := zip.NewReader(bytes.NewReader(template), int64(len(template)))
	if err != nil {
		return nil, fmt.Errorf("模板不是有效的 .docx：%w", err)
	}
	pkg := &docxPackage{
		originals: map[string]*zip.File{},
		contents:  map[string][]byte{},
		nextImage: 1,
		nextRelID: 1,
	}
	for _, file := range reader.File {
		pkg.order = append(pkg.order, file.Name)
		pkg.originals[file.Name] = file
		if file.FileInfo().IsDir() {
			continue
		}
		rc, err := file.Open()
		if err != nil {
			return nil, err
		}
		data, err := io.ReadAll(rc)
		rc.Close()
		if err != nil {
			return nil, err
		}
		pkg.contents[file.Name] = data
	}
	return pkg, nil
}

// ---------------------------------------------------------- XML scanning

type xmlSpan struct {
	start, end int
	local      string
}

type xmlEdit struct {
	start, end int
	text       string
}

// locateBody returns the offsets of the body element: openStart is the index
// of "<w:body", contentStart the first byte of its children, closeStart the
// index of "</w:body>".
func locateBody(document string) (openStart, contentStart, closeStart int, err error) {
	openStart = strings.Index(document, "<w:body")
	if openStart < 0 {
		return 0, 0, 0, fmt.Errorf("模板缺少文档正文（w:body）")
	}
	gtRel := strings.IndexByte(document[openStart:], '>')
	if gtRel < 0 {
		return 0, 0, 0, fmt.Errorf("模板 w:body 标签不完整")
	}
	contentStart = openStart + gtRel + 1
	closeStart = strings.LastIndex(document, "</w:body>")
	if closeStart < 0 || closeStart < contentStart {
		return 0, 0, 0, fmt.Errorf("模板缺少 </w:body>")
	}
	return openStart, contentStart, closeStart, nil
}

// splitTopLevelChildren returns the direct children of the body fragment as
// byte spans. Self-closing elements count as one span; comments/PIs skipped.
func splitTopLevelChildren(inner string) []xmlSpan {
	var spans []xmlSpan
	depth := 0
	openAt := -1
	openName := ""
	for i := 0; i < len(inner); {
		ltRel := strings.IndexByte(inner[i:], '<')
		if ltRel < 0 {
			break
		}
		lt := i + ltRel
		if strings.HasPrefix(inner[lt:], "<!--") {
			end := strings.Index(inner[lt+4:], "-->")
			if end < 0 {
				break
			}
			i = lt + 4 + end + 3
			continue
		}
		if strings.HasPrefix(inner[lt:], "<?") || strings.HasPrefix(inner[lt:], "<!") {
			end := strings.IndexByte(inner[lt:], '>')
			if end < 0 {
				break
			}
			i = lt + end + 1
			continue
		}
		gtRel := strings.IndexByte(inner[lt:], '>')
		if gtRel < 0 {
			break
		}
		gt := lt + gtRel
		raw := inner[lt+1 : gt]
		isEnd := strings.HasPrefix(raw, "/")
		if isEnd {
			raw = raw[1:]
		}
		selfClosing := strings.HasSuffix(raw, "/")
		name := elementName(strings.TrimSuffix(raw, "/"))
		switch {
		case isEnd:
			depth--
			if depth == 0 && openAt >= 0 {
				spans = append(spans, xmlSpan{start: openAt, end: gt + 1, local: openName})
				openAt = -1
			}
		case selfClosing:
			if depth == 0 {
				spans = append(spans, xmlSpan{start: lt, end: gt + 1, local: name})
			}
		default:
			if depth == 0 {
				openAt = lt
				openName = name
			}
			depth++
		}
		i = gt + 1
	}
	return spans
}

func elementName(raw string) string {
	for i := 0; i < len(raw); i++ {
		switch raw[i] {
		case ' ', '\t', '\n', '\r', '/':
			return raw[:i]
		}
	}
	return raw
}

// findFirstSectPr returns the first body-level w:sectPr (Word 要求它必须是
// body 的最后一个子节点)。段落内部的 sectPr 是分节符，不动。
func findFirstSectPr(children []xmlSpan) (xmlSpan, bool) {
	for _, span := range children {
		if span.local == "w:sectPr" {
			return span, true
		}
	}
	return xmlSpan{}, false
}

// ---------------------------------------------------------- XML builders

func xmlEscape(value string) string {
	replacer := strings.NewReplacer(
		"&", "&amp;",
		"<", "&lt;",
		">", "&gt;",
		`"`, "&quot;",
		"'", "&#39;",
	)
	return replacer.Replace(value)
}

func textParagraph(text, styleID string) string {
	var b strings.Builder
	b.WriteString("<w:p>")
	if styleID != "" {
		b.WriteString(`<w:pPr><w:pStyle w:val="` + xmlEscape(styleID) + `"/></w:pPr>`)
	}
	b.WriteString(`<w:r><w:t xml:space="preserve">` + xmlEscape(text) + `</w:t></w:r></w:p>`)
	return b.String()
}

func captionParagraph(caption, position string) string {
	// 表题在表格上方（段后留白），图题在图片下方（段前留白）——与模板惯例一致。
	spacing := `<w:spacing w:after="80"/>`
	if position == "below" {
		spacing = `<w:spacing w:before="80"/>`
	}
	return `<w:p><w:pPr>` + spacing + `<w:jc w:val="center"/></w:pPr>` +
		`<w:r><w:rPr><w:b/><w:sz w:val="21"/></w:rPr><w:t xml:space="preserve">` + xmlEscape(caption) + `</w:t></w:r></w:p>`
}

func buildTable(headers []string, rows [][]string) string {
	var b strings.Builder
	b.WriteString(`<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>`)
	for _, side := range []string{"top", "left", "bottom", "right", "insideH", "insideV"} {
		b.WriteString(`<w:` + side + ` w:val="single" w:sz="4" w:color="BFBFBF"/>`)
	}
	b.WriteString(`</w:tblBorders></w:tblPr><w:tblGrid>`)
	for range headers {
		b.WriteString(`<w:gridCol w:w="1000"/>`)
	}
	b.WriteString(`</w:tblGrid>`)
	b.WriteString(tableRow(headers, true))
	for _, row := range rows {
		b.WriteString(tableRow(row, false))
	}
	b.WriteString(`</w:tbl>`)
	return b.String()
}

func tableRow(values []string, isHeader bool) string {
	var b strings.Builder
	b.WriteString(`<w:tr>`)
	for _, value := range values {
		b.WriteString(`<w:tc><w:tcPr>`)
		if isHeader {
			b.WriteString(`<w:shd w:val="clear" w:fill="D9E2F3"/>`)
		}
		b.WriteString(`</w:tcPr>`)
		run := `<w:r><w:t xml:space="preserve">` + xmlEscape(value) + `</w:t></w:r>`
		if isHeader {
			run = `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">` + xmlEscape(value) + `</w:t></w:r>`
		}
		b.WriteString(`<w:p>` + run + `</w:p></w:tc>`)
	}
	b.WriteString(`</w:tr>`)
	return b.String()
}

func imageParagraph(relID, name string, id int) string {
	cx := imageWidthEMU
	cy := (imageWidthEMU*55 + 50) / 100 // 0.55 倍，round 到整数 EMU
	var b strings.Builder
	b.WriteString(`<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing>`)
	b.WriteString(`<wp:inline distT="0" distB="0" distL="0" distR="0">`)
	fmt.Fprintf(&b, `<wp:extent cx="%d" cy="%d"/>`, cx, cy)
	b.WriteString(`<wp:effectExtent l="0" t="0" r="0" b="0"/>`)
	fmt.Fprintf(&b, `<wp:docPr id="%d" name="%s"/>`, id, xmlEscape(name))
	b.WriteString(`<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>`)
	b.WriteString(`<a:graphic><a:graphicData uri="` + nsPIC + `">`)
	b.WriteString(`<pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="` + xmlEscape(name) + `"/><pic:cNvPicPr/></pic:nvPicPr>`)
	b.WriteString(`<pic:blipFill><a:blip r:embed="` + xmlEscape(relID) + `"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`)
	fmt.Fprintf(&b, `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="%d" cy="%d"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`, cx, cy)
	b.WriteString(`</pic:pic></a:graphicData></a:graphic>`)
	b.WriteString(`</wp:inline></w:drawing></w:r></w:p>`)
	return b.String()
}

// ensureRootNamespaces declares the prefixes used by generated fragments on
// the root element, once, mirroring declareNamespaces() in docxTemplate.ts.
func ensureRootNamespaces(document string) string {
	rootStart := strings.Index(document, "<w:document")
	if rootStart < 0 {
		return document
	}
	gtRel := strings.IndexByte(document[rootStart:], '>')
	if gtRel < 0 {
		return document
	}
	gt := rootStart + gtRel
	tag := document[rootStart:gt]
	var add strings.Builder
	for _, decl := range [][2]string{{"wp", nsWP}, {"a", nsA}, {"pic", nsPIC}, {"r", nsR}, {"w", nsW}} {
		if !strings.Contains(tag, `xmlns:`+decl[0]+`=`) {
			add.WriteString(` xmlns:` + decl[0] + `="` + decl[1] + `"`)
		}
	}
	if add.Len() == 0 {
		return document
	}
	if strings.HasSuffix(strings.TrimRight(tag, " \t\r\n"), "/") {
		trimmed := strings.TrimRight(document[rootStart:gt], " \t\r\n")
		trimmed = strings.TrimSuffix(trimmed, "/")
		return document[:rootStart] + trimmed + add.String() + "/>" + document[gt+1:]
	}
	return document[:gt] + add.String() + document[gt:]
}

// fillDocumentXML performs the body surgery on word/document.xml.
func fillDocumentXML(document string, req reportExportRequest, pkg *docxPackage) (string, error) {
	_, contentStart, closeStart, err := locateBody(document)
	if err != nil {
		return "", err
	}
	inner := document[contentStart:closeStart]
	children := splitTopLevelChildren(inner)

	// 先算好每节的"标题 + 自有段落"，再统一做区间替换：一旦开始删除/插入，
	// 下标就对不上原文档了（与浏览器实现同一策略）。
	var edits []xmlEdit
	for _, section := range req.Sections {
		if section.Mode == "keep" || len(section.Blocks) == 0 {
			continue
		}
		headingAt, ok := req.HeadingIndex[section.ID]
		if !ok || headingAt < 0 || headingAt >= len(children) || children[headingAt].local != "w:p" {
			continue
		}
		nextHeadingAt := len(children)
		for _, value := range req.HeadingIndexes {
			if value > headingAt && value < nextHeadingAt {
				nextHeadingAt = value
			}
		}
		owned := make([]xmlSpan, 0, nextHeadingAt-headingAt)
		for cursor := headingAt + 1; cursor < nextHeadingAt; cursor++ {
			// 只替换段落；模板表格与分节符保持原样。
			if children[cursor].local == "w:p" {
				owned = append(owned, children[cursor])
			}
		}
		fragment, err := buildSectionFragment(section, req.DefaultBodyStyleID, pkg)
		if err != nil {
			return "", err
		}
		if fragment == "" {
			continue
		}
		if section.Mode == "append" {
			at := children[headingAt].end
			if len(owned) > 0 {
				at = owned[len(owned)-1].end
			}
			edits = append(edits, xmlEdit{start: at, end: at, text: fragment})
			continue
		}
		if len(owned) > 0 {
			edits = append(edits, xmlEdit{start: owned[0].start, end: owned[len(owned)-1].end, text: fragment})
		} else {
			at := children[headingAt].end
			edits = append(edits, xmlEdit{start: at, end: at, text: fragment})
		}
	}

	// w:sectPr 必须是正文的最后一个子节点（Word 分节符）。
	if span, ok := findFirstSectPr(children); ok {
		last := len(children) > 0 && children[len(children)-1].local == "w:sectPr" && children[len(children)-1].end == span.end
		if !last {
			edits = append(edits, xmlEdit{start: span.start, end: span.end})
			// 重新追加到最后：尾部纯插入（start == end == len(inner)）。
			edits = append(edits, xmlEdit{start: len(inner), end: len(inner), text: inner[span.start:span.end]})
		}
	}

	// 稳定排序后一次性拼接；同一位置的多个编辑按加入顺序生效。
	sortEdits(edits)
	rebuilt := spliceEdits(inner, edits)

	document = document[:contentStart] + rebuilt + document[closeStart:]
	document = ensureRootNamespaces(document)
	if !strings.HasPrefix(strings.TrimSpace(document), "<?xml") {
		document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` + "\r\n" + document
	}
	return document, nil
}

// sortEdits is a stable insertion sort by start offset (same-start edits keep
// their relative order so that insert-after-delete still works).
func sortEdits(edits []xmlEdit) {
	for i := 1; i < len(edits); i++ {
		item := edits[i]
		j := i - 1
		for j >= 0 && edits[j].start > item.start {
			edits[j+1] = edits[j]
			j--
		}
		edits[j+1] = item
	}
}

// spliceEdits applies non-overlapping [start,end) replacements plus pure
// insertions (start == end) against the original string.
func spliceEdits(inner string, edits []xmlEdit) string {
	var out strings.Builder
	cursor := 0
	for _, e := range edits {
		if e.start < cursor || e.start > len(inner) {
			continue // 已被前面的编辑覆盖
		}
		out.WriteString(inner[cursor:e.start])
		out.WriteString(e.text)
		cursor = e.end
	}
	out.WriteString(inner[cursor:])
	return out.String()
}

// buildSectionFragment renders one section's blocks into WordprocessingML.
func buildSectionFragment(section reportExportSection, bodyStyleID string, pkg *docxPackage) (string, error) {
	var out strings.Builder
	for index, block := range section.Blocks {
		imageKey := fmt.Sprintf("%s#%d", section.ID, index)
		switch block.Type {
		case "table":
			if len(block.Headers) > 0 && len(block.Rows) > 0 {
				if strings.TrimSpace(block.Caption) != "" {
					out.WriteString(captionParagraph(block.Caption, "above"))
				}
				out.WriteString(buildTable(block.Headers, block.Rows))
			}
		case "figure", "diagram":
			if dataURL := strings.TrimSpace(section.Images[imageKey]); dataURL != "" {
				base64Data, extension, err := dataURLToBase64(dataURL)
				if err != nil {
					return "", err
				}
				ext := extension
				path := fmt.Sprintf("word/media/image%d.%s", pkg.nextImage, ext)
				// 关系文件在 word/_rels 下，Target 相对 word/ 目录，写成包内全路径
				// 会让 Word 找不到图片。
				relID := pkg.addImageRelationship(strings.TrimPrefix(path, "word/"))
				pkg.media = append(pkg.media, docxMediaEntry{path: path, base64: base64Data, extension: ext})
				out.WriteString(imageParagraph(relID, imageKey, pkg.nextImage))
				pkg.nextImage++
			}
			if strings.TrimSpace(block.Caption) != "" {
				out.WriteString(captionParagraph(block.Caption, "below"))
			}
		default:
			for _, line := range splitTextLines(block.Text) {
				out.WriteString(textParagraph(line, bodyStyleID))
			}
		}
	}
	return out.String(), nil
}

func splitTextLines(text string) []string {
	parts := strings.Split(text, "\n")
	lines := make([]string, 0, len(parts))
	for _, part := range parts {
		line := strings.TrimSpace(part)
		if line != "" {
			lines = append(lines, line)
		}
	}
	return lines
}

var dataURLPattern = regexp.MustCompile(`^data:image/([a-zA-Z0-9.+-]+);base64,(.*)$`)

func dataURLToBase64(dataURL string) (string, string, error) {
	match := dataURLPattern.FindStringSubmatch(dataURL)
	if match == nil {
		return "", "", fmt.Errorf("图片数据格式不正确（需要 base64 data URL）")
	}
	mime := strings.ToLower(match[1])
	// Word 里可靠嵌入的是位图；SVG 必须先在浏览器侧光栅化成 PNG。
	if mime != "png" && mime != "jpeg" && mime != "jpg" {
		return "", "", fmt.Errorf("图片格式 %s 无法嵌入 Word，请改用 PNG", mime)
	}
	extension := "png"
	if mime == "jpeg" || mime == "jpg" {
		extension = "jpg"
	}
	return match[2], extension, nil
}

// ------------------------------------------------------ relationships

var relIDPattern = regexp.MustCompile(`Id="rId(\d+)"`)
var mediaIndexPattern = regexp.MustCompile(`^word/media/image(\d+)\.`)

// prepareRelIDs 让新分配的 rId 从模板已用的最大值之后开始，避免撞号。
func (p *docxPackage) prepareRelIDs() {
	next := 1
	for _, match := range relIDPattern.FindAllStringSubmatch(string(p.contents["word/_rels/document.xml.rels"]), -1) {
		if value, err := strconv.Atoi(match[1]); err == nil && value+1 > next {
			next = value + 1
		}
	}
	p.nextRelID = next
}

// prepareMediaIndex 让新图片从模板已用的 imageN 之后开始编号。
func (p *docxPackage) prepareMediaIndex() {
	max := 0
	for _, name := range p.order {
		if match := mediaIndexPattern.FindStringSubmatch(name); match != nil {
			if value, err := strconv.Atoi(match[1]); err == nil && value > max {
				max = value
			}
		}
	}
	p.nextImage = max + 1
}

func (p *docxPackage) addImageRelationship(target string) string {
	id := "rId" + strconv.Itoa(p.nextRelID)
	p.nextRelID++
	p.pendingRels = append(p.pendingRels, fmt.Sprintf(`<Relationship Id="%s" Type="%s" Target="%s"/>`, id, relImageType, xmlEscape(target)))
	return id
}

func (p *docxPackage) rewriteRelationships() error {
	if len(p.pendingRels) == 0 {
		return nil
	}
	const path = "word/_rels/document.xml.rels"
	xml := string(p.contents[path])
	if strings.TrimSpace(xml) == "" {
		xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="` + nsREL + `"></Relationships>`
	}
	closing := "</Relationships>"
	if index := strings.LastIndex(xml, closing); index >= 0 {
		xml = xml[:index] + strings.Join(p.pendingRels, "") + xml[index:]
	} else {
		xml += strings.Join(p.pendingRels, "")
	}
	p.contents[path] = []byte(xml)
	p.pendingRels = nil
	return nil
}

// ensureContentTypeDefaults mirrors the browser side: make sure every image
// extension we may embed has a Default entry, inserted right after the root tag.
func (p *docxPackage) ensureContentTypeDefaults() {
	xml, ok := p.contents["[Content_Types].xml"]
	if !ok {
		return
	}
	text := string(xml)
	missing := make([]string, 0, 4)
	for _, extension := range []string{"png", "jpeg", "jpg", "gif"} {
		if !strings.Contains(strings.ToLower(text), `extension="`+extension+`"`) {
			missing = append(missing, extension)
		}
	}
	if len(missing) == 0 {
		return
	}
	insert := strings.Index(text, ">")
	if insert < 0 {
		return
	}
	var add strings.Builder
	for _, extension := range missing {
		contentType := "image/" + extension
		if extension == "jpg" {
			contentType = "image/jpeg"
		}
		add.WriteString(fmt.Sprintf(`<Default Extension="%s" ContentType="%s"/>`, extension, contentType))
	}
	text = text[:insert+1] + add.String() + text[insert+1:]
	p.contents["[Content_Types].xml"] = []byte(text)
}

// ------------------------------------------------------ write

func (p *docxPackage) write() ([]byte, error) {
	buffer := new(bytes.Buffer)
	writer := zip.NewWriter(buffer)
	for _, name := range p.order {
		if data, ok := p.contents[name]; ok && isReplacedEntry(name) {
			header := &zip.FileHeader{Name: name, Method: zip.Deflate, Modified: time.Now()}
			entry, err := writer.CreateHeader(header)
			if err != nil {
				return nil, err
			}
			if _, err := entry.Write(data); err != nil {
				return nil, err
			}
			continue
		}
		original := p.originals[name]
		if original == nil || original.FileInfo().IsDir() {
			continue
		}
		// 未改动的条目原样拷贝压缩数据，避免整包重新 deflate。
		raw, err := writer.CreateRaw(&original.FileHeader)
		if err != nil {
			return nil, err
		}
		rc, err := original.Open()
		if err != nil {
			return nil, err
		}
		if _, err := io.Copy(raw, rc); err != nil {
			rc.Close()
			return nil, err
		}
		rc.Close()
	}
	for _, item := range p.media {
		data, err := base64.StdEncoding.DecodeString(item.base64)
		if err != nil {
			return nil, fmt.Errorf("图片 %s base64 解码失败: %w", item.path, err)
		}
		header := &zip.FileHeader{Name: item.path, Method: zip.Deflate, Modified: time.Now()}
		entry, err := writer.CreateHeader(header)
		if err != nil {
			return nil, err
		}
		if _, err := entry.Write(data); err != nil {
			return nil, err
		}
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

func isReplacedEntry(name string) bool {
	return name == "word/document.xml" || name == "word/_rels/document.xml.rels" || name == "[Content_Types].xml"
}
