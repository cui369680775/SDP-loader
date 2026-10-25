package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"sort"
	"strconv"
	"testing"
)

// routeTable parses the register*Routes functions and returns every registered
// path, in source order. Parsing the AST (rather than importing the handler
// registry) is what lets this run without starting a server.
func routeTable(t *testing.T) []string {
	t.Helper()
	files, err := filepath.Glob("routes_*.go")
	if err != nil {
		t.Fatal(err)
	}
	if len(files) == 0 {
		t.Fatal("no route files found")
	}
	var paths []string
	for _, file := range files {
		syntax, err := parser.ParseFile(token.NewFileSet(), file, nil, 0)
		if err != nil {
			t.Fatalf("%s: %v", file, err)
		}
		ast.Inspect(syntax, func(node ast.Node) bool {
			call, ok := node.(*ast.CallExpr)
			if !ok {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok || sel.Sel == nil || sel.Sel.Name != "HandleFunc" {
				return true
			}
			if len(call.Args) == 0 {
				return true
			}
			lit, ok := call.Args[0].(*ast.BasicLit)
			if !ok || lit.Kind != token.STRING {
				return true
			}
			path, err := strconv.Unquote(lit.Value)
			if err == nil {
				paths = append(paths, path)
			}
			return true
		})
	}
	sort.Strings(paths)
	return paths
}

// Two handlers on one path is a panic at startup, so it can only be caught by
// reading the table. This is the check that makes the domain split safe: moving
// a line between files must not duplicate it.
func TestRoutesHaveNoDuplicates(t *testing.T) {
	paths := routeTable(t)
	seen := map[string]bool{}
	for _, path := range paths {
		if seen[path] {
			t.Fatalf("duplicate route registration: %s", path)
		}
		seen[path] = true
	}
}

// A refactor that silently drops an endpoint breaks the GUI at runtime with a
// 404, which no unit test would otherwise catch. The floor is deliberately a
// count rather than a golden list: adding an endpoint should not need a test
// edit, deleting one should.
func TestRoutesKeepWholeSurface(t *testing.T) {
	paths := routeTable(t)
	if len(paths) < 88 {
		t.Fatalf("only %d routes registered, expected at least 88", len(paths))
	}
	for _, required := range []string{
		"/api/agent/register",
		"/api/agent/proxy/",
		"/api/analysis/agent/settings",
		"/api/analysis/agent/attachments/",
		"/api/runs",
		"/api/runs/finalize",
		"/api/matrices/apply",
		"/api/reports/build",
		"/api/health",
	} {
		found := false
		for _, path := range paths {
			if path == required {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("route %s disappeared during the split", required)
		}
	}
}
