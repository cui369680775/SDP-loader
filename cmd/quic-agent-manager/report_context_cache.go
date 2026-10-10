package main

// 模板化报告按节推进，但每一节用到的证据上下文（记录裁剪 + 脱敏 + 知识库 + 目录）
// 在整篇报告里是同一个产物：变的只有 section 与 prior_sections，而它们是在
// 缓存之后才拼进 prompt 的。原来每个章节请求都重新裁剪/脱敏/序列化一次大包
//（默认 96k 字符预算），十个章节就是十次同样的 CPU 与传输开销。
// 这里按"记录内容指纹 + 目录 + 知识库 + 开关 + 预算"缓存 BuildReportContext：
// 记录内容变一个字节指纹就变，下一节自动重建，不会拿到过期数据。

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strconv"
	"sync"
	"time"

	"quic-loader/internal/analysis"
)

const (
	// 六份报告上下文足够覆盖"一篇模板 + 换一次记录集"，再多没有收益。
	defaultReportContextCacheSize = 6
	defaultReportContextCacheTTL  = 15 * time.Minute
)

type reportContextCache struct {
	mu      sync.Mutex
	entries map[string]reportContextEntry
	order   []string // LRU：末尾最新
	hits    int
	misses  int
	limit   int
	ttl     time.Duration
}

type reportContextEntry struct {
	context  analysis.BuiltContext
	storedAt time.Time
}

func newReportContextCache(limit int, ttl time.Duration) *reportContextCache {
	return &reportContextCache{
		entries: map[string]reportContextEntry{},
		limit:   limit,
		ttl:     ttl,
	}
}

func (c *reportContextCache) get(key string) (analysis.BuiltContext, bool) {
	if c == nil || c.limit <= 0 {
		return analysis.BuiltContext{}, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[key]
	if !ok {
		c.misses++
		return analysis.BuiltContext{}, false
	}
	if c.ttl > 0 && time.Since(entry.storedAt) > c.ttl {
		delete(c.entries, key)
		c.dropOrder(key)
		c.misses++
		return analysis.BuiltContext{}, false
	}
	c.hits++
	c.dropOrder(key)
	c.order = append(c.order, key)
	return entry.context, true
}

func (c *reportContextCache) put(key string, built analysis.BuiltContext) {
	if c == nil || c.limit <= 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.dropOrder(key)
	c.order = append(c.order, key)
	c.entries[key] = reportContextEntry{context: built, storedAt: time.Now()}
	for len(c.order) > c.limit {
		oldest := c.order[0]
		c.order = c.order[1:]
		delete(c.entries, oldest)
	}
}

// dropOrder removes a key's single position in the recency list.
func (c *reportContextCache) dropOrder(key string) {
	for index, item := range c.order {
		if item == key {
			c.order = append(c.order[:index], c.order[index+1:]...)
			return
		}
	}
}

func (c *reportContextCache) stats() (hits, misses int) {
	if c == nil {
		return 0, 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.hits, c.misses
}

func (s *Server) ensureReportContextCache() *reportContextCache {
	s.reportCtxOnce.Do(func() {
		s.reportCtx = newReportContextCache(defaultReportContextCacheSize, defaultReportContextCacheTTL)
	})
	return s.reportCtx
}

// reportContextForSection 返回本节要用的证据上下文：整篇报告输入不变时直接复用
// 缓存，避免每节都重新裁剪/脱敏/序列化一份大包。
func (s *Server) reportContextForSection(runs []analysis.ReportRunInput, catalog []analysis.BlockSpec, opts analysis.ReportContextOptions) analysis.BuiltContext {
	cache := s.ensureReportContextCache()
	key := reportContextKey(runs, catalog, opts)
	if built, ok := cache.get(key); ok {
		return built
	}
	built := analysis.BuildReportContext(runs, catalog, opts)
	cache.put(key, built)
	return built
}

// reportContextKey 对所有会改变 BuildReportContext 产物的输入做指纹：记录内容
// （顺序敏感——证据键带 runs[i] 前缀）、可疑点、目录、知识库正文，以及裁剪/
// 脱敏开关与预算。章节本身与 prior_sections 不参与，它们在缓存之后才拼 prompt。
func reportContextKey(runs []analysis.ReportRunInput, catalog []analysis.BlockSpec, opts analysis.ReportContextOptions) string {
	hash := sha256.New()
	write := func(parts ...string) {
		for _, part := range parts {
			var length [8]byte
			binary.LittleEndian.PutUint64(length[:], uint64(len(part)))
			_, _ = hash.Write(length[:])
			_, _ = hash.Write([]byte(part))
		}
	}
	for _, run := range runs {
		record, err := json.Marshal(run.Record)
		if err != nil {
			record = []byte(fmt.Sprintf("%v", run.Record))
		}
		points, err := json.Marshal(run.Points)
		if err != nil {
			points = []byte(fmt.Sprintf("%v", run.Points))
		}
		write(run.RecordID, string(record), string(points))
	}
	for _, spec := range catalog {
		write(spec.ID, spec.Kind, spec.Title, spec.RecordID)
	}
	for _, doc := range opts.Knowledge {
		write(doc.Name, doc.Content)
	}
	write(
		strconv.Itoa(opts.MaxChars),
		strconv.FormatBool(opts.KeepSensitive),
		strconv.FormatBool(opts.IncludeKnowledge),
		strconv.FormatBool(opts.ExcludeLogs),
	)
	return hex.EncodeToString(hash.Sum(nil))
}
