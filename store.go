package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// store keeps the reader's highlights, settings and other work in one JSON
// file, and their notes in files of their own (notes.go).
type store struct {
	mu    sync.Mutex
	path  string
	data  map[string]json.RawMessage // all but the notes
	notes *noteStore
	from  string // userdata.json as it was, while its notes still have to be moved out
}

func openStore(path string) (*store, error) {
	s := &store{path: path, data: map[string]json.RawMessage{}}
	src := ""
	for _, p := range []string{path, path + ".bak"} {
		b, err := os.ReadFile(p)
		if os.IsNotExist(err) {
			continue
		} else if err != nil { // it may be readable later, so leave it where it is
			return nil, fmt.Errorf("Lantern could not open your saved work: %w", err)
		}
		m := map[string]json.RawMessage{}
		if err = json.Unmarshal(b, &m); err == nil && m != nil {
			s.data, src = m, p
			break
		}
		// Never overwrite a file we could not understand; fall back to the last backup.
		log.Printf("%s: %v", p, err)
		if err := setAside(p); err != nil {
			return nil, fmt.Errorf("Lantern could not open your saved work: %w", err)
		}
	}
	var err error
	if s.notes, err = openNotes(filepath.Dir(path)); err != nil {
		return nil, fmt.Errorf("Lantern could not open your notes: %w", err)
	}
	old, has := s.data["notes"]
	delete(s.data, "notes")
	// An older userdata.json.bak may still hold notes that were moved long ago.
	if !has || s.notes.used && src != path {
		return s, nil
	}
	list, left, err := readNotes(old, false)
	if left > 0 || err != nil {
		log.Printf("notes in %s: %d left out, %v", src, left, err)
	}
	// Notes here while there are others too: the last move was cut short, or an
	// older version of Lantern was used in between.
	s.notes.join(list)
	s.from = src
	if err := s.move(); err != nil {
		log.Print("moving the notes: ", err)
	}
	return s, nil
}

// move finishes taking the notes out of userdata.json. If the disk was full at
// the start, the next save tries again, and saves nothing before it succeeds.
func (s *store) move() error {
	if s.from == "" {
		return nil
	}
	if err := copyAside(s.from, filepath.Join(filepath.Dir(s.path), "userdata-before-notes.json")); err != nil {
		return err
	}
	if err := s.notes.fold(); err != nil {
		return err
	}
	b, err := json.Marshal(s.data)
	if err == nil {
		err = writeFile(s.path, b)
	}
	if err == nil {
		s.from = ""
	}
	return err
}

func (s *store) all() []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, _ := json.Marshal(s.data)
	if !s.notes.used {
		return b
	}
	var out bytes.Buffer
	out.WriteString(`{"notes":`)
	writeNotes(&out, s.notes.list, ",")
	if len(s.data) > 0 {
		out.WriteByte(',')
	}
	out.Write(b[1:])
	return out.Bytes()
}

func (s *store) empty() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.data) == 0 && len(s.notes.at) == 0
}

func (s *store) set(key string, v json.RawMessage) error {
	var list []savedNote
	if key == "notes" {
		var err error
		if list, _, err = readNotes(v, true); err != nil {
			return err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.move(); err != nil {
		return err
	}
	if key == "notes" {
		return s.notes.saveAll(list)
	}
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

// saveNotes saves some notes and removes others. All of it is saved, or nothing.
func (s *store) saveNotes(put []json.RawMessage, del []string) error {
	list, err := checkNotes(put)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.move(); err != nil {
		return err
	}
	return s.notes.save(list, del)
}

// replace puts new values in place of all the saved ones.
func (s *store) replace(v map[string]json.RawMessage) error {
	var list []savedNote
	rest := make(map[string]json.RawMessage, len(v))
	for k, x := range v {
		rest[k] = x
	}
	if x := v["notes"]; len(x) > 0 && string(x) != "null" {
		var err error
		if list, _, err = readNotes(x, false); err != nil {
			return err
		}
	}
	delete(rest, "notes")
	b, err := json.Marshal(rest)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.move(); err != nil {
		return err
	}
	old := s.notes.live()
	if err := s.notes.saveAll(list); err != nil {
		return err
	}
	if err := writeFile(s.path, b); err != nil {
		if e := s.notes.saveAll(old); e != nil {
			log.Print("notes: ", e)
			return fmt.Errorf("only the notes were restored: %w", err)
		}
		return err
	}
	s.data = rest
	return nil
}

// writeFile replaces a file and keeps the one before it as .bak.
func writeFile(path string, b []byte) error {
	if old, err := os.ReadFile(path); err == nil {
		if err := writeSafely(path+".bak", old); err != nil {
			return err
		}
	}
	return writeSafely(path, b)
}

// writeSafely replaces a file so that either the old or the new one is there,
// whole, wherever the program or the computer stops.
func writeSafely(path string, b []byte) error {
	tmp := path + ".tmp"
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err = f.Write(b); err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil { // Windows cannot rename a file that is open
		err = e
	}
	if err == nil {
		err = rename(tmp, path)
	}
	if err != nil {
		os.Remove(tmp)
		return err
	}
	syncDir(filepath.Dir(path))
	return nil
}

// rename tries for a moment on Windows, where a virus scanner may hold the file.
func rename(from, to string) error {
	err := os.Rename(from, to)
	for i := 0; i < 10 && err != nil && runtime.GOOS == "windows" && !os.IsNotExist(err); i++ {
		time.Sleep(30 * time.Millisecond)
		err = os.Rename(from, to)
	}
	return err
}

// syncDir makes a new name in a folder last through a power cut. Windows does
// this by itself and refuses the call.
func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		d.Sync()
		d.Close()
	}
}

// setAside renames a file that could not be understood, never over another one.
func setAside(path string) error {
	for i := 1; ; i++ {
		to := numbered(path+".damaged", i)
		if _, err := os.Lstat(to); os.IsNotExist(err) {
			return rename(path, to)
		} else if err != nil {
			return err
		}
	}
}

// copyAside keeps an untouched copy of a file, never over a different one.
func copyAside(path, to string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	for i := 1; ; i++ {
		p := numbered(to, i)
		old, err := os.ReadFile(p)
		if os.IsNotExist(err) {
			return writeSafely(p, b)
		} else if err != nil {
			return err
		} else if bytes.Equal(old, b) {
			return nil
		}
	}
}

func numbered(path string, i int) string {
	if i == 1 {
		return path
	}
	ext := filepath.Ext(path)
	return strings.TrimSuffix(path, ext) + "-" + strconv.Itoa(i) + ext
}
