package license

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// keyFile is the on-disk shape of license-private.key. The private half never
// enters version control; only the public half is compiled into binaries.
type keyFile struct {
	Type      string `json:"type"`
	Private   string `json:"private_key"`
	Public    string `json:"public_key"`
	CreatedAt string `json:"created_at"`
}

// NewKeyPair mints a fresh ed25519 signing pair.
func NewKeyPair() (ed25519.PublicKey, ed25519.PrivateKey) {
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		// crypto/rand failure is not recoverable in a signing tool.
		panic(fmt.Sprintf("generate license key pair: %v", err))
	}
	return publicKey, privateKey
}

// EncodeKeyPair renders a private key file, ready to write as license-private.key.
func EncodeKeyPair(privateKey ed25519.PrivateKey) ([]byte, error) {
	if len(privateKey) != ed25519.PrivateKeySize {
		return nil, errors.New("private key has wrong size")
	}
	payload, err := json.MarshalIndent(keyFile{
		Type:      "ed25519",
		Private:   base64.StdEncoding.EncodeToString(privateKey),
		Public:    base64.StdEncoding.EncodeToString(privateKey.Public().(ed25519.PublicKey)),
		CreatedAt: time.Now().Format(time.RFC3339),
	}, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("encode key pair: %w", err)
	}
	return append(payload, '\n'), nil
}

// DecodeKeyPair parses a private key file and cross-checks that the embedded
// public half really matches the private half.
func DecodeKeyPair(raw []byte) (ed25519.PublicKey, ed25519.PrivateKey, error) {
	var file keyFile
	if err := json.Unmarshal(raw, &file); err != nil {
		return nil, nil, fmt.Errorf("parse key file: %w", err)
	}
	if !strings.EqualFold(strings.TrimSpace(file.Type), "ed25519") {
		return nil, nil, fmt.Errorf("unsupported key type %q", file.Type)
	}
	privateRaw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(file.Private))
	if err != nil {
		return nil, nil, fmt.Errorf("decode private key: %w", err)
	}
	if len(privateRaw) != ed25519.PrivateKeySize {
		return nil, nil, fmt.Errorf("private key has %d bytes, want %d", len(privateRaw), ed25519.PrivateKeySize)
	}
	privateKey := ed25519.PrivateKey(privateRaw)
	publicKey := privateKey.Public().(ed25519.PublicKey)
	if strings.TrimSpace(file.Public) != "" {
		declared, err := base64.StdEncoding.DecodeString(strings.TrimSpace(file.Public))
		if err != nil || !publicKey.Equal(ed25519.PublicKey(declared)) {
			return nil, nil, errors.New("public key in file does not match the private key")
		}
	}
	return publicKey, privateKey, nil
}

// WriteKeyPair writes the key file atomically with owner-only permissions.
func WriteKeyPair(path string, privateKey ed25519.PrivateKey) error {
	raw, err := EncodeKeyPair(privateKey)
	if err != nil {
		return err
	}
	return writePrivateFile(path, raw)
}

// ReadKeyPair loads a private key file.
func ReadKeyPair(path string) (ed25519.PublicKey, ed25519.PrivateKey, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, nil, fmt.Errorf("read key file %s: %w", path, err)
	}
	return DecodeKeyPair(raw)
}

// EncodePublicKey renders the public half for license-public-key.txt, which is
// the single source the build script compiles into binaries.
func EncodePublicKey(publicKey ed25519.PublicKey) string {
	return base64.StdEncoding.EncodeToString(publicKey) + "\n"
}

// DecodePublicKey parses license-public-key.txt content.
func DecodePublicKey(text string) (ed25519.PublicKey, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(text))
	if err != nil {
		return nil, fmt.Errorf("decode public key: %w", err)
	}
	if len(raw) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("public key has %d bytes, want %d", len(raw), ed25519.PublicKeySize)
	}
	return ed25519.PublicKey(raw), nil
}

// GenerateLicenseID mints lic-YYYYMMDD-<6 hex> when a caller does not name one.
func GenerateLicenseID(now time.Time) string {
	buffer := make([]byte, 3)
	if _, err := rand.Read(buffer); err != nil {
		return fmt.Sprintf("lic-%s-%d", now.Format("20060102"), now.UnixNano()%0xffffff)
	}
	return fmt.Sprintf("lic-%s-%s", now.Format("20060102"), strings.ToUpper(hex.EncodeToString(buffer)))
}

func writePrivateFile(path string, raw []byte) error {
	if directory := filepath.Dir(path); directory != "" && directory != "." {
		if err := os.MkdirAll(directory, 0o755); err != nil {
			return fmt.Errorf("create key dir: %w", err)
		}
	}
	temp := path + ".tmp"
	if err := os.WriteFile(temp, raw, 0o600); err != nil {
		return fmt.Errorf("write %s: %w", path, err)
	}
	if err := os.Rename(temp, path); err != nil {
		_ = os.Remove(temp)
		return fmt.Errorf("replace %s: %w", path, err)
	}
	return nil
}
