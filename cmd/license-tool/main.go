package main

import (
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8790", "GUI listen address")
	keyPath := flag.String("key", "license-private.key", "signing private key file")
	publicPath := flag.String("public", "license-public-key.txt", "public key file written by keygen")
	storePath := flag.String("store", filepath.Join("data", "license-ledger.json"), "authorization ledger file")
	outDir := flag.String("out", "issued", "directory receiving issued license.dat files")
	open := flag.Bool("open", true, "open the GUI in the default browser")
	flag.Parse()

	resolvedKey := resolveKeyPath(*keyPath)

	srv, err := newServer(*storePath, resolvedKey, *publicPath, *outDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "license-tool: %v\n", err)
		os.Exit(1)
	}

	listener, err := net.Listen("tcp", *addr)
	if err != nil {
		fmt.Fprintf(os.Stderr, "license-tool: listen %s: %v\n", *addr, err)
		os.Exit(1)
	}

	url := browserURL(listener.Addr().String())
	fmt.Printf("License 授权管理工具已启动: %s\n", url)
	fmt.Printf("  签名私钥  %s\n", resolvedKey)
	fmt.Printf("  授权台账  %s\n", *storePath)
	fmt.Printf("  签发目录  %s\n", *outDir)

	if *open {
		openBrowser(url)
	}
	if err := http.Serve(listener, srv.routes()); err != nil {
		fmt.Fprintf(os.Stderr, "license-tool: %v\n", err)
		os.Exit(1)
	}
}

func resolveKeyPath(given string) string {
	if filepath.IsAbs(given) || strings.ContainsAny(given, `/\`) {
		return given
	}
	var roots []string
	if exe, err := os.Executable(); err == nil {
		roots = append(roots, filepath.Dir(exe))
	}
	if cwd, err := os.Getwd(); err == nil {
		roots = append(roots, cwd)
	}
	for _, root := range roots {
		for _, dir := range []string{root, filepath.Dir(root)} {
			candidate := filepath.Join(dir, given)
			if _, err := os.Stat(candidate); err == nil {
				return candidate
			}
		}
	}
	return given
}

func browserURL(address string) string {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return "http://" + address
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	return fmt.Sprintf("http://%s", net.JoinHostPort(host, port))
}

func openBrowser(url string) {
	var command *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		command = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		command = exec.Command("open", url)
	default:
		command = exec.Command("xdg-open", url)
	}
	_ = command.Start()
}
