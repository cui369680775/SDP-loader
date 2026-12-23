package main

import (
	"strings"
	"testing"
)

func TestApplyCSVRowWindowSlicesDisjointRanges(t *testing.T) {
	csv := "username,age\ntest1,1\ntest2,2\ntest3,3\ntest4,4\ntest5,5\n"

	first, rows, err := applyCSVRowWindow([]byte(csv), 0, 1)
	if err != nil {
		t.Fatalf("window 0-1: %v", err)
	}
	if rows != 2 {
		t.Fatalf("rows=%d want 2", rows)
	}
	if got := string(first); got != "username,age\ntest1,1\ntest2,2\n" {
		t.Fatalf("unexpected first window: %q", got)
	}

	second, rows, err := applyCSVRowWindow([]byte(csv), 2, 4)
	if err != nil {
		t.Fatalf("window 2-4: %v", err)
	}
	if rows != 3 {
		t.Fatalf("rows=%d want 3", rows)
	}
	want := "username,age\ntest3,3\ntest4,4\ntest5,5\n"
	if got := string(second); got != want {
		t.Fatalf("unexpected second window: %q want %q", got, want)
	}
	if strings.Contains(string(second), "test1") || strings.Contains(string(second), "test2") {
		t.Fatalf("second window leaked accounts from the first window: %q", string(second))
	}
}

func TestApplyCSVRowWindowRejectsOverlongWindow(t *testing.T) {
	csv := "username\n test1\ntest2\n"
	if _, _, err := applyCSVRowWindow([]byte(csv), 0, 5); err == nil {
		t.Fatal("expected an error when the window exceeds the pool")
	}
}

func TestApplyCSVRowWindowHandlesCRLF(t *testing.T) {
	csv := "username\r\ntest1\r\ntest2\r\ntest3\r\n"
	out, rows, err := applyCSVRowWindow([]byte(csv), 1, 1)
	if err != nil {
		t.Fatalf("window: %v", err)
	}
	if rows != 1 {
		t.Fatalf("rows=%d want 1", rows)
	}
	if got := string(out); got != "username\ntest2\n" {
		t.Fatalf("unexpected CRLF window: %q", got)
	}
}

func TestCountCSVDataRowsReader(t *testing.T) {
	csv := "username,age\n\ntest1,1\n test2,2 \n\n"
	if got := countCSVDataRowsReader(strings.NewReader(csv)); got != 2 {
		t.Fatalf("rows=%d want 2", got)
	}
	if got := countCSVDataRowsReader(strings.NewReader("")); got != 0 {
		t.Fatalf("empty rows=%d want 0", got)
	}
}
