package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/golang/snappy"
	"github.com/prometheus/prometheus/prompb"
)

func TestManagedCategrafConfigUsesActualLocalListener(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-local-receiver", Source: "categraf", Nodes: []MonitoringNode{{NodeID: "node-103"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = manager.stop(run.id) })
	request := ManagedCategrafRequest{
		MonitorRunID: run.id, NodeID: "node-103", ConfigTOML: "url = \"http://10.19.174.103:18080/wrong-service\"\n",
	}
	for _, testCase := range []struct{ listen, receiver string }{
		{":18080", "http://127.0.0.1:18080"},
		{":18082", "http://127.0.0.1:18082"},
		{"0.0.0.0:18083", "http://127.0.0.1:18083"},
		{"127.0.0.1:18084", "http://127.0.0.1:18084"},
		{"[::]:18085", "http://[::1]:18085"},
		{"[::1]:18086", "http://[::1]:18086"},
		{"10.19.174.103:18087", "http://10.19.174.103:18087"},
	} {
		t.Run(testCase.listen, func(t *testing.T) {
			server := &Server{monitoring: manager, listen: testCase.listen}
			config, err := server.managedCategrafConfig(request, true)
			if err != nil {
				t.Fatal(err)
			}
			for _, expected := range []string{
				`url = "` + testCase.receiver + `/api/monitor/runs/` + run.id + `/remote-write"`,
				`node_id = "node-103"`, run.writeToken,
			} {
				if !strings.Contains(config, expected) {
					t.Fatalf("missing local receiver configuration %q", expected)
				}
			}
			remoteConfig, err := server.managedCategrafConfig(request, false)
			if err != nil || remoteConfig != request.ConfigTOML {
				t.Fatal("collector-only Agent must preserve the coordinator configuration")
			}
		})
	}
	for _, listen := range []string{"invalid", ":0", ":65536", ":not-a-port"} {
		server := &Server{monitoring: manager, listen: listen}
		if _, err := server.managedCategrafConfig(request, true); err == nil {
			t.Fatalf("invalid local receiver listen address %q accepted", listen)
		}
	}
}

func TestManagedCategrafLocalReceiverAcceptsSamples(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-local-write", Source: "categraf", Nodes: []MonitoringNode{{NodeID: "node-103"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = manager.stop(run.id) })
	server := &Server{monitoring: manager}
	receiver := httptest.NewServer(buildAgentMux(server))
	defer receiver.Close()
	server.listen = strings.TrimPrefix(receiver.URL, "http://")
	config, err := server.managedCategrafConfig(ManagedCategrafRequest{
		MonitorRunID: run.id, NodeID: "node-103", ConfigTOML: "stale external receiver configuration",
	}, true)
	if err != nil {
		t.Fatal(err)
	}
	receiverURL := ""
	for _, line := range strings.Split(config, "\n") {
		if strings.HasPrefix(line, "url = ") {
			receiverURL, err = strconv.Unquote(strings.TrimPrefix(line, "url = "))
			if err != nil {
				t.Fatal(err)
			}
		}
	}
	metrics := prompb.WriteRequest{Timeseries: []prompb.TimeSeries{{
		Labels:  []prompb.Label{{Name: "__name__", Value: "cpu_usage_active"}, {Name: "node_id", Value: "node-103"}},
		Samples: []prompb.Sample{{Timestamp: time.Now().UnixMilli(), Value: 23}},
	}}}
	body, err := metrics.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	request, err := http.NewRequest(http.MethodPost, receiverURL, bytes.NewReader(snappy.Encode(nil, body)))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("X-Monitor-Token", run.writeToken)
	client := &http.Client{Timeout: 5 * time.Second}
	response, err := client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusAccepted {
		t.Fatalf("local remote-write returned HTTP %d", response.StatusCode)
	}
	if coverage := manager.snapshot(run, time.Time{}).Coverage; coverage != (MonitoringCoverage{Expected: 1, Reporting: 1}) {
		t.Fatalf("local receiver did not record the sample: %+v", coverage)
	}
}
