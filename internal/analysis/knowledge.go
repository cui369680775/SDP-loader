package analysis

import "strings"

// KnowledgeDoc is one product-background document injected into the prompt as
// grounding facts (architecture / environments / acceptance rules). Names map
// to evidence keys "knowledge.<name>".
type KnowledgeDoc struct {
	Name    string
	Content string
}

const (
	// Per-document and total budgets keep the background chapter from
	// crowding out the run's own evidence inside the context window.
	knowledgePerDocMaxChars = 8000
	knowledgeTotalMaxChars  = 24000
)

type knowledgeChapter struct {
	Docs      []map[string]any
	Keys      []string
	Names     []string
	Truncated bool
}

func buildKnowledge(docs []KnowledgeDoc) *knowledgeChapter {
	chapter := &knowledgeChapter{}
	total := 0
	for _, doc := range docs {
		name := strings.TrimSpace(doc.Name)
		content := strings.TrimSpace(doc.Content)
		if name == "" || content == "" {
			continue
		}
		if total >= knowledgeTotalMaxChars {
			chapter.Truncated = true
			break
		}
		// -1 so a truncated result (clip appends "…") still fits the cap.
		content = clip(content, knowledgePerDocMaxChars-1)
		key := strings.TrimSuffix(name, ".md")
		chapter.Docs = append(chapter.Docs, map[string]any{
			"name":    key,
			"content": content,
		})
		chapter.Keys = append(chapter.Keys, "knowledge."+key)
		chapter.Names = append(chapter.Names, name)
		total += len(content)
	}
	return chapter
}

// filterKnowledgeKeys drops the chapter's own evidence keys after the section
// has been evicted for budget reasons.
func filterKnowledgeKeys(values []string) []string {
	out := make([]string, 0, len(values))
	for _, value := range values {
		if value == "data.knowledge" || strings.HasPrefix(value, "knowledge.") {
			continue
		}
		out = append(out, value)
	}
	return out
}
