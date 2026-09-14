package main

import (
	"net/http"
	"testing"
)

func TestBuildHTTPRequestHonorsExplicitContentType(t *testing.T) {
	for _, test := range []struct {
		name string
		kind string
		want string
	}{
		{name: "form", kind: "form-urlencoded", want: "application/x-www-form-urlencoded"},
		{name: "text", kind: "text", want: "text/plain"},
		{name: "json", kind: "json", want: "application/json"},
	} {
		t.Run(test.name, func(t *testing.T) {
			req, _, _, _, err := buildHTTPRequest(UserContext{}, BusinessInterface{
				Method:      http.MethodPost,
				URL:         "http://example.test/api",
				Body:        "key=value",
				ContentType: test.kind,
			})
			if err != nil {
				t.Fatal(err)
			}
			if got := req.Header.Get("Content-Type"); got != test.want {
				t.Fatalf("content type=%q want %q", got, test.want)
			}
		})
	}
}
