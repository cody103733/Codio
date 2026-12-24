package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"time"
)

// noteStore keeps the reader's notes. notes.json holds all of them as they were
// at some moment, and notes.journal every change since then, one JSON object on
// a line: {"put":[note...],"del":[id...]} or {"all":[note...]}. So saving one
// note among thousands writes only that note.
//
// notes.json.bak is a second copy of notes.json, not an older one. The journal
// is emptied only after both are on the disk, and replaying it again over a
// newer notes.json gives the same result, so the program may stop at any point.
// The store's lock guards all of this.
type noteStore struct {
	path    string // notes.json
	journal string
	list    []savedNote // in the order they were made; a removed one has no raw
	at      map[string]int
	size    int64 // the good part of the journal
	next    int64 // the journal is folded into notes.json at this size
	used    bool  // there are, or were, notes
	hurt    bool  // the journal has lines that could not be read
}

type savedNote struct {
	id  string
	raw json.RawMessage // compact, so without line breaks
}

type journalLine struct {
	All *[]json.RawMessage `json:"all"`
	Put []json.RawMessage  `json:"put"`
	Del []string           `json:"del"`
}

const foldAtStart, foldAt = 256 << 10, 4 << 20

// badWork is an error in what was sent, not on the disk.
type badWork string

func (e badWork) Error() string { return string(e) }

const badNote = badWork("a note could not be read, so nothing was saved")

func openNotes(dir string) (*noteStore, error) {
	n := &noteStore{path: filepath.Join(dir, "notes.json"), journal: filepath.Join(dir, "notes.journal"), at: map[string]int{}, next: foldAt}
	fold := false
	for _, p := range []string{n.path, n.path + ".bak"} {
		b, err := os.ReadFile(p)
		if os.IsNotExist(err) {
			fold = fold || n.used
			continue
		} else if err != nil {
			return nil, err
		}
		n.used = true
		list, _, err := readNotes(b, false)
		if err == nil {
			n.fill(list)
			n.next = max(foldAt, int64(len(b)))
			fold = fold || p != n.path
			break
		}
		log.Printf("%s: %v", p, err)
		if err := setAside(p); err != nil {
			return nil, err
		}
		fold = true
	}
	b, err := os.ReadFile(n.journal)
	if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	n.used = n.used || err == nil
	n.replay(b)
	if fold || n.hurt || n.size > foldAtStart {
		if err := n.fold(); err != nil {
			log.Print("notes: ", err) // the journal still has everything
		}
	}
	return n, nil
}

// replay repeats the changes in the journal. A last line without its end was
// cut off while it was written, and the window was never told it was saved.
func (n *noteStore) replay(b []byte) {
	for {
		i := bytes.IndexByte(b, '\n')
		if i < 0 {
			return
		}
		line := b[:i]
		b = b[i+1:]
		n.size += int64(i) + 1
		var j journalLine
		ok := json.Unmarshal(line, &j) == nil && (j.All != nil || j.Put != nil || j.Del != nil)
		var all, put []savedNote
		if ok && j.All != nil {
			var err error
			all, err = checkNotes(*j.All)
			ok = err == nil
		}
		if ok {
			var err error
			put, err = checkNotes(j.Put)
			ok = err == nil
		}
		if !ok {
			n.hurt = true
			continue
		}
		if j.All != nil {
			n.fill(all)
		}
		n.change(put, j.Del)
	}
}

func (n *noteStore) fill(list []savedNote) {
	n.list, n.at = make([]savedNote, 0, len(list)), make(map[string]int, len(list))
	n.change(list, nil)
}

func (n *noteStore) change(put []savedNote, del []string) {
	for _, x := range put {
		if i, ok := n.at[x.id]; ok {
			n.list[i] = x
		} else {
			n.at[x.id] = len(n.list)
			n.list = append(n.list, x)
		}
	}
	for _, id := range del {
		if i, ok := n.at[id]; ok {
			n.list[i] = savedNote{}
			delete(n.at, id)
		}
	}
	if len(n.list) > 2*len(n.at)+100 {
		n.list = n.live()
		for i, x := range n.list {
			n.at[x.id] = i
		}
	}
}

func (n *noteStore) live() []savedNote {
	out := make([]savedNote, 0, len(n.at))
	for _, x := range n.list {
		if x.raw != nil {
			out = append(out, x)
		}
	}
	return out
}

// writeNotes writes notes as a JSON array.
func writeNotes(b *bytes.Buffer, list []savedNote, between string) {
	size := len(between) + 2
	for _, x := range list {
		size += len(x.raw) + len(between)
	}
	b.Grow(size)
	b.WriteByte('[')
	some := false
	for _, x := range list {
		if x.raw == nil {
			continue
		}
		if some {
			b.WriteString(between)
		}
		some = true
		b.Write(x.raw)
	}
	b.WriteByte(']')
}

// save changes some notes. Nothing changes in memory unless it is on the disk.
func (n *noteStore) save(put []savedNote, del []string) error {
	if len(put) == 0 && len(del) == 0 {
		return nil
	}
	var b bytes.Buffer
	b.WriteString(`{"put":`)
	writeNotes(&b, put, ",")
	if len(del) > 0 {
		d, err := json.Marshal(del)
		if err != nil {
			return err
		}
		b.WriteString(`,"del":`)
		b.Write(d)
	}
	b.WriteString("}\n")
	if err := n.write(b.Bytes()); err != nil {
		return err
	}
	n.change(put, del)
	n.foldIfLarge()
	return nil
}

// saveAll puts these notes in place of all the present ones.
func (n *noteStore) saveAll(list []savedNote) error {
	var b bytes.Buffer
	b.WriteString(`{"all":`)
	writeNotes(&b, list, ",")
	b.WriteString("}\n")
	if err := n.write(b.Bytes()); err != nil {
		return err
	}
	n.fill(list)
	n.foldIfLarge()
	return nil
}

func (n *noteStore) foldIfLarge() {
	if n.size < n.next {
		return
	}
	if err := n.fold(); err != nil {
		log.Print("notes: ", err) // the change itself is safe in the journal
		n.next = 2 * n.size
	}
}

// write adds a line to the journal and returns once it is on the disk.
func (n *noteStore) write(line []byte) error {
	info, err := os.Stat(n.journal)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	fresh := err != nil
	if n.size > 0 && (fresh || info.Size() < n.size) { // someone removed or cut the file
		if err := n.fold(); err != nil {
			return err
		}
	}
	f, err := os.OpenFile(n.journal, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	if !fresh && info.Size() > n.size { // the rest of a write that failed
		if err := f.Truncate(n.size); err != nil {
			return err
		}
	}
	if _, err = f.WriteAt(line, n.size); err == nil {
		err = f.Sync()
	}
	if err != nil {
		f.Truncate(n.size)
		return err
	}
	if fresh {
		syncDir(filepath.Dir(n.journal))
	}
	n.size += int64(len(line))
	n.used = true
	return nil
}

// fold writes every note to notes.json and its copy, then empties the journal.
func (n *noteStore) fold() error {
	if n.hurt {
		if err := copyAside(n.journal, n.journal+".damaged"); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	var b bytes.Buffer
	writeNotes(&b, n.list, ",\n")
	for _, p := range []string{n.path + ".bak", n.path} {
		if err := writeSafely(p, b.Bytes()); err != nil {
			return err
		}
	}
	if err := os.Truncate(n.journal, 0); err != nil && !os.IsNotExist(err) {
		return err
	}
	n.size, n.next, n.used, n.hurt = 0, max(foldAt, int64(b.Len())), true, false
	return nil
}

// join adds notes that another version of Lantern saved in userdata.json. When
// both have a note, the one written later stays.
func (n *noteStore) join(list []savedNote) {
	when := func(raw json.RawMessage) float64 {
		var x struct{ Updated float64 }
		json.Unmarshal(raw, &x)
		return x.Updated
	}
	var put []savedNote
	for _, x := range list {
		if i, ok := n.at[x.id]; !ok || when(x.raw) > when(n.list[i].raw) {
			put = append(put, x)
		}
	}
	n.change(put, nil)
	n.used = true
}

// readNote gives a note in compact form with its id. Notes from before
// 2026-12-23 had none: there was one for each verse.
func readNote(raw json.RawMessage) (savedNote, error) {
	var x struct{ ID, Ref json.RawMessage }
	if len(raw) == 0 || raw[0] != '{' || json.Unmarshal(raw, &x) != nil {
		return savedNote{}, badNote
	}
	var id string
	if json.Unmarshal(x.ID, &id) != nil || id == "" {
		num := func(b json.RawMessage) string {
			if f, err := strconv.ParseFloat(string(b), 64); err == nil && f > 0 {
				return string(b)
			}
			return ""
		}
		if id = num(x.ID); id == "" {
			if id = num(x.Ref); id == "" {
				return savedNote{}, badNote
			}
			id = "v" + id
		}
		var err error
		if raw, err = withID(raw, id); err != nil {
			return savedNote{}, badNote
		}
	}
	var b bytes.Buffer
	if json.Compact(&b, raw) != nil {
		return savedNote{}, badNote
	}
	return savedNote{id, b.Bytes()}, nil
}

func withID(raw json.RawMessage, id string) (json.RawMessage, error) {
	m := map[string]json.RawMessage{}
	if err := json.Unmarshal(raw, &m); err != nil || m == nil {
		return nil, badNote
	}
	m["id"], _ = json.Marshal(id)
	return json.Marshal(m)
}

func checkNotes(raws []json.RawMessage) ([]savedNote, error) {
	out := make([]savedNote, 0, len(raws))
	for _, r := range raws {
		x, err := readNote(r)
		if err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, nil
}

// readNotes reads a whole array of notes. Two different notes with one id both
// stay, the second under a new id. When not strict, a note without an id gets
// one, and what is not a note at all is left out and counted.
func readNotes(b []byte, strict bool) (out []savedNote, left int, err error) {
	var raws []json.RawMessage
	if err := json.Unmarshal(b, &raws); err != nil || raws == nil && strict {
		return nil, 0, badWork("these notes could not be read, so nothing was saved")
	}
	seen := make(map[string][]byte, len(raws))
	for _, r := range raws {
		x, err := readNote(r)
		if err != nil && strict {
			return nil, 0, err
		} else if err != nil {
			h := sha256.Sum256(r)
			x.id = "n" + hex.EncodeToString(h[:8]) // the same each time it is read
			raw, err := withID(r, x.id)
			if err != nil {
				left++
				continue
			}
			x.raw = raw
		}
		if had, ok := seen[x.id]; ok {
			if bytes.Equal(had, x.raw) {
				continue
			}
			id := x.id
			for i := 2; seen[id] != nil; i++ {
				id = x.id + "-" + strconv.Itoa(i)
			}
			raw, err := withID(x.raw, id)
			if err != nil {
				return nil, 0, badNote
			}
			x = savedNote{id, raw}
		}
		seen[x.id] = x.raw
		out = append(out, x)
	}
	return out, left, nil
}

// putNotes saves the notes that changed and removes the ones that were erased.
func (a *app) putNotes(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Put []json.RawMessage
		Del []string
	}
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<20))
	if err != nil || json.Unmarshal(b, &in) != nil {
		fail(w, 400, errors.New("this could not be saved"))
		return
	}
	if err := a.st.saveNotes(in.Put, in.Del); err != nil {
		failSave(w, err)
		return
	}
	send(w, true)
}

func failSave(w http.ResponseWriter, err error) {
	var bad badWork
	if errors.As(err, &bad) {
		fail(w, 400, err)
		return
	}
	fail(w, 500, fmt.Errorf("could not save to disk: %w", err))
}

// Pictures in notes are saved in the files folder under a name made from their
// content, so the same picture is kept once.
const maxPicture = 20 << 20

var pictureName = regexp.MustCompile(`^[0-9a-f]{24}\.(png|jpg|webp|gif)$`)
var pictureTypes = map[string]string{"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif"}

func (a *app) filesDir() string { return filepath.Join(a.dir, "files") }

// nameOfPicture returns "" for anything but a picture that notes can hold.
func nameOfPicture(b []byte) string {
	ext := pictureTypes[http.DetectContentType(b)]
	if ext == "" {
		return ""
	}
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])[:24] + "." + ext
}

func (a *app) keepPicture(name string, b []byte) error {
	path := filepath.Join(a.filesDir(), name)
	if old, err := os.ReadFile(path); err == nil && nameOfPicture(old) == name {
		return nil
	}
	return writeSafely(path, b)
}

func (a *app) addFile(w http.ResponseWriter, r *http.Request) {
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxPicture))
	if err != nil {
		var big *http.MaxBytesError
		if errors.As(err, &big) {
			fail(w, 413, errors.New("this picture is larger than 20 MB"))
		} else {
			fail(w, 400, errors.New("this picture could not be read"))
		}
		return
	}
	name := nameOfPicture(b)
	if name == "" {
		fail(w, 415, errors.New("a picture can be a PNG, JPEG, WebP or GIF file"))
		return
	}
	if err := a.keepPicture(name, b); err != nil {
		failSave(w, err)
		return
	}
	send(w, map[string]string{"url": "/files/" + name})
}

func (a *app) serveFile(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if !pictureName.MatchString(name) {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(filepath.Join(a.filesDir(), name))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	for t, ext := range pictureTypes {
		if filepath.Ext(name) == "."+ext {
			w.Header().Set("Content-Type", t)
		}
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable") // the name changes with the content
	http.ServeContent(w, r, "", time.Time{}, f)
}

// pictures lists the names of the saved pictures.
func (a *app) pictures() ([]string, error) {
	all, err := os.ReadDir(a.filesDir())
	if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	var out []string
	for _, f := range all {
		if pictureName.MatchString(f.Name()) {
			out = append(out, f.Name())
		}
	}
	return out, nil
}
