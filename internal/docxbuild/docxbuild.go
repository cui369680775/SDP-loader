// Package docxbuild writes a minimal, valid .docx from scratch.
//
// The existing report export path (cmd/quic-agent-manager/report_export.go)
// splices generated fragments into a human-authored template. That is right for
// a styled report, but an evidence-driven report has no template: it is built
// only from run records, so it must not depend on a file someone has to keep.
//
// Only the OOXML parts Word actually requires are emitted, and no third-party
// dependency is used: archive/zip is in the standard library, which keeps the
// Manager build reproducible in this environment.
package docxbuild

import (
	"archive/zip"
	"bytes"
	"fmt"
	"strings"
	"time"
)

const (
	contentTypeXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Default Extension="jpeg" ContentType="image/jpeg"/>
<Default Extension="jpg" ContentType="image/jpeg"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`

	rootRelsXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`
)

// stylesXML defines the styles this package emits. Explicit sizes and spacing
// keep the output readable without depending on the reader's defaults.
const stylesXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr>
<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="宋体"/>
<w:sz w:val="21"/><w:szCs w:val="21"/>
</w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault>
</w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/>
<w:pPr><w:spacing w:before="120" w:after="240"/><w:jc w:val="center"/></w:pPr>
<w:rPr><w:b/><w:sz w:val="44"/><w:szCs w:val="44"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>
<w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr>
<w:rPr><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/>
<w:pPr><w:keepNext/><w:spacing w:before="180" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr>
<w:rPr><w:b/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/>
<w:pPr><w:jc w:val="center"/><w:spacing w:before="60" w:after="120"/></w:pPr>
<w:rPr><w:b/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>
</w:styles>`

const nsW = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
const nsR = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const nsWP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
const nsA = "http://schemas.openxmlformats.org/drawingml/2006/main"
const nsPIC = "http://schemas.openxmlformats.org/drawingml/2006/picture"

// emuPerPixel converts CSS pixels to EMU (1 inch = 914400 EMU, 96 px/inch).
const emuPerPixel = 9525

// A document is built as an ordered list of body fragments.
type Doc struct {
	title     string
	blocks    []string
	media     []Media
	nextRel   int
	nextDocPr int
}

// Media is an image to embed. Name is the caption shown under the image.
type Media struct {
	FileName string
	Data     []byte
	WidthPx  int
	Caption  string
}

func New(title string) *Doc {
	return &Doc{title: title, nextRel: 10, nextDocPr: 1}
}

func (d *Doc) Title(text string) {
	d.blocks = append(d.blocks, paragraph(text, "Title"))
}

// Heading levels 1 and 2 map to the styles above; deeper levels flatten to 2
// because the report never needs more structure than that.
func (d *Doc) Heading(level int, text string) {
	style := "Heading1"
	if level >= 2 {
		style = "Heading2"
	}
	d.blocks = append(d.blocks, paragraph(text, style))
}

func (d *Doc) Paragraph(text string) {
	for _, line := range strings.Split(text, "\n") {
		d.blocks = append(d.blocks, paragraph(line, ""))
	}
}

// Bullet renders a paragraph with a literal bullet: numbering.xml is a whole
// extra part, and a "• " prefix reads identically in every viewer.
func (d *Doc) Bullet(text string) {
	d.blocks = append(d.blocks, paragraph("• "+text, ""))
}

func (d *Doc) Caption(text string) {
	d.blocks = append(d.blocks, paragraph(text, "Caption"))
}

func (d *Doc) PageBreak() {
	d.blocks = append(d.blocks, `<w:p><w:r><w:br w:type="page"/></w:r></w:p>`)
}

// Table renders a bordered table. The first row is treated as a header.
func (d *Doc) Table(headers []string, rows [][]string) {
	d.TableWidths(headers, rows, nil)
}

// TableWidths renders a table with explicit relative column widths (in
// twips). Word needs the grid to match the cells, otherwise a two-column
// detail table gives the label the same space as the value and wraps it.
func (d *Doc) TableWidths(headers []string, rows [][]string, widths []int) {
	if len(headers) == 0 {
		return
	}
	grid := widths
	if len(grid) != len(headers) {
		grid = equalWidths(len(headers), 9000)
	}
	var b strings.Builder
	b.WriteString(`<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblLayout w:type="fixed"/><w:tblBorders>`)
	for _, side := range []string{"top", "left", "bottom", "right", "insideH", "insideV"} {
		b.WriteString(`<w:` + side + ` w:val="single" w:sz="4" w:color="BFBFBF"/>`)
	}
	b.WriteString(`</w:tblBorders></w:tblPr><w:tblGrid>`)
	for _, width := range grid {
		fmt.Fprintf(&b, `<w:gridCol w:w="%d"/>`, width)
	}
	b.WriteString(`</w:tblGrid>`)
	b.WriteString(tableRow(headers, true, grid))
	for _, row := range rows {
		b.WriteString(tableRow(padRow(row, len(headers)), false, grid))
	}
	b.WriteString(`</w:tbl>`)
	d.blocks = append(d.blocks, b.String())
}

// equalWidths spreads the printable width evenly; 9000 twips is a bit under
// A4's content width, so the table never overflows the page margin.
func equalWidths(count, total int) []int {
	if count == 0 {
		return nil
	}
	width := total / count
	widths := make([]int, count)
	for index := range widths {
		widths[index] = width
	}
	return widths
}

// Image embeds a PNG/JPEG with a caption. Width defaults to 480px, which fits
// inside A4 margins without overflowing.
func (d *Doc) Image(media Media) {
	if len(media.Data) == 0 {
		return
	}
	width := media.WidthPx
	if width <= 0 {
		width = 480
	}
	relID := fmt.Sprintf("rIdImg%d", d.nextRel)
	d.nextRel++
	fileName := media.FileName
	if fileName == "" {
		fileName = fmt.Sprintf("image%d.png", d.nextRel)
	}
	d.blocks = append(d.blocks, imageParagraph(relID, fileName, d.nextDocPr, width))
	d.nextDocPr++
	if strings.TrimSpace(media.Caption) != "" {
		d.blocks = append(d.blocks, paragraph(media.Caption, "Caption"))
	}
	media.FileName = fileName
	d.media = append(d.media, media)
}

// Bytes assembles the package.
func (d *Doc) Bytes() ([]byte, error) {
	if len(d.blocks) == 0 {
		return nil, fmt.Errorf("document has no content")
	}
	var document strings.Builder
	document.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` + "\n")
	document.WriteString(`<w:document xmlns:w="` + nsW + `" xmlns:r="` + nsR + `" xmlns:wp="` + nsWP + `" xmlns:a="` + nsA + `" xmlns:pic="` + nsPIC + `"><w:body>`)
	for _, block := range d.blocks {
		document.WriteString(block)
	}
	// A4 portrait with 1 inch margins, so the output does not depend on the
	// reader's locale defaults.
	document.WriteString(`<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>`)
	document.WriteString(`<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="851" w:footer="992" w:gutter="0"/>`)
	document.WriteString(`</w:sectPr></w:body></w:document>`)

	var buffer bytes.Buffer
	archive := zip.NewWriter(&buffer)
	if err := writePart(archive, "[Content_Types].xml", []byte(contentTypeXML)); err != nil {
		return nil, err
	}
	if err := writePart(archive, "_rels/.rels", []byte(rootRelsXML)); err != nil {
		return nil, err
	}
	if err := writePart(archive, "docProps/core.xml", coreProperties(d.title)); err != nil {
		return nil, err
	}
	if err := writePart(archive, "word/document.xml", []byte(document.String())); err != nil {
		return nil, err
	}
	if err := writePart(archive, "word/styles.xml", []byte(stylesXML)); err != nil {
		return nil, err
	}
	if err := writePart(archive, "word/_rels/document.xml.rels", d.documentRels()); err != nil {
		return nil, err
	}
	for index, media := range d.media {
		path := fmt.Sprintf("word/media/image%d%s", index+1, extensionFor(media.FileName))
		if err := writePart(archive, path, media.Data); err != nil {
			return nil, err
		}
	}
	if err := archive.Close(); err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

func (d *Doc) documentRels() []byte {
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` + "\n")
	b.WriteString(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`)
	b.WriteString(`<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`)
	relBase := 10
	for index := range d.media {
		relID := fmt.Sprintf("rIdImg%d", relBase+index)
		target := fmt.Sprintf("media/image%d%s", index+1, extensionFor(d.media[index].FileName))
		b.WriteString(`<Relationship Id="` + relID + `" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="` + target + `"/>`)
	}
	b.WriteString(`</Relationships>`)
	return []byte(b.String())
}

func writePart(archive *zip.Writer, name string, data []byte) error {
	writer, err := archive.Create(name)
	if err != nil {
		return err
	}
	_, err = writer.Write(data)
	return err
}

func coreProperties(title string) []byte {
	if strings.TrimSpace(title) == "" {
		title = "SDP 性能摸底报告"
	}
	stamp := time.Now().UTC().Format(time.RFC3339)
	return []byte(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>` + xmlEscape(title) + `</dc:title>
<dc:creator>sdp-perf</dc:creator>
<cp:lastModifiedBy>sdp-perf</cp:lastModifiedBy>
<dcterms:created xsi:type="dcterms:W3CDTF">` + stamp + `</dcterms:created>
<dcterms:modified xsi:type="dcterms:W3CDTF">` + stamp + `</dcterms:modified>
</cp:coreProperties>`)
}

func paragraph(text, styleID string) string {
	var b strings.Builder
	b.WriteString("<w:p>")
	if styleID != "" {
		b.WriteString(`<w:pPr><w:pStyle w:val="` + styleID + `"/></w:pPr>`)
	}
	b.WriteString(`<w:r><w:t xml:space="preserve">` + xmlEscape(text) + `</w:t></w:r></w:p>`)
	return b.String()
}

func tableRow(values []string, header bool, widths []int) string {
	var b strings.Builder
	b.WriteString(`<w:tr>`)
	for index, value := range values {
		width := 0
		if index < len(widths) {
			width = widths[index]
		}
		b.WriteString(`<w:tc><w:tcPr>`)
		if width > 0 {
			fmt.Fprintf(&b, `<w:tcW w:w="%d" w:type="dxa"/>`, width)
		}
		if header {
			b.WriteString(`<w:shd w:val="clear" w:fill="D9E2F3"/>`)
		}
		b.WriteString(`</w:tcPr><w:p>`)
		if header {
			b.WriteString(`<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">` + xmlEscape(value) + `</w:t></w:r>`)
		} else {
			b.WriteString(`<w:r><w:t xml:space="preserve">` + xmlEscape(value) + `</w:t></w:r>`)
		}
		b.WriteString(`</w:p></w:tc>`)
	}
	b.WriteString(`</w:tr>`)
	return b.String()
}

func imageParagraph(relID, name string, docPrID, widthPx int) string {
	cx := widthPx * emuPerPixel
	cy := cx * 9 / 16
	var b strings.Builder
	b.WriteString(`<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing>`)
	b.WriteString(`<wp:inline distT="0" distB="0" distL="0" distR="0">`)
	fmt.Fprintf(&b, `<wp:extent cx="%d" cy="%d"/>`, cx, cy)
	b.WriteString(`<wp:effectExtent l="0" t="0" r="0" b="0"/>`)
	fmt.Fprintf(&b, `<wp:docPr id="%d" name="%s"/>`, docPrID, xmlEscape(name))
	b.WriteString(`<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>`)
	b.WriteString(`<a:graphic><a:graphicData uri="` + nsPIC + `">`)
	b.WriteString(`<pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="` + xmlEscape(name) + `"/><pic:cNvPicPr/></pic:nvPicPr>`)
	b.WriteString(`<pic:blipFill><a:blip r:embed="` + relID + `"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`)
	fmt.Fprintf(&b, `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="%d" cy="%d"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`, cx, cy)
	b.WriteString(`</pic:pic></a:graphicData></a:graphic>`)
	b.WriteString(`</wp:inline></w:drawing></w:r></w:p>`)
	return b.String()
}

func padRow(row []string, width int) []string {
	if len(row) >= width {
		return row[:width]
	}
	padded := make([]string, width)
	copy(padded, row)
	return padded
}

func extensionFor(name string) string {
	lower := strings.ToLower(name)
	switch {
	case strings.HasSuffix(lower, ".png"):
		return ".png"
	case strings.HasSuffix(lower, ".jpg"), strings.HasSuffix(lower, ".jpeg"):
		return ".jpeg"
	}
	return ".png"
}

var xmlReplacer = strings.NewReplacer(
	"&", "&amp;",
	"<", "&lt;",
	">", "&gt;",
	`"`, "&quot;",
	"'", "&#39;",
)

func xmlEscape(value string) string {
	// Strip characters XML 1.0 forbids outright; a single control byte from a
	// log excerpt would otherwise make the whole document unopenable.
	cleaned := strings.Map(func(r rune) rune {
		switch {
		case r == '\t', r == '\n', r == '\r':
			return r
		case r < 0x20:
			return -1
		}
		return r
	}, value)
	return xmlReplacer.Replace(cleaned)
}
