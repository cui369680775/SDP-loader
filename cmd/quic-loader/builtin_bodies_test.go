package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestBuiltinAuthInfoUsesControlEnvelope(t *testing.T) {
	user := builtinBodyTestUser()
	cfg := Config{Host: "192.168.91.249", Port: 60001}
	body := bodyAuthInfo(user, cfg, map[string]string{"sessionId": "session-a"}).(map[string]any)

	risk := body["riskData"].(map[string]any)
	if risk["ipController"] != "192.168.91.249:60001" {
		t.Fatalf("ipController = %q", risk["ipController"])
	}
	if risk["userId"] != "cuinan" {
		t.Fatalf("userId = %q", risk["userId"])
	}
	devInfo := risk["devInfo"].(map[string]any)
	if devInfo["devName"] != "cui-N" {
		t.Fatalf("devName = %q", devInfo["devName"])
	}

	ext := body["extData"].(map[string]any)
	if ext["sessionId"] != "session-a" {
		t.Fatalf("sessionId = %q", ext["sessionId"])
	}
}

func TestBuiltinLoginUsesPasswordAuthEnvelope(t *testing.T) {
	user := builtinBodyTestUser()
	cfg := Config{Host: "192.168.91.249", Port: 60001}
	body := bodyLogin(user, cfg, map[string]string{"preTicket": "ticket-a"}).(map[string]any)

	ext := body["extData"].(map[string]any)
	authn := ext["authn"].(map[string]any)
	if authn["authType"] != "PASSWORD" {
		t.Fatalf("authType = %q", authn["authType"])
	}
	if authn["preTicket"] != "ticket-a" {
		t.Fatalf("preTicket = %q", authn["preTicket"])
	}
	credentials := authn["credentials"].(map[string]any)
	if credentials["code"] != "secret" {
		t.Fatalf("code = %q", credentials["code"])
	}
}

func TestBuiltinAccessPolicyUploadsSelectedWireGuardPublicKey(t *testing.T) {
	user := builtinBodyTestUser()
	cfg := Config{Host: "192.168.91.249", Port: 60001}
	body := bodyAccessPolicy(user, cfg, map[string]string{
		"token":     "token-a",
		"PublicKey": "generated-public",
	}).(map[string]any)

	ext := body["extData"].(map[string]any)
	if ext["token"] != "token-a" {
		t.Fatalf("token = %q", ext["token"])
	}
	if ext["pubkey"] != "generated-public" {
		t.Fatalf("pubkey = %q", ext["pubkey"])
	}
}

func TestTemplateRiskDataUsesControlEnvelope(t *testing.T) {
	user := builtinBodyTestUser()
	cfg := Config{Host: "192.168.91.249", Port: 60001}
	rendered := renderTemplateAny(map[string]any{
		"riskData": "${riskData}",
	}, buildTemplateVars(user, cfg, map[string]string{})).(map[string]any)

	risk := rendered["riskData"].(map[string]any)
	if risk["userId"] != "cuinan" {
		t.Fatalf("userId = %q", risk["userId"])
	}
	if risk["devId"] != "724540c0242e15036e5ede327729ec87" {
		t.Fatalf("devId = %q", risk["devId"])
	}
	if risk["ipController"] != "192.168.91.249:60001" {
		t.Fatalf("ipController = %q", risk["ipController"])
	}
	if risk["agentVersion"] != "V6.2.6_1" {
		t.Fatalf("agentVersion = %q", risk["agentVersion"])
	}
	devInfo := risk["devInfo"].(map[string]any)
	if devInfo["mac"] != "00:ff:c8:86:2a:75" {
		t.Fatalf("devInfo.mac = %q", devInfo["mac"])
	}
}

func TestTemplateVarsIncludeArbitraryCSVColumns(t *testing.T) {
	csvPath := filepath.Join(t.TempDir(), "users.csv")
	devInfos := `[{"devFp":"fp-a","devName":"client-a"}]`
	content := "username,devInfos,customFlag\nalice,\"[{\"\"devFp\"\":\"\"fp-a\"\",\"\"devName\"\":\"\"client-a\"\"}]\",enabled\n"
	if err := os.WriteFile(csvPath, []byte(content), 0o644); err != nil {
		t.Fatalf("write csv: %v", err)
	}

	users, err := loadUsers(csvPath)
	if err != nil {
		t.Fatalf("loadUsers: %v", err)
	}
	if len(users) != 1 {
		t.Fatalf("users len = %d", len(users))
	}

	rendered := renderTemplateAny(map[string]any{
		"extData": map[string]any{
			"devInfos":   "${devInfos}",
			"customFlag": "${customFlag}",
			"caseFold":   "${DEVINFOS}",
		},
	}, buildTemplateVars(users[0], Config{}, map[string]string{})).(map[string]any)

	ext := rendered["extData"].(map[string]any)
	if ext["devInfos"] != devInfos {
		t.Fatalf("devInfos = %q", ext["devInfos"])
	}
	if ext["customFlag"] != "enabled" {
		t.Fatalf("customFlag = %q", ext["customFlag"])
	}
	if ext["caseFold"] != devInfos {
		t.Fatalf("caseFold = %q", ext["caseFold"])
	}
}

func builtinBodyTestUser() User {
	return User{
		Username:        "cuinan",
		IPPrivate:       "172.11.3.16",
		IPPublic:        "1.203.158.118",
		AgentVersion:    "V6.2.6_1",
		DevID:           "724540c0242e15036e5ede327729ec87",
		OSVersion:       "Windows 11",
		OSName:          "Windows",
		OS:              "windows",
		DevType:         "1",
		DevName:         "cui-N",
		Brand:           "Windows 11",
		IsRoot:          "0",
		Mac:             "00:ff:c8:86:2a:75",
		AuthType:        "PASSWORD",
		IsSecondAuthRaw: "0",
		Code:            "secret",
		CPUArchitecture: "x86_64",
		BrandName:       "Windows 11",
		BrandModel:      "cui-N",
		OSTypeDetails:   "windows",
	}
}
