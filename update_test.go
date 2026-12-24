//go:build !ios

package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A copy of the test program under the name Lantern.exe stands in for Lantern. What it does depends on
// how.txt beside it, which is part of a version like any other file.
func TestMain(m *testing.M) {
	exe, _ := os.Executable()
	if filepath.Base(exe) != exeName {
		os.Exit(m.Run())
	}
	how, _ := os.ReadFile(filepath.Join(filepath.Dir(exe), "how.txt"))
	switch strings.TrimSpace(string(how)) {
	case "crash":
		os.Exit(1)
	case "hang":
		time.Sleep(time.Minute)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		os.Exit(1)
	}
	home := os.Getenv("LANTERN_HOME")
	os.WriteFile(filepath.Join(home, "running.txt"), []byte("http://"+ln.Addr().String()+"/?t=x"), 0o600)
	go http.Serve(ln, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "lantern") }))
	for end := time.Now().Add(20 * time.Second); time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		if _, err := os.Stat(filepath.Join(home, "stop")); err == nil {
			break
		}
	}
	os.Exit(0)
}

func hash(b []byte) string { s := sha256.Sum256(b); return hex.EncodeToString(s[:]) }

const commit = "0123456789abcdef0123456789abcdef01234567"

func releaseOf(v string, files map[string]string) *release {
	r := &release{Version: v, Program: "p1", Base: commit + "/Lantern/"}
	for p, s := range files {
		r.Files = append(r.Files, relFile{Path: p, Sum: hash([]byte(s)), Size: int64(len(s))})
	}
	return r
}

// site stands in for GitHub.
type site struct {
	*httptest.Server
	files map[string]string
	asked map[string]int
	bend  func(path, body string, w http.ResponseWriter) bool // true when it has answered
}

func newSite(t *testing.T) *site {
	s := &site{files: map[string]string{}, asked: map[string]int{}}
	var lock = make(chan struct{}, 1)
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(r.URL.Path, "/")
		lock <- struct{}{}
		s.asked[p]++
		b, ok := s.files[p]
		<-lock
		if !ok {
			http.NotFound(w, r)
		} else if s.bend == nil || !s.bend(p, b, w) {
			io.WriteString(w, b)
		}
	}))
	t.Cleanup(s.Close)
	t.Setenv("LANTERN_UPDATE_URL", s.URL+"/")
	return s
}

func (s *site) publish(list string, r *release, files map[string]string) {
	b, _ := json.Marshal(r)
	s.files[list] = string(b)
	for p, x := range files {
		s.files[r.Base+p] = x
	}
}

func write(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for p, s := range files {
		f := filepath.Join(dir, filepath.FromSlash(p))
		os.MkdirAll(filepath.Dir(f), 0o755)
		if err := os.WriteFile(f, []byte(s), 0o755); err != nil {
			t.Fatal(err)
		}
	}
}

// all reads a folder, without what the updater keeps for itself.
func all(dir string) map[string]string {
	out := map[string]string{}
	filepath.Walk(dir, func(p string, i os.FileInfo, err error) error {
		rel, _ := filepath.Rel(dir, p)
		rel = filepath.ToSlash(rel)
		if err == nil && !i.IsDir() && !strings.HasPrefix(rel, "update/") && rel != "version.json" {
			b, _ := os.ReadFile(p)
			out[rel] = string(b)
		}
		return nil
	})
	return out
}

func set(t *testing.T, v *string, to string) {
	old := *v
	*v = to
	t.Cleanup(func() { *v = old })
}

type pc struct {
	folder
	*updater
	site     *site
	old, new map[string]string
	r        *release
}

// onPC makes a Lantern 1.0.10 and publishes a 1.0.11 that changes, adds and removes files.
func onPC(t *testing.T, how string) *pc {
	set(t, &version, "1.0.10")
	set(t, &program, "p1")
	old := trialTime
	trialTime = 3 * time.Second
	exe, _ := os.Executable()
	b, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	p := &pc{folder: folder{t.TempDir(), t.TempDir()}, site: newSite(t)}
	t.Setenv("LANTERN_HOME", p.dir)
	t.Cleanup(func() {
		trialTime = old
		os.WriteFile(filepath.Join(p.dir, "stop"), nil, 0o600)
		time.Sleep(300 * time.Millisecond) // Windows cannot delete a program that runs
	})
	p.old = map[string]string{exeName: string(b), "how.txt": "good", "web/app.js": "one", "web/same.js": "same", "web/gone.js": "gone", "data/my notes.zip": "data 1"}
	p.new = map[string]string{exeName: string(b) + "new", "how.txt": how, "web/app.js": "two", "web/same.js": "same", "web/added/new.js": "new", "data/my notes.zip": "data 2"}
	write(t, p.root, p.old)
	writeJSON(p.at("version.json"), releaseOf("1.0.10", p.old))
	p.publish("1.0.11", p.new)
	p.updater = &updater{list: "lantern-pc/update.json", work: p.in(), have: version, need: p.folder.need, auto: func() bool { return true }}
	p.ready = func(r *release, edited []string) error { return writeJSON(p.in("edited.json"), edited) }
	return p
}

func (p *pc) publish(v string, files map[string]string) {
	p.r = releaseOf(v, files)
	p.site.publish("lantern-pc/update.json", p.r, files)
}

func never() bool { return false }

func (p *pc) same(t *testing.T, want map[string]string, what string) {
	t.Helper()
	got := all(p.root)
	for n, s := range want {
		if got[n] != s {
			t.Errorf("%s: %s is not as it should be", what, n)
		}
	}
	for n := range got {
		if _, ok := want[n]; !ok {
			t.Errorf("%s: %s should not be there", what, n)
		}
	}
}

func TestListsThatMustBeRefused(t *testing.T) {
	good := releaseOf("1.0.5", map[string]string{"web/a.js": "a"})
	if err := good.check(); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"../a", "/etc/a", "web/../../a", `web\a`, "C:/a", "a:b", "", ".", "web//a", "update/ready.json", "Update/x", "web/a?"} {
		r := *good
		r.Files = []relFile{{Path: p, Sum: good.Files[0].Sum}}
		if r.check() == nil {
			t.Errorf("%q was taken", p)
		}
	}
	for n, bend := range map[string]func(r *release){
		"no version": func(r *release) { r.Version = "" }, "another place": func(r *release) { r.Base = "https://example.com/" },
		"a branch": func(r *release) { r.Base = "lantern/" }, "no files": func(r *release) { r.Files = nil }, "bad sum": func(r *release) { r.Files[0].Sum = "x" },
		"twice": func(r *release) { r.Files = append(r.Files, r.Files[0]) }, "too large": func(r *release) { r.Files[0].Size = maxFile + 1 },
		"odd app": func(r *release) { r.App = "https://example.com/a.ipa" },
	} {
		r := releaseOf("1.0.5", map[string]string{"web/a.js": "a"})
		bend(r)
		if r.check() == nil {
			t.Errorf("%s: was taken", n)
		}
	}
}

func TestUpdateOnPC(t *testing.T) {
	p := onPC(t, "good")
	if p.settle(never) {
		t.Fatal("there is nothing to do yet")
	}
	p.look(context.Background(), false)
	if s := p.state(); s.State != "ready" || s.Next != "1.0.11" || s.Got != s.Total || s.Total == 0 {
		t.Fatalf("%+v", s)
	}
	p.site.bend = func(string, string, http.ResponseWriter) bool { panic(http.ErrAbortHandler) }
	if p.look(context.Background(), false); p.state().State != "ready" {
		t.Error("a version that waits is forgotten when the connection fails")
	}
	p.site.bend = nil
	if n := p.site.asked[p.r.Base+"web/same.js"]; n != 0 {
		t.Error("fetched a file that did not change")
	}
	p.same(t, p.old, "while it waits")
	if !p.settle(never) {
		t.Fatal("the new version was not started")
	}
	p.same(t, p.new, "after the update")
	if r := readInstalled(p.at("version.json")); r == nil || r.Version != "1.0.11" {
		t.Error("version.json is not the new one")
	}
	version = "1.0.11"
	p.opened()
	if exists(p.in("old", "web", "app.js")) || exists(p.in("ready.json")) || exists(p.in("journal.json")) {
		t.Error("left something behind")
	}
	if p.settle(never) {
		t.Error("the next start did something")
	}
}

func TestVersionThatDoesNotOpen(t *testing.T) {
	for _, how := range []string{"crash", "hang"} {
		t.Run(how, func(t *testing.T) {
			p := onPC(t, how)
			p.look(context.Background(), false)
			if p.settle(never) {
				t.Fatal("the old version should go on")
			}
			p.same(t, p.old, "after going back")
			if p.bad() != "1.0.11" {
				t.Error("not remembered")
			}
			p.look(context.Background(), true)
			if s := p.state(); s.State != "current" {
				t.Errorf("tries it again: %+v", s)
			}
			p.new["how.txt"] = "good"
			p.publish("1.0.12", p.new)
			p.look(context.Background(), false)
			if !p.settle(never) {
				t.Fatal("the next version was not taken")
			}
			p.same(t, p.new, "after the next version")
		})
	}
}

// The new version starts but its page never comes up. The third start goes back.
func TestVersionWithoutPage(t *testing.T) {
	p := onPC(t, "good")
	p.look(context.Background(), false)
	if !p.settle(never) {
		t.Fatal("not started")
	}
	version = "1.0.11"
	if p.settle(never) {
		t.Fatal("the second start should open it once more")
	}
	os.WriteFile(filepath.Join(p.dir, "stop"), nil, 0o600)
	time.Sleep(300 * time.Millisecond)
	if !p.settle(never) {
		t.Fatal("the third start should start the old one")
	}
	p.same(t, p.old, "after going back")
}

func TestPowerCut(t *testing.T) {
	defer func() { step = func() {} }()
	gaps := 0
	for n := 0; ; n++ {
		p := onPC(t, "good")
		p.look(context.Background(), false)
		left, cut := n, false
		step = func() {
			if left--; left < 0 && !cut {
				cut = true
				panic("power cut")
			}
		}
		func() { defer func() { recover() }(); p.settle(never) }()
		if !cut {
			t.Logf("cut at %d places, no program after %d of them", n, gaps)
			return
		}
		if !exists(p.at(exeName)) { // between its last two renames. Only the old folder has it then
			gaps++
			move(p.in("old", exeName), p.at(exeName))
		}
		if !p.settle(never) {
			t.Fatalf("cut at %d: the next start did not finish the update", n)
		}
		p.same(t, p.new, fmt.Sprint("cut at ", n))
	}
}

func TestDownloadsThatFail(t *testing.T) {
	p := onPC(t, "good")
	bad := p.r.Base + "data/my notes.zip"
	fails := func(what, says string) {
		t.Helper()
		p.look(context.Background(), false)
		if s := p.state(); s.State != "error" || !strings.Contains(s.Error, says) {
			t.Errorf("%s: %+v", what, s)
		}
		if p.settle(never) {
			t.Errorf("%s: used it", what)
		}
		p.same(t, p.old, what)
	}
	p.site.bend = func(path, body string, w http.ResponseWriter) bool {
		if path == bad {
			io.WriteString(w, "data X")
			return true
		}
		return false
	}
	fails("changed on the way", "one piece")
	p.site.bend = func(path, body string, w http.ResponseWriter) bool {
		if path == bad {
			w.Header().Set("Content-Length", "6")
			io.WriteString(w, "da")
			return true
		}
		return false
	}
	fails("cut off", "connection was lost")
	p.site.bend = func(path, body string, w http.ResponseWriter) bool {
		if path == bad {
			io.WriteString(w, body+"and more")
			return true
		}
		return false
	}
	fails("longer than it says", "one piece")
	p.site.bend = func(path, body string, w http.ResponseWriter) bool {
		if path == bad {
			w.WriteHeader(503)
			return true
		}
		return false
	}
	fails("not there", "503")
	p.site.bend = func(path, body string, w http.ResponseWriter) bool {
		if strings.HasSuffix(path, "update.json") {
			io.WriteString(w, body[:len(body)/2])
			return true
		}
		return false
	}
	fails("half a list", "could not be read")
	exe := p.r.Base + exeName
	p.site.asked[exe] = 0
	p.site.bend = nil
	p.look(context.Background(), false)
	if s := p.state(); s.State != "ready" {
		t.Fatalf("%+v", s)
	}
	if p.site.asked[exe] != 0 {
		t.Error("fetched again what was there already")
	}
	// damaged while it waits
	os.WriteFile(p.in("new", "web", "app.js"), []byte("tw0"), 0o600)
	if p.settle(never) {
		t.Fatal("used a damaged file")
	}
	p.same(t, p.old, "damaged while it waits")
	p.look(context.Background(), false)
	if !p.settle(never) {
		t.Fatal("did not mend it")
	}
	p.same(t, p.new, "after all that")
}

func TestNoInternet(t *testing.T) {
	p := onPC(t, "good")
	p.site.Close()
	p.look(context.Background(), false)
	if s := p.state(); s.State != "error" || !strings.Contains(s.Error, "internet") {
		t.Fatalf("%+v", s)
	}
	p.same(t, p.old, "offline")
}

func TestFilesChangedByHand(t *testing.T) {
	p := onPC(t, "good")
	write(t, p.root, map[string]string{"web/app.js": "mine", "web/extra.js": "only mine"})
	p.look(context.Background(), false)
	if s := p.state(); s.State != "ask" || len(s.Edited) != 1 || s.Edited[0] != "web/app.js" {
		t.Fatalf("%+v", s)
	}
	if p.settle(never) {
		t.Fatal("did not wait for the answer")
	}
	p.look(context.Background(), true)
	write(t, p.root, map[string]string{"web/same.js": "mine too"})
	if p.settle(never) {
		t.Fatal("replaced a file that was changed after the question")
	}
	p.look(context.Background(), true)
	if !p.settle(never) {
		t.Fatal("not updated")
	}
	want := maps.Clone(p.new)
	want["web/extra.js"] = "only mine"
	p.same(t, want, "after the update")
	for n, s := range map[string]string{"web/app.js": "mine", "web/same.js": "mine too"} {
		if b, _ := os.ReadFile(filepath.Join(p.dir, "edited", "1.0.10", filepath.FromSlash(n))); string(b) != s {
			t.Error(n, "was not kept")
		}
	}
}

// A program built by hand in the folder is not replaced without asking, and it is kept.
func TestProgramBuiltByHand(t *testing.T) {
	p := onPC(t, "good")
	write(t, p.root, map[string]string{exeName: p.old[exeName] + "by hand"})
	version = "dev"
	p.known()
	if version != "1.0.10" {
		t.Fatal(version)
	}
	p.look(context.Background(), false)
	if s := p.state(); s.State != "ask" || len(s.Edited) != 1 || s.Edited[0] != exeName {
		t.Fatalf("%+v", s)
	}
	p.look(context.Background(), true)
	if !p.settle(never) {
		t.Fatal("not updated")
	}
	p.same(t, p.new, "after the update")
	if b, _ := os.ReadFile(filepath.Join(p.dir, "edited", "1.0.10", exeName)); string(b) != p.old[exeName]+"by hand" {
		t.Error("the program built by hand was not kept")
	}
}

// The files of the version before could not be deleted yet when the next version was fetched.
func TestNextVersionWhileCleaning(t *testing.T) {
	p := onPC(t, "good")
	p.look(context.Background(), false)
	write(t, p.in(), map[string]string{"old/Lantern.exe": "still running"})
	writeJSON(p.in("journal.json"), journal{State: "done", From: "1.0.9", To: "1.0.10"})
	if !p.settle(never) {
		t.Fatal("not updated")
	}
	p.same(t, p.new, "after the update")
}

// Two at once: the second waits, and then finds the new version open.
func TestTwoStarts(t *testing.T) {
	p := onPC(t, "good")
	p.look(context.Background(), false)
	up := func() bool {
		b, err := os.ReadFile(filepath.Join(p.dir, "running.txt"))
		return err == nil && alive(string(b))
	}
	done := make(chan bool, 2)
	for range 2 {
		go func() { done <- p.settle(up) }()
	}
	if a, b := <-done, <-done; !a || !b {
		t.Fatal(a, b)
	}
	p.same(t, p.new, "after two starts")
}
