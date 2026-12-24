//go:build !windows

package main

import (
	"log"
	"os"
	"path/filepath"
	"strings"
)

// Newer pages and texts for the iPhone and iPad app. iOS lets nothing but SideStore or the App Store
// change an app's program, but the pages in web/ and the packs of texts are only data to it. They are kept in the
// reader's folder and used in place of the ones inside the app:
//
//	update/new         the files of the version that waits, ready.json says it is whole
//	update/live        the files in use, live.json says which version they make
//	update/before      the ones used before, until the page of the new version is up
//
// A version is taken over only if its program is the one that this app has (release.Program). An app
// installed later by SideStore has everything inside, so the kept files go.

type overlay struct {
	root, dir string
	shipped   *release // what is inside the app
}

type live struct {
	release
	OK    bool `json:"ok"`    // its page came up
	Tries int  `json:"tries"` // times it was opened without that
}

func (o overlay) in(parts ...string) string {
	return filepath.Join(append([]string{o.dir, "update"}, parts...)...)
}

func (o overlay) read(name string) *live {
	l := &live{}
	if readJSON(o.in(name), l) != nil || l.check() != nil || l.Program != program || number(l.Version) <= number(version) {
		return nil
	}
	return l
}

func (o overlay) drop(name string) {
	os.Remove(o.in(name + ".json"))
	os.RemoveAll(o.in(name))
}

// put makes one set of kept files take the place of another.
func (o overlay) put(from, to string) error {
	o.drop(to)
	if err := move(o.in(from), o.in(to)); err != nil {
		return err
	}
	return os.Rename(o.in(from+".json"), o.in(to+".json"))
}

func (o overlay) back(l *live) {
	log.Print("update: ", l.Version, " did not open, going back")
	os.WriteFile(o.in("bad.txt"), []byte(l.Version), 0o600)
	o.drop("live")
	if b := o.read("before.json"); b != nil && b.OK {
		if err := o.put("before", "live"); err != nil {
			o.drop("live")
		}
	}
}

// settle decides which files to use and returns their folder, or "" for the ones inside the app.
func (o overlay) settle() (path string, l *live) {
	if version == "dev" || o.shipped == nil || !exists(o.in()) {
		return "", nil
	}
	l = o.read("live.json")
	if l != nil && !l.OK && l.Tries >= 2 {
		o.back(l)
		l = o.read("live.json")
	}
	if r := readRelease(o.in("ready.json")); r != nil {
		os.Remove(o.in("ready.json"))
		if r.Program == program && number(r.Version) > number(version) && (l == nil || number(r.Version) > number(l.Version)) && whole(o.in("new"), o.differ(r)) {
			next := &live{release: *r}
			o.drop("before")
			if l != nil && l.OK {
				if err := o.put("live", "before"); err != nil {
					log.Print("update: ", err)
				}
			}
			os.RemoveAll(o.in("live"))
			os.MkdirAll(o.in("new"), 0o700)
			err := move(o.in("new"), o.in("live"))
			if err == nil {
				err = writeJSON(o.in("live.json"), next)
			}
			if err != nil {
				log.Print("update: ", err)
				o.drop("live")
			}
			l = o.read("live.json")
		}
	}
	if l == nil {
		o.drop("live")
		o.drop("before")
		return "", nil
	}
	if !l.OK {
		l.Tries++
		if err := writeJSON(o.in("live.json"), l); err != nil {
			log.Print("update: ", err)
		}
	}
	return o.in("live"), l
}

// differ lists the files of a release that are not inside the app as they are. A pack that the reader
// added counts from the copy on the device.
func (o overlay) differ(r *release) (out []relFile) {
	inside := o.shipped.sums()
	for _, f := range r.Files {
		if inside[f.Path] == f.Sum {
			continue
		}
		if f.Later {
			at := filepath.Join(o.dir, "extra", filepath.Base(f.Path))
			if !exists(at) || sumOf(at) == f.Sum {
				continue
			}
		}
		out = append(out, f)
	}
	return out
}

// need takes over what is in use already and lists the rest.
func (o overlay) need(r *release) (get []relFile, _ []string, err error) {
	for _, f := range o.differ(r) {
		p := filepath.FromSlash(f.Path)
		if sumOf(o.in("new", p)) != f.Sum && sumOf(o.in("live", p)) == f.Sum {
			if err := copyFile(o.in("live", p), o.in("new", p)); err != nil {
				return nil, nil, err
			}
		}
		get = append(get, f)
	}
	return get, nil, nil
}

func (o overlay) opened() {
	if l := o.read("live.json"); l != nil && !l.OK {
		l.OK = true
		if writeJSON(o.in("live.json"), l) == nil {
			o.drop("before")
			os.Remove(o.in("bad.txt"))
		}
	}
}

// openNewest opens Lantern with the newest files that work.
func (o overlay) openNewest() (*app, error) {
	over, l := o.settle()
	a, err := openApp(o.root, o.dir, over)
	if err != nil && l != nil {
		log.Print("update: ", err)
		o.back(l)
		if over, l = o.settle(); l == nil {
			over = ""
		}
		a, err = openApp(o.root, o.dir, over)
	}
	if err != nil || version == "dev" || o.shipped == nil {
		return a, err
	}
	have := version
	if l != nil {
		have = l.Version
	}
	u := &updater{list: "lantern-app/update.json", work: o.in(), have: have, phone: true, need: o.need, auto: a.wantsUpdates}
	u.ready = func(*release, []string) error { return nil }
	if l != nil && !l.OK && l.Tries == 1 {
		u.said.New = true
		if err := a.keepCopy("before-update-" + strings.ReplaceAll(have, ".", "-")); err != nil {
			log.Print("copy before the update: ", err)
		}
	}
	if b := u.bad(); number(b) > number(have) {
		u.said.Failed = b
	}
	a.up, a.opened = u, o.opened
	return a, nil
}
