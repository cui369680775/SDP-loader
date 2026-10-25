// Package agentkb turns the product knowledge documents into retrievable
// chunks for the built-in assistant.
//
// The assessment path injects every document (24K characters). A chat turn
// cannot afford that: the operator asks one narrow question ("103 的在线用户
// 到多少"), and padding the context with architecture and log-format chapters
// both costs tokens and pulls the model off the question. Retrieval keeps the
// same source of truth while only paying for the paragraphs that score.
package agentkb

import (
	"math"
	"regexp"
	"sort"
	"strings"
)

// Doc is one knowledge file. Name keeps the ".md" suffix so a citation can be
// traced back to the exact file an operator can open.
type Doc struct {
	Name    string
	Content string
}

// Chunk is one retrievable section: a markdown heading plus its body.
type Chunk struct {
	Doc    string
	Title  string
	Body   string
	Score  float64
	Source int
}

const (
	// DefaultBudget is deliberately below the assessment path's 24K: the chat
	// also carries tool schemas and tool results, and a retrieval miss is
	// recoverable by asking again, whereas an overlong prompt fails outright.
	DefaultBudget = 7000
	// chunkMinChars drops boilerplate headings with no body worth sending.
	chunkMinChars = 40
	// maxChunksPerDoc keeps one verbose document from crowding out the others
	// when several files discuss the same keyword.
	maxChunksPerDoc = 4
)

var headingPattern = regexp.MustCompile(`^(#{1,3})\s+(.*)$`)

// metricAliases maps the operator's vocabulary onto the words the documents
// actually use. Without this, "吞吐" would not match a paragraph that only
// says "iperf3" and "Mbps".
var metricAliases = map[string][]string{
	"吞吐":   {"吞吐", "iperf", "mbps", "带宽", "udp"},
	"带宽":   {"带宽", "mbps", "iperf", "吞吐"},
	"在线":   {"在线", "alive", "ready", "在线用户", "refresh"},
	"并发":   {"并发", "concurrent", "hold_open", "连接"},
	"连接":   {"连接", "concurrent", "cps", "connection"},
	"新建":   {"新建", "cps", "connection_rate", "每秒"},
	"登录":   {"登录", "login", "authinfo", "mfa", "accesspolicy"},
	"控制层":  {"控制层", "控制器", "controller", "authinfo", "accesspolicy"},
	"控制器":  {"控制器", "控制层", "controller", "accesspolicy"},
	"cpu":  {"cpu", "处理器", "核"},
	"内存":   {"内存", "memory", "mem"},
	"磁盘":   {"磁盘", "disk", "io"},
	"端口":   {"端口", "port", "10021", "10022"},
	"报告":   {"报告", "report", "docx", "证据"},
	"阈值":   {"阈值", "红线", "90%", "3 秒", "3s"},
	"agent": {"agent", "施压", "发压"},
	"环境":   {"环境", "被测端", "拓扑"},
	"错误":   {"错误", "error", "失败", "错误率"},
	"tps":  {"tps", "rps", "吞吐量"},
	"rps":  {"rps", "tps", "每秒请求"},
}

// stopwords are query bigrams that carry no retrieval signal in Chinese and
// would otherwise match nearly every paragraph.
var stopwords = map[string]bool{
	"什么": true, "怎么": true, "如何": true, "可以": true, "现在": true,
	"这个": true, "那个": true, "多少": true, "是不": true, "不是": true,
	"我们": true, "你们": true, "他们": true, "一下": true, "帮我": true,
	"请问": true, "能不": true, "不能": true, "有没": true, "没有": true,
	"的是": true, "了吗": true, "还是": true, "以及": true, "如果": true,
}

// shortNumberPattern matches a standalone 2-3 digit number. Operators refer to
// environments and Agents by a short index ("103", "27", "28"), and that token
// is the strongest retrieval signal a question carries: asking about one
// environment must not put another environment's paragraph first.
//
// The pattern is deliberately generic rather than a list of this deployment's
// ids. Hard-coding ids tied the knowledge base to one test bed, and the docs
// themselves no longer name environments.
var shortNumberPattern = regexp.MustCompile(`(?:^|[^0-9])(\d{2,3})(?:[^0-9]|$)`)

// Split cuts a document at markdown headings of level 1-3. The heading text is
// kept because it is usually the most descriptive line in the section.
func Split(doc Doc) []Chunk {
	lines := strings.Split(doc.Content, "\n")
	var chunks []Chunk
	var title string
	var body []string
	flush := func() {
		text := strings.TrimSpace(strings.Join(body, "\n"))
		if len(text) < chunkMinChars {
			body = nil
			return
		}
		chunks = append(chunks, Chunk{Doc: doc.Name, Title: title, Body: text})
		body = nil
	}
	for _, line := range lines {
		if match := headingPattern.FindStringSubmatch(strings.TrimSpace(line)); match != nil {
			flush()
			title = strings.TrimSpace(match[2])
			continue
		}
		body = append(body, line)
	}
	flush()
	return chunks
}

type term struct {
	text   string
	weight float64
}

// queryTerms extracts weighted terms. Environment ids and domain vocabulary
// outrank generic bigrams so a paragraph that merely shares a common word does
// not outrank the one that answers the question.
func queryTerms(query string) []term {
	lower := strings.ToLower(query)
	seen := map[string]float64{}
	add := func(text string, weight float64) {
		text = strings.TrimSpace(text)
		if text == "" {
			return
		}
		if existing, ok := seen[text]; !ok || weight > existing {
			seen[text] = weight
		}
	}

	for _, match := range shortNumberPattern.FindAllStringSubmatch(lower, -1) {
		add(match[1], 6)
	}
	for keyword, aliases := range metricAliases {
		if !strings.Contains(lower, keyword) {
			continue
		}
		for _, alias := range aliases {
			add(alias, 3)
		}
	}
	for _, word := range strings.FieldsFunc(lower, func(r rune) bool {
		return r == ' ' || r == '	' || r == '\n' || r == ',' || r == '.' || r == '?' || r == ':' || r == ';'
	}) {
		if len([]rune(word)) >= 3 && !isCJK(word) {
			add(word, 2)
		}
	}
	runes := []rune(lower)
	for i := 0; i+1 < len(runes); i++ {
		pair := string(runes[i : i+2])
		if !isCJK(pair) || stopwords[pair] {
			continue
		}
		add(pair, 1)
	}

	terms := make([]term, 0, len(seen))
	for text, weight := range seen {
		terms = append(terms, term{text: text, weight: weight})
	}
	sort.Slice(terms, func(i, j int) bool {
		if terms[i].weight != terms[j].weight {
			return terms[i].weight > terms[j].weight
		}
		return terms[i].text < terms[j].text
	})
	return terms
}

func isCJK(text string) bool {
	for _, r := range text {
		if r >= 0x4E00 && r <= 0x9FFF {
			return true
		}
	}
	return false
}

func scoreChunk(chunk Chunk, terms []term) float64 {
	haystack := strings.ToLower(chunk.Title + "\n" + chunk.Body)
	titleLower := strings.ToLower(chunk.Title)
	score := 0.0
	for _, item := range terms {
		count := strings.Count(haystack, item.text)
		if count == 0 {
			continue
		}
		if count > 5 {
			count = 5
		}
		weight := item.weight * float64(count)
		// A term in the heading describes the whole section; the same term
		// buried in a table row describes one cell.
		if strings.Contains(titleLower, item.text) {
			weight *= 1.8
		}
		score += weight
	}
	if score == 0 {
		return 0
	}
	// Long sections contain more terms by accident; damp that without making
	// short sections win purely on brevity.
	return score / math.Sqrt(float64(len([]rune(chunk.Body)))/200+1)
}

// Search ranks every chunk and returns the highest scoring ones within budget.
// It never returns an empty result for a non-empty corpus: when nothing scores,
// the first chunk of each document is returned so the model still has the
// authoritative environment table rather than no grounding at all.
func Search(docs []Doc, query string, budget int) []Chunk {
	if budget <= 0 {
		budget = DefaultBudget
	}
	terms := queryTerms(query)
	var scored []Chunk
	var fallback []Chunk
	for _, doc := range docs {
		chunks := Split(doc)
		for index, chunk := range chunks {
			chunk.Source = index
			chunk.Score = scoreChunk(chunk, terms)
			if chunk.Score > 0 {
				scored = append(scored, chunk)
			}
			if index == 0 {
				fallback = append(fallback, chunk)
			}
		}
	}
	sort.SliceStable(scored, func(i, j int) bool {
		if scored[i].Score != scored[j].Score {
			return scored[i].Score > scored[j].Score
		}
		if scored[i].Doc != scored[j].Doc {
			return scored[i].Doc < scored[j].Doc
		}
		return scored[i].Source < scored[j].Source
	})
	if len(scored) == 0 {
		scored = fallback
	}

	perDoc := map[string]int{}
	used := 0
	selected := make([]Chunk, 0, 8)
	for _, chunk := range scored {
		if perDoc[chunk.Doc] >= maxChunksPerDoc {
			continue
		}
		size := len([]rune(chunk.Body))
		if used+size > budget && len(selected) > 0 {
			continue
		}
		if size > budget {
			chunk.Body = clipRunes(chunk.Body, budget-1)
			size = budget
		}
		selected = append(selected, chunk)
		perDoc[chunk.Doc]++
		used += size
		if used >= budget {
			break
		}
	}
	return selected
}

func clipRunes(text string, limit int) string {
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit]) + "…"
}

// Render formats the selection for the system prompt. The file and heading are
// kept inline so the model can cite where a fact came from instead of
// presenting retrieved text as its own recollection.
func Render(chunks []Chunk) string {
	if len(chunks) == 0 {
		return ""
	}
	var builder strings.Builder
	builder.WriteString("以下是与本次问题相关的知识库片段（按相关度排序，可能不完整）：")
	builder.WriteString("\n")
	for _, chunk := range chunks {
		builder.WriteString("\n### ")
		builder.WriteString(chunk.Doc)
		if chunk.Title != "" {
			builder.WriteString(" › ")
			builder.WriteString(chunk.Title)
		}
		builder.WriteString("\n")
		builder.WriteString(chunk.Body)
		builder.WriteString("\n")
	}
	return builder.String()
}

// Score reports how strongly one piece of text matches a query. Callers that
// rank their own records (memory facts, run notes) must use the same vocabulary
// mapping as knowledge retrieval, otherwise "在线用户" would not match a fact
// that only says "alive".
func Score(text, query string) float64 {
	terms := queryTerms(query)
	if len(terms) == 0 {
		return 0
	}
	return scoreChunk(Chunk{Body: text}, terms)
}

// Terms exposes the weighted query terms in order, for diagnostics and tests.
func Terms(query string) []string {
	terms := queryTerms(query)
	out := make([]string, 0, len(terms))
	for _, item := range terms {
		out = append(out, item.text)
	}
	return out
}
