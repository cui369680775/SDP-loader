// Package knowledge embeds the SDP product knowledge documents that the AI
// assessment injects into its LLM context. Documents live in this directory
// as sdp-*.md and are versioned with the repository; a Manager can override
// them at runtime with -knowledge-dir.
package knowledge

import (
	"embed"
	"strings"
)

//go:embed sdp-*.md
var files embed.FS

type Doc struct {
	Name    string
	Content string
}

// Docs returns the embedded documents sorted by file name.
func Docs() []Doc {
	entries, err := files.ReadDir(".")
	if err != nil {
		return nil
	}
	docs := make([]Doc, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".md") {
			continue
		}
		raw, err := files.ReadFile(entry.Name())
		if err != nil {
			continue
		}
		docs = append(docs, Doc{Name: entry.Name(), Content: string(raw)})
	}
	return docs
}
