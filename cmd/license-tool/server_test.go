package main

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"quic-loader/internal/license"
)

func newTestServer(t *testing.T) *server {
	t.Helper()
	dir := t.TempDir()
	keyPath := filepath.Join(dir, "license-private.key")
	_, privateKey := license.NewKeyPair()
	if err := license.WriteKeyPair(keyPath, privateKey); err != nil {
		t.Fatalf("write key: %v", err)
	}
	srv, err := newServer(
		filepath.Join(dir, "data", "license-ledger.json"),
		keyPath,
		filepath.Join(dir, "license-public-key.txt"),
		filepath.Join(dir, "issued"),
	)
	if err != nil {
		t.Fatalf("new server: %v", err)
	}
	return srv
}

func newEmptyKeyServer(t *testing.T) *server {
	t.Helper()
	dir := t.TempDir()
	srv, err := newServer(
		filepath.Join(dir, "data", "license-ledger.json"),
		filepath.Join(dir, "license-private.key"),
		filepath.Join(dir, "license-public-key.txt"),
		filepath.Join(dir, "issued"),
	)
	if err != nil {
		t.Fatalf("new server: %v", err)
	}
	return srv
}

func request(t *testing.T, handler http.Handler, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, req)
	return recorder
}

func issueBody(t *testing.T, skipVerify bool) string {
	payload := map[string]any{
		"customer":    "测试客户",
		"days":        30,
		"skip_verify": skipVerify,
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func TestIssueListDownloadDelete(t *testing.T) {
	srv := newTestServer(t)
	handler := srv.routes()

	recorder := request(t, handler, http.MethodPost, "/api/issue", issueBody(t, true))
	if recorder.Code != http.StatusOK {
		t.Fatalf("issue status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var issued issueResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &issued); err != nil {
		t.Fatalf("decode issue response: %v", err)
	}
	if issued.Record.LicenseID == "" || issued.Record.Customer != "测试客户" {
		t.Fatalf("unexpected record: %+v", issued.Record)
	}
	if issued.Record.Verified {
		t.Fatal("a key that does not match the embedded public key must not be marked verified")
	}
	if issued.Record.Status != statusUnknownKey {
		t.Fatalf("status = %q, want %q", issued.Record.Status, statusUnknownKey)
	}
	if len(issued.Warnings) == 0 {
		t.Fatal("skip-verify issuance must warn about the key mismatch")
	}

	recorder = request(t, handler, http.MethodGet, "/api/records", "")
	var listed struct {
		Records []Record `json:"records"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &listed); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if len(listed.Records) != 1 {
		t.Fatalf("records = %d, want 1", len(listed.Records))
	}

	recorder = request(t, handler, http.MethodGet, "/api/records/"+issued.Record.LicenseID, "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("download status = %d", recorder.Code)
	}
	expected, err := base64.StdEncoding.DecodeString(issued.Record.Content)
	if err != nil {
		t.Fatalf("decode content: %v", err)
	}
	if strings.TrimSpace(recorder.Body.String()) != strings.TrimSpace(string(expected)) {
		t.Fatal("downloaded license does not match the issued envelope")
	}
	if disposition := recorder.Header().Get("Content-Disposition"); !strings.Contains(disposition, issued.Record.LicenseID) {
		t.Fatalf("disposition = %q", disposition)
	}

	issuedPath := filepath.Join(srv.outDir, issued.Record.LicenseID+".dat")
	if _, err := os.Stat(issuedPath); err != nil {
		t.Fatalf("issued file missing: %v", err)
	}

	recorder = request(t, handler, http.MethodDelete, "/api/records/"+issued.Record.LicenseID, "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("delete status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	recorder = request(t, handler, http.MethodGet, "/api/records", "")
	if err := json.Unmarshal(recorder.Body.Bytes(), &listed); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if len(listed.Records) != 0 {
		t.Fatalf("records after delete = %d, want 0", len(listed.Records))
	}
	if _, err := os.Stat(issuedPath); err != nil {
		t.Fatalf("delete must keep the file on disk: %v", err)
	}
}

func TestIssueRejectsKeyMismatchWithoutSkipVerify(t *testing.T) {
	srv := newTestServer(t)
	recorder := request(t, srv.routes(), http.MethodPost, "/api/issue", issueBody(t, false))
	if recorder.Code == http.StatusOK {
		t.Fatalf("expected rejection, got: %s", recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), "跳过与程序内编译公钥的自校验") &&
		!strings.Contains(recorder.Body.String(), "自定义构建") {
		t.Fatalf("error should explain the mismatch, got: %s", recorder.Body.String())
	}
}

func TestIssueRequiresCustomerAndWritesLedger(t *testing.T) {
	srv := newTestServer(t)
	handler := srv.routes()
	recorder := request(t, handler, http.MethodPost, "/api/issue",
		`{"customer":"  ","days":30,"skip_verify":true}`)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("empty customer status = %d", recorder.Code)
	}

	recorder = request(t, handler, http.MethodPost, "/api/issue", issueBody(t, true))
	if recorder.Code != http.StatusOK {
		t.Fatalf("issue status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	raw, err := os.ReadFile(srv.store.Path())
	if err != nil {
		t.Fatalf("ledger not written: %v", err)
	}
	if !strings.Contains(string(raw), "测试客户") {
		t.Fatal("ledger does not contain the customer")
	}
}

func TestVerifyReportForForeignKey(t *testing.T) {
	srv := newTestServer(t)
	handler := srv.routes()
	recorder := request(t, handler, http.MethodPost, "/api/issue", issueBody(t, true))
	if recorder.Code != http.StatusOK {
		t.Fatalf("issue status = %d", recorder.Code)
	}
	var issued issueResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &issued); err != nil {
		t.Fatalf("decode issue: %v", err)
	}

	contentJSON, err := json.Marshal(issued.Record.Content)
	if err != nil {
		t.Fatalf("marshal content: %v", err)
	}
	recorder = request(t, handler, http.MethodPost, "/api/verify", `{"content":`+string(contentJSON)+`}`)
	if recorder.Code != http.StatusOK {
		t.Fatalf("verify status = %d", recorder.Code)
	}
	var report verifyReport
	if err := json.Unmarshal(recorder.Body.Bytes(), &report); err != nil {
		t.Fatalf("decode report: %v", err)
	}
	if report.SignatureOK {
		t.Fatal("a foreign key must not pass signature verification")
	}
	if report.Claims == nil || report.Claims.Customer != "测试客户" {
		t.Fatalf("report should still decode claims, got %+v", report.Claims)
	}
	if report.Error == "" {
		t.Fatal("report should explain the failure")
	}
}

func TestKeygenRefusesToOverwriteExistingKey(t *testing.T) {
	srv := newTestServer(t)
	handler := srv.routes()

	recorder := request(t, handler, http.MethodPost, "/api/keygen", `{"force":false}`)
	if recorder.Code != http.StatusConflict {
		t.Fatalf("existing key status = %d, body = %s", recorder.Code, recorder.Body.String())
	}

	fresh := newEmptyKeyServer(t)
	recorder = request(t, fresh.routes(), http.MethodPost, "/api/keygen", `{"force":false}`)
	if recorder.Code != http.StatusOK {
		t.Fatalf("keygen on empty keyring status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	if _, err := os.Stat(fresh.keyPath); err != nil {
		t.Fatalf("private key not written: %v", err)
	}
	if _, err := os.Stat(fresh.publicPath); err != nil {
		t.Fatalf("public key not written: %v", err)
	}
}

func TestRevokeKeepsRecordMarkedRevoked(t *testing.T) {
	srv := newTestServer(t)
	handler := srv.routes()
	recorder := request(t, handler, http.MethodPost, "/api/issue", issueBody(t, true))
	if recorder.Code != http.StatusOK {
		t.Fatalf("issue status = %d", recorder.Code)
	}
	var issued issueResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &issued); err != nil {
		t.Fatalf("decode issue: %v", err)
	}

	recorder = request(t, handler, http.MethodPost, "/api/records/"+issued.Record.LicenseID+"/revoke", "{}")
	if recorder.Code != http.StatusOK {
		t.Fatalf("revoke status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	recorder = request(t, handler, http.MethodGet, "/api/records", "")
	var listed struct {
		Records []Record `json:"records"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &listed); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if len(listed.Records) != 1 || listed.Records[0].Status != statusRevoked {
		t.Fatalf("expected a revoked record, got %+v", listed.Records)
	}
}

func TestExportContainsLedgerRows(t *testing.T) {
	srv := newTestServer(t)
	handler := srv.routes()
	if recorder := request(t, handler, http.MethodPost, "/api/issue", issueBody(t, true)); recorder.Code != http.StatusOK {
		t.Fatalf("issue status = %d", recorder.Code)
	}
	recorder := request(t, handler, http.MethodGet, "/api/records/export", "")
	if recorder.Code != http.StatusOK {
		t.Fatalf("export status = %d", recorder.Code)
	}
	body := recorder.Body.String()
	if !strings.HasPrefix(body, "\xEF\xBB\xBF") {
		t.Fatal("CSV must start with a UTF-8 BOM for Excel")
	}
	if !strings.Contains(body, "测试客户") || !strings.Contains(body, "授权ID") {
		t.Fatalf("export missing columns or rows: %s", body)
	}
}
