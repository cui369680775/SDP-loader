package diagaction

import "testing"

// A write action that silently disappears from the allowlist would turn a
// deliberate, audited remediation into an unreachable path; a read action that
// grows a Write flag would start demanding a reason for evidence collection.
// Both are behaviour changes, so the table is pinned here.
func TestAllowlistWriteFlags(t *testing.T) {
	writes := []string{"container_start", "container_restart", "container_stop", "service_start", "service_restart", "service_stop", "compose_up", "etcd_compact", "etcd_defrag", "etcd_disarm"}
	for _, name := range writes {
		spec, ok := Lookup(name)
		if !ok {
			t.Fatalf("%s missing from allowlist", name)
		}
		if !spec.Write {
			t.Fatalf("%s must be a write action (requires reason)", name)
		}
	}
	reads := []string{"container_list", "container_status", "container_logs", "container_inspect", "service_status", "service_logs", "port_probe", "etcd_status", "http_probe", "http_probe_in", "container_read", "container_spec", "host_read", "tcp_probe"}
	for _, name := range reads {
		spec, ok := Lookup(name)
		if !ok {
			t.Fatalf("%s missing from allowlist", name)
		}
		if spec.Write {
			t.Fatalf("%s must stay read-only", name)
		}
	}
}

func TestLegacyServiceActionsMapToContainerActions(t *testing.T) {
	aliases := map[string]string{
		"service_status":  "container_status",
		"service_logs":    "container_logs",
		"service_start":   "container_start",
		"service_restart": "container_restart",
		"service_stop":    "container_stop",
	}
	for alias, want := range aliases {
		if got := Canonical(alias); got != want {
			t.Fatalf("Canonical(%q) = %q, want %q", alias, got, want)
		}
		if got := Canonical(want); got != want {
			t.Fatalf("Canonical(%q) = %q, want itself", want, got)
		}
	}
}

func TestOrderMatchesActions(t *testing.T) {
	if len(Order) != len(Actions) {
		t.Fatalf("Order has %d entries but Actions has %d", len(Order), len(Actions))
	}
	seen := map[string]bool{}
	for _, name := range Order {
		if seen[name] {
			t.Fatalf("duplicate action %q in Order", name)
		}
		seen[name] = true
		if _, ok := Actions[name]; !ok {
			t.Fatalf("Order lists %q which is absent from Actions", name)
		}
	}
}

func TestLookupRejectsUnknown(t *testing.T) {
	if _, ok := Lookup("rm_rf"); ok {
		t.Fatal("unknown action must not resolve")
	}
	if IsWrite("rm_rf") {
		t.Fatal("unknown action must not be treated as a write")
	}
}

func TestTimeoutsAreBounded(t *testing.T) {
	for name, spec := range Actions {
		if spec.TimeoutSeconds <= 0 || spec.TimeoutSeconds > 600 {
			t.Fatalf("%s has an implausible timeout: %d", name, spec.TimeoutSeconds)
		}
	}
}
