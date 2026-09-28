package license

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"quic-loader/internal/agentconfig"
)

const (
	// FormatVersion is the envelope version written by Sign.
	FormatVersion = 1
	// DateFormat is the canonical layout for every license date field.
	DateFormat = "2006-01-02"
	// LicenseFileName is the conventional file name sitting next to agent.yaml.
	LicenseFileName = "license.dat"
	// RollbackTolerance is how far the clock may move backwards before
	// startup treats it as tampering rather than a routine NTP correction.
	RollbackTolerance = 24 * time.Hour

	rollbackStateFile = "license-state.json"
)

// Startup failures are reported as these sentinels so callers can present a
// stable, translatable reason instead of a raw I/O error.
var (
	ErrMissing     = errors.New("license file not found")
	ErrMalformed   = errors.New("license file is malformed")
	ErrSignature   = errors.New("license signature is invalid")
	ErrNotYetValid = errors.New("license is not yet valid")
	ErrExpired     = errors.New("license has expired")
	ErrRollback    = errors.New("system clock moved backwards beyond tolerance")
)

// Claims is the signed license body. Only time is constrained: no machine
// binding, no feature flags, no seat counts.
type Claims struct {
	V         int    `json:"v"`
	LicenseID string `json:"license_id"`
	Customer  string `json:"customer"`
	IssuedAt  string `json:"issued_at"`
	NotBefore string `json:"not_before"`
	NotAfter  string `json:"not_after"`
}

// envelope is the on-disk file format: a base64url payload plus its detached
// ed25519 signature over the raw payload bytes.
type envelope struct {
	V         int    `json:"v"`
	Payload   string `json:"payload"`
	Signature string `json:"signature"`
}

type rollbackState struct {
	LastSeen string `json:"last_seen"`
}

// Sign validates claims and returns the ready-to-write license.dat bytes.
func Sign(privateKey ed25519.PrivateKey, claims Claims) ([]byte, error) {
	if len(privateKey) != ed25519.PrivateKeySize {
		return nil, errors.New("private key has wrong size")
	}
	if err := claims.Normalize(); err != nil {
		return nil, err
	}
	payload, err := json.Marshal(claims)
	if err != nil {
		return nil, fmt.Errorf("encode claims: %w", err)
	}
	signature := ed25519.Sign(privateKey, payload)
	raw, err := json.MarshalIndent(envelope{
		V:         FormatVersion,
		Payload:   base64.RawURLEncoding.EncodeToString(payload),
		Signature: base64.RawURLEncoding.EncodeToString(signature),
	}, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("encode license envelope: %w", err)
	}
	return append(raw, '\n'), nil
}

// Decode verifies the envelope signature against publicKey and returns the
// claims. Parsing of the body only happens after the signature checks out.
func Decode(raw []byte, publicKey ed25519.PublicKey) (*Claims, error) {
	payload, err := decodeEnvelope(raw)
	if err != nil {
		return nil, err
	}
	if len(publicKey) != ed25519.PublicKeySize {
		return nil, errors.New("public key has wrong size")
	}
	var env envelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrMalformed, err)
	}
	signature, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(env.Signature))
	if err != nil || len(signature) != ed25519.SignatureSize {
		return nil, fmt.Errorf("%w: signature is not a raw ed25519 signature", ErrMalformed)
	}
	if !ed25519.Verify(publicKey, payload, signature) {
		return nil, ErrSignature
	}
	return decodeClaims(payload)
}

// DecodePayload returns claims without checking the signature. It exists only
// for local display (the GUI license page) where the Manager or Agent has
// already enforced the signature at startup.
func DecodePayload(raw []byte) (*Claims, error) {
	payload, err := decodeEnvelope(raw)
	if err != nil {
		return nil, err
	}
	return decodeClaims(payload)
}

// Load reads path and verifies it with publicKey. A missing file reports
// ErrMissing wrapped with the path that was probed.
func Load(path string, publicKey ed25519.PublicKey) (*Claims, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("%w: %s", ErrMissing, path)
		}
		return nil, fmt.Errorf("read license %s: %w", path, err)
	}
	return Decode(raw, publicKey)
}

// CheckFile is the startup gate: file present, signature valid, and now inside
// the validity window.
func CheckFile(path string, publicKey ed25519.PublicKey, now time.Time) (*Claims, error) {
	claims, err := Load(path, publicKey)
	if err != nil {
		return nil, err
	}
	if err := claims.ValidateAt(now); err != nil {
		return nil, err
	}
	return claims, nil
}

// ValidateAt reports ErrNotYetValid or ErrExpired when now falls outside the
// window. not_after is inclusive: the license works through that whole day.
func (c *Claims) ValidateAt(now time.Time) error {
	notBefore, notAfter, err := c.windows()
	if err != nil {
		return err
	}
	if now.Before(notBefore) {
		return fmt.Errorf("%w: valid from %s", ErrNotYetValid, c.NotBefore)
	}
	if !now.Before(notAfter) {
		return fmt.Errorf("%w: expired after %s", ErrExpired, c.NotAfter)
	}
	return nil
}

// DaysRemaining counts whole days left, clamped at zero once expired.
func (c *Claims) DaysRemaining(now time.Time) int {
	_, notAfter, err := c.windows()
	if err != nil {
		return 0
	}
	if !now.Before(notAfter) {
		return 0
	}
	return int(notAfter.Sub(now).Hours() / 24)
}

// Normalize fills defaults and rejects structurally impossible claims. Sign
// calls it; licensectl surfaces its error before anything is written.
func (c *Claims) Normalize() error {
	if c.V == 0 {
		c.V = FormatVersion
	}
	if c.V != FormatVersion {
		return fmt.Errorf("unsupported license version %d", c.V)
	}
	if strings.TrimSpace(c.LicenseID) == "" {
		return errors.New("license_id is required")
	}
	if strings.TrimSpace(c.Customer) == "" {
		return errors.New("customer is required")
	}
	if strings.TrimSpace(c.IssuedAt) == "" {
		c.IssuedAt = c.NotBefore
	}
	for _, item := range []struct{ name, value string }{
		{"issued_at", c.IssuedAt},
		{"not_before", c.NotBefore},
		{"not_after", c.NotAfter},
	} {
		if _, err := time.ParseInLocation(DateFormat, item.value, time.Local); err != nil {
			return fmt.Errorf("%s must be YYYY-MM-DD, got %q", item.name, item.value)
		}
	}
	notBefore, notAfter, err := c.windows()
	if err != nil {
		return err
	}
	if !notBefore.Before(notAfter) {
		return fmt.Errorf("not_after %s must be later than not_before %s", c.NotAfter, c.NotBefore)
	}
	return nil
}

func (c *Claims) windows() (time.Time, time.Time, error) {
	notBefore, err := time.ParseInLocation(DateFormat, c.NotBefore, time.Local)
	if err != nil {
		return time.Time{}, time.Time{}, fmt.Errorf("%w: not_before %q", ErrMalformed, c.NotBefore)
	}
	notAfter, err := time.ParseInLocation(DateFormat, c.NotAfter, time.Local)
	if err != nil {
		return time.Time{}, time.Time{}, fmt.Errorf("%w: not_after %q", ErrMalformed, c.NotAfter)
	}
	// Exclusive upper bound so the whole not_after day stays usable.
	return notBefore, notAfter.AddDate(0, 0, 1), nil
}

func decodeEnvelope(raw []byte) ([]byte, error) {
	var env envelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrMalformed, err)
	}
	if env.V != 0 && env.V != FormatVersion {
		return nil, fmt.Errorf("%w: unsupported envelope version %d", ErrMalformed, env.V)
	}
	if strings.TrimSpace(env.Payload) == "" {
		return nil, fmt.Errorf("%w: payload is empty", ErrMalformed)
	}
	payload, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(env.Payload))
	if err != nil {
		return nil, fmt.Errorf("%w: payload is not base64url", ErrMalformed)
	}
	return payload, nil
}

func decodeClaims(payload []byte) (*Claims, error) {
	var claims Claims
	if err := json.Unmarshal(payload, &claims); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrMalformed, err)
	}
	return &claims, nil
}

// PathBeside returns the license path sharing a directory with configPath so a
// single drop next to agent.yaml satisfies every binary on that host.
func PathBeside(configPath string) string {
	if strings.TrimSpace(configPath) == "" {
		return LicenseFileName
	}
	return filepath.Join(filepath.Dir(configPath), LicenseFileName)
}

// DefaultPath is the machine-wide license location for hosts without an
// explicit -config: %ProgramData%\sdp-perf-agent\license.dat on Windows and
// /etc/sdp-perf-agent/license.dat elsewhere.
func DefaultPath() string {
	return PathBeside(agentconfig.DefaultPath())
}

// EmbeddedPublicKey returns the signing public key compiled into the binary.
func EmbeddedPublicKey() (ed25519.PublicKey, error) {
	text := strings.TrimSpace(EmbeddedPublicKeyBase64)
	if text == "" {
		return nil, errors.New("license public key is not embedded; restore internal/license/publickey_generated.go")
	}
	raw, err := base64.StdEncoding.DecodeString(text)
	if err != nil {
		return nil, fmt.Errorf("decode embedded public key: %w", err)
	}
	if len(raw) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("embedded public key has %d bytes, want %d", len(raw), ed25519.PublicKeySize)
	}
	return ed25519.PublicKey(raw), nil
}

// CheckRollback reports ErrRollback when the persisted last_seen marker sits
// further than RollbackTolerance ahead of now, which is the signature of a
// clock wound backwards to outlive an expired license.
func CheckRollback(statePath string, now time.Time) error {
	raw, err := os.ReadFile(statePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("read license state %s: %w", statePath, err)
	}
	var state rollbackState
	if err := json.Unmarshal(raw, &state); err != nil {
		// A corrupt state file must not brick startup; it just cannot vouch
		// for anything, so the next Touch rewrites it.
		return nil
	}
	lastSeen, err := time.Parse(time.RFC3339, strings.TrimSpace(state.LastSeen))
	if err != nil {
		return nil
	}
	if now.Add(RollbackTolerance).Before(lastSeen) {
		return fmt.Errorf("%w: last observed %s", ErrRollback, lastSeen.Format(time.RFC3339))
	}
	return nil
}

// TouchRollback records now as the latest observed time, never moving the
// marker backwards so a small NTP correction cannot erase prior progress.
func TouchRollback(statePath string, now time.Time) error {
	marker := now
	if raw, err := os.ReadFile(statePath); err == nil {
		var state rollbackState
		if json.Unmarshal(raw, &state) == nil {
			if previous, err := time.Parse(time.RFC3339, strings.TrimSpace(state.LastSeen)); err == nil && previous.After(marker) {
				marker = previous
			}
		}
	}
	payload, err := json.Marshal(rollbackState{LastSeen: marker.Format(time.RFC3339)})
	if err != nil {
		return fmt.Errorf("encode license state: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(statePath), 0o755); err != nil {
		return fmt.Errorf("create license state dir: %w", err)
	}
	temp := statePath + ".tmp"
	if err := os.WriteFile(temp, append(payload, '\n'), 0o600); err != nil {
		return fmt.Errorf("write license state: %w", err)
	}
	if err := os.Rename(temp, statePath); err != nil {
		_ = os.Remove(temp)
		return fmt.Errorf("replace license state: %w", err)
	}
	return nil
}

// Enforce is the whole startup gate in one call: signature, validity window,
// then clock-rollback detection. On success the rollback marker is refreshed.
func Enforce(path, statePath string, publicKey ed25519.PublicKey, now time.Time) (*Claims, error) {
	claims, err := CheckFile(path, publicKey, now)
	if err != nil {
		return nil, err
	}
	if err := CheckRollback(statePath, now); err != nil {
		return nil, err
	}
	if err := TouchRollback(statePath, now); err != nil {
		return nil, err
	}
	return claims, nil
}
