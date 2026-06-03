package main

import "testing"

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
