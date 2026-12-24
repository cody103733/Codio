package main

import (
	"archive/zip"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
)

// Large packs that the iPhone app does not carry, because its file may not grow over 100 MB. It gets
// them when the reader asks for them. The computer version has them in its own folders already.
// They are listed in web/packs.json, and the address of a pack names one commit, so what is there cannot change.
type extra struct {
	ID      string
	Commit  string
	Sum     string
	Size    int64
	Library bool // a work of the library, not a file of the data folder
}

var packForm = regexp.MustCompile(`^[a-z]{1,30}$`)

func (a *app) readExtras() error {
	b, err := fs.ReadFile(a.web(), "packs.json")
	if errors.Is(err, fs.ErrNotExist) { // a web folder from an older version
		b, err = webFS.ReadFile("web/packs.json")
	}
	if err == nil {
		err = json.Unmarshal(b, &a.extras)
	}
	for _, x := range a.extras {
		if !packForm.MatchString(x.ID) || !baseForm.MatchString(x.Commit+"/") || !sumForm.MatchString(x.Sum) {
			err = fmt.Errorf("pack %q", x.ID)
		}
	}
	if err != nil {
		return fmt.Errorf("Lantern could not read its list of packs: %w", err)
	}
	return nil
}

func (x extra) url() string {
	if base := env("LANTERN_EXTRA_URL", ""); base != "" { // for the tests
		return base + "/" + x.ID + ".zip"
	}
	folder := "data"
	if x.Library {
		folder = "library-packs"
	}
	return rawURL + x.Commit + "/" + folder + "/" + x.ID + ".zip"
}

func (a *app) extraPath(name string) string { return filepath.Join(a.dir, "extra", name+".zip") }

// have tells whether a pack is on this device.
func (a *app) have(x extra) bool {
	if x.Library {
		a.mu.RLock()
		defer a.mu.RUnlock()
		return a.packs[x.ID] != nil
	}
	return a.file(x.ID+".json") != nil
}

// openExtras finds the packs that were added on this device.
func (a *app) openExtras() {
	a.more = map[string]*zip.File{}
	for _, x := range a.extras {
		if _, err := os.Stat(a.extraPath(x.ID)); err == nil && !a.have(x) {
			if err := a.openExtra(x); err != nil {
				log.Printf("%s: %v", x.ID, err)
			}
		}
	}
}

func (a *app) openExtra(x extra) error {
	if x.Library {
		return a.addPack(a.extraPath(x.ID), false)
	}
	z, err := zip.OpenReader(a.extraPath(x.ID)) // stays open while the program runs
	if err != nil {
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.open = append(a.open, z)
	for _, f := range z.File {
		a.more[f.Name] = f
	}
	return nil
}

// file finds a file of the data folder or of an added pack.
func (a *app) file(name string) *zip.File {
	if f := a.files[name]; f != nil {
		return f
	}
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.more[name]
}

// missing lists the packs that can still be added: their names and sizes in bytes.
func (a *app) missing() map[string]int64 {
	out := map[string]int64{}
	for _, x := range a.extras {
		if !a.have(x) {
			out[x.ID] = x.Size
		}
	}
	return out
}

// getExtra adds a pack: POST /api/extra/fathers
func (a *app) getExtra(w http.ResponseWriter, r *http.Request) {
	i := slices.IndexFunc(a.extras, func(x extra) bool { return x.ID == r.PathValue("name") })
	if i < 0 {
		fail(w, 404, errors.New("There is no such pack"))
		return
	}
	x := a.extras[i]
	a.adding.Lock()
	defer a.adding.Unlock()
	if !a.have(x) {
		if err := fetch(r.Context(), x.url(), x.Sum, a.extraPath(x.ID), x.Size, nil); err != nil {
			fail(w, 502, err)
			return
		}
		if err := a.openExtra(x); err != nil {
			fail(w, 500, err)
			return
		}
	}
	send(w, map[string]any{"library": a.metas(), "extras": a.missing()})
}
