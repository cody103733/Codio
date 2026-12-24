package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"lantern/library"
)

// A backup is a zip with the reader's own work in lantern.json and, when asked
// for, the works they added and their ESV key. Pictures from their notes are in
// files; the automatic copies leave them out, since they stay on the disk. Saved ESV chapters never go in.
type backupFile struct {
	App   string                     `json:"app"`
	Made  time.Time                  `json:"made"`
	State map[string]json.RawMessage `json:"state"`

	pictures int
}

const keepCopies = 14

func (a *app) writeBackup(w io.Writer, books, key, pictures bool) error {
	z := zip.NewWriter(w)
	f, err := z.Create("lantern.json")
	if err != nil {
		return err
	}
	if err := json.NewEncoder(f).Encode(map[string]any{"app": "Lantern", "made": time.Now(), "state": json.RawMessage(a.st.all())}); err != nil {
		return err
	}
	if key {
		if b, err := os.ReadFile(a.esv.keyFile); err == nil {
			if f, err = z.Create("esv-key.txt"); err != nil {
				return err
			}
			f.Write(b)
		}
	}
	if pictures {
		names, err := a.pictures()
		if err != nil {
			return err
		}
		for _, n := range names {
			b, err := os.ReadFile(filepath.Join(a.filesDir(), n))
			if err != nil {
				return err
			}
			if nameOfPicture(b) != n {
				log.Print("backup: the picture ", n, " is damaged and was left out")
				continue
			}
			f, err := z.CreateHeader(&zip.FileHeader{Name: "files/" + n, Method: zip.Store})
			if err != nil {
				return err
			}
			if _, err := f.Write(b); err != nil {
				return err
			}
		}
	}
	if books {
		a.mu.RLock()
		defer a.mu.RUnlock()
		for _, p := range a.packs {
			if !p.User {
				continue
			}
			b, err := os.ReadFile(p.path)
			if err != nil {
				return err
			}
			f, err := z.CreateHeader(&zip.FileHeader{Name: "library/" + p.ID + ".zip", Method: zip.Store})
			if err != nil {
				return err
			}
			if _, err := f.Write(b); err != nil {
				return err
			}
		}
	}
	return z.Close()
}

func (a *app) copyDir() string { return filepath.Join(a.dir, "backups") }

// keepCopy saves the reader's work, without added books, in the backups folder.
func (a *app) keepCopy(name string) error {
	if a.st.empty() {
		return nil
	}
	var b bytes.Buffer
	if err := a.writeBackup(&b, false, false, false); err != nil {
		return err
	}
	return writeFile(filepath.Join(a.copyDir(), name+".zip"), b.Bytes())
}

// dailyCopy keeps one automatic copy for each day the program is used.
func (a *app) dailyCopy() {
	name := time.Now().Format("2006-01-02")
	if _, err := os.Stat(filepath.Join(a.copyDir(), name+".zip")); err == nil {
		return
	}
	if err := a.keepCopy(name); err != nil {
		log.Print("daily copy: ", err)
		return
	}
	for _, pattern := range []string{"20*.zip", "before-*.zip"} {
		old, _ := filepath.Glob(filepath.Join(a.copyDir(), pattern))
		sort.Strings(old)
		for len(old) > keepCopies {
			os.Remove(old[0])
			old = old[1:]
		}
	}
}

func (a *app) getBackup(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="Lantern backup %s.zip"`, time.Now().Format("2006-01-02")))
	if err := a.writeBackup(w, q.Get("books") == "1", q.Get("key") == "1", true); err != nil {
		log.Print("backup: ", err)
		panic(http.ErrAbortHandler) // a cut-off download is better than one that looks whole
	}
}

func (a *app) listCopies(w http.ResponseWriter, r *http.Request) {
	out := []map[string]any{}
	names, _ := filepath.Glob(filepath.Join(a.copyDir(), "*.zip"))
	for _, n := range names {
		if s, err := os.Stat(n); err == nil {
			out = append(out, map[string]any{"name": strings.TrimSuffix(filepath.Base(n), ".zip"), "time": s.ModTime().UnixMilli()})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i]["time"].(int64) > out[j]["time"].(int64) })
	send(w, out)
}

var copyName = regexp.MustCompile(`^[a-z0-9-]{1,60}$`)
var libraryFile = regexp.MustCompile(`^library/([a-z0-9]{1,60})\.zip$`)

// pictureFile gives the name of a picture in a backup, or "" for any other file.
func pictureFile(path string) string {
	if n, ok := strings.CutPrefix(path, "files/"); ok && pictureName.MatchString(n) {
		return n
	}
	return ""
}

func readZipFile(f *zip.File, limit int64) ([]byte, error) {
	r, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer r.Close()
	b, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err == nil && int64(len(b)) > limit {
		err = errors.New("a file in this backup is too large")
	}
	return b, err
}

// openBackup reads a backup and tells what is in it. Nothing changes yet.
func (a *app) openBackup(w http.ResponseWriter, r *http.Request) {
	path := filepath.Join(a.dir, "restore.tmp")
	if n := r.URL.Query().Get("copy"); n != "" {
		if !copyName.MatchString(n) {
			fail(w, 400, errors.New("no such copy"))
			return
		}
		b, err := os.ReadFile(filepath.Join(a.copyDir(), n+".zip"))
		if err == nil {
			err = os.WriteFile(path, b, 0o600)
		}
		if err != nil {
			fail(w, 400, err)
			return
		}
	} else {
		f, err := os.OpenFile(path, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
		if err == nil {
			_, err = io.Copy(f, http.MaxBytesReader(w, r.Body, 2<<30))
			f.Close()
		}
		if err != nil {
			fail(w, 400, errors.New("this file could not be read"))
			return
		}
	}
	bk, books, key, err := a.readBackup(path)
	if err != nil {
		os.Remove(path)
		fail(w, 400, err)
		return
	}
	send(w, map[string]any{"made": bk.Made, "state": bk.State, "books": books, "key": key, "pictures": bk.pictures})
}

func (a *app) readBackup(path string) (bk backupFile, books []string, key bool, err error) {
	bad := errors.New("this is not a Lantern backup. Choose a file named “Lantern backup” and a date")
	books = []string{}
	z, err := zip.OpenReader(path)
	if err != nil {
		return bk, books, false, bad
	}
	defer z.Close()
	for _, f := range z.File {
		switch {
		case f.Name == "lantern.json":
			b, e := readZipFile(f, 200<<20)
			if e != nil || json.Unmarshal(b, &bk) != nil {
				return bk, books, false, bad
			}
		case f.Name == "esv-key.txt":
			key = true
		case pictureFile(f.Name) != "":
			bk.pictures++
		case libraryFile.MatchString(f.Name):
			books = append(books, libraryFile.FindStringSubmatch(f.Name)[1])
		}
	}
	if bk.App != "Lantern" || bk.State == nil {
		return bk, books, false, bad
	}
	for k := range bk.State {
		if !stateKey.MatchString(k) {
			delete(bk.State, k)
		}
	}
	return bk, books, key, nil
}

// applyBackup saves what the reader chose to bring back. The state arrives
// already joined with, or in place of, the present one.
func (a *app) applyBackup(w http.ResponseWriter, r *http.Request) {
	var in struct {
		State      map[string]json.RawMessage
		Books, Key bool
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 200<<20)).Decode(&in); err != nil || in.State == nil {
		fail(w, 400, errors.New("this could not be restored"))
		return
	}
	for k := range in.State {
		if !stateKey.MatchString(k) {
			fail(w, 400, errors.New("this could not be restored"))
			return
		}
	}
	path := filepath.Join(a.dir, "restore.tmp")
	if err := a.keepCopy("before-restore-" + time.Now().Format("2006-01-02-150405")); err != nil {
		fail(w, 500, fmt.Errorf("nothing was changed, because a safety copy could not be saved: %w", err))
		return
	}
	if err := a.st.replace(in.State); err != nil {
		failSave(w, err)
		return
	}
	defer os.Remove(path) // not before, so that trying again after an error finds it
	var trouble []string
	lost := 0 // pictures that could not be brought back
	z, err := zip.OpenReader(path)
	if err != nil && (in.Books || in.Key) {
		fail(w, 400, errors.New("your notes were restored, but the books in the backup could not be read"))
		return
	}
	if err == nil {
		defer z.Close()
		for _, f := range z.File {
			if in.Key && f.Name == "esv-key.txt" {
				if b, err := readZipFile(f, 4096); err == nil {
					a.esv.useKey(strings.TrimSpace(string(b)))
				}
			}
			if n := pictureFile(f.Name); n != "" {
				if err := a.restorePicture(n, f); err != nil {
					lost++
					log.Print("restore ", n, ": ", err)
				}
			}
			if m := libraryFile.FindStringSubmatch(f.Name); in.Books && m != nil {
				if err := a.restoreBook(m[1], f); err != nil {
					trouble = append(trouble, m[1])
					log.Print("restore ", m[1], ": ", err)
				}
			}
		}
	}
	send(w, map[string]any{"library": a.metas(), "hasKey": a.esv.hasKey(), "trouble": trouble, "lostPictures": lost})
}

func (a *app) restorePicture(name string, f *zip.File) error {
	b, err := readZipFile(f, maxPicture)
	if err != nil {
		return err
	}
	if nameOfPicture(b) != name {
		return errors.New("the picture is damaged")
	}
	return a.keepPicture(name, b)
}

func (a *app) restoreBook(id string, f *zip.File) error {
	b, err := readZipFile(f, 500<<20)
	if err != nil {
		return err
	}
	z, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		return err
	}
	var meta library.Meta
	for _, x := range z.File {
		if x.Name == "meta.json" {
			err = unzip(x, &meta)
		}
	}
	if err != nil || meta.ID != id {
		return errors.New("not a library file")
	}
	path := filepath.Join(a.dir, "library", id+".zip")
	a.mu.Lock()
	if old := a.packs[id]; old != nil {
		if !old.User {
			a.mu.Unlock()
			return errors.New("a built-in work has this name")
		}
		old.z.Close() // Windows cannot replace a file that is open
		delete(a.packs, id)
	}
	a.mu.Unlock()
	if err := os.WriteFile(path, b, 0o600); err != nil {
		return err
	}
	a.search.Delete(id)
	return a.addPack(path, true)
}
