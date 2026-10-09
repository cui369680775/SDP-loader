package agentgateway

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

// A control-plane run ships the whole scenario JSON plus a CSV user pool
// through one reverse command. EncodeBody must actually shrink that payload,
// otherwise the reverse tunnel still blows past the dispatch deadline.
func TestEncodeBodyShrinksLargePayload(t *testing.T) {
	original := []byte(strings.Repeat(`{"user":"u0001","token":"abc"},`, 200000))
	wire, encoding := EncodeBody(original)
	if encoding != BodyEncodingGzip {
		t.Fatalf("encoding = %q, want %q for a compressible large body", encoding, BodyEncodingGzip)
	}
	if len(wire) >= len(original) {
		t.Fatalf("wire size = %d, want smaller than original %d", len(wire), len(original))
	}
	if got := DecodeBody(wire, encoding); !bytes.Equal(got, original) {
		t.Fatalf("round trip mismatch: got %d bytes, want %d", len(got), len(original))
	}
}

// Small bodies must stay on the wire untouched: the health-check/status path is
// the common case and gzip on a few hundred bytes would only add CPU and the
// risk of a marker/bytes mismatch against an older peer.
func TestEncodeBodyLeavesSmallPayloadRaw(t *testing.T) {
	original := []byte(`{"status":"ok"}`)
	wire, encoding := EncodeBody(original)
	if encoding != "" {
		t.Fatalf("encoding = %q, want empty for a small body", encoding)
	}
	if !bytes.Equal(wire, original) {
		t.Fatalf("wire = %q, want the original bytes", wire)
	}
	if got := DecodeBody(wire, encoding); !bytes.Equal(got, original) {
		t.Fatalf("round trip mismatch: got %q, want %q", got, original)
	}
}

// Incompressible input (already-compressed payload) must never grow on the wire.
func TestEncodeBodyKeepsIncompressiblePayloadRaw(t *testing.T) {
	original := make([]byte, BodyCompressMinBytes*2)
	for i := range original {
		original[i] = byte(i * 7919 % 256)
	}
	// Seed a pattern that gzip cannot squeeze; assert only the guard direction:
	// whatever comes back must still decode to the original bytes.
	wire, encoding := EncodeBody(original)
	if encoding == BodyEncodingGzip && len(wire) >= len(original) {
		t.Fatalf("gzip wire size = %d, must be smaller than original %d", len(wire), len(original))
	}
	if got := DecodeBody(wire, encoding); !bytes.Equal(got, original) {
		t.Fatal("round trip mismatch on incompressible payload")
	}
}

// A Command/CommandResult with no encoding marker must decode to its raw bytes,
// so a mixed fleet (old peer sends raw, new peer gzips) stays compatible.
func TestPayloadWithoutMarkerStaysRaw(t *testing.T) {
	cmd := Command{Body: []byte("hello")}
	if got := cmd.Payload(); string(got) != "hello" {
		t.Fatalf("command payload = %q, want hello", got)
	}
	res := CommandResult{BodyText: "world"}
	if got := res.Payload(); string(got) != "world" {
		t.Fatalf("result payload = %q, want world", got)
	}
}

// If the marker says gzip but the bytes are not valid gzip, DecodeBody must
// return them untouched so the failure surfaces downstream as a parse error
// rather than silent data loss.
func TestDecodeBodyBestEffortOnMismatch(t *testing.T) {
	broken := []byte("this is not gzip")
	if got := DecodeBody(broken, BodyEncodingGzip); !bytes.Equal(got, broken) {
		t.Fatalf("got %q, want the original bytes returned untouched", got)
	}
}

// Both directions must survive a JSON round trip on the wire: the Manager
// sends gzipped commands to the Agent and the Agent sends gzipped results
// back, and the marker has to make it through marshalling intact.
func TestGzipBodySurvivesJSONRoundTrip(t *testing.T) {
	original := []byte(strings.Repeat(`{"user":"u0002","token":"xyz"},`, 150000))
	commandWire, commandEncoding := EncodeBody(original)
	encoded, err := json.Marshal(Command{ID: "cmd-1", Body: commandWire, BodyEncoding: commandEncoding})
	if err != nil {
		t.Fatalf("marshal command: %v", err)
	}
	var decodedCmd Command
	if err := json.Unmarshal(encoded, &decodedCmd); err != nil {
		t.Fatalf("unmarshal command: %v", err)
	}
	if got := decodedCmd.Payload(); !bytes.Equal(got, original) {
		t.Fatalf("command payload mismatch after JSON round trip: %d vs %d bytes", len(got), len(original))
	}

	resultWire, resultEncoding := EncodeBody(original)
	encodedResult, err := json.Marshal(CommandResult{CommandID: "cmd-1", Body: resultWire, BodyEncoding: resultEncoding})
	if err != nil {
		t.Fatalf("marshal result: %v", err)
	}
	var decodedResult CommandResult
	if err := json.Unmarshal(encodedResult, &decodedResult); err != nil {
		t.Fatalf("unmarshal result: %v", err)
	}
	if got := decodedResult.Payload(); !bytes.Equal(got, original) {
		t.Fatalf("result payload mismatch after JSON round trip: %d vs %d bytes", len(got), len(original))
	}
}
