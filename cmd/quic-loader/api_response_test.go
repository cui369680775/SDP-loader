package main

import (
	"encoding/json"
	"testing"
)

func TestAPIResponseAllowsArrayData(t *testing.T) {
	var resp APIResponse
	if err := json.Unmarshal([]byte(`{"code":"0","msg":"OK","data":[{"id":"dev1"}]}`), &resp); err != nil {
		t.Fatalf("unmarshal array data failed: %v", err)
	}
	items, ok := resp.Data.([]any)
	if !ok || len(items) != 1 {
		t.Fatalf("unexpected data: %#v", resp.Data)
	}
	if got := findValueByKey(resp.Data, "id"); got != "dev1" {
		t.Fatalf("findValueByKey id=%#v", got)
	}
}
