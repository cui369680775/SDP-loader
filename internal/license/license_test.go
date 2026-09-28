package license

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newKeyPair(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	publicKey, privateKey, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	return publicKey, privateKey
}

func sampleClaims() Claims {
	return Claims{
		LicenseID: "lic-20260928-test",
		Customer:  "测试客户",
		IssuedAt:  "2026-09-28",
		NotBefore: "2026-09-28",
		NotAfter:  "2027-09-28",
	}
}

func day(t *testing.T, value string) time.Time {
	t.Helper()
	parsed, err := time.ParseInLocation(DateFormat, value, time.Local)
	if err != nil {
		t.Fatalf("parse %s: %v", value, err)
	}
	return parsed
}

func TestSignAndDecodeRoundTrip(t *testing.T) {
	publicKey, privateKey := newKeyPair(t)
	raw, err := Sign(privateKey, sampleClaims())
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	claims, err := Decode(raw, publicKey)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if claims.LicenseID != "lic-20260928-test" || claims.Customer != "测试客户" {
		t.Fatalf("unexpected claims: %+v", claims)
	}
	if claims.NotAfter != "2027-09-28" {
		t.Fatalf("not_after = %q", claims.NotAfter)
	}
	if claims.V != FormatVersion {
		t.Fatalf("version = %d, want %d", claims.V, FormatVersion)
	}
}

func TestDecodeRejectsTamperedPayload(t *testing.T) {
	publicKey, privateKey := newKeyPair(t)
	raw, err := Sign(privateKey, sampleClaims())
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	var env map[string]any
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatalf("parse envelope: %v", err)
	}
	// Extend the expiry by hand: the classic attempt to outlive a trial.
	claims := sampleClaims()
	claims.NotAfter = "2099-12-31"
	body, _ := json.Marshal(claims)
	env["payload"] = encodeBase64URL(body)
	tampered, _ := json.Marshal(env)

	if _, err := Decode(tampered, publicKey); err == nil {
		t.Fatal("tampered payload must not verify")
	} else if err != ErrSignature {
		t.Fatalf("err = %v, want ErrSignature", err)
	}
}

func TestDecodeRejectsTamperedSignature(t *testing.T) {
	publicKey, privateKey := newKeyPair(t)
	raw, err := Sign(privateKey, sampleClaims())
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	var env map[string]any
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatalf("parse envelope: %v", err)
	}
	env["signature"] = encodeBase64URL(make([]byte, ed25519.SignatureSize))
	tampered, _ := json.Marshal(env)

	if _, err := Decode(tampered, publicKey); err != ErrSignature {
		t.Fatalf("err = %v, want ErrSignature", err)
	}
}

func TestDecodeRejectsWrongPublicKey(t *testing.T) {
	_, privateKey := newKeyPair(t)
	otherPublicKey, _ := newKeyPair(t)
	raw, err := Sign(privateKey, sampleClaims())
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	if _, err := Decode(raw, otherPublicKey); err != ErrSignature {
		t.Fatalf("err = %v, want ErrSignature", err)
	}
}

func TestDecodePayloadSkipsSignatureCheck(t *testing.T) {
	_, privateKey := newKeyPair(t)
	raw, err := Sign(privateKey, sampleClaims())
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	var env map[string]any
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatalf("parse envelope: %v", err)
	}
	env["signature"] = ""
	display, _ := json.Marshal(env)

	claims, err := DecodePayload(display)
	if err != nil {
		t.Fatalf("decode payload: %v", err)
	}
	if claims.NotAfter != "2027-09-28" {
		t.Fatalf("not_after = %q", claims.NotAfter)
	}
	if _, err := Decode(display, mustPublicKey(t)); err == nil {
		t.Fatal("Decode must still require a signature")
	}
}

func TestCheckFileReportsMissingPath(t *testing.T) {
	publicKey, _ := newKeyPair(t)
	_, err := CheckFile(filepath.Join(t.TempDir(), "absent.dat"), publicKey, time.Now())
	if err == nil {
		t.Fatal("missing file must be rejected")
	}
	if !strings.Contains(err.Error(), ErrMissing.Error()) {
		t.Fatalf("err = %v, want %v", err, ErrMissing)
	}
}

func TestCheckFileValidityWindow(t *testing.T) {
	publicKey, privateKey := newKeyPair(t)
	raw, err := Sign(privateKey, sampleClaims())
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	path := filepath.Join(t.TempDir(), LicenseFileName)
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatalf("write license: %v", err)
	}

	cases := []struct {
		name    string
		now     time.Time
		wantErr error
	}{
		{name: "before window", now: day(t, "2026-09-27").Add(time.Hour), wantErr: ErrNotYetValid},
		{name: "first day", now: day(t, "2026-09-28").Add(time.Hour), wantErr: nil},
		{name: "last day still valid", now: day(t, "2027-09-28").Add(23 * time.Hour), wantErr: nil},
		{name: "day after expiry", now: day(t, "2027-09-29").Add(time.Hour), wantErr: ErrExpired},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			_, err := CheckFile(path, publicKey, test.now)
			if test.wantErr == nil {
				if err != nil {
					t.Fatalf("err = %v, want valid", err)
				}
				return
			}
			if err == nil {
				t.Fatalf("want %v, got valid", test.wantErr)
			}
			if !strings.Contains(err.Error(), test.wantErr.Error()) {
				t.Fatalf("err = %v, want %v", test.wantErr, err)
			}
		})
	}
}

func TestDaysRemaining(t *testing.T) {
	claims := sampleClaims()
	if got := claims.DaysRemaining(day(t, "2026-09-28")); got != 366 {
		t.Fatalf("days remaining = %d, want 366", got)
	}
	if got := claims.DaysRemaining(day(t, "2028-01-01")); got != 0 {
		t.Fatalf("expired license days = %d, want 0", got)
	}
}

func TestNormalizeRejectsBadInput(t *testing.T) {
	cases := []struct {
		name   string
		claims Claims
	}{
		{name: "missing id", claims: Claims{Customer: "c", NotBefore: "2026-09-28", NotAfter: "2027-09-28"}},
		{name: "missing customer", claims: Claims{LicenseID: "id", NotBefore: "2026-09-28", NotAfter: "2027-09-28"}},
		{name: "bad date", claims: Claims{LicenseID: "id", Customer: "c", NotBefore: "2026/09/28", NotAfter: "2027-09-28"}},
		{name: "inverted window", claims: Claims{LicenseID: "id", Customer: "c", NotBefore: "2027-09-28", NotAfter: "2026-09-28"}},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if err := test.claims.Normalize(); err == nil {
				t.Fatalf("want rejection, got %+v", test.claims)
			}
		})
	}
	good := sampleClaims()
	if err := good.Normalize(); err != nil {
		t.Fatalf("valid claims rejected: %v", err)
	}
	if good.IssuedAt == "" {
		t.Fatal("issued_at should default to not_before")
	}
}

func TestCheckRollbackDetectsBackwardsJump(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), rollbackStateFile)
	future := day(t, "2027-01-10")
	if err := TouchRollback(statePath, future); err != nil {
		t.Fatalf("touch: %v", err)
	}

	// Winding the clock back a month is tampering, not NTP drift.
	if err := CheckRollback(statePath, day(t, "2026-12-01")); err == nil {
		t.Fatal("backwards jump must be rejected")
	} else if !strings.Contains(err.Error(), ErrRollback.Error()) {
		t.Fatalf("err = %v, want %v", err, ErrRollback)
	}

	// A few minutes of drift stays acceptable.
	if err := CheckRollback(statePath, future.Add(-5*time.Minute)); err != nil {
		t.Fatalf("small drift should be tolerated: %v", err)
	}
	if err := CheckRollback(statePath, future.Add(time.Hour)); err != nil {
		t.Fatalf("forward movement should be tolerated: %v", err)
	}
}

func TestTouchRollbackNeverMovesBackwards(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), rollbackStateFile)
	later := day(t, "2027-01-10")
	earlier := day(t, "2026-12-01")

	if err := TouchRollback(statePath, later); err != nil {
		t.Fatalf("touch later: %v", err)
	}
	if err := TouchRollback(statePath, earlier); err != nil {
		t.Fatalf("touch earlier: %v", err)
	}
	raw, err := os.ReadFile(statePath)
	if err != nil {
		t.Fatalf("read state: %v", err)
	}
	var state rollbackState
	if err := json.Unmarshal(raw, &state); err != nil {
		t.Fatalf("parse state: %v", err)
	}
	stored, err := time.Parse(time.RFC3339, state.LastSeen)
	if err != nil {
		t.Fatalf("parse last_seen: %v", err)
	}
	if !stored.Equal(later) {
		t.Fatalf("last_seen = %s, want %s", stored, later)
	}
}

func TestCheckRollbackToleratesMissingAndCorruptState(t *testing.T) {
	dir := t.TempDir()
	missing := filepath.Join(dir, "absent-state.json")
	if err := CheckRollback(missing, time.Now()); err != nil {
		t.Fatalf("missing state should be permissive: %v", err)
	}
	corrupt := filepath.Join(dir, rollbackStateFile)
	if err := os.WriteFile(corrupt, []byte("{not json"), 0o600); err != nil {
		t.Fatalf("write corrupt state: %v", err)
	}
	if err := CheckRollback(corrupt, time.Now()); err != nil {
		t.Fatalf("corrupt state should not brick startup: %v", err)
	}
}

func TestEnforceSucceedsAndStampsRollback(t *testing.T) {
	publicKey, privateKey := newKeyPair(t)
	dir := t.TempDir()
	licensePath := filepath.Join(dir, LicenseFileName)
	statePath := filepath.Join(dir, rollbackStateFile)

	raw, err := Sign(privateKey, sampleClaims())
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	if err := os.WriteFile(licensePath, raw, 0o600); err != nil {
		t.Fatalf("write license: %v", err)
	}

	now := day(t, "2026-10-01")
	if _, err := Enforce(licensePath, statePath, publicKey, now); err != nil {
		t.Fatalf("enforce: %v", err)
	}
	if err := CheckRollback(statePath, now); err != nil {
		t.Fatalf("rollback marker should be written: %v", err)
	}
	if _, err := Enforce(licensePath, statePath, publicKey, day(t, "2026-06-01")); err == nil {
		t.Fatal("clock rollback must fail enforce")
	}
}

func TestPathBesideSharesConfigDirectory(t *testing.T) {
	if got := PathBeside("/etc/sdp-perf-agent/agent.yaml"); got != filepath.Join("/etc/sdp-perf-agent", LicenseFileName) {
		t.Fatalf("path = %q", got)
	}
	if got := PathBeside("agent.yaml"); got != LicenseFileName {
		t.Fatalf("bare path = %q", got)
	}
	if got := PathBeside(""); got != LicenseFileName {
		t.Fatalf("empty path = %q", got)
	}
}

func TestEmbeddedPublicKeyIsDecodable(t *testing.T) {
	publicKey, err := EmbeddedPublicKey()
	if err != nil {
		t.Fatalf("embedded public key must decode: %v", err)
	}
	if len(publicKey) != ed25519.PublicKeySize {
		t.Fatalf("embedded key has %d bytes, want %d", len(publicKey), ed25519.PublicKeySize)
	}
	// A build whose generated file still holds the empty placeholder must
	// refuse to expose a key rather than quietly verify nothing.
	if _, err := DecodePublicKey(""); err == nil {
		t.Fatal("empty public key text must be rejected")
	}
}

func mustPublicKey(t *testing.T) ed25519.PublicKey {
	t.Helper()
	publicKey, _ := newKeyPair(t)
	return publicKey
}

func encodeBase64URL(raw []byte) string {
	return base64.RawURLEncoding.EncodeToString(raw)
}
