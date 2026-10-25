package main

import "testing"

func TestIterationUserRotatesAcrossIterations(t *testing.T) {
	users := []User{{Username: "u1"}, {Username: "u2"}, {Username: "u3"}, {Username: "u4"}}
	seen := map[string]int{}
	for i := 0; i < 40; i++ {
		seen[iterationUser(users, i).Username]++
	}
	if len(seen) != len(users) {
		t.Fatalf("expected %d distinct accounts, got %d: %v", len(users), len(seen), seen)
	}
	for name, count := range seen {
		if count != 10 {
			t.Fatalf("account %s used %d times over 40 iterations, want 10", name, count)
		}
	}
}

func TestIterationUserIsOneToOneForPoolSizedRun(t *testing.T) {
	users := make([]User, 300)
	for i := range users {
		users[i] = User{Username: string(rune(0x4e00 + i))}
	}
	seen := map[string]struct{}{}
	for i := 0; i < len(users); i++ {
		seen[iterationUser(users, i).Username] = struct{}{}
	}
	if len(seen) != len(users) {
		t.Fatalf("pool onboarding must use every row once, got %d unique of %d", len(seen), len(users))
	}
}

func TestIterationUserHandlesEmptyAndNegative(t *testing.T) {
	if got := iterationUser(nil, 5); got.Username != "" {
		t.Fatalf("empty user list must yield zero user, got %q", got.Username)
	}
	users := []User{{Username: "only"}}
	if got := iterationUser(users, -3); got.Username != "only" {
		t.Fatalf("negative iteration must clamp to the first user, got %q", got.Username)
	}
}
