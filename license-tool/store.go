package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"time"

	"quic-loader/internal/license"
)

const (
	statusValid      = "valid"
	statusExpired    = "expired"
	statusNotYet     = "not_yet_valid"
	statusInvalid    = "invalid"
	statusRevoked    = "revoked"
	statusUnknownKey = "unknown_key"
)

type Record struct {
	LicenseID      string `json:"license_id"`
	Customer       string `json:"customer"`
	IssuedAt       string `json:"issued_at"`
	NotBefore      string `json:"not_before"`
	NotAfter       string `json:"not_after"`
	CreatedAt      string `json:"created_at"`
	Note           string `json:"note"`
	PublicKey      string `json:"public_key"`
	KeyFingerprint string `json:"key_fingerprint"`
	Verified       bool   `json:"verified"`
	File           string `json:"file"`
	Content        string `json:"content"`
	Status         string `json:"status"`
	DaysRemaining  int    `json:"days_remaining"`
}

type Store struct {
	mu      sync.Mutex
	path    string
	records []Record
}

type storeFile struct {
	Records []Record `json:"records"`
}

func OpenStore(path string) (*Store, error) {
	store := &Store{path: path}
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return store, nil
		}
		return nil, err
	}
	var file storeFile
	if err := json.Unmarshal(raw, &file); err != nil {
		return nil, errors.New("台账文件损坏，无法解析 " + path)
	}
	store.records = file.Records
	return store, nil
}

func (s *Store) Path() string {
	return s.path
}

func (s *Store) Count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.records)
}

func (s *Store) Add(record Record) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	refreshRecord(&record)
	s.records = append([]Record{record}, s.records...)
	return s.saveLocked()
}

func (s *Store) Update(record Record) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for index := range s.records {
		if s.records[index].LicenseID == record.LicenseID {
			refreshRecord(&record)
			s.records[index] = record
			return s.saveLocked()
		}
	}
	return errors.New("record not found")
}

func (s *Store) List() []Record {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Record, 0, len(s.records))
	for _, record := range s.records {
		refreshRecord(&record)
		out = append(out, record)
	}
	return out
}

func (s *Store) Get(id string) (Record, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, record := range s.records {
		if record.LicenseID == id {
			refreshRecord(&record)
			return record, true
		}
	}
	return Record{}, false
}

func (s *Store) Remove(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	kept := make([]Record, 0, len(s.records))
	removed := false
	for _, record := range s.records {
		if record.LicenseID == id {
			removed = true
			continue
		}
		kept = append(kept, record)
	}
	if !removed {
		return false
	}
	s.records = kept
	if err := s.saveLocked(); err != nil {
		return false
	}
	return true
}

func (s *Store) saveLocked() error {
	payload, err := json.MarshalIndent(storeFile{Records: s.records}, "", "  ")
	if err != nil {
		return err
	}
	if directory := filepath.Dir(s.path); directory != "" && directory != "." {
		if err := os.MkdirAll(directory, 0o755); err != nil {
			return err
		}
	}
	temp := s.path + ".tmp"
	if err := os.WriteFile(temp, append(payload, '\n'), 0o600); err != nil {
		return err
	}
	if err := os.Rename(temp, s.path); err != nil {
		_ = os.Remove(temp)
		return err
	}
	return nil
}

func refreshRecord(record *Record) {
	claims := license.Claims{
		V:         license.FormatVersion,
		LicenseID: record.LicenseID,
		Customer:  record.Customer,
		IssuedAt:  record.IssuedAt,
		NotBefore: record.NotBefore,
		NotAfter:  record.NotAfter,
	}
	now := time.Now()
	if record.Status == statusRevoked {
		record.DaysRemaining = 0
		return
	}
	if !record.Verified {
		record.Status = statusUnknownKey
		record.DaysRemaining = claims.DaysRemaining(now)
		return
	}
	err := claims.ValidateAt(now)
	switch {
	case err == nil:
		record.Status = statusValid
		record.DaysRemaining = claims.DaysRemaining(now)
	case errors.Is(err, license.ErrNotYetValid):
		record.Status = statusNotYet
		record.DaysRemaining = claims.DaysRemaining(now)
	case errors.Is(err, license.ErrExpired):
		record.Status = statusExpired
		record.DaysRemaining = 0
	default:
		record.Status = statusInvalid
		record.DaysRemaining = 0
	}
}

func keyFingerprint(publicKey []byte) string {
	sum := sha256.Sum256(publicKey)
	return hex.EncodeToString(sum[:8])
}
