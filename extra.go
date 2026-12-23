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
	"time"
)

// Large packs that the iPhone app does not carry, because its file may not grow over 100 MB. It gets
// them when the reader asks for them. The computer version has them in its data folder already.
type extra struct {
	url, sum string
	size     int64
}

var extras = map[string]extra{
	// The address names one commit, so what is there cannot change. tools/fathers.py makes the pack.
	"fathers": {"https://raw.githubusercontent.com/cody103733/Codio/c439b776426caaf497d163f7af4175f0a733e80f/data/fathers.zip", "6fd95957ba8b57b6edbac465e678934632bb0b3e85fe67dd88c264543755d617", 14648634},
}

func (a *app) extraPath(name string) string { return filepath.Join(a.dir, "extra", name+".zip") }

// openExtras finds the packs that were added on this device.
func (a *app) openExtras() {
	a.more = map[string]*zip.File{}
	for name := range extras {
		if a.files[name+".json"] == nil {
			if _, err := os.Stat(a.extraPath(name)); err == nil {
				if err := a.openExtra(name); err != nil {
					log.Printf("%s: %v", name, err)
				}
			}
		}
	}
}

func (a *app) openExtra(name string) error {
	z, err := zip.OpenReader(a.extraPath(name)) // stays open while the program runs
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

// getExtra adds a pack: POST /api/extra/fathers
func (a *app) getExtra(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	x, ok := extras[name]
	if !ok {
		fail(w, 404, errors.New("There is no such pack"))
		return
	}
	a.adding.Lock()
	defer a.adding.Unlock()
	if a.file(name+".json") == nil {
		if err := a.fetchExtra(r, env("LANTERN_EXTRA_URL", x.url), x.sum, a.extraPath(name)); err != nil {
			fail(w, 502, err)
			return
		}
		if err := a.openExtra(name); err != nil {
			fail(w, 500, err)
			return
		}
	}
	send(w, map[string]bool{"ok": true})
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
