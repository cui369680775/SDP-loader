package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestCompactAgentInventoryKeepsEveryAgentAndShortAliases(t *testing.T) {
	agents := []map[string]any{
		{
			"id":     "agt-28",
			"host":   "10.19.240.28",
			"name":   "load-28",
			"status": "online",
			"host_metrics": map[string]any{
				"disk_devices": []any{map[string]any{"name": "sda"}},
			},
			"capability_status": map[string]any{
				"wireguard_namespace": map[string]any{"probe": map[string]any{"error": strings.Repeat("x", 2000)}},
			},
		},
		{
			"id":           "agt-201",
			"host":         "192.168.91.201",
			"display_name": "jmeter-slave-201",
			"status":       "online",
			"capacity": map[string]any{
				"status":                     "valid",
				"headroom_users":             1631,
				"suggested_max_online_users": 1631,
			},
		},
	}

	compact := compactAgentInventory(agents)
	counts := compact["counts"].(map[string]int)
	if counts["total"] != 2 || counts["online"] != 2 {
		t.Fatalf("unexpected counts: %#v", counts)
	}
	items := compact["items"].([]map[string]any)
	if len(items) != 2 || items[1]["host"] != "192.168.91.201" {
		t.Fatalf("201 must remain present after compaction: %#v", items)
	}
	aliases, _ := items[1]["aliases"].([]string)
	if !containsString(aliases, "201") {
		t.Fatalf("short alias 201 missing: %#v", aliases)
	}
	encoded, err := json.Marshal(compact)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), "disk_devices") || strings.Contains(string(encoded), "capability_status") {
		t.Fatalf("compact inventory retained large detail fields: %s", encoded)
	}
	if len(encoded) > 4000 {
		t.Fatalf("compact inventory is still too large: %d bytes", len(encoded))
	}
}

func containsString(items []string, want string) bool {
	for _, item := range items {
		if item == want {
			return true
		}
	}
	return false
}
