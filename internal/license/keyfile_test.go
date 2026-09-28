package license

import (
	"crypto/ed25519"
	"encoding/base64"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestKeyPairRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "license-private.key")
	publicKey, privateKey := NewKeyPair()
	if err := WriteKeyPair(path, privateKey); err != nil {
		t.Fatalf("write key pair: %v", err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read key file: %v", err)
	}
	if runtime.GOOS != "windows" {
		// Windows has no Unix permission bits: the file inherits an ACL
		// instead, so 0600 can only be asserted where it is meaningful.
		if info, err := os.Stat(path); err == nil && info.Mode().Perm() != 0o600 {
			t.Fatalf("key file mode = %v, want 0600", info.Mode().Perm())
		}
	}
	gotPublic, gotPrivate, err := DecodeKeyPair(raw)
	if err != nil {
		t.Fatalf("decode key pair: %v", err)
	}
	if !gotPublic.Equal(publicKey) || !gotPrivate.Equal(privateKey) {
		t.Fatal("key pair did not survive the round trip")
	}

	claims := sampleClaims()
	envelope, err := Sign(gotPrivate, claims)
	if err != nil {
		t.Fatalf("sign with loaded key: %v", err)
	}
	if _, err := Decode(envelope, gotPublic); err != nil {
		t.Fatalf("verify with loaded key: %v", err)
	}
}

func TestDecodeKeyPairRejectsMismatchedPublicKey(t *testing.T) {
	_, privateKey := NewKeyPair()
	otherPublic, _ := NewKeyPair()
	raw, err := EncodeKeyPair(privateKey)
	if err != nil {
		t.Fatalf("encode: %v", err)
	}
	// Swap in a foreign public half and confirm the cross-check trips.
	tampered := strings.Replace(string(raw),
		base64.StdEncoding.EncodeToString(privateKey.Public().(ed25519.PublicKey)),
		base64.StdEncoding.EncodeToString(otherPublic), 1)
	if tampered == string(raw) {
		t.Fatal("public key was not substituted")
	}
	if _, _, err := DecodeKeyPair([]byte(tampered)); err == nil {
		t.Fatal("mismatched public key must be rejected")
	}
}

func TestDecodeKeyPairRejectsBadInput(t *testing.T) {
	if _, _, err := DecodeKeyPair([]byte("{not json")); err == nil {
		t.Fatal("malformed key file must be rejected")
	}
	if _, _, err := DecodeKeyPair([]byte(`{"type":"rsa"}`)); err == nil {
		t.Fatal("unsupported key type must be rejected")
	}
	if _, _, err := ReadKeyPair(filepath.Join(t.TempDir(), "absent.key")); err == nil {
		t.Fatal("missing key file must be rejected")
	}
}

func TestPublicKeyTextRoundTrip(t *testing.T) {
	publicKey, _ := NewKeyPair()
	text := EncodePublicKey(publicKey)
	got, err := DecodePublicKey(text)
	if err != nil {
		t.Fatalf("decode public key text: %v", err)
	}
	if !got.Equal(publicKey) {
		t.Fatal("public key text did not round trip")
	}
	if _, err := DecodePublicKey("!!!not base64!!!"); err == nil {
		t.Fatal("garbage public key text must be rejected")
	}
}

func TestGenerateLicenseIDShape(t *testing.T) {
	id := GenerateLicenseID(time.Date(2026, 9, 28, 10, 0, 0, 0, time.Local))
	if !strings.HasPrefix(id, "lic-20260928-") {
		t.Fatalf("id = %q", id)
	}
	if len(id) != len("lic-20260928-")+6 {
		t.Fatalf("id length = %d, want %d", len(id), len("lic-20260928-")+6)
	}
	if GenerateLicenseID(time.Now()) == GenerateLicenseID(time.Now()) {
		t.Fatal("license ids should not collide")
	}
}
