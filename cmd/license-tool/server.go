package main

import (
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"quic-loader/internal/license"
)

//go:embed frontend
var frontend embed.FS

type server struct {
	store      *Store
	keyPath    string
	publicPath string
	outDir     string
}

func newServer(storePath, keyPath, publicPath, outDir string) (*server, error) {
	store, err := OpenStore(storePath)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return nil, fmt.Errorf("create issued dir: %w", err)
	}
	return &server{store: store, keyPath: keyPath, publicPath: publicPath, outDir: outDir}, nil
}

func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/status", s.handleStatus)
	mux.HandleFunc("POST /api/keygen", s.handleKeygen)
	mux.HandleFunc("POST /api/issue", s.handleIssue)
	mux.HandleFunc("GET /api/records", s.handleList)
	mux.HandleFunc("GET /api/records/export", s.handleExport)
	mux.HandleFunc("GET /api/records/{id}", s.handleDownload)
	mux.HandleFunc("DELETE /api/records/{id}", s.handleDelete)
	mux.HandleFunc("POST /api/records/{id}/revoke", s.handleRevoke)
	mux.HandleFunc("POST /api/verify", s.handleVerify)

	static, err := fs.Sub(frontend, "frontend")
	if err != nil {
		panic(err)
	}
	mux.Handle("GET /", http.FileServer(http.FS(static)))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Cache-Control", "no-store")
		}
		mux.ServeHTTP(w, r)
	})
}

type keyStatus struct {
	Path            string `json:"path"`
	Exists          bool   `json:"exists"`
	PublicKey       string `json:"public_key,omitempty"`
	CreatedAt       string `json:"created_at,omitempty"`
	MatchesEmbedded bool   `json:"matches_embedded"`
	Error           string `json:"error,omitempty"`
}

type statusResponse struct {
	Key               keyStatus `json:"key"`
	EmbeddedPublicKey string    `json:"embedded_public_key"`
	StorePath         string    `json:"store_path"`
	OutDir            string    `json:"out_dir"`
	RecordCount       int       `json:"record_count"`
	ServerTime        string    `json:"server_time"`
}

func (s *server) handleStatus(w http.ResponseWriter, r *http.Request) {
	embedded := ""
	if key, err := license.EmbeddedPublicKey(); err == nil {
		embedded = license.EncodePublicKey(key)
	}
	writeJSON(w, http.StatusOK, statusResponse{
		Key:               s.readKeyStatus(),
		EmbeddedPublicKey: strings.TrimSpace(embedded),
		StorePath:         s.store.Path(),
		OutDir:            s.outDir,
		RecordCount:       s.store.Count(),
		ServerTime:        time.Now().Format(time.RFC3339),
	})
}

func (s *server) readKeyStatus() keyStatus {
	status := keyStatus{Path: s.keyPath}
	raw, err := os.ReadFile(s.keyPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return status
		}
		status.Error = err.Error()
		return status
	}
	status.Exists = true
	publicKey, _, err := license.DecodeKeyPair(raw)
	if err != nil {
		status.Error = err.Error()
		return status
	}
	status.PublicKey = strings.TrimSpace(license.EncodePublicKey(publicKey))
	var meta struct {
		CreatedAt string `json:"created_at"`
	}
	if json.Unmarshal(raw, &meta) == nil {
		status.CreatedAt = meta.CreatedAt
	}
	if embedded, err := license.EmbeddedPublicKey(); err == nil {
		status.MatchesEmbedded = embedded.Equal(publicKey)
	}
	return status
}

type keygenRequest struct {
	Force bool `json:"force"`
}

func (s *server) handleKeygen(w http.ResponseWriter, r *http.Request) {
	var request keygenRequest
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil && !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "请求解析失败: "+err.Error())
		return
	}
	_, statErr := os.Stat(s.keyPath)
	keyExists := statErr == nil
	if keyExists && !request.Force {
		writeError(w, http.StatusConflict, fmt.Sprintf("签名私钥 %s 已存在；轮换会让所有已签发授权失效，请确认后强制生成", s.keyPath))
		return
	}
	publicKey, privateKey := license.NewKeyPair()
	if err := license.WriteKeyPair(s.keyPath, privateKey); err != nil {
		writeError(w, http.StatusInternalServerError, "写入私钥失败: "+err.Error())
		return
	}
	if err := os.WriteFile(s.publicPath, []byte(license.EncodePublicKey(publicKey)), 0o644); err != nil {
		writeError(w, http.StatusInternalServerError, "写入公钥失败: "+err.Error())
		return
	}
	var warnings []string
	if embedded, err := license.EmbeddedPublicKey(); err == nil && !embedded.Equal(publicKey) {
		warnings = append(warnings, fmt.Sprintf(
			"新公钥 %s 与程序内编译的公钥不同，必须通过 scripts/build_desktop.ps1 重新编译 Manager/Agent，否则已有程序会拒绝该密钥签发的授权",
			license.EncodePublicKey(publicKey)))
	}
	if keyExists {
		warnings = append(warnings, "轮换密钥后，此前签发的授权文件将全部失效")
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"public_key":  strings.TrimSpace(license.EncodePublicKey(publicKey)),
		"key_path":    s.keyPath,
		"public_path": s.publicPath,
		"warnings":    warnings,
	})
}

type issueRequest struct {
	Customer   string `json:"customer"`
	LicenseID  string `json:"license_id"`
	NotBefore  string `json:"not_before"`
	Days       int    `json:"days"`
	NotAfter   string `json:"not_after"`
	IssuedAt   string `json:"issued_at"`
	Note       string `json:"note"`
	SkipVerify bool   `json:"skip_verify"`
}

type issueResponse struct {
	Record   Record   `json:"record"`
	Warnings []string `json:"warnings,omitempty"`
}

func (s *server) handleIssue(w http.ResponseWriter, r *http.Request) {
	var request issueRequest
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		writeError(w, http.StatusBadRequest, "请求解析失败: "+err.Error())
		return
	}
	response, err := s.issue(request)
	if err != nil {
		writeError(w, http.StatusBadRequest, "签发失败: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *server) issue(request issueRequest) (*issueResponse, error) {
	customer := strings.TrimSpace(request.Customer)
	if customer == "" {
		return nil, errors.New("客户名称不能为空")
	}
	days := request.Days
	if days <= 0 && strings.TrimSpace(request.NotAfter) == "" {
		days = 365
	}
	if days < 1 && strings.TrimSpace(request.NotAfter) == "" {
		return nil, errors.New("有效期天数至少为 1")
	}

	now := time.Now()
	start := now
	if text := strings.TrimSpace(request.NotBefore); text != "" {
		parsed, err := time.ParseInLocation(license.DateFormat, text, time.Local)
		if err != nil {
			return nil, fmt.Errorf("生效日期必须是 YYYY-MM-DD: %w", err)
		}
		start = parsed
	}
	end := start.AddDate(0, 0, days-1)
	if text := strings.TrimSpace(request.NotAfter); text != "" {
		parsed, err := time.ParseInLocation(license.DateFormat, text, time.Local)
		if err != nil {
			return nil, fmt.Errorf("到期日期必须是 YYYY-MM-DD: %w", err)
		}
		end = parsed
	}

	licenseID := strings.TrimSpace(request.LicenseID)
	if licenseID == "" {
		licenseID = license.GenerateLicenseID(now)
	}
	issuedAt := strings.TrimSpace(request.IssuedAt)
	if issuedAt == "" {
		issuedAt = start.Format(license.DateFormat)
	}

	publicKey, privateKey, err := license.ReadKeyPair(s.keyPath)
	if err != nil {
		return nil, fmt.Errorf("读取签名私钥失败: %w", err)
	}

	claims := license.Claims{
		V:         license.FormatVersion,
		LicenseID: licenseID,
		Customer:  customer,
		IssuedAt:  issuedAt,
		NotBefore: start.Format(license.DateFormat),
		NotAfter:  end.Format(license.DateFormat),
	}
	envelope, err := license.Sign(privateKey, claims)
	if err != nil {
		return nil, err
	}

	var warnings []string
	verified := false
	if embedded, err := license.EmbeddedPublicKey(); err == nil {
		if _, verifyErr := license.Decode(envelope, embedded); verifyErr != nil {
			if !request.SkipVerify {
				return nil, fmt.Errorf(
					"签名公钥与程序内编译的公钥不一致（%w）；请勾选“针对自定义构建签发”，或改用与 license-public-key.txt 匹配的私钥",
					verifyErr)
			}
			warnings = append(warnings, "该授权使用的私钥与程序内编译的公钥不一致，仅适用于自定义构建的程序")
		} else {
			verified = true
		}
	} else {
		warnings = append(warnings, "程序未编译公钥，跳过签发自校验: "+err.Error())
	}

	fileName := licenseID + ".dat"
	filePath := filepath.Join(s.outDir, fileName)
	if err := os.WriteFile(filePath, envelope, 0o644); err != nil {
		return nil, fmt.Errorf("写入授权文件失败: %w", err)
	}

	record := Record{
		LicenseID:      claims.LicenseID,
		Customer:       claims.Customer,
		IssuedAt:       claims.IssuedAt,
		NotBefore:      claims.NotBefore,
		NotAfter:       claims.NotAfter,
		CreatedAt:      now.Format(time.RFC3339),
		Note:           strings.TrimSpace(request.Note),
		PublicKey:      strings.TrimSpace(license.EncodePublicKey(publicKey)),
		KeyFingerprint: keyFingerprint(publicKey),
		Verified:       verified,
		File:           filePath,
		Content:        base64.StdEncoding.EncodeToString(envelope),
	}
	if err := s.store.Add(record); err != nil {
		return nil, fmt.Errorf("写入台账失败: %w", err)
	}
	stored, _ := s.store.Get(record.LicenseID)
	return &issueResponse{Record: stored, Warnings: warnings}, nil
}

func (s *server) handleList(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"records": s.store.List(),
		"now":     time.Now().Format(time.RFC3339),
	})
}

func (s *server) handleDownload(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	record, ok := s.store.Get(id)
	if !ok {
		writeError(w, http.StatusNotFound, "台账中没有该授权记录")
		return
	}
	raw, err := os.ReadFile(record.File)
	if err != nil {
		decoded, decodeErr := base64.StdEncoding.DecodeString(record.Content)
		if decodeErr != nil {
			writeError(w, http.StatusNotFound, "授权文件已丢失，无法重新导出")
			return
		}
		raw = decoded
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", id+".dat"))
	_, _ = w.Write(raw)
}

func (s *server) handleDelete(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !s.store.Remove(id) {
		writeError(w, http.StatusNotFound, "台账中没有该授权记录")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"removed": id})
}

func (s *server) handleRevoke(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	record, ok := s.store.Get(id)
	if !ok {
		writeError(w, http.StatusNotFound, "台账中没有该授权记录")
		return
	}
	record.Status = statusRevoked
	record.DaysRemaining = 0
	if err := s.store.Update(record); err != nil {
		writeError(w, http.StatusInternalServerError, "更新台账失败: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"revoked": id})
}

func (s *server) handleExport(w http.ResponseWriter, r *http.Request) {
	var builder strings.Builder
	builder.WriteString("\xEF\xBB\xBF")
	builder.WriteString("授权ID,客户名称,生效日期,到期日期,签发日期,登记时间,状态,剩余天数,内嵌公钥自校验,密钥指纹,签发目录,备注\r\n")
	labels := map[string]string{
		statusValid:      "有效",
		statusExpired:    "已过期",
		statusNotYet:     "未生效",
		statusInvalid:    "无效",
		statusRevoked:    "已撤销",
		statusUnknownKey: "密钥不匹配",
	}
	for _, record := range s.store.List() {
		row := []string{
			record.LicenseID, record.Customer, record.NotBefore, record.NotAfter,
			record.IssuedAt, record.CreatedAt,
			labels[record.Status], fmt.Sprintf("%d", record.DaysRemaining),
			map[bool]string{true: "是", false: "否"}[record.Verified],
			record.KeyFingerprint, record.File, record.Note,
		}
		for index, cell := range row {
			cell = strings.ReplaceAll(cell, `"`, `""`)
			if strings.ContainsAny(cell, ",\r\n\"") {
				cell = `"` + cell + `"`
			}
			row[index] = cell
		}
		builder.WriteString(strings.Join(row, ","))
		builder.WriteString("\r\n")
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="license-ledger.csv"`)
	_, _ = w.Write([]byte(builder.String()))
}

type verifyRequest struct {
	Content string `json:"content"`
}

type verifyReport struct {
	OK            bool            `json:"ok"`
	SignatureOK   bool            `json:"signature_ok"`
	Error         string          `json:"error,omitempty"`
	Claims        *license.Claims `json:"claims,omitempty"`
	Status        string          `json:"status,omitempty"`
	DaysRemaining int             `json:"days_remaining,omitempty"`
	PublicKey     string          `json:"public_key"`
	CheckedAt     string          `json:"checked_at"`
}

func (s *server) handleVerify(w http.ResponseWriter, r *http.Request) {
	var request verifyRequest
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		writeError(w, http.StatusBadRequest, "请求解析失败: "+err.Error())
		return
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(request.Content))
	if err != nil {
		raw = []byte(request.Content)
	}
	report := verifyReport{CheckedAt: time.Now().Format(time.RFC3339)}
	embedded, embedErr := license.EmbeddedPublicKey()
	if embedErr == nil {
		report.PublicKey = strings.TrimSpace(license.EncodePublicKey(embedded))
	}
	claims, decodeErr := license.DecodePayload(raw)
	if decodeErr != nil {
		report.Error = "授权文件无法解析: " + decodeErr.Error()
		writeJSON(w, http.StatusOK, report)
		return
	}
	report.Claims = claims
	if embedErr != nil {
		report.Error = "程序未编译公钥，无法验签: " + embedErr.Error()
		writeJSON(w, http.StatusOK, report)
		return
	}
	if _, err := license.Decode(raw, embedded); err != nil {
		report.Error = "签名校验失败: " + err.Error()
		status, days := windowStatus(claims)
		report.Status = status
		report.DaysRemaining = days
		writeJSON(w, http.StatusOK, report)
		return
	}
	report.SignatureOK = true
	status, days := windowStatus(claims)
	report.Status = status
	report.DaysRemaining = days
	report.OK = status == statusValid
	if !report.OK {
		switch status {
		case statusExpired:
			report.Error = "签名有效，但授权已过期"
		case statusNotYet:
			report.Error = "签名有效，但授权尚未到生效日期"
		}
	}
	writeJSON(w, http.StatusOK, report)
}

func windowStatus(claims *license.Claims) (string, int) {
	now := time.Now()
	err := claims.ValidateAt(now)
	switch {
	case err == nil:
		return statusValid, claims.DaysRemaining(now)
	case errors.Is(err, license.ErrNotYetValid):
		return statusNotYet, claims.DaysRemaining(now)
	case errors.Is(err, license.ErrExpired):
		return statusExpired, 0
	default:
		return statusInvalid, 0
	}
}

func writeJSON(w http.ResponseWriter, code int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, code int, message string) {
	writeJSON(w, code, map[string]string{"error": message})
}
