//go:build !ios

package main

import (
	"errors"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Replacing the program on a computer. The files of Lantern's folder change only while no Lantern is
// open, right at its start. Everything is done by renaming inside that folder, and a journal says how
// far it got, so that a power cut, a file that cannot be replaced, or a new version that does not
// open leads back to the version that worked.
//
//	update/new           the files of the version that waits
//	update/ready.json    it is whole; put it in place at the next start
//	update/journal.json  what was moved
//	update/old           the files that were replaced, until the new version has opened

const exeName = "Lantern.exe"

var trialTime = time.Minute // how long a new version may take to open

type journal struct {
	State string   `json:"state"` // moving, trial or done
	From  string   `json:"from"`
	To    string   `json:"to"`
	Tries int      `json:"tries"` // times the new version was started and never showed its page
	Moves []change `json:"moves"`
}

type change struct {
	Path string `json:"path"`
	Old  bool   `json:"old"` // there was a file before
	New  bool   `json:"new"` // there is one now
}

type folder struct{ root, dir string }

func (d folder) in(parts ...string) string {
	return filepath.Join(append([]string{d.root, "update"}, parts...)...)
}
func (d folder) at(path string) string { return filepath.Join(d.root, filepath.FromSlash(path)) }

// updates tells whether this is a published copy, which may replace itself.
func (d folder) updates() bool {
	return version != "dev" && (exists(d.at("version.json")) || exists(d.in("journal.json"))) // the first can be missing after a power cut
}

// known gives a program that was built by hand the version of the folder it was put in. It counts as a
// file changed by hand, so a newer version asks before it replaces it.
func (d folder) known() {
	if r := readInstalled(d.at("version.json")); version == "dev" && r != nil {
		version = r.Version
	}
}

// settle finishes, undoes or begins a change of version before anything is opened. True means that
// another Lantern was started and this one has to end.
func (d folder) settle(opened func() bool) (over bool) {
	if !d.updates() || os.Getenv("LANTERN_TRIAL") != "" || !exists(d.in("journal.json")) && !exists(d.in("ready.json")) {
		return false
	}
	free, ok := lockFile(d.in("lock"), trialTime+30*time.Second)
	if !ok {
		log.Print("update: another Lantern is still at it")
		return false
	}
	defer free()
	if opened() { // the one that held the lock has opened it
		return true
	}
	var j journal
	if err := readJSON(d.in("journal.json"), &j); err == nil {
		switch {
		case j.State == "moving": // it was cut off
			d.undo(&j)
			if j.Tries++; j.Tries > 2 {
				d.giveUp(&j)
			} else {
				os.Remove(d.in("journal.json"))
			}
			if version != j.From {
				return d.launch(nil) == nil
			}
		case j.State == "trial" && j.Tries >= 2:
			log.Print("update: ", j.To, " never showed its page")
			d.undo(&j)
			d.giveUp(&j)
			if version != j.From {
				return d.launch(nil) == nil
			}
		case j.State == "trial":
			j.Tries++
			writeJSON(d.in("journal.json"), &j)
			return false
		default:
			d.clean()
		}
	}
	r := readRelease(d.in("ready.json"))
	if r == nil || number(r.Version) <= number(version) {
		os.Remove(d.in("ready.json"))
		return false
	}
	return d.replace(r)
}

// need compares Lantern's folder with a release.
func (d folder) need(r *release) (get []relFile, edited []string, err error) {
	was := readInstalled(d.at("version.json")).sums()
	for _, f := range r.Files {
		now := sumOf(d.at(f.Path))
		if now == f.Sum {
			continue
		}
		get = append(get, f)
		if now != "" && now != was[f.Path] {
			edited = append(edited, f.Path)
		}
	}
	return get, edited, nil
}

// replace puts the version that waits in place and starts it.
func (d folder) replace(r *release) (over bool) {
	drop := func(why string) bool {
		log.Print("update: ", why)
		os.Remove(d.in("ready.json"))
		return false
	}
	get, edited, _ := d.need(r)
	if !whole(d.in("new"), get) {
		return drop("the new files are not whole")
	}
	var agreed []string
	readJSON(d.in("edited.json"), &agreed)
	for _, p := range edited {
		if !has(agreed, p) {
			return drop(p + " was changed by hand since")
		}
	}
	for _, p := range edited { // the reader's own version of a file is never lost
		if err := copyFile(d.at(p), filepath.Join(d.dir, "edited", version, filepath.FromSlash(p))); err != nil {
			return drop(err.Error())
		}
	}
	os.RemoveAll(d.in("old"))
	if err := writeJSON(d.in("new", "version.json"), r); err != nil {
		return drop(err.Error())
	}
	j := journal{State: "moving", From: version, To: r.Version}
	now := r.sums()
	was := readInstalled(d.at("version.json")).sums()
	var last []change
	for _, f := range append(get, relFile{Path: "version.json"}) {
		c := change{f.Path, exists(d.at(f.Path)), true}
		if f.Path == exeName || f.Path == "version.json" {
			last = append([]change{c}, last...)
		} else {
			j.Moves = append(j.Moves, c)
		}
	}
	for _, p := range sorted(was) { // files that the new version no longer has
		if now[p] == "" && p != exeName && sumOf(d.at(p)) == was[p] {
			j.Moves = append(j.Moves, change{p, true, false})
		}
	}
	j.Moves = append(j.Moves, last...) // the program itself comes last
	if err := writeJSON(d.in("journal.json"), &j); err != nil {
		return drop(err.Error())
	}
	for _, c := range j.Moves {
		var err error
		if c.Old {
			err = move(d.at(c.Path), d.in("old", c.Path))
		}
		if err == nil && c.New {
			err = move(d.in("new", c.Path), d.at(c.Path))
		}
		if err != nil {
			log.Print("update: ", err)
			d.undo(&j)
			os.Remove(d.in("journal.json"))
			return false // the version that was here goes on, and the next start tries again
		}
	}
	os.Chmod(d.at(exeName), 0o755)
	j.State, j.Tries = "trial", 1
	if err := writeJSON(d.in("journal.json"), &j); err != nil {
		d.undo(&j)
		return drop(err.Error())
	}
	os.Remove(d.in("ready.json"))
	inst := filepath.Join(d.dir, "running.txt")
	os.Remove(inst)
	if d.launch(func() bool { b, err := os.ReadFile(inst); return err == nil && alive(string(b)) }) == nil {
		return true
	}
	log.Print("update: ", r.Version, " did not open, going back to ", version)
	os.Remove(inst)
	d.undo(&j)
	d.giveUp(&j)
	return false
}

func has(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// undo puts everything back. It looks at what is there, so it can be done twice and from any point.
func (d folder) undo(j *journal) {
	for i := len(j.Moves) - 1; i >= 0; i-- {
		c := j.Moves[i]
		at, old, fresh := d.at(c.Path), d.in("old", c.Path), d.in("new", c.Path)
		if c.New && !exists(fresh) && exists(at) && (!c.Old || exists(old)) {
			if err := move(at, fresh); err != nil {
				log.Print("update: ", err)
				continue
			}
		}
		if c.Old && exists(old) {
			if err := move(old, at); err != nil {
				log.Print("update: ", err)
			}
		}
	}
}

// giveUp remembers a version that did not work, so that only a later one is tried.
func (d folder) giveUp(j *journal) {
	os.WriteFile(d.in("bad.txt"), []byte(j.To), 0o600)
	os.Remove(d.in("ready.json"))
	os.RemoveAll(d.in("new"))
	os.Remove(d.in("journal.json"))
}

// clean removes what an update that worked left behind. The old program may still be ending.
func (d folder) clean() {
	if !exists(d.in("ready.json")) { // else the next version is there already
		os.RemoveAll(d.in("new"))
		os.Remove(d.in("edited.json"))
	}
	if os.RemoveAll(d.in("old")) == nil {
		os.Remove(d.in("journal.json"))
	}
}

// opened is called when the page is up: the new version works, and the old files can go.
func (d folder) opened() {
	var j journal
	if readJSON(d.in("journal.json"), &j) == nil && j.State == "trial" && j.To == version {
		j.State = "done"
		if writeJSON(d.in("journal.json"), &j) == nil {
			d.clean()
		}
	}
}

// launch starts the program in Lantern's folder. With up, it waits until that says yes, and ends a
// program that does not get there.
func (d folder) launch(up func() bool) error {
	c := exec.Command(d.at(exeName))
	c.Dir = d.root
	for _, e := range os.Environ() {
		if !strings.HasPrefix(e, "LANTERN_TRIAL=") {
			c.Env = append(c.Env, e)
		}
	}
	if up != nil {
		c.Env = append(c.Env, "LANTERN_TRIAL=1")
	}
	c.Stdout, c.Stderr = os.Stdout, os.Stderr
	if err := c.Start(); err != nil {
		return err
	}
	if up == nil {
		return nil
	}
	ended := make(chan struct{})
	go func() { c.Wait(); close(ended) }()
	for end := time.Now().Add(trialTime); time.Now().Before(end); time.Sleep(150 * time.Millisecond) {
		if up() {
			return nil
		}
		select {
		case <-ended:
			return errors.New("it ended at once")
		default:
		}
	}
	c.Process.Kill()
	<-ended
	return errors.New("it did not answer")
}

// keepUpToDate connects the program to the search for new versions. restart closes this Lantern and
// starts the program again, which then puts the new version in place.
func (d folder) keepUpToDate(a *app, restart func()) {
	if !d.updates() {
		return
	}
	u := &updater{list: "lantern-pc/update.json", work: d.in(), have: version, need: d.need, auto: a.wantsUpdates}
	u.ready = func(r *release, edited []string) error { return writeJSON(d.in("edited.json"), edited) }
	u.apply = func() error { go restart(); return nil }
	var j journal
	if readJSON(d.in("journal.json"), &j) == nil && j.State == "trial" && j.To == version {
		u.said.New = true
		if err := a.keepCopy("before-update-" + strings.ReplaceAll(version, ".", "-")); err != nil {
			log.Print("copy before the update: ", err)
		}
	}
	if b := u.bad(); number(b) > number(version) {
		u.said.Failed = b
		os.RemoveAll(d.in("new"))
	}
	if r := readRelease(d.in("ready.json")); r != nil && number(r.Version) > number(version) {
		u.said.State, u.said.Next = "ready", r.Version
	}
	a.up, a.opened = u, d.opened
	go u.run()
}
