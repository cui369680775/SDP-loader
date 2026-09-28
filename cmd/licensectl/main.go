// licensectl issues and inspects offline product licenses.
//
// The private key lives outside version control (project root, gitignored);
// only the derived public key is compiled into Manager and Agent binaries.
package main

import (
	"crypto/ed25519"
	"errors"
	"flag"
	"fmt"
	"os"
	"strings"
	"time"

	"quic-loader/internal/license"
)

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "keygen":
		err = runKeygen(os.Args[2:])
	case "issue":
		err = runIssue(os.Args[2:])
	case "verify":
		err = runVerify(os.Args[2:])
	case "inspect":
		err = runInspect(os.Args[2:])
	case "-h", "--help", "help":
		usage()
		return
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n\n", os.Args[1])
		usage()
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "licensectl: %v\n", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprint(os.Stderr, `licensectl - offline product license tooling

Usage:
  licensectl keygen  -private license-private.key -public license-public-key.txt
  licensectl issue   -private license-private.key -customer "客户名" -days 365 -out license.dat
  licensectl verify  -in license.dat [-public license-public-key.txt]
  licensectl inspect -in license.dat

Commands:
  keygen    Create the ed25519 signing pair. The private file must stay out of
            git; the public file is the source build_desktop.ps1 compiles in.
  issue     Sign a license. not_after is inclusive, so -days 365 covers
            365 calendar days starting at -not-before (default: today).
  verify    Check a license against the public key and report its window.
  inspect   Decode a license body without verifying the signature. For
            troubleshooting only.

Examples:
  licensectl keygen -private license-private.key -public license-public-key.txt
  licensectl issue -private license-private.key -customer "某客户" -days 365 -out license.dat
  licensectl verify -in license.dat -public license-public-key.txt
`)
}

func runKeygen(args []string) error {
	fs := flag.NewFlagSet("keygen", flag.ContinueOnError)
	privatePath := fs.String("private", "license-private.key", "private key file to create (keep out of git)")
	publicPath := fs.String("public", "license-public-key.txt", "public key file to create (safe to commit)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if _, err := os.Stat(*privatePath); err == nil {
		return fmt.Errorf("%s already exists; refusing to overwrite an existing signing key", *privatePath)
	}
	publicKey, privateKey := license.NewKeyPair()
	if err := license.WriteKeyPair(*privatePath, privateKey); err != nil {
		return err
	}
	if err := os.WriteFile(*publicPath, []byte(license.EncodePublicKey(publicKey)), 0o644); err != nil {
		return fmt.Errorf("write public key %s: %w", *publicPath, err)
	}
	fmt.Printf("created private key %s (keep private, add to .gitignore)\n", *privatePath)
	fmt.Printf("created public  key %s (commit this one)\n", *publicPath)
	fmt.Println("next: regenerate internal/license/publickey_generated.go via scripts/build_desktop.ps1")
	return nil
}

func runIssue(args []string) error {
	fs := flag.NewFlagSet("issue", flag.ContinueOnError)
	privatePath := fs.String("private", "license-private.key", "signing key file")
	customer := fs.String("customer", "", "customer name recorded in the license")
	licenseID := fs.String("id", "", "license id (default: generated lic-YYYYMMDD-XXXXXX)")
	days := fs.Int("days", 365, "validity in calendar days, inclusive of the start day")
	until := fs.String("until", "", "explicit not_after as YYYY-MM-DD; overrides -days")
	notBefore := fs.String("not-before", "", "not_before as YYYY-MM-DD (default: today)")
	issuedAt := fs.String("issued-at", "", "issued_at as YYYY-MM-DD (default: not_before)")
	output := fs.String("out", "license.dat", "license file to write")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if strings.TrimSpace(*customer) == "" {
		return fmt.Errorf("-customer is required")
	}
	if *days < 1 && *until == "" {
		return fmt.Errorf("-days must be at least 1")
	}

	today := time.Now()
	start := today
	if *notBefore != "" {
		parsed, err := time.ParseInLocation(license.DateFormat, *notBefore, time.Local)
		if err != nil {
			return fmt.Errorf("-not-before must be YYYY-MM-DD: %w", err)
		}
		start = parsed
	}
	end := start.AddDate(0, 0, *days-1)
	if *until != "" {
		parsed, err := time.ParseInLocation(license.DateFormat, *until, time.Local)
		if err != nil {
			return fmt.Errorf("-until must be YYYY-MM-DD: %w", err)
		}
		end = parsed
	}

	_, privateKey, err := license.ReadKeyPair(*privatePath)
	if err != nil {
		return err
	}
	claims := license.Claims{
		V:         license.FormatVersion,
		LicenseID: strings.TrimSpace(*licenseID),
		Customer:  strings.TrimSpace(*customer),
		IssuedAt:  strings.TrimSpace(*issuedAt),
		NotBefore: start.Format(license.DateFormat),
		NotAfter:  end.Format(license.DateFormat),
	}
	if claims.LicenseID == "" {
		claims.LicenseID = license.GenerateLicenseID(today)
	}
	envelope, err := license.Sign(privateKey, claims)
	if err != nil {
		return err
	}
	if err := os.WriteFile(*output, envelope, 0o644); err != nil {
		return fmt.Errorf("write license %s: %w", *output, err)
	}
	fmt.Printf("issued %s\n", claims.LicenseID)
	fmt.Printf("  customer    %s\n", claims.Customer)
	fmt.Printf("  valid from  %s\n", claims.NotBefore)
	fmt.Printf("  valid until %s\n", claims.NotAfter)
	fmt.Printf("  written to  %s\n", *output)
	return nil
}

func runVerify(args []string) error {
	fs := flag.NewFlagSet("verify", flag.ContinueOnError)
	input := fs.String("in", "license.dat", "license file to verify")
	publicPath := fs.String("public", "", "public key file (default: key embedded in this build)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	publicKey, err := loadPublicKey(*publicPath)
	if err != nil {
		return err
	}
	raw, err := os.ReadFile(*input)
	if err != nil {
		return fmt.Errorf("read license: %w", err)
	}
	claims, err := license.Decode(raw, publicKey)
	if err != nil {
		return fmt.Errorf("verification failed: %w", err)
	}
	now := time.Now()
	if err := claims.ValidateAt(now); err != nil {
		return fmt.Errorf("signature is valid but the window is not: %w", err)
	}
	fmt.Printf("OK %s\n", claims.LicenseID)
	fmt.Printf("  customer    %s\n", claims.Customer)
	fmt.Printf("  valid from  %s\n", claims.NotBefore)
	fmt.Printf("  valid until %s (%d days left)\n", claims.NotAfter, claims.DaysRemaining(now))
	return nil
}

func runInspect(args []string) error {
	fs := flag.NewFlagSet("inspect", flag.ContinueOnError)
	input := fs.String("in", "license.dat", "license file to decode")
	if err := fs.Parse(args); err != nil {
		return err
	}
	raw, err := os.ReadFile(*input)
	if err != nil {
		return fmt.Errorf("read license: %w", err)
	}
	claims, err := license.DecodePayload(raw)
	if err != nil {
		return fmt.Errorf("decode license: %w", err)
	}
	now := time.Now()
	fmt.Println("note: inspect does not verify the signature; use verify for that")
	fmt.Printf("  license_id  %s\n", claims.LicenseID)
	fmt.Printf("  customer    %s\n", claims.Customer)
	fmt.Printf("  issued_at   %s\n", claims.IssuedAt)
	fmt.Printf("  not_before  %s\n", claims.NotBefore)
	fmt.Printf("  not_after   %s\n", claims.NotAfter)
	fmt.Printf("  status      %s\n", statusLabel(claims, now))
	return nil
}

func loadPublicKey(path string) (ed25519.PublicKey, error) {
	if strings.TrimSpace(path) == "" {
		return license.EmbeddedPublicKey()
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read public key: %w", err)
	}
	return license.DecodePublicKey(string(raw))
}

func statusLabel(claims *license.Claims, now time.Time) string {
	err := claims.ValidateAt(now)
	switch {
	case err == nil:
		return fmt.Sprintf("valid, %d days left", claims.DaysRemaining(now))
	case errors.Is(err, license.ErrNotYetValid):
		return "not yet valid"
	case errors.Is(err, license.ErrExpired):
		return "expired"
	default:
		return err.Error()
	}
}
