package main

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"time"
)

// Large packs that the iPhone app does not carry, because its file may not grow over 100 MB. It gets
// them when the reader asks for them. The computer version has them in its own folders already.
type extra struct {
	id, commit, sum string
	size            int64
	library         bool // a work of the library, not a file of the data folder
}

// The address of a pack names one commit, so what is there cannot change.
const extraURL = "https://raw.githubusercontent.com/cody103733/Codio/%s/%s/%s.zip"

var extras = []extra{
	{"fathers", "c439b776426caaf497d163f7af4175f0a733e80f", "6fd95957ba8b57b6edbac465e678934632bb0b3e85fe67dd88c264543755d617", 14648634, false}, // tools/fathers.py
	{"ancient", "a700fbb1e3c8f83c4dc7956f2a2afdaa76817f14", "fce807f78dbbacc8f9525ddf49b30702a5e938917f6d08db1bf449c216d97900", 10962786, false}, // tools/ancient.py
	{"grammar", "64a26a0b1b13ba59a92a1f8bb55dd4f3daf5ef2e", "87e5ece45bc1db3e3096de7720bf4d64bb900a1aa6382bb2af31e5a5725c0430", 6868424, false},  // tools/syntax.py
	{"spurgeon", "3b8e9031b5fd396786a30576f0ad490e808ecbd3", "3c2680f89e7eb1f265b698934a7047584c042b538a5951220c3766c2489de6ff", 50529817, false},                                  // tools/spurgeon.py
	{"openstudy", "a700fbb1e3c8f83c4dc7956f2a2afdaa76817f14", "da03b7f0988511ed2592c60402b7ffffc2a8cbb0cdb67c2cb731ec84be2e58a7", 3180061, true}, // tools/scholars.py
	{"opendict", "a700fbb1e3c8f83c4dc7956f2a2afdaa76817f14", "109019f176e66e92b8cc4061eefe547750f94013d94aa27dffb52435f78ebfcf", 4229668, true},  // tools/scholars.py
	{"silnotes", "a700fbb1e3c8f83c4dc7956f2a2afdaa76817f14", "1e2ec4765a4602392ab02102c9520cb13494c17b8181f4b14db7f7e7ae0da41b", 8944253, true},  // tools/scholars.py
	{"biblica", "a700fbb1e3c8f83c4dc7956f2a2afdaa76817f14", "8bbb3c838fa06c67f72b81a08d2c01888bb597db1930b99b59ed8a5f5dd508a6", 955659, true},    // tools/scholars.py
}

func (x extra) url() string {
	if base := env("LANTERN_EXTRA_URL", ""); base != "" { // for the tests
		return base + "/" + x.id + ".zip"
	}
	folder := "data"
	if x.library {
		folder = "library-packs"
	}
	return fmt.Sprintf(extraURL, x.commit, folder, x.id)
}

func (a *app) extraPath(name string) string { return filepath.Join(a.dir, "extra", name+".zip") }

// have tells whether a pack is on this device.
func (a *app) have(x extra) bool {
	if x.library {
		a.mu.RLock()
		defer a.mu.RUnlock()
		return a.packs[x.id] != nil
	}
	return a.file(x.id+".json") != nil
}

// openExtras finds the packs that were added on this device.
func (a *app) openExtras() {
	a.more = map[string]*zip.File{}
	for _, x := range extras {
		if _, err := os.Stat(a.extraPath(x.id)); err == nil && !a.have(x) {
			if err := a.openExtra(x); err != nil {
				log.Printf("%s: %v", x.id, err)
			}
		}
	}
}

func (a *app) openExtra(x extra) error {
	if x.library {
		return a.addPack(a.extraPath(x.id), false)
	}
	z, err := zip.OpenReader(a.extraPath(x.id)) // stays open while the program runs
	if err != nil {
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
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
	for _, x := range extras {
		if !a.have(x) {
			out[x.id] = x.size
		}
	}
	return out
}

// getExtra adds a pack: POST /api/extra/fathers
func (a *app) getExtra(w http.ResponseWriter, r *http.Request) {
	i := slices.IndexFunc(extras, func(x extra) bool { return x.id == r.PathValue("name") })
	if i < 0 {
		fail(w, 404, errors.New("There is no such pack"))
		return
	}
	x := extras[i]
	a.adding.Lock()
	defer a.adding.Unlock()
	if !a.have(x) {
		if err := a.fetchExtra(r, x.url(), x.sum, a.extraPath(x.id)); err != nil {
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

func (a *app) fetchExtra(r *http.Request, url, sum, path string) error {
	req, err := http.NewRequestWithContext(r.Context(), "GET", url, nil)
	if err != nil {
		return err
	}
	res, err := (&http.Client{Timeout: 15 * time.Minute}).Do(req)
	if err != nil {
		return errors.New("Could not reach the internet. Check your connection")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("The pack is not available now (%d)", res.StatusCode)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	f, err := os.Create(path + ".part")
	if err != nil {
		return err
	}
	defer os.Remove(path + ".part")
	h := sha256.New()
	_, err = io.Copy(io.MultiWriter(f, h), io.LimitReader(res.Body, 200<<20))
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return errors.New("The connection was lost. Try again")
	}
	if hex.EncodeToString(h.Sum(nil)) != sum {
		return errors.New("The pack did not arrive in one piece. Try again")
	}
	return os.Rename(path+".part", path)
}
