package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const selfSignedCertValidity = 10 * 365 * 24 * time.Hour

type serverNames struct {
	dns []string
	ips []net.IP
}

// localServerNames lists every address an operator might type into the
// browser. The certificate is regenerated when the host's addresses change, so
// a DHCP lease move does not silently break the web UI.
func localServerNames() serverNames {
	names := serverNames{
		dns: []string{"localhost"},
		ips: []net.IP{net.ParseIP("127.0.0.1"), net.ParseIP("::1")},
	}
	if host, err := os.Hostname(); err == nil {
		host = strings.ToLower(strings.TrimSpace(host))
		if host != "" && host != "localhost" {
			names.dns = append(names.dns, host)
		}
	}
	if addrs, err := net.InterfaceAddrs(); err == nil {
		for _, addr := range addrs {
			var ip net.IP
			switch v := addr.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip == nil || ip.IsLoopback() || ip.IsUnspecified() || ip.IsLinkLocalUnicast() {
				continue
			}
			names.ips = append(names.ips, ip)
		}
	}
	return dedupeServerNames(names)
}

func dedupeServerNames(names serverNames) serverNames {
	seenDNS := map[string]bool{}
	dns := make([]string, 0, len(names.dns))
	for _, name := range names.dns {
		key := strings.ToLower(strings.TrimSpace(name))
		if key == "" || seenDNS[key] {
			continue
		}
		seenDNS[key] = true
		dns = append(dns, key)
	}
	ips := make([]net.IP, 0, len(names.ips))
	for _, ip := range names.ips {
		if ip == nil {
			continue
		}
		dup := false
		for _, have := range ips {
			if have.Equal(ip) {
				dup = true
				break
			}
		}
		if !dup {
			ips = append(ips, ip)
		}
	}
	sort.Strings(dns)
	sort.Slice(ips, func(i, j int) bool { return ips[i].String() < ips[j].String() })
	return serverNames{dns: dns, ips: ips}
}

// loadOrCreateSelfSignedCert reuses a still-valid certificate when it covers
// every current local address, and regenerates otherwise.
func loadOrCreateSelfSignedCert(dir string) (string, string, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", "", err
	}
	certFile := filepath.Join(dir, "manager.crt")
	keyFile := filepath.Join(dir, "manager.key")
	want := localServerNames()
	if _, err := os.Stat(keyFile); err == nil {
		if ok, err := certCoversNames(certFile, want); err == nil && ok {
			return certFile, keyFile, nil
		}
	}
	if err := generateSelfSignedCert(certFile, keyFile, want); err != nil {
		return "", "", err
	}
	return certFile, keyFile, nil
}

func certCoversNames(certFile string, want serverNames) (bool, error) {
	raw, err := os.ReadFile(certFile)
	if err != nil {
		return false, err
	}
	cert, err := firstCertificate(raw)
	if err != nil {
		return false, err
	}
	// Rotate a day before expiry rather than leaving the UI dead at midnight.
	if time.Now().Add(24 * time.Hour).After(cert.NotAfter) {
		return false, nil
	}
	have := map[string]bool{}
	for _, name := range cert.DNSNames {
		have[strings.ToLower(name)] = true
	}
	for _, name := range want.dns {
		if !have[strings.ToLower(name)] {
			return false, nil
		}
	}
	for _, ip := range want.ips {
		found := false
		for _, candidate := range cert.IPAddresses {
			if candidate.Equal(ip) {
				found = true
				break
			}
		}
		if !found {
			return false, nil
		}
	}
	return true, nil
}

func firstCertificate(raw []byte) (*x509.Certificate, error) {
	for {
		var block *pem.Block
		block, raw = pem.Decode(raw)
		if block == nil {
			return nil, fmt.Errorf("no certificate found")
		}
		if block.Type != "CERTIFICATE" {
			continue
		}
		return x509.ParseCertificate(block.Bytes)
	}
}

func generateSelfSignedCert(certFile, keyFile string, names serverNames) error {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return err
	}
	now := time.Now()
	template := x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: "SDP Perf Manager", Organization: []string{"SDP"}},
		NotBefore:             now.Add(-time.Hour),
		NotAfter:              now.Add(selfSignedCertValidity),
		KeyUsage:              x509.KeyUsageDigitalSignature,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		DNSNames:              names.dns,
		IPAddresses:           names.ips,
	}
	der, err := x509.CreateCertificate(rand.Reader, &template, &template, &key.PublicKey, key)
	if err != nil {
		return err
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return err
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	if err := writeFileAtomic(certFile, certPEM, 0o644); err != nil {
		return err
	}
	return writeFileAtomic(keyFile, keyPEM, 0o600)
}
