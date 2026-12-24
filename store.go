package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
)

// store keeps the reader's notes, highlights and settings in one JSON file.
type store struct {
	mu   sync.Mutex
	path string
	data map[string]json.RawMessage
}

func openStore(path string) (*store, error) {
	s := &store{path: path, data: map[string]json.RawMessage{}}
	b, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return s, nil
	}
	if err == nil {
		err = json.Unmarshal(b, &s.data)
	}
	if err != nil {
		// Never overwrite a file we could not understand; fall back to the last backup.
		os.Rename(path, path+".damaged")
		if b, e := os.ReadFile(path + ".bak"); e == nil && json.Unmarshal(b, &s.data) == nil {
			return s, nil
		}
		s.data = map[string]json.RawMessage{}
	}
	return s, nil
}

func (s *store) all() []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, _ := json.Marshal(s.data)
	return b
}

func (s *store) get(key string) json.RawMessage {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data[key]
}

func (s *store) set(key string, v json.RawMessage) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	old, had := s.data[key]
	s.data[key] = v
	b, err := json.Marshal(s.data)
	if err == nil {
		err = writeFile(s.path, b)
	}
	if err != nil {
		if had {
			s.data[key] = old
		} else {
			delete(s.data, key)
		}
	}
	return err
}

// replace puts new values in place of all the saved ones.
func (s *store) replace(v map[string]json.RawMessage) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, err := json.Marshal(v)
	if err == nil {
		err = writeFile(s.path, b)
	}
	if err == nil {
		s.data = v
	}
	return err
}

func writeFile(path string, b []byte) error {
	tmp := path + ".tmp"
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	if old, err := os.ReadFile(path); err == nil {
		os.WriteFile(path+".bak", old, 0o600)
	}
	return os.Rename(tmp, path)
}
