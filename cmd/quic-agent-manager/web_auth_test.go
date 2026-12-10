package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func testWebAuth(t *testing.T) *webAuth {
	t.Helper()
	state, err := loadOrCreateWebCredential(t.TempDir(), "admin", "s3cret")
	if err != nil {
		t.Fatal(err)
	}
	return newWebAuth(state, []byte("0123456789abcdef0123456789abcdef"), false, "mcp-token")
}

func TestWebAuthTokenRoundTrip(t *testing.T) {
	auth := testWebAuth(t)
	token := auth.issueToken(time.Now())
	if !auth.tokenValid(token) {
		t.Fatal("issued token was rejected")
	}
	if auth.tokenValid(token + "x") {
		t.Fatal("tampered token was accepted")
	}
	auth.serverNow = func() time.Time { return time.Now().Add(webSessionTTL + time.Minute) }
	if auth.tokenValid(token) {
		t.Fatal("expired token was accepted")
	}
}

func TestWebAuthMiddleware(t *testing.T) {
	auth := testWebAuth(t)
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	handler := auth.middleware(next)

	cases := []struct {
		name       string
		path       string
		remoteAddr string
		setup      func(*http.Request)
		want       int
	}{
		{name: "static asset is public", path: "/index.html", remoteAddr: "10.0.0.5:1234", want: http.StatusNoContent},
		{name: "api without session", path: "/api/agent/list", remoteAddr: "10.0.0.5:1234", want: http.StatusUnauthorized},
		{name: "loopback is trusted", path: "/api/agent/list", remoteAddr: "127.0.0.1:1234", want: http.StatusNoContent},
		{name: "health is public", path: "/api/health", remoteAddr: "10.0.0.5:1234", want: http.StatusNoContent},
		{name: "bundle installer is public", path: "/api/bundle/install.sh", remoteAddr: "10.0.0.5:1234", want: http.StatusNoContent},
		{name: "agent poll is public", path: "/api/agent/session/poll", remoteAddr: "10.0.0.5:1234", want: http.StatusNoContent},
		{name: "categraf archive uses agent token auth", path: "/api/monitor/categraf/archive", remoteAddr: "10.0.0.5:1234", want: http.StatusNoContent},
		{
			name: "session cookie", path: "/api/agent/list", remoteAddr: "10.0.0.5:1234", want: http.StatusNoContent,
			setup: func(r *http.Request) {
				r.AddCookie(&http.Cookie{Name: webSessionCookie, Value: auth.issueToken(time.Now())})
			},
		},
		{
			name: "server bearer token", path: "/api/agent/list", remoteAddr: "10.0.0.5:1234", want: http.StatusNoContent,
			setup: func(r *http.Request) { r.Header.Set("Authorization", "Bearer mcp-token") },
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			req.RemoteAddr = tc.remoteAddr
			if tc.setup != nil {
				tc.setup(req)
			}
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("%s -> %d, want %d", tc.path, rec.Code, tc.want)
			}
		})
	}
}

func TestWebAuthLoginRequiresAccountAndSecret(t *testing.T) {
	auth := testWebAuth(t)

	for _, body := range []string{
		`{"user":"admin","secret":"wrong"}`,
		`{"user":"nobody","secret":"s3cret"}`,
	} {
		rec := httptest.NewRecorder()
		auth.handleLogin(rec, httptest.NewRequest(http.MethodPost, "/api/web/login", strings.NewReader(body)))
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s -> %d", body, rec.Code)
		}
	}

	rec := httptest.NewRecorder()
	auth.handleLogin(rec, httptest.NewRequest(http.MethodPost, "/api/web/login", strings.NewReader(`{"user":"admin","secret":"s3cret"}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("valid login -> %d body=%s", rec.Code, rec.Body.String())
	}
	var session *http.Cookie
	for _, cookie := range rec.Result().Cookies() {
		if cookie.Name == webSessionCookie {
			session = cookie
		}
	}
	if session == nil || !auth.tokenValid(session.Value) {
		t.Fatal("login did not issue a valid session cookie")
	}
}

func TestWebAuthChangeSecretInvalidatesOldSessions(t *testing.T) {
	auth := testWebAuth(t)
	oldToken := auth.issueToken(time.Now())

	rec := httptest.NewRecorder()
	auth.handleChangeSecret(rec, httptest.NewRequest(http.MethodPost, "/api/web/change-secret",
		strings.NewReader(`{"current_secret":"wrong","new_secret":"new-s3cret"}`)))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("wrong current secret -> %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	auth.handleChangeSecret(rec, httptest.NewRequest(http.MethodPost, "/api/web/change-secret",
		strings.NewReader(`{"current_secret":"s3cret","new_secret":"short"}`)))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("short secret -> %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	auth.handleChangeSecret(rec, httptest.NewRequest(http.MethodPost, "/api/web/change-secret",
		strings.NewReader(`{"current_secret":"s3cret","new_secret":"new-s3cret"}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("change secret -> %d body=%s", rec.Code, rec.Body.String())
	}
	if auth.tokenValid(oldToken) {
		t.Fatal("session issued before the change is still valid")
	}
	if !auth.credentialMatches("admin", "new-s3cret") {
		t.Fatal("new secret does not authenticate")
	}
	if auth.credentialMatches("admin", "s3cret") {
		t.Fatal("old secret still authenticates")
	}
}

func TestLoadOrCreateWebCredentialPersists(t *testing.T) {
	dir := t.TempDir()
	first, err := loadOrCreateWebCredential(dir, "admin", "s3cret")
	if err != nil {
		t.Fatal(err)
	}
	if !first.Created || !first.FromSeed || first.User != "admin" {
		t.Fatalf("unexpected state: %+v", first)
	}
	if _, err := os.Stat(first.Path); err != nil {
		t.Fatalf("credential file missing: %v", err)
	}

	// A second start must keep the stored credential, ignoring new seeds.
	second, err := loadOrCreateWebCredential(dir, "other", "other-secret")
	if err != nil {
		t.Fatal(err)
	}
	if second.Created {
		t.Fatal("credential was recreated")
	}
	if second.User != first.User || second.Hash != first.Hash {
		t.Fatal("stored credential was overwritten by the seed")
	}
}

func TestWebAuthLocksOutRepeatedFailures(t *testing.T) {
	auth := testWebAuth(t)
	for i := 0; i < maxLoginFailures; i++ {
		rec := httptest.NewRecorder()
		auth.handleLogin(rec, httptest.NewRequest(http.MethodPost, "/api/web/login",
			strings.NewReader(`{"user":"admin","secret":"wrong"}`)))
	}
	rec := httptest.NewRecorder()
	auth.handleLogin(rec, httptest.NewRequest(http.MethodPost, "/api/web/login",
		strings.NewReader(`{"user":"admin","secret":"s3cret"}`)))
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("after %d failures got %d, want 429", maxLoginFailures, rec.Code)
	}
}
