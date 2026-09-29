// licensectl issues and inspects offline product licenses.
//
// The private key lives outside version control (project root, gitignored);
// only the derived public key is compiled into Manager and Agent binaries.
package main

import (
	"bytes"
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
            Refuses to rotate a key that is already compiled into the
            binaries unless -force is given, because that invalidates every
            license already issued.
  issue     Sign a license. not_after is inclusive, so -days 365 covers
            365 calendar days starting at -not-before (default: today).
            The result is verified against the public key compiled into this
            build; a mismatch is an error, not a file left behind to be
            rejected later by Manager and Agent. Use -skip-verify only for
            licenses targeting a custom build.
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
	force := fs.Bool("force", false, "rotate a signing key that is already compiled into the binaries")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if _, err := os.Stat(*privatePath); err == nil {
		return fmt.Errorf("%s already exists; refusing to overwrite an existing signing key", *privatePath)
	}
	publicKey, privateKey := license.NewKeyPair()
	// Rotating silently is how a deployment ends up with licenses nobody can
	// verify: every already-shipped binary still carries the old public key.
	if embedded, err := license.EmbeddedPublicKey(); err == nil && !bytes.Equal(embedded, publicKey) {
		if !*force {
			return fmt.Errorf(
				"a public key is already compiled into Manager/Agent (%s); rotating it invalidates every issued license\n"+
					"re-run with -force only if you also rebuild and redeploy every binary (scripts/build_desktop.ps1 regenerates internal/license/publickey_generated.go)",
				license.EncodePublicKey(embedded))
		}
		fmt.Println("rotating the signing key: existing licenses will stop verifying after the rebuild")
	}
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
	skipVerify := fs.Bool("skip-verify", false, "skip the self-check against the public key compiled into this build")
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
	if !*skipVerify {
		// A license signed with the wrong key pair still decodes and still
		// looks valid on the GUI license page, so the operator only learns
		// about the mismatch when Manager and Agent refuse to start. Check
		// here instead, while the fix is still one flag away.
		if err := verifyAgainstEmbedded(*output); err != nil {
			_ = os.Remove(*output)
			return fmt.Errorf(
				"issued license is not accepted by this build: %w\n"+
					"%s was removed so it cannot be imported by mistake; sign with the key matching the public key compiled into these binaries (scripts/build_desktop.ps1 regenerates it from license-public-key.txt), or pass -skip-verify when targeting a custom build",
				err, *output)
		}
	}
	fmt.Printf("issued %s\n", claims.LicenseID)
	fmt.Printf("  customer    %s\n", claims.Customer)
	fmt.Printf("  valid from  %s\n", claims.NotBefore)
	fmt.Printf("  valid until %s\n", claims.NotAfter)
	fmt.Printf("  written to  %s\n", *output)
	if !*skipVerify {
		fmt.Printf("  verified    signature matches this build's public key\n")
	}
	return nil
}

// verifyAgainstEmbedded decodes path with the public key compiled into this
// binary. Only the signature is checked: a future not_before is a legitimate
// license the GUI already explains, not a key mismatch.
func verifyAgainstEmbedded(path string) error {
	publicKey, err := license.EmbeddedPublicKey()
	if err != nil {
		return err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("read issued license: %w", err)
	}
	if _, err := license.Decode(raw, publicKey); err != nil {
		return err
	}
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
