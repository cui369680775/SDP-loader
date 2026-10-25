package diagaction

// This package is the single source of truth for the closed set of diagnostic
// actions the Agent may execute.
//
// It lives in internal/ rather than in cmd/quic-remote-agent because two
// independent callers need the same list: the Agent (which executes) and the
// MCP adapter (which must reject an action before it ever reaches a host).
// Duplicating the table in both places is how "the AI asked for an action the
// Agent no longer supports" bugs start, and a write action that silently
// disappears from one list is a safety issue, not a cosmetic one.

// Spec describes one action. TimeoutSeconds is the ceiling the Agent applies
// to the fixed argv for that action; Write marks actions that change state and
// therefore require an audited reason.
type Spec struct {
	Write          bool
	TimeoutSeconds int
}

const (
	readTimeout    = 20
	probeTimeout   = 45
	serviceTimeout = 180
	etcdTimeout    = 300
	defragTimeout  = 600
)

// Order is the presentation order used in error messages and tool enums.
var Order = []string{
	"container_list",
	"service_status",
	"service_logs",
	"port_probe",
	"etcd_status",
	"http_probe",
	"http_probe_in",
	"container_read",
	"container_spec",
	"tcp_probe",
	"service_start",
	"service_restart",
	"service_stop",
	"compose_up",
	"etcd_compact",
	"etcd_defrag",
	"etcd_disarm",
}

// Actions is the allowlist. Anything absent here cannot be executed at all:
// the Agent validates against this table before building any argv.
var Actions = map[string]Spec{
	"container_list":  {Write: false, TimeoutSeconds: readTimeout},
	"service_status":  {Write: false, TimeoutSeconds: readTimeout},
	"service_logs":    {Write: false, TimeoutSeconds: readTimeout},
	"port_probe":      {Write: false, TimeoutSeconds: readTimeout},
	"etcd_status":     {Write: false, TimeoutSeconds: readTimeout},
	"http_probe":      {Write: false, TimeoutSeconds: readTimeout},
	"http_probe_in":   {Write: false, TimeoutSeconds: probeTimeout},
	"container_read":  {Write: false, TimeoutSeconds: readTimeout},
	"container_spec":  {Write: false, TimeoutSeconds: readTimeout},
	"tcp_probe":       {Write: false, TimeoutSeconds: readTimeout},
	"service_start":   {Write: true, TimeoutSeconds: serviceTimeout},
	"service_restart": {Write: true, TimeoutSeconds: serviceTimeout},
	"service_stop":    {Write: true, TimeoutSeconds: serviceTimeout},
	"compose_up":      {Write: true, TimeoutSeconds: serviceTimeout},
	"etcd_compact":    {Write: true, TimeoutSeconds: etcdTimeout},
	"etcd_defrag":     {Write: true, TimeoutSeconds: defragTimeout},
	"etcd_disarm":     {Write: true, TimeoutSeconds: etcdTimeout},
}

// Lookup returns the spec for an action and whether it is allowed.
func Lookup(action string) (Spec, bool) {
	spec, ok := Actions[action]
	return spec, ok
}

// IsWrite reports whether the action changes state on the host.
func IsWrite(action string) bool {
	spec, ok := Actions[action]
	return ok && spec.Write
}
