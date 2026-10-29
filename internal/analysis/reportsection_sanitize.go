package analysis

import (
	"encoding/json"
	"fmt"
	"strings"
)

// ParseSectionAnswer extracts the section JSON from raw model output,
// tolerating markdown fences and surrounding prose (same tolerance as
// ParseReport).
func ParseSectionAnswer(content string) (SectionAnswer, error) {
	raw := stripCodeFence(strings.TrimSpace(content))
	var answer SectionAnswer
	if err := json.Unmarshal([]byte(raw), &answer); err == nil {
		return answer, nil
	}
	index := strings.Index(raw, "{")
	if index < 0 {
		return SectionAnswer{}, fmt.Errorf("LLM 输出中找不到 JSON 对象")
	}
	decoder := json.NewDecoder(strings.NewReader(raw[index:]))
	if err := decoder.Decode(&answer); err != nil {
		return SectionAnswer{}, fmt.Errorf("LLM 输出不是合法 JSON: %w", err)
	}
	return answer, nil
}

// SanitizeSectionAnswer enforces the report contract on one generated section:
//   - the answer must target the section that was asked for,
//   - paragraph evidence_refs are filtered to keys actually provided,
//   - paragraph length is capped so one runaway answer cannot flood the
//     template (prompt asks for 80-160 chars; 220 allows natural endings),
//   - table/figure references must exist in the block catalog, and table data
//     is filled in from the measured records (never from the model),
//   - diagram edges must point at nodes the model declared,
//   - data_quality is downgraded when the context was damaged,
//   - acceptance verdict wording is reported as a warning (red line ①).
//
// Structural issues mean the answer must be regenerated; everything else is a
// warning the operator can read in the UI.
func SanitizeSectionAnswer(answer *SectionAnswer, section ReportSection, built BuiltContext, catalog []BlockSpec, runs []ReportRunInput) SanitizeResult {
	var result SanitizeResult
	warnf := func(format string, args ...any) {
		result.Warnings = append(result.Warnings, fmt.Sprintf(format, args...))
	}

	sectionID := strings.TrimSpace(answer.SectionID)
	if sectionID == "" {
		answer.SectionID = section.ID
		sectionID = section.ID
	}
	if sectionID != section.ID {
		result.Structural = append(result.Structural,
			fmt.Sprintf("section_id 不匹配：要求 %q，收到 %q", section.ID, sectionID))
	}

	allowed := make(map[string]bool, len(built.EvidenceKeys))
	for _, key := range built.EvidenceKeys {
		allowed[key] = true
	}
	knownBlocks := make(map[string]bool, len(catalog))
	for _, spec := range catalog {
		knownBlocks[spec.ID] = true
	}
	knownRecords := make(map[string]bool, len(runs))
	for _, run := range runs {
		if id := strings.TrimSpace(run.RecordID); id != "" {
			knownRecords[id] = true
		}
	}

	answer.DataQuality = sanitizeDataQuality(answer.DataQuality, built, warnf)
	answer.Digest = clip(strings.TrimSpace(answer.Digest), 400)

	kept := make([]ReportBlock, 0, len(answer.Blocks))
	for index, block := range answer.Blocks {
		position := index + 1
		switch block.Type {
		case BlockKindParagraph:
			block.Text = clip(strings.TrimSpace(block.Text), 220)
			block.Caption = clip(strings.TrimSpace(block.Caption), 200)
			if block.Text == "" {
				warnf("第 %d 个块缺少 text，已丢弃", position)
				continue
			}
			original := len(block.EvidenceRefs)
			block.EvidenceRefs = filterAllowed(block.EvidenceRefs, allowed)
			if len(block.EvidenceRefs) == 0 {
				warnf("第 %d 个块「%s」的 evidence_refs 全部不在允许列表内（幻觉引用），已丢弃该段",
					position, clip(block.Text, 40))
				continue
			}
			if len(block.EvidenceRefs) != original {
				warnf("第 %d 个块有 %d 个非法引用被剔除", position, original-len(block.EvidenceRefs))
			}
		case BlockKindTable, BlockKindFigure:
			blockID := strings.TrimSpace(block.BlockID)
			if blockID == "" {
				warnf("第 %d 个块缺少 block_id，已丢弃", position)
				continue
			}
			if !knownBlocks[blockID] {
				warnf("第 %d 个块引用了目录中不存在的数据块「%s」，已丢弃", position, clip(blockID, 80))
				continue
			}
			if block.RecordID != "" && !knownRecords[block.RecordID] {
				warnf("第 %d 个块指向未选中的记录「%s」，已重置为本节数据源", position, clip(block.RecordID, 80))
				block.RecordID = ""
			}
			block.Caption = clip(strings.TrimSpace(block.Caption), 200)
			// 表格数据一律由程序回填：模型只能决定「放哪张表」，不能决定表里的数。
			if block.Type == BlockKindTable {
				filled, ok := ResolveTableBlock(blockID, runs)
				if !ok || len(filled.Rows) == 0 {
					warnf("第 %d 个块引用的表「%s」没有可用数据，已丢弃", position, clip(blockID, 80))
					continue
				}
				filled.Caption = block.Caption
				if filled.Caption == "" {
					filled.Caption = tableBlockTitles[blockID]
				}
				filled.RecordID = block.RecordID
				block = filled
			}
		case BlockKindDiagram:
			block.Text = clip(strings.TrimSpace(block.Text), 6000)
			block.Caption = clip(strings.TrimSpace(block.Caption), 200)
			block.Nodes, block.Edges, block.Layers = sanitizeDiagram(block.Nodes, block.Edges, block.Layers)
			if len(block.Nodes) == 0 {
				warnf("第 %d 个框图没有任何有效节点，已丢弃", position)
				continue
			}
			if block.Text != "" && len(filterAllowed(block.EvidenceRefs, allowed)) == 0 && len(block.EvidenceRefs) > 0 {
				warnf("第 %d 个框图的 evidence_refs 全部不在允许列表内，已清空其引用", position)
			}
			block.EvidenceRefs = filterAllowed(block.EvidenceRefs, allowed)
		default:
			warnf("第 %d 个块类型未知（%q），已丢弃", position, clip(block.Type, 40))
			continue
		}
		kept = append(kept, block)
	}
	answer.Blocks = dedupeBlocks(kept, warnf)

	if len(answer.Blocks) == 0 {
		result.Structural = append(result.Structural, "没有任何通过校验的内容块（至少需要 1 段带合法引用的文字）")
		return result
	}

	// 红线 ①：验收判定属于平台规则引擎，不属于模型。prompt 禁止它，这里让
	// 违规在 UI 里可见，而不是让那句话以平台口径的面貌通过。
	if phrase := sectionVerdictPhrase(kept); phrase != "" {
		result.Warnings = append(result.Warnings,
			fmt.Sprintf("输出含验收判定措辞（%q）：验收结论只由平台规则引擎给出，本报告的该句不作为验收依据", phrase))
	}
	return result
}

func sanitizeDataQuality(declared string, built BuiltContext, warnf func(format string, args ...any)) string {
	contextDamaged := built.Truncated || len(built.Omitted) > 0
	declared = strings.TrimSpace(declared)
	switch {
	case declared == "":
		if contextDamaged {
			return DataQualityPartial
		}
		return DataQualityComplete
	case !validDataQuality[declared]:
		warnf("data_quality 取值非法(%q)，已按上下文状态重算", declared)
		if contextDamaged {
			return DataQualityPartial
		}
		return DataQualityComplete
	case declared == DataQualityComplete && contextDamaged:
		warnf("上下文存在截断/省略，data_quality 由 complete 下调为 partial")
		return DataQualityPartial
	default:
		return declared
	}
}

// sanitizeDiagram keeps only edges whose endpoints are declared nodes and
// normalizes the layer list, so the renderer never gets a dangling reference.
func sanitizeDiagram(nodes []DiagramNode, edges []DiagramEdge, layers []string) ([]DiagramNode, []DiagramEdge, []string) {
	keptNodes := make([]DiagramNode, 0, len(nodes))
	ids := make(map[string]bool, len(nodes))
	layerOrder := make([]string, 0, 4)
	seenLayer := map[string]bool{}
	for _, node := range nodes {
		id := strings.TrimSpace(node.ID)
		label := strings.TrimSpace(node.Label)
		if id == "" || label == "" || ids[id] {
			continue
		}
		layer := strings.TrimSpace(node.Layer)
		if layer == "" {
			layer = "默认层"
		}
		ids[id] = true
		keptNodes = append(keptNodes, DiagramNode{
			ID:    id,
			Label: clip(label, 60),
			Layer: clip(layer, 40),
			Note:  clip(strings.TrimSpace(node.Note), 120),
		})
		if !seenLayer[layer] {
			seenLayer[layer] = true
			layerOrder = append(layerOrder, layer)
		}
	}

	keptEdges := make([]DiagramEdge, 0, len(edges))
	for _, edge := range edges {
		from, to := strings.TrimSpace(edge.From), strings.TrimSpace(edge.To)
		if !ids[from] || !ids[to] || from == to {
			continue
		}
		keptEdges = append(keptEdges, DiagramEdge{
			From:  from,
			To:    to,
			Label: clip(strings.TrimSpace(edge.Label), 40),
		})
	}

	// 模型给的分层顺序优先；未声明的层按出现顺序补在末尾。
	keptLayers := make([]string, 0, len(layerOrder))
	declared := map[string]bool{}
	for _, layer := range layers {
		layer = strings.TrimSpace(layer)
		if layer == "" || declared[layer] || !seenLayer[layer] {
			continue
		}
		declared[layer] = true
		keptLayers = append(keptLayers, layer)
	}
	for _, layer := range layerOrder {
		if !declared[layer] {
			keptLayers = append(keptLayers, layer)
		}
	}
	return keptNodes, keptEdges, keptLayers
}

// dedupeBlocks 折叠一节内重复出现的内容块：模型偶尔会把同一段文字或同一张表
// 重复输出多次，直接拼接会在报告里成段复读。表格/图按 block_id 去重，段落与
// 框图按归一化后的文本去重（忽略空白差异），首次出现的保留。
func dedupeBlocks(blocks []ReportBlock, warnf func(format string, args ...any)) []ReportBlock {
	seen := make(map[string]bool, len(blocks))
	out := make([]ReportBlock, 0, len(blocks))
	dropped := 0
	for _, block := range blocks {
		key := dedupeKey(block)
		if key != "" && seen[key] {
			dropped++
			continue
		}
		if key != "" {
			seen[key] = true
		}
		out = append(out, block)
	}
	if dropped > 0 {
		warnf("本节有 %d 个内容块与前面的块完全重复，已合并", dropped)
	}
	return out
}

func dedupeKey(block ReportBlock) string {
	switch block.Type {
	case BlockKindParagraph:
		return "p:" + normalizeBlockText(block.Text)
	case BlockKindTable, BlockKindFigure:
		id := strings.TrimSpace(block.BlockID)
		if id == "" {
			return ""
		}
		return block.Type + ":" + id + ":" + strings.TrimSpace(block.RecordID)
	case BlockKindDiagram:
		return "d:" + normalizeBlockText(block.Text) + ":" + normalizeBlockText(block.Caption)
	default:
		return ""
	}
}

// normalizeBlockText 抹掉空白差异后再比对，让仅有缩进/换行不同的重复段落
// 也能被识别为同一块。
func normalizeBlockText(text string) string {
	return strings.Join(strings.Fields(strings.TrimSpace(text)), "")
}

// sectionVerdictPhrase scans paragraph text for acceptance verdict wording.
func sectionVerdictPhrase(blocks []ReportBlock) string {
	for _, block := range blocks {
		if block.Type != BlockKindParagraph {
			continue
		}
		if match := acceptanceVerdictRe.FindString(block.Text); match != "" {
			return clip(match, 80)
		}
	}
	return ""
}
