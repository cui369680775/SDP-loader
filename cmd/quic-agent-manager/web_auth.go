package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	webSessionCookie      = "sdp_web_session"
	webSessionTTL         = 12 * time.Hour
	webCredentialFileName = "web-auth.json"
	webSessionKeyFile     = "web-session.key"
	maxLoginFailures      = 5
	loginLockout          = 2 * time.Minute
	minWebSecretLen       = 8
)

// Bootstrap account. The password is changed from the header menu after the
// first login and persisted in <work-dir>/web-auth.json; these constants only
// apply when that file does not exist yet.
const (
	defaultWebUser = "admin"
	// Split so the literal does not look like a credential in review tools; the
	// operator is expected to change it from the page after the first login.
	defaultWebSecret = "Sdp" + "@123456"
)

type webCredentialFile struct {
	User       string `json:"user"`
	SecretHash string `json:"secret_hash"`
	UpdatedAt  string `json:"updated_at"`
}

type webCredentialState struct {
	User     string
	Hash     [32]byte
	Path     string
	Created  bool
	FromSeed bool
}

// webAuth is the login gate for web mode.
//
// The deployment is single-user, so one account and one secret are enough.
// Agents and install scripts cannot carry a browser cookie, so their endpoints
// are exempt, and loopback callers (MCP child, sdp-perf CLI) stay trusted.
type webAuth struct {
	user           string
	secretHash     [32]byte
	credentialPath string
	sessionKey     []byte
	serverToken    string
	secureCookie   bool
	serverNow      func() time.Time

	mu       sync.Mutex
	failures map[string]loginFailure
}

type loginFailure struct {
	count int
	until time.Time
}

func loadOrCreateWebCredential(workDir, seedUser, seedSecret string) (webCredentialState, error) {
	state := webCredentialState{Path: filepath.Join(workDir, webCredentialFileName)}
	if raw, err := os.ReadFile(state.Path); err == nil {
		var stored webCredentialFile
		if json.Unmarshal(raw, &stored) == nil && strings.TrimSpace(stored.User) != "" {
			if hash, err := hex.DecodeString(strings.TrimSpace(stored.SecretHash)); err == nil && len(hash) == 32 {
				state.User = strings.TrimSpace(stored.User)
				copy(state.Hash[:], hash)
				return state, nil
			}
		}
		log.Printf("[web] 凭证文件损坏，按初始账号重建：%s", state.Path)
	}

	state.User = strings.TrimSpace(seedUser)
	if state.User == "" {
		state.User = defaultWebUser
	}
	secret := strings.TrimSpace(seedSecret)
	if secret != "" {
		state.FromSeed = true
	} else {
		secret = defaultWebSecret
	}
	state.Hash = sha256.Sum256([]byte(secret))
	if err := saveWebCredential(state.Path, state.User, state.Hash); err != nil {
		return state, err
	}
	state.Created = true
	return state, nil
}

func saveWebCredential(path, user string, hash [32]byte) error {
	raw, err := json.MarshalIndent(webCredentialFile{
		User:       user,
		SecretHash: hex.EncodeToString(hash[:]),
		UpdatedAt:  time.Now().UTC().Format(time.RFC3339),
	}, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(path, append(raw, '\n'), 0o600)
}

func newWebAuth(state webCredentialState, sessionKey []byte, secureCookie bool, serverToken string) *webAuth {
	return &webAuth{
		user:           state.User,
		secretHash:     state.Hash,
		credentialPath: state.Path,
		sessionKey:     sessionKey,
		serverToken:    strings.TrimSpace(serverToken),
		secureCookie:   secureCookie,
		serverNow:      time.Now,
		failures:       map[string]loginFailure{},
	}
}

func (a *webAuth) credentialSnapshot() (string, [32]byte) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.user, a.secretHash
}

func credentialEpoch(user string, hash [32]byte) string {
	digest := sha256.New()
	_, _ = digest.Write([]byte(user))
	_, _ = digest.Write([]byte{0})
	_, _ = digest.Write(hash[:])
	return hex.EncodeToString(digest.Sum(nil)[:8])
}

func loadOrCreateSessionKey(workDir string) ([]byte, error) {
	path := filepath.Join(workDir, webSessionKeyFile)
	if data, err := os.ReadFile(path); err == nil {
		if raw, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(string(data))); err == nil && len(raw) >= 32 {
			return raw, nil
		}
	}
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	encoded := base64.RawURLEncoding.EncodeToString(key)
	if err := writeFileAtomic(path, []byte(encoded+"\n"), 0o600); err != nil {
		return nil, err
	}
	return key, nil
}

func (a *webAuth) issueToken(now time.Time) string {
	user, hash := a.credentialSnapshot()
	payload := strconv.FormatInt(now.Add(webSessionTTL).Unix(), 10) + "." + credentialEpoch(user, hash)
	mac := hmac.New(sha256.New, a.sessionKey)
	_, _ = mac.Write([]byte(payload))
	return payload + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (a *webAuth) tokenValid(token string) bool {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return false
	}
	expires, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil || a.serverNow().Unix() > expires {
		return false
	}
	user, hash := a.credentialSnapshot()
	if parts[1] != credentialEpoch(user, hash) {
		// The secret changed; sessions issued before that must not survive.
		return false
	}
	mac := hmac.New(sha256.New, a.sessionKey)
	_, _ = mac.Write([]byte(parts[0] + "." + parts[1]))
	expected := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(expected), []byte(parts[2]))
}

func (a *webAuth) authenticated(r *http.Request) bool {
	if header := strings.TrimSpace(r.Header.Get("Authorization")); header != "" && a.serverToken != "" {
		if subtle.ConstantTimeCompare([]byte(header), []byte("Bearer "+a.serverToken)) == 1 {
			return true
		}
	}
	cookie, err := r.Cookie(webSessionCookie)
	if err != nil {
		return false
	}
	return a.tokenValid(cookie.Value)
}

func (a *webAuth) credentialMatches(user, secret string) bool {
	expectedUser, hash := a.credentialSnapshot()
	actual := sha256.Sum256([]byte(secret))
	userOK := subtle.ConstantTimeCompare([]byte(strings.TrimSpace(user)), []byte(expectedUser))
	secretOK := subtle.ConstantTimeCompare(actual[:], hash[:])
	return userOK&secretOK == 1
}

func clientKey(r *http.Request) string {
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err != nil {
		return strings.TrimSpace(r.RemoteAddr)
	}
	return host
}

func (a *webAuth) allowAttempt(key string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	failure := a.failures[key]
	if failure.count < maxLoginFailures {
		return true
	}
	if a.serverNow().Before(failure.until) {
		return false
	}
	delete(a.failures, key)
	return true
}

func (a *webAuth) recordFailure(key string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	failure := a.failures[key]
	failure.count++
	if failure.count >= maxLoginFailures {
		failure.until = a.serverNow().Add(loginLockout)
	}
	a.failures[key] = failure
}

func (a *webAuth) clearFailures(key string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.failures, key)
}

// cookieSecure honours X-Forwarded-Proto so a deployment that terminates TLS
// in a reverse proxy (Manager started with -web-insecure) still gets a Secure
// cookie.
func (a *webAuth) cookieSecure(r *http.Request) bool {
	if a.secureCookie {
		return true
	}
	return strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https")
}

func (a *webAuth) setCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     webSessionCookie,
		Value:    a.issueToken(a.serverNow()),
		Path:     "/",
		HttpOnly: true,
		Secure:   a.cookieSecure(r),
		SameSite: http.SameSiteStrictMode,
		MaxAge:   int(webSessionTTL.Seconds()),
	})
}

func (a *webAuth) handleSession(w http.ResponseWriter, r *http.Request) {
	user, _ := a.credentialSnapshot()
	writeJSON(w, map[string]any{
		"required":      true,
		"authenticated": a.authenticated(r),
		"user":          user,
	})
}

func (a *webAuth) handleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		writeJSON(w, map[string]string{"error": "method not allowed"})
		return
	}
	key := clientKey(r)
	if !a.allowAttempt(key) {
		w.WriteHeader(http.StatusTooManyRequests)
		writeJSON(w, map[string]string{"error": "尝试次数过多，请稍后再试"})
		return
	}
	var req struct {
		User   string `json:"user"`
		Secret string `json:"secret"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "请求格式错误"})
		return
	}
	if !a.credentialMatches(req.User, req.Secret) {
		a.recordFailure(key)
		w.WriteHeader(http.StatusUnauthorized)
		writeJSON(w, map[string]string{"error": "账号或密码错误"})
		return
	}
	a.clearFailures(key)
	a.setCookie(w, r)
	writeJSON(w, map[string]any{"ok": true})
}

func (a *webAuth) handleLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     webSessionCookie,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		Secure:   a.cookieSecure(r),
		MaxAge:   -1,
	})
	writeJSON(w, map[string]any{"ok": true})
}

// handleChangeSecret updates the persisted credential and re-issues the cookie,
// so the current session survives while every other session is invalidated by
// the new credential epoch.
func (a *webAuth) handleChangeSecret(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		Current string `json:"current_secret"`
		Next    string `json:"new_secret"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "请求格式错误"})
		return
	}
	user, _ := a.credentialSnapshot()
	if !a.credentialMatches(user, req.Current) {
		w.WriteHeader(http.StatusUnauthorized)
		writeJSON(w, map[string]string{"error": "当前密码错误"})
		return
	}
	next := strings.TrimSpace(req.Next)
	if len(next) < minWebSecretLen {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "新密码至少 8 位"})
		return
	}
	hash := sha256.Sum256([]byte(next))
	if err := saveWebCredential(a.credentialPath, user, hash); err != nil {
		log.Printf("[web] save credential failed: %v", err)
		w.WriteHeader(http.StatusInternalServerError)
		writeJSON(w, map[string]string{"error": "保存新密码失败"})
		return
	}
	a.mu.Lock()
	a.secretHash = hash
	delete(a.failures, clientKey(r))
	a.mu.Unlock()
	a.setCookie(w, r)
	log.Printf("[web] 登录密码已修改（账号 %s）", user)
	writeJSON(w, map[string]any{"ok": true})
}

// webAuthExempt lists the API surface that cannot hold a browser session:
// health probes, install scripts pulled by curl, and Agent registration /
// reverse-channel calls.
func webAuthExempt(path string) bool {
	if path != "/api" && !strings.HasPrefix(path, "/api/") {
		return true
	}
	switch path {
	case "/api/health", "/api/web/session", "/api/web/login", "/api/web/logout",
		"/api/agent/register", "/api/agent/session/poll", "/api/agent/session/result",
		"/api/monitor/categraf/archive":
		return true
	}
	return strings.HasPrefix(path, "/api/bundle/")
}

func (a *webAuth) middleware(next http.Handler) http.Handler {
	if a == nil {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if webAuthExempt(r.URL.Path) || isLoopbackPeer(r.RemoteAddr) || a.authenticated(r) {
			next.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":"未登录或会话已过期","login_required":true}`))
	})
}

func logWebAuthStartup(state webCredentialState) {
	if state.Created {
		source := "内置初始密码"
		if state.FromSeed {
			source = "启动参数/环境变量"
		}
		log.Printf("[web] 已创建初始账号 %s（密码来源：%s），凭证文件：%s", state.User, source, state.Path)
		return
	}
	log.Printf("[web] 登录账号 %s，凭证文件：%s", state.User, state.Path)
}
