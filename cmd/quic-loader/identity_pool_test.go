package main

import (
	"fmt"
	"testing"
)

func TestIdentityPoolNeverLeasesSameLogicalIdentityTwice(t *testing.T) {
	pool, err := NewIdentityPool([]User{{Username: "u1", DevID: "d1"}, {Username: "u2", DevID: "d2"}}, 4, 2)
	if err != nil {
		t.Fatal(err)
	}
	seen := map[int]bool{}
	for i := 0; i < 4; i++ {
		identity, ok := pool.Acquire()
		if !ok {
			t.Fatalf("acquire %d failed", i)
		}
		if seen[identity.ID] {
			t.Fatalf("duplicate logical identity %d", identity.ID)
		}
		seen[identity.ID] = true
	}
	if _, ok := pool.Acquire(); ok {
		t.Fatal("pool leased beyond capacity")
	}
}

func TestIdentityPoolRejectsTargetConcurrencyWithoutCapacity(t *testing.T) {
	_, err := NewIdentityPool([]User{{Username: "u1"}}, 3, 2)
	if err == nil {
		t.Fatal("expected capacity error for 1 account * 2 identities < 3 concurrency")
	}
}

func TestIdentityPoolSupports500PhysicalAccountsAt2000Concurrency(t *testing.T) {
	users := make([]User, 500)
	for i := range users {
		users[i] = User{Username: fmt.Sprintf("u%03d", i), DevID: fmt.Sprintf("d%03d", i)}
	}
	pool, err := NewIdentityPool(users, 2000, 4)
	if err != nil {
		t.Fatal(err)
	}
	if pool.Stats(2000, 4).LogicalIdentities != 2000 {
		t.Fatalf("unexpected logical identity count: %+v", pool.Stats(2000, 4))
	}
	seen := map[string]bool{}
	for i := 0; i < 500; i++ {
		identity, ok := pool.Acquire()
		if !ok {
			t.Fatalf("pool exhausted at %d", i)
		}
		if seen[identity.User.DevID] {
			t.Fatalf("duplicate devId %q", identity.User.DevID)
		}
		seen[identity.User.DevID] = true
	}
}

func TestIdentityPoolRejectsDuplicatePhysicalDevID(t *testing.T) {
	_, err := NewIdentityPool([]User{{Username: "u1", DevID: "same"}, {Username: "u2", DevID: "same"}}, 2, 1)
	if err == nil {
		t.Fatal("expected duplicate devId error")
	}
}

func TestIdentityPoolUsesPhysicalAccountsBeforeClones(t *testing.T) {
	pool, err := NewIdentityPool([]User{{Username: "u1", DevID: "d1"}, {Username: "u2", DevID: "d2"}}, 2, 2)
	if err != nil {
		t.Fatal(err)
	}
	first, _ := pool.Acquire()
	second, _ := pool.Acquire()
	if first.CloneIndex != 0 || second.CloneIndex != 0 {
		t.Fatalf("clones used before physical accounts exhausted: %+v %+v", first, second)
	}
	if first.User.Username != "u1" || second.User.Username != "u2" {
		t.Fatalf("unexpected physical identities: %+v %+v", first.User, second.User)
	}
}
