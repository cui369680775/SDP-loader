package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestCheckBusinessResponseRejectsNonZeroCode(t *testing.T) {
	err := checkBusinessResponse(map[string]any{"code": "500", "msg": "failed"})
	if err == nil || !strings.Contains(err.Error(), "code=500") {
		t.Fatalf("expected non-zero business code error, got %v", err)
	}
	if err := checkBusinessResponse(map[string]any{"code": "0", "msg": "OK"}); err != nil {
		t.Fatalf("expected code 0 to pass, got %v", err)
	}
}

func TestEncryptAdminPasswordMatchesFrontendAES(t *testing.T) {
	got, err := encryptAdminPasswordWithSuffix("AdminSecret", "01020304")
	if err != nil {
		t.Fatalf("encryptAdminPasswordWithSuffix failed: %v", err)
	}
	const want = "8zu4FNWoCTCXxQzMnsH3ajshrwkZ5EHYw5vGNKVuCc4="
	if got != want {
		t.Fatalf("unexpected encrypted password\nwant %s\n got %s", want, got)
	}
}

func TestAuthSendsEncryptedPasswordAndCaptchaToken(t *testing.T) {
	var form url.Values
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/identity/oauth2/token" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		if r.URL.Query().Get("grant_type") != "password" || r.URL.Query().Get("scope") != "server" {
			t.Fatalf("unexpected query: %s", r.URL.RawQuery)
		}
		if r.URL.Query().Get("randomStr") != "random-1" || r.URL.Query().Get("code") != "1234" {
			t.Fatalf("unexpected captcha query: %s", r.URL.RawQuery)
		}
		if got := r.Header.Get("Authorization"); got != "Basic cGlnOnBpZw==" {
			t.Fatalf("unexpected authorization header: %q", got)
		}
		if err := r.ParseForm(); err != nil {
			t.Fatalf("parse form failed: %v", err)
		}
		form = r.PostForm
		_, _ = w.Write([]byte(`{"access_token":"token-1"}`))
	}))
	defer server.Close()

	client := NewClient(Config{
		AdminBaseURL:   server.URL,
		AuthMode:       "password",
		AdminUsername:  "SuperAdmin",
		AdminPassword:  "AdminSecret",
		CaptchaToken:   "captcha-1",
		LoginRandomStr: "random-1",
		LoginCode:      "1234",
	})
	if err := client.Auth(); err != nil {
		t.Fatalf("Auth failed: %v", err)
	}
	if client.token != "token-1" {
		t.Fatalf("unexpected token %q", client.token)
	}
	if form.Get("username") != "SuperAdmin" {
		t.Fatalf("unexpected username %q", form.Get("username"))
	}
	if form.Get("captchaToken") != "captcha-1" {
		t.Fatalf("missing captchaToken: %#v", form)
	}
	if got := form.Get("password"); got == "" || got == "AdminSecret" || strings.Contains(got, "AdminSecret") {
		t.Fatalf("password was not encrypted: %q", got)
	}
}

func TestCreateUserUsesSequentialUsername(t *testing.T) {
	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/identity/businessuser/save" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		if err := json.NewDecoder(r.Body).Decode(&captured); err != nil {
			t.Fatalf("decode payload failed: %v", err)
		}
		_, _ = w.Write([]byte(`{"code":"0","msg":"OK","data":{"id":"u3"}}`))
	}))
	defer server.Close()

	client := NewClient(Config{AdminBaseURL: server.URL})
	user, err := client.CreateUser(Config{UsernamePrefix: "test", UserPassword: "Pass@123", UserGroupID: "g9"}, 2, true)
	if err != nil {
		t.Fatalf("CreateUser failed: %v", err)
	}
	if user.Username != "test3" || captured["username"] != "test3" {
		t.Fatalf("expected sequential username test3, user=%+v payload=%#v", user, captured)
	}
	// deferGroup 时创建请求不带 groupIds，组关系统一由 AddUsersToGroup 写入，
	// 否则并发建用户会打到刚建的组上，平台回 1121S0999 操作失败。
	if groupIDs, _ := captured["groupIds"].([]any); len(groupIDs) != 0 {
		t.Fatalf("expected deferred groupIds to be empty, got %#v", captured["groupIds"])
	}

	withGroup, err := client.CreateUser(Config{UsernamePrefix: "test", UserPassword: "Pass@123", UserGroupID: "g9"}, 3, false)
	if err != nil {
		t.Fatalf("CreateUser (immediate group) failed: %v", err)
	}
	if withGroup.Username != "test4" {
		t.Fatalf("expected username test4, got %s", withGroup.Username)
	}
	groupIDs, _ := captured["groupIds"].([]any)
	if len(groupIDs) != 1 || groupIDs[0] != "g9" {
		t.Fatalf("expected groupIds to carry configured group id, got %#v", captured["groupIds"])
	}
}

func TestCreateUserGroupAndAddUsersPayload(t *testing.T) {
	var groupPayload map[string]any
	var relPayload map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/identity/businessusergroup/save":
			if err := json.NewDecoder(r.Body).Decode(&groupPayload); err != nil {
				t.Fatalf("decode group payload failed: %v", err)
			}
			_, _ = w.Write([]byte(`{"code":"0","msg":"OK","data":{"groupId":"g1"}}`))
		case "/identity/businessusergroup/addUserGroupRel":
			if err := json.NewDecoder(r.Body).Decode(&relPayload); err != nil {
				t.Fatalf("decode rel payload failed: %v", err)
			}
			_, _ = w.Write([]byte(`{"code":"0","msg":"OK"}`))
		default:
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
	}))
	defer server.Close()

	client := NewClient(Config{AdminBaseURL: server.URL})
	group, err := client.CreateUserGroup("性能压测用户组")
	if err != nil {
		t.Fatalf("CreateUserGroup failed: %v", err)
	}
	if group.ID != "g1" || groupPayload["groupName"] != "性能压测用户组" || groupPayload["groupDesc"] != "性能压测用户组" {
		t.Fatalf("unexpected group result/payload: %+v %#v", group, groupPayload)
	}
	err = client.AddUsersToGroup(group, []SeedUser{{ID: "u1", Username: "test1"}, {ID: "u2", Username: "test2"}})
	if err != nil {
		t.Fatalf("AddUsersToGroup failed: %v", err)
	}
	groupObj := relPayload["businessUserGroup"].(map[string]any)
	users := relPayload["businessUserList"].([]any)
	if groupObj["groupId"] != "g1" || len(users) != 2 || users[0].(map[string]any)["username"] != "test1" {
		t.Fatalf("unexpected relation payload: %#v", relPayload)
	}
}

func TestCleanupSeededAssetsUsesDocumentedDeleteAPIs(t *testing.T) {
	var deletedGroups, deletedApps []string
	var deletedUsersForm url.Values
	deletedDevices := []string{}
	releasedVirtualIPs := []map[string]any{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/identity/device/deviceList":
			_, _ = w.Write([]byte(`{"code":"0","data":{"records":[{"id":"d1","username":"test1","devFp":"fp1"},{"id":"d2","username":"other","devFp":"fp2"}]}}`))
		case "/identity/device/del":
			deletedDevices = append(deletedDevices, r.URL.Query().Get("ids"))
			_, _ = w.Write([]byte(`{"code":"0"}`))
		case "/identity/businessusergroup/list":
			_, _ = w.Write([]byte(`{"code":"0","data":[{"groupId":"g1","groupName":"性能压测用户组"},{"groupId":"g2","groupName":"其他"}]}`))
		case "/identity/businessusergroup/delete/g1":
			if err := json.NewDecoder(r.Body).Decode(&deletedGroups); err != nil {
				t.Fatalf("decode deleted group failed: %v", err)
			}
			_, _ = w.Write([]byte(`{"code":"0"}`))
		case "/identity/appManage/page":
			_, _ = w.Write([]byte(`{"code":"0","data":{"records":[{"id":"a1","names":"性能压测应用4层001"},{"id":"a2","names":"别的应用"},{"id":"a3","names":"显示名被改","customId":"性能压测应用7层001","principal":"seed-loader"}]}}`))
		case "/identity/appManage/deleteBatch":
			if err := json.NewDecoder(r.Body).Decode(&deletedApps); err != nil {
				t.Fatalf("decode deleted apps failed: %v", err)
			}
			_, _ = w.Write([]byte(`{"code":"0"}`))
		case "/identity/businessuser/page":
			_, _ = w.Write([]byte(`{"code":"0","data":{"records":[{"userId":"u1","username":"test1"},{"userId":"u2","username":"other"}]}}`))
		case "/identity/businessuser/batchDelete":
			if err := r.ParseForm(); err != nil {
				t.Fatalf("parse delete user form failed: %v", err)
			}
			deletedUsersForm = r.PostForm
			_, _ = w.Write([]byte(`{"code":"0"}`))
		case "/admin/virtualip/list":
			if got := r.URL.Query().Get("userName"); got != "test1" {
				t.Fatalf("unexpected virtual ip username query %q", got)
			}
			_, _ = w.Write([]byte(`{"code":"0","data":{"records":[{"vip":"10.11.121.3","vip6":null}]}}`))
		case "/admin/virtualip/release":
			var payload map[string]any
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Fatalf("decode virtual ip release failed: %v", err)
			}
			releasedVirtualIPs = append(releasedVirtualIPs, payload)
			_, _ = w.Write([]byte(`{"code":"0"}`))
		default:
			t.Fatalf("unexpected path %s", r.URL.String())
		}
	}))
	defer server.Close()

	client := NewClient(Config{AdminBaseURL: server.URL})
	if err := client.CleanupSeededAssets(Config{
		UserGroupNamePrefix: "性能压测用户组",
		AppNamePrefix:       "性能压测应用",
		UsernamePrefix:      "test",
		CleanupDevices:      true,
	}); err != nil {
		t.Fatalf("CleanupSeededAssets failed: %v", err)
	}
	if len(releasedVirtualIPs) != 1 || releasedVirtualIPs[0]["vip"] != "10.11.121.3" || releasedVirtualIPs[0]["vip6"] != nil {
		t.Fatalf("unexpected released virtual ips: %#v", releasedVirtualIPs)
	}
	if strings.Join(deletedDevices, ",") != "d1" {
		t.Fatalf("unexpected deleted devices: %#v", deletedDevices)
	}
	if strings.Join(deletedGroups, ",") != "g1" {
		t.Fatalf("unexpected deleted groups: %#v", deletedGroups)
	}
	if strings.Join(deletedApps, ",") != "a1,a3" {
		t.Fatalf("unexpected deleted apps: %#v", deletedApps)
	}
	if deletedUsersForm.Get("userIds") != "u1" {
		t.Fatalf("unexpected deleted users form: %#v", deletedUsersForm)
	}
}

func TestCleanupDevicesPrefersExactFingerprints(t *testing.T) {
	deletedDevices := []string{}
	queries := []url.Values{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/identity/device/deviceList":
			queries = append(queries, r.URL.Query())
			_, _ = w.Write([]byte(`{"code":"0","data":{"records":[{"id":"d1","username":"test1","devFp":"fp-exact"},{"id":"d2","username":"test1","devFp":"fp-other"}]}}`))
		case "/identity/device/del":
			deletedDevices = append(deletedDevices, r.URL.Query().Get("ids"))
			_, _ = w.Write([]byte(`{"code":"0"}`))
		default:
			t.Fatalf("unexpected path %s", r.URL.String())
		}
	}))
	defer server.Close()

	client := NewClient(Config{AdminBaseURL: server.URL})
	if err := client.DeleteDevicesByFingerprintsOrUser("test", []string{"fp-exact"}); err != nil {
		t.Fatalf("DeleteDevicesByFingerprintsOrUser failed: %v", err)
	}
	if len(queries) != 1 || queries[0].Get("devFp") != "fp-exact" || queries[0].Get("username") != "" {
		t.Fatalf("expected exact devFp query, got %#v", queries)
	}
	if strings.Join(deletedDevices, ",") != "d1" {
		t.Fatalf("unexpected deleted devices: %#v", deletedDevices)
	}
}

func TestClientTokenAuthModeUsesBearerToken(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer token-1" {
			t.Fatalf("unexpected authorization header %q", got)
		}
		_, _ = w.Write([]byte(`{"code":"0"}`))
	}))
	defer server.Close()

	client := NewClient(Config{AdminBaseURL: server.URL, AuthMode: "token", AccessToken: "Bearer token-1"})
	if err := client.Auth(); err != nil {
		t.Fatalf("Auth failed: %v", err)
	}
	if err := client.getJSON("/identity/user/info", &map[string]any{}); err != nil {
		t.Fatalf("getJSON failed: %v", err)
	}
}

func TestAuthorizeUsersToAppsPayload(t *testing.T) {
	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/decision/v1/authorizedUser/addAuth" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		if got := r.Header.Get("Authorization"); !strings.HasPrefix(got, "Bearer ") {
			t.Fatalf("missing bearer token: %q", got)
		}
		if err := json.NewDecoder(r.Body).Decode(&captured); err != nil {
			t.Fatalf("decode payload failed: %v", err)
		}
		_, _ = w.Write([]byte(`{"code":"0","msg":"OK"}`))
	}))
	defer server.Close()

	client := NewClient(Config{AdminBaseURL: server.URL})
	client.token = "token-1"
	auth, err := client.AuthorizeUsersToApps(
		Config{AuthValidStart: "2026-06-08 00:00:00"},
		[]SeedUser{{ID: "u1", Username: "alice", Nickname: "Alice"}},
		[]SeedApp{{ID: "app1", Name: "应用1"}},
	)
	if err != nil {
		t.Fatalf("AuthorizeUsersToApps failed: %v", err)
	}
	if auth.UserCount != 1 || auth.AppCount != 1 {
		t.Fatalf("unexpected auth summary: %+v", auth)
	}
	if captured["authorizedType"] != float64(0) {
		t.Fatalf("unexpected authorizedType: %#v", captured["authorizedType"])
	}
	if captured["validStart"] != "2026-06-08 00:00:00" {
		t.Fatalf("unexpected validStart: %#v", captured["validStart"])
	}
	subjects := captured["subjects"].([]any)
	objects := captured["objects"].([]any)
	if subjects[0].(map[string]any)["userId"] != "u1" {
		t.Fatalf("unexpected subjects: %#v", subjects)
	}
	if objects[0].(map[string]any)["resourceId"] != "app1" {
		t.Fatalf("unexpected objects: %#v", objects)
	}
}

func TestAuthorizeUserGroupToAppsPayload(t *testing.T) {
	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/decision/v1/authorizedUserGroup/addAuth" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		if err := json.NewDecoder(r.Body).Decode(&captured); err != nil {
			t.Fatalf("decode payload failed: %v", err)
		}
		_, _ = w.Write([]byte(`{"code":"0","msg":"OK"}`))
	}))
	defer server.Close()

	client := NewClient(Config{AdminBaseURL: server.URL})
	client.token = "token-1"
	auth, err := client.AuthorizeUserGroupToApps(
		Config{AuthValidStart: "2026-06-12 00:00:00"},
		SeedUserGroup{ID: "g1", Name: "性能压测用户组"},
		[]SeedApp{{ID: "app1", Name: "应用1"}},
	)
	if err != nil {
		t.Fatalf("AuthorizeUserGroupToApps failed: %v", err)
	}
	if auth.AppCount != 1 {
		t.Fatalf("unexpected auth summary: %+v", auth)
	}
	subjects := captured["subjects"].([]any)
	if subjects[0].(map[string]any)["groupId"] != "g1" {
		t.Fatalf("unexpected subjects: %#v", subjects)
	}
	objects := captured["objects"].([]any)
	if objects[0].(map[string]any)["resourceId"] != "app1" {
		t.Fatalf("unexpected objects: %#v", objects)
	}
}

func TestCreateLayer7AppsUseIPAccessConfig(t *testing.T) {
	var payloads []map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/identity/appManage/save" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatalf("decode app payload failed: %v", err)
		}
		payloads = append(payloads, body)
		_, _ = w.Write([]byte(`{"code":"0","data":{"id":"app1"}}`))
	}))
	defer server.Close()

	client := NewClient(Config{AdminBaseURL: server.URL})
	cfg := Config{
		TargetIP:        "192.153.0.33",
		TargetDomain:    "example.test",
		TargetPortStart: 18080,
		TargetPortEnd:   18080,
		AppCenterID:     "center",
		AppLabelID:      "label",
		GatewayVIP:      "10.255.255.1",
	}
	if _, err := client.CreateApp(cfg, "l7", 0); err != nil {
		t.Fatalf("CreateApp l7 failed: %v", err)
	}
	if _, err := client.CreateApp(cfg, "l4_l7", 0); err != nil {
		t.Fatalf("CreateApp l4_l7 failed: %v", err)
	}
	wantIPs := []string{"192.153.0.34", "192.153.0.35"}
	for i, payload := range payloads {
		var access map[string]any
		if err := json.Unmarshal([]byte(payload["accessConfigJson"].(string)), &access); err != nil {
			t.Fatalf("decode accessConfigJson failed: %v", err)
		}
		if access["addressType"] != "1" {
			t.Fatalf("expected IP addressType, got %#v payload=%#v", access["addressType"], access)
		}
		config := access["config"].([]any)
		first := config[0].(map[string]any)
		if first["ip"] != wantIPs[i] || first["domain"] != nil {
			t.Fatalf("expected IP access config, got %#v", first)
		}
	}
}

func TestSeedAppPortOffsetsByAppType(t *testing.T) {
	cfg := Config{TargetPortStart: 18080, AppCount: 3}
	tests := map[string][]int{
		"l4":    {18080, 18081, 18082},
		"l7":    {18083, 18084, 18085},
		"l4_l7": {18086, 18087, 18088},
	}
	seen := map[int]bool{}
	for typ, wants := range tests {
		for i, want := range wants {
			got := seedAppPort(cfg, typ, i)
			if got != want {
				t.Fatalf("seedAppPort(%s,%d)=%d want %d", typ, i, got, want)
			}
			if seen[got] {
				t.Fatalf("port reused: %d", got)
			}
			seen[got] = true
		}
	}
}

func TestSeedAppTargetIPOffsetsByAppType(t *testing.T) {
	cfg := Config{TargetIP: "192.153.0.33", AppCount: 3}
	tests := map[string][]string{
		"l4":    {"192.153.0.33", "192.153.0.34", "192.153.0.35"},
		"l7":    {"192.153.0.36", "192.153.0.37", "192.153.0.38"},
		"l4_l7": {"192.153.0.39", "192.153.0.40", "192.153.0.41"},
	}
	seen := map[string]bool{}
	for typ, wants := range tests {
		for i, want := range wants {
			got := seedAppTargetIP(cfg, typ, i)
			if got != want {
				t.Fatalf("seedAppTargetIP(%s,%d)=%s want %s", typ, i, got, want)
			}
			if seen[got] {
				t.Fatalf("ip reused: %s", got)
			}
			seen[got] = true
		}
	}
}

func TestWriteControlUsersCSV(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "seed_users.csv")
	summary := Summary{
		Config: Config{UserPassword: "Pass@123"},
		Users: []SeedUser{{
			Username: "alice",
			DevID:    "dev-1",
			Mac:      "02:00:00:00:00:01",
		}},
	}
	if err := writeControlUsersCSV(path, summary); err != nil {
		t.Fatalf("writeControlUsersCSV failed: %v", err)
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read csv failed: %v", err)
	}
	text := string(b)
	for _, want := range []string{"username,ipPrivate", "agentVersion", "devId", "authType", "code", "alice", "Pass@123"} {
		if !strings.Contains(text, want) {
			t.Fatalf("csv missing %q: %s", want, text)
		}
	}
}

func TestWriteOutputsRedactsManagementSecrets(t *testing.T) {
	dir := t.TempDir()
	summary := Summary{
		Config: Config{
			AdminPassword:      "AdminSecret",
			AccessToken:        "Bearer token-secret",
			Cookie:             "SESSION=secret",
			UserPassword:       "UserPass@123",
			AppAccountPassword: "AppSecret",
		},
		Users: []SeedUser{{
			Username: "alice",
			DevID:    "dev-1",
		}},
	}
	if err := writeOutputs(dir, summary); err != nil {
		t.Fatalf("writeOutputs failed: %v", err)
	}
	b, err := os.ReadFile(filepath.Join(dir, "summary.json"))
	if err != nil {
		t.Fatalf("read summary failed: %v", err)
	}
	text := string(b)
	for _, secret := range []string{"AdminSecret", "Bearer token-secret", "SESSION=secret", "AppSecret"} {
		if strings.Contains(text, secret) {
			t.Fatalf("summary leaked secret %q: %s", secret, text)
		}
	}
	if !strings.Contains(text, "[REDACTED]") {
		t.Fatalf("summary missing redaction marker: %s", text)
	}
	csvBytes, err := os.ReadFile(filepath.Join(dir, "seed_users.csv"))
	if err != nil {
		t.Fatalf("read seed csv failed: %v", err)
	}
	if !strings.Contains(string(csvBytes), "UserPass@123") {
		t.Fatalf("control csv should keep generated user password for later control-layer load: %s", string(csvBytes))
	}
}

// iperf 吞吐与 Mock 新建连接必须落在不同端口，否则同一 agent 上会互相抢占监听。
func TestCreateToolAppsUseSeparatePorts(t *testing.T) {
	var payloads []map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/identity/appManage/save" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatalf("decode app payload failed: %v", err)
		}
		payloads = append(payloads, body)
		_, _ = w.Write([]byte(`{"code":"0","data":{"id":"tool-1"}}`))
	}))
	defer server.Close()

	cfg := Config{
		AppNamePrefix:    "性能压测应用",
		AppCenterID:      "center",
		AppLabelID:       "label",
		GatewayVIP:       "10.255.255.1",
		ToolTargetIP:     "192.153.0.50",
		ToolTargetIPMock: "192.153.0.51",
		IperfAppPort:     10021,
		MockAppPort:      10022,
	}
	client := NewClient(Config{AdminBaseURL: server.URL})
	iperfApp, err := client.CreateToolApp(cfg, "iperf", 0)
	if err != nil {
		t.Fatalf("CreateToolApp iperf failed: %v", err)
	}
	mockApp, err := client.CreateToolApp(cfg, "mock", 1)
	if err != nil {
		t.Fatalf("CreateToolApp mock failed: %v", err)
	}
	if len(payloads) != 2 {
		t.Fatalf("expected 2 app payloads, got %d", len(payloads))
	}
	if !strings.HasPrefix(iperfApp.Name, "性能压测应用") || !strings.HasPrefix(mockApp.Name, "性能压测应用") {
		t.Fatalf("tool apps must keep the seed app prefix for cleanup: iperf=%q mock=%q", iperfApp.Name, mockApp.Name)
	}
	if iperfApp.Port == mockApp.Port || iperfApp.Port != 10021 || mockApp.Port != 10022 {
		t.Fatalf("tool apps must use separate ports, got iperf=%d mock=%d", iperfApp.Port, mockApp.Port)
	}

	want := []struct {
		label      string
		targetIP   string
		portRange  string
		protocols  []string
		protocol   string
	}{
		{label: "iperf", targetIP: "192.153.0.50", portRange: "10021/10021", protocols: []string{"http", "udp", "tcp"}, protocol: "http/udp/tcp"},
		{label: "mock", targetIP: "192.153.0.51", portRange: "10022/10022", protocols: []string{"http"}, protocol: "http"},
	}
	for i, payload := range payloads {
		displayType, _ := payload["displayType"].([]any)
		if len(displayType) == 0 {
			t.Fatalf("%s: displayType missing: %#v", want[i].label, payload)
		}
		addrList, _ := payload["addrList"].([]any)
		addr, _ := addrList[0].(map[string]any)
		protocols, _ := addr["appProtocol"].([]any)
		if len(protocols) != len(want[i].protocols) {
			t.Fatalf("%s: unexpected addr appProtocol %#v", want[i].label, addr["appProtocol"])
		}
		for j, protocol := range protocols {
			if protocol != want[i].protocols[j] {
				t.Fatalf("%s: unexpected addr appProtocol %#v", want[i].label, protocols)
			}
		}
		var access map[string]any
		if err := json.Unmarshal([]byte(payload["accessConfigJson"].(string)), &access); err != nil {
			t.Fatalf("%s: decode accessConfigJson failed: %v", want[i].label, err)
		}
		first := access["config"].([]any)[0].(map[string]any)
		if first["ip"] != want[i].targetIP || first["port"] != want[i].portRange {
			t.Fatalf("%s: unexpected access target %#v", want[i].label, first)
		}
		if !strings.Contains(first["protocol"].(string), want[i].protocols[0]) {
			t.Fatalf("%s: unexpected protocol %v", want[i].label, first["protocol"])
		}
		// 平台只认斜杠拼接（逗号串被 application code 1121B3118 拒绝），release 侧同样必须一致。
		if first["protocol"] != want[i].protocol {
			t.Fatalf("%s: protocol must be %q, got %v", want[i].label, want[i].protocol, first["protocol"])
		}
		var release map[string]any
		if err := json.Unmarshal([]byte(payload["releaseConfigJson"].(string)), &release); err != nil {
			t.Fatalf("%s: decode releaseConfigJson failed: %v", want[i].label, err)
		}
		releaseFirst := release["config"].([]any)[0].(map[string]any)
		if releaseFirst["protocol"] != want[i].protocol {
			t.Fatalf("%s: release protocol must be %q, got %v", want[i].label, want[i].protocol, releaseFirst["protocol"])
		}
	}
}

func TestEncryptAdminPasswordUsesDayHourMinuteSecondSuffix(t *testing.T) {
	now := time.Date(2026, 12, 16, 9, 8, 7, 0, time.Local)
	if got := now.Format("02150405"); got != "16090807" {
		t.Fatalf("unexpected suffix layout %q", got)
	}
	got, err := encryptAdminPassword("AdminSecret", now)
	if err != nil {
		t.Fatalf("encryptAdminPassword failed: %v", err)
	}
	want, err := encryptAdminPasswordWithSuffix("AdminSecret", "16090807")
	if err != nil {
		t.Fatalf("encryptAdminPasswordWithSuffix failed: %v", err)
	}
	if got != want || strings.Contains(got, "AdminSecret") {
		t.Fatalf("unexpected ciphertext got=%q want=%q", got, want)
	}
}

func TestRunSkipsExistingUserGroupAndAddsMembers(t *testing.T) {
	var mu sync.Mutex
	var relPayload map[string]any
	var groupAuthPayload map[string]any
	userAuthCalled := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/identity/oauth2/token":
			_, _ = w.Write([]byte(`{"access_token":"tok"}`))
		case "/identity/businessusergroup/save":
			_, _ = w.Write([]byte(`{"code":"1121B1001","msg":"用户组名称已存在"}`))
		case "/identity/businessusergroup/list":
			if got := r.URL.Query().Get("groupName"); got != "性能压测用户组" {
				t.Errorf("unexpected groupName query %q", got)
			}
			_, _ = w.Write([]byte(`{"code":"0","data":[{"groupId":"g-existing","groupName":"性能压测用户组","groupDesc":"性能压测用户组"}]}`))
		case "/identity/businessuser/save":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			_, _ = fmt.Fprintf(w, `{"code":"0","data":{"id":"u-%v"}}`, body["username"])
		case "/identity/businessusergroup/addUserGroupRel":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			relPayload = body
			mu.Unlock()
			_, _ = w.Write([]byte(`{"code":"0","msg":"OK"}`))
		case "/identity/appManage/save":
			_, _ = w.Write([]byte(`{"code":"0","data":{"id":"app-1"}}`))
		case "/decision/v1/authorizedUserGroup/addAuth":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			groupAuthPayload = body
			mu.Unlock()
			_, _ = w.Write([]byte(`{"code":"0"}`))
		case "/decision/v1/authorizedUser/addAuth":
			mu.Lock()
			userAuthCalled = true
			mu.Unlock()
			_, _ = w.Write([]byte(`{"code":"0"}`))
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	cfg := Config{
		AdminBaseURL:        server.URL,
		AuthMode:            "password",
		AdminUsername:       "admin",
		AdminPassword:       "AdminSecret",
		CreateUserGroup:     true,
		UserGroupNamePrefix: "性能压测用户组",
		UserCount:           2,
		UsernamePrefix:      "test",
		UserPassword:        "UserPass@123",
		AppCount:            1,
		AppNamePrefix:       "性能压测应用",
		AppTypes:            []string{"l4"},
		CreateToolApps:      false,
		BindAppAccount:      false,
		AuthorizeApps:       true,
	}
	summary := run(cfg)
	if !summary.Success || len(summary.Errors) != 0 {
		t.Fatalf("expected idempotent success, got success=%t errors=%v", summary.Success, summary.Errors)
	}
	if summary.UserGroup.ID != "g-existing" {
		t.Fatalf("expected reused group g-existing, got %+v", summary.UserGroup)
	}
	if len(summary.Users) != 2 || len(summary.Apps) != 1 || len(summary.Auths) != 1 {
		t.Fatalf("unexpected summary counts users=%d apps=%d auths=%d", len(summary.Users), len(summary.Apps), len(summary.Auths))
	}
	if len(summary.Skipped) != 1 || summary.Skipped[0].Stage != "user_group" || summary.Skipped[0].ID != "g-existing" {
		t.Fatalf("expected one skipped user_group record, got %+v", summary.Skipped)
	}
	if relPayload == nil {
		t.Fatalf("expected AddUsersToGroup call after group reuse")
	}
	groupObj, _ := relPayload["businessUserGroup"].(map[string]any)
	if groupObj["groupId"] != "g-existing" {
		t.Fatalf("expected group relation for g-existing, got %#v", relPayload)
	}
	list, _ := relPayload["businessUserList"].([]any)
	if len(list) != 2 {
		t.Fatalf("expected 2 group members, got %#v", relPayload["businessUserList"])
	}
	if groupAuthPayload == nil || userAuthCalled {
		t.Fatalf("expected group authorization after adding members; groupAuth=%v userAuthCalled=%v", groupAuthPayload != nil, userAuthCalled)
	}
}

func TestRunReusesDuplicateUsersAppsBindingsAndAuthorization(t *testing.T) {
	var mu sync.Mutex
	var addedGroupUsers []string
	var groupIDUsed string
	userAuthCalled := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/identity/oauth2/token":
			_, _ = w.Write([]byte(`{"access_token":"tok"}`))
		case "/identity/businessusergroup/save":
			_, _ = w.Write([]byte(`{"code":"0","data":{"groupId":"g-new"}}`))
		case "/identity/businessusergroup/addUserGroupRel":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			var names []string
			if list, ok := body["businessUserList"].([]any); ok {
				for _, item := range list {
					if row, ok := item.(map[string]any); ok {
						names = append(names, fmt.Sprintf("%v", row["username"]))
					}
				}
			}
			mu.Lock()
			if groupObj, ok := body["businessUserGroup"].(map[string]any); ok {
				groupIDUsed = fmt.Sprintf("%v", groupObj["groupId"])
			}
			addedGroupUsers = names
			mu.Unlock()
			_, _ = w.Write([]byte(`{"code":"0","msg":"OK"}`))
		case "/identity/businessuser/save":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if fmt.Sprintf("%v", body["username"]) == "test1" {
				_, _ = w.Write([]byte(`{"code":"1121B0102","msg":"用户名已存在"}`))
				return
			}
			_, _ = fmt.Fprintf(w, `{"code":"0","data":{"id":"u-new-%v"}}`, body["username"])
		case "/identity/businessuser/page":
			wanted := r.URL.Query().Get("username")
			if wanted == "test1" {
				_, _ = w.Write([]byte(`{"code":"0","data":{"records":[{"userId":"u-100","username":"test100","nickname":"test100"},{"userId":"u-old-1","username":"test1","nickname":"test1","email":"test1@qq.com","mobile":"13500000001"}]}}`))
				return
			}
			_, _ = w.Write([]byte(`{"code":"0","data":{"records":[]}}`))
		case "/identity/appManage/save":
			_, _ = w.Write([]byte(`{"code":"1121B3001","msg":"应用名称已存在"}`))
		case "/identity/appManage/page":
			_, _ = w.Write([]byte(`{"code":"0","data":{"records":[{"id":"other-app","names":"性能压测应用4层应用001-other","customId":"性能压测应用4层应用001-other"},{"id":"app-old-1","names":"性能压测应用4层应用001","customId":"性能压测应用4层应用001","accessConfigJson":"{\"config\":[{\"ip\":\"192.153.0.33\",\"port\":\"18080/18080\"}]}"}]}}`))
		case "/identity/appuserinfo/save":
			_, _ = w.Write([]byte(`{"code":"1121S0002","msg":"应用账号绑定已存在"}`))
		case "/decision/v1/authorizedUserGroup/addAuth":
			_, _ = w.Write([]byte(`{"code":"1121S0003","msg":"授权关系已存在"}`))
		case "/decision/v1/authorizedUser/addAuth":
			mu.Lock()
			userAuthCalled = true
			mu.Unlock()
			_, _ = w.Write([]byte(`{"code":"0"}`))
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	cfg := Config{
		AdminBaseURL:        server.URL,
		AuthMode:            "password",
		AdminUsername:       "admin",
		AdminPassword:       "AdminSecret",
		CreateUserGroup:     true,
		UserGroupNamePrefix: "性能压测用户组",
		UserCount:           2,
		UsernamePrefix:      "test",
		UserPassword:        "UserPass@123",
		AppCount:            1,
		AppNamePrefix:       "性能压测应用",
		AppTypes:            []string{"l4"},
		CreateToolApps:      false,
		BindAppAccount:      true,
		AppAccountUsername:  "root",
		AppAccountPassword:  "AppPass@123",
		AuthorizeApps:       true,
	}
	summary := run(cfg)
	if !summary.Success || len(summary.Errors) != 0 {
		t.Fatalf("expected duplicate re-run to succeed with skips, got success=%t errors=%v", summary.Success, summary.Errors)
	}
	if len(summary.Users) != 2 {
		t.Fatalf("expected 2 users (1 reused + 1 created), got %+v", summary.Users)
	}
	userIDs := map[string]string{}
	for _, user := range summary.Users {
		userIDs[user.Username] = user.ID
	}
	if userIDs["test1"] != "u-old-1" || userIDs["test2"] != "u-new-test2" {
		t.Fatalf("unexpected reused/created user ids: %#v", userIDs)
	}
	if len(summary.Apps) != 1 || summary.Apps[0].ID != "app-old-1" || summary.Apps[0].ResourceID != "app-old-1" {
		t.Fatalf("expected existing app reused, got %+v", summary.Apps)
	}
	if len(summary.Bindings) != 2 {
		t.Fatalf("expected 2 skipped bindings kept in summary, got %+v", summary.Bindings)
	}
	if len(summary.Auths) != 1 || userAuthCalled {
		t.Fatalf("expected duplicate group authorization to be skipped, auths=%+v userAuthCalled=%v", summary.Auths, userAuthCalled)
	}
	mu.Lock()
	gotGroupID := groupIDUsed
	gotMembers := append([]string(nil), addedGroupUsers...)
	mu.Unlock()
	if gotGroupID != "g-new" {
		t.Fatalf("unexpected group id used for members: %q", gotGroupID)
	}
	sort.Strings(gotMembers)
	if strings.Join(gotMembers, ",") != "test1,test2" {
		t.Fatalf("expected reused+created users added to group, got %v", gotMembers)
	}
	stages := map[string]int{}
	for _, item := range summary.Skipped {
		stages[item.Stage]++
	}
	if stages["user"] != 1 || stages["app"] != 1 || stages["app_account_binding"] != 2 || stages["authorization"] != 1 {
		t.Fatalf("unexpected skipped summary: %+v", summary.Skipped)
	}
}

func TestAddUsersToGroupResilientFallsBackPerUser(t *testing.T) {
	var mu sync.Mutex
	var batches []int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/identity/businessusergroup/addUserGroupRel" {
			t.Errorf("unexpected path %s", r.URL.Path)
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		list, _ := body["businessUserList"].([]any)
		mu.Lock()
		batches = append(batches, len(list))
		mu.Unlock()
		if len(list) > 1 {
			_, _ = w.Write([]byte(`{"code":"1121S0999","msg":"成员已存在，整批加入失败"}`))
			return
		}
		if len(list) == 1 {
			row, _ := list[0].(map[string]any)
			if fmt.Sprintf("%v", row["username"]) == "test1" {
				_, _ = w.Write([]byte(`{"code":"1121S0001","msg":"用户已在组内，已存在"}`))
				return
			}
		}
		_, _ = w.Write([]byte(`{"code":"0","msg":"OK"}`))
	}))
	defer server.Close()

	client := NewClient(Config{AdminBaseURL: server.URL})
	added, skipped, errs := client.AddUsersToGroupResilient(
		SeedUserGroup{ID: "g1", Name: "性能压测用户组"},
		[]SeedUser{{ID: "u1", Username: "test1"}, {ID: "u2", Username: "test2"}},
	)
	if len(errs) != 0 || added != 1 || len(skipped) != 1 || skipped[0].Username != "test1" {
		t.Fatalf("unexpected resilient add result added=%d skipped=%+v errs=%v", added, skipped, errs)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(batches) != 3 || batches[0] != 2 || batches[1] != 1 || batches[2] != 1 {
		t.Fatalf("expected batch then per-user fallback, got batches=%v", batches)
	}
}

func TestRunRecordsTrueFailureButContinuesLaterSteps(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/identity/oauth2/token":
			_, _ = w.Write([]byte(`{"access_token":"tok"}`))
		case "/identity/businessusergroup/save":
			_, _ = w.Write([]byte(`{"code":"0","data":{"groupId":"g1"}}`))
		case "/identity/businessuser/save":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if fmt.Sprintf("%v", body["username"]) == "test1" {
				_, _ = w.Write([]byte(`{"code":"1121B9999","msg":"服务器内部错误"}`))
				return
			}
			_, _ = fmt.Fprintf(w, `{"code":"0","data":{"id":"u-%v"}}`, body["username"])
		case "/identity/businessuser/page":
			_, _ = w.Write([]byte(`{"code":"0","data":{"records":[]}}`))
		case "/identity/businessusergroup/addUserGroupRel":
			_, _ = w.Write([]byte(`{"code":"0","msg":"OK"}`))
		case "/identity/appManage/save":
			_, _ = w.Write([]byte(`{"code":"0","data":{"id":"app-1"}}`))
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	cfg := Config{
		AdminBaseURL:        server.URL,
		AuthMode:            "password",
		AdminUsername:       "admin",
		AdminPassword:       "AdminSecret",
		CreateUserGroup:     true,
		UserGroupNamePrefix: "性能压测用户组",
		UserCount:           2,
		UsernamePrefix:      "test",
		UserPassword:        "UserPass@123",
		AppCount:            1,
		AppNamePrefix:       "性能压测应用",
		AppTypes:            []string{"l4"},
		CreateToolApps:      false,
		BindAppAccount:      false,
		AuthorizeApps:       false,
	}
	summary := run(cfg)
	if summary.Success {
		t.Fatalf("expected task failure when a genuine error occurs")
	}
	if len(summary.Errors) != 1 || !strings.Contains(summary.Errors[0], "create user 1 failed") {
		t.Fatalf("expected one genuine user failure, got %v", summary.Errors)
	}
	if len(summary.Users) != 1 || summary.Users[0].Username != "test2" {
		t.Fatalf("expected later user still created, got %+v", summary.Users)
	}
	if len(summary.Apps) != 1 {
		t.Fatalf("expected later app step still executed, got %+v", summary.Apps)
	}
	if len(summary.Skipped) != 0 {
		t.Fatalf("genuine failure must not be recorded as skipped: %+v", summary.Skipped)
	}
}

func TestFindToolAppReusesLegacyNumberedAppByPort(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/identity/appManage/page" {
			t.Errorf("unexpected path %s", r.URL.Path)
			return
		}
		_, _ = w.Write([]byte(`{"code":"0","data":{"records":[{"id":"legacy-iperf","names":"性能压测应用iperf009","customId":"性能压测应用iperf009","accessConfigJson":"{\"config\":[{\"ip\":\"192.153.0.50\",\"port\":\"10021/10021\"}]}"},{"id":"wrong-port","names":"性能压测应用iperf008","customId":"性能压测应用iperf008","accessConfigJson":"{\"config\":[{\"ip\":\"192.153.0.50\",\"port\":\"9999/9999\"}]}"}]}}`))
	}))
	defer server.Close()
	client := NewClient(Config{AdminBaseURL: server.URL})

	app, ok := client.FindToolApp(Config{AppNamePrefix: "性能压测应用", IperfAppPort: 10021}, "iperf", "性能压测应用iperf010")
	if !ok || app.ID != "legacy-iperf" || app.Port != 10021 || app.Target != "192.153.0.50" {
		t.Fatalf("expected legacy iperf app by port match, got ok=%v app=%+v", ok, app)
	}
	if _, ok := client.FindToolApp(Config{AppNamePrefix: "性能压测应用", IperfAppPort: 10022}, "iperf", "性能压测应用iperf010"); ok {
		t.Fatalf("must not reuse tool app with a different port")
	}
}
