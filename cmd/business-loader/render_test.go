package main

import "testing"

func TestRenderTemplateUsesBusinessThenControlThenCSV(t *testing.T) {
	ctx := UserContext{
		User: "sdp001",
		CSV: map[string]string{
			"username": "from-csv",
			"devId":    "dev-csv",
		},
		Control: map[string]string{
			"username": "from-control",
			"token":    "token-control",
		},
		Business: map[string]string{
			"token": "token-business",
		},
	}
	got, missing := renderString("u=${username};t=${token};d=${devId}", ctx)
	if len(missing) != 0 {
		t.Fatalf("missing variables: %v", missing)
	}
	want := "u=from-control;t=token-business;d=dev-csv"
	if got != want {
		t.Fatalf("render mismatch: got %q want %q", got, want)
	}
}

func TestRenderTemplateReportsMissingVariables(t *testing.T) {
	ctx := UserContext{User: "sdp001", CSV: map[string]string{"username": "sdp001"}}
	got, missing := renderString("hello ${username} ${token}", ctx)
	if got != "hello sdp001 ${token}" {
		t.Fatalf("unexpected rendered value: %q", got)
	}
	if len(missing) != 1 || missing[0] != "token" {
		t.Fatalf("unexpected missing list: %v", missing)
	}
}
