package main

import (
	"fmt"
	"sync"
)

// IdentityPool assigns a distinct logical identity to every active worker.
//
// A logical identity is not the same thing as a CSV row: a physical account
// can be expanded into independent identities, but each expanded identity must
// have its own devId/devFp and session. The pool refuses to silently reduce the
// requested concurrency when that capacity does not exist.
type IdentityPool struct {
	mu          sync.Mutex
	identities  []Identity
	available   []int
	head        int
	physical    int
	leased      map[int]bool
	inUse       int
	peak        int
	nextCloneID int
}

type Identity struct {
	ID          int
	PhysicalID  int
	CloneIndex  int
	User        User
	LogicalName string
}

type IdentityPoolStats struct {
	ConfiguredConcurrency int `json:"configured_concurrency"`
	PhysicalAccounts      int `json:"physical_accounts"`
	LogicalIdentities     int `json:"logical_identities"`
	Leased                int `json:"leased"`
	Available             int `json:"available"`
	PeakLeased            int `json:"peak_leased"`
	CloneLimitPerAccount  int `json:"clone_limit_per_account"`
}

func NewIdentityPool(users []User, concurrency, cloneLimit int) (*IdentityPool, error) {
	if concurrency <= 0 {
		return nil, fmt.Errorf("concurrency must be > 0")
	}
	if cloneLimit < 1 {
		cloneLimit = 1
	}
	if len(users) == 0 {
		return nil, fmt.Errorf("no physical users loaded")
	}

	capacity := len(users) * cloneLimit
	if capacity < concurrency {
		return nil, fmt.Errorf(
			"identity capacity %d (accounts=%d clone_limit=%d) < target concurrency %d; add accounts or allow more independent identities",
			capacity, len(users), cloneLimit, concurrency,
		)
	}

	identities := make([]Identity, 0, capacity)
	id := 0
	physicalDevIDs := make(map[string]struct{}, len(users))
	for i, user := range users {
		if user.DevID != "" {
			if _, exists := physicalDevIDs[user.DevID]; exists {
				return nil, fmt.Errorf("duplicate devId %q in physical account %d", user.DevID, i)
			}
			physicalDevIDs[user.DevID] = struct{}{}
		}
	}
	for clone := 0; clone < cloneLimit; clone++ {
		for physical, user := range users {
			identity := user
			if clone > 0 {
				identity.Username = fmt.Sprintf("%s__vu%02d", user.Username, clone+1)
				identity.DevID = fmt.Sprintf("%s-vu%02d", user.DevID, clone+1)
			}
			identities = append(identities, Identity{
				ID:          id,
				PhysicalID:  physical,
				CloneIndex:  clone,
				User:        identity,
				LogicalName: identity.Username,
			})
			id++
		}
	}

	available := make([]int, len(identities))
	for i := range identities {
		available[i] = i
	}
	return &IdentityPool{
		identities: identities,
		available:  available,
		physical:   len(users),
		leased:     make(map[int]bool),
	}, nil
}

// Acquire leases one distinct logical identity. It never returns an identity
// that is already leased by another worker.
func (p *IdentityPool) Acquire() (Identity, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.head >= len(p.available) {
		return Identity{}, false
	}
	index := p.available[p.head]
	p.head++
	if p.leased[index] {
		return Identity{}, false
	}
	p.leased[index] = true
	p.inUse++
	if p.inUse > p.peak {
		p.peak = p.inUse
	}
	return p.identities[index], true
}

func (p *IdentityPool) Release(identity Identity) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if identity.ID < 0 || identity.ID >= len(p.identities) || !p.leased[identity.ID] {
		return
	}
	delete(p.leased, identity.ID)
	p.available = append(p.available, identity.ID)
	p.inUse--
}

// Reacquire leases a specific identity again after it was released. A retired
// virtual user keeps its assignment and must come back with the same account,
// so the identity is removed from the available queue (where Release appended
// it) and marked leased again. Leaving the stale entry in the queue would make
// a later Acquire either hand out a duplicate lease or stop at a leased index.
func (p *IdentityPool) Reacquire(identity Identity) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if identity.ID < 0 || identity.ID >= len(p.identities) || p.leased[identity.ID] {
		return false
	}
	removed := false
	for i := p.head; i < len(p.available); i++ {
		if p.available[i] == identity.ID {
			p.available = append(p.available[:i], p.available[i+1:]...)
			removed = true
			break
		}
	}
	if !removed {
		return false
	}
	p.leased[identity.ID] = true
	p.inUse++
	if p.inUse > p.peak {
		p.peak = p.inUse
	}
	return true
}

func (p *IdentityPool) Stats(configured, cloneLimit int) IdentityPoolStats {
	p.mu.Lock()
	defer p.mu.Unlock()
	return IdentityPoolStats{
		ConfiguredConcurrency: configured,
		PhysicalAccounts:      p.physical,
		LogicalIdentities:     len(p.identities),
		Leased:                p.inUse,
		Available:             len(p.available) - p.head,
		PeakLeased:            p.peak,
		CloneLimitPerAccount:  cloneLimit,
	}
}
