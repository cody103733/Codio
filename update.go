package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Lantern keeps itself up to date. A build that is published puts a list of its files, update.json,
// on a branch of the repository. While Lantern is open it reads that list, fetches only the files that
// differ from the ones here, checks each against its SHA-256, and keeps them aside until all are there.
//
//   - On a computer the whole program is replaced the next time it starts (update_pc.go).
//   - An iPhone app cannot replace itself. It takes over new pages and texts, which hold most of
//     Lantern, and says so when a version needs SideStore because its core changed (update_phone.go).
//
// The reader's own files are in another folder and no part of this.

// version and program are set by the build. program is a mark of the source the program itself is
// made from, without the pages in web/ (tools/release.py). A copy built by hand is "dev" and never updates.
var version, program = "dev", ""

const rawURL = "https://raw.githubusercontent.com/cody103733/Codio/"

func repoURL(path string) string { return env("LANTERN_UPDATE_URL", rawURL) + path } // another address for the tests

type release struct {
	Version string    `json:"version"`
	Program string    `json:"program"`
	Base    string    `json:"base"`          // the commit that holds the files, and the folder in it
	App     string    `json:"app,omitempty"` // the file SideStore installs
	Files   []relFile `json:"files"`
}

type relFile struct {
	Path  string `json:"path"`
	Sum   string `json:"sum"`
	Size  int64  `json:"size"`
	Later bool   `json:"later,omitempty"` // only for devices that added this pack
}

var (
	baseForm = regexp.MustCompile(`^[0-9a-f]{40}/([A-Za-z0-9_-]+/)?$`)
	sumForm  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	appForm  = regexp.MustCompile(`^[A-Za-z0-9._/-]+\.ipa$`)
)

const maxFile = 200 << 20

// number is the last part of a version such as 1.0.115, which grows with every build.
func number(v string) int {
	n, _ := strconv.Atoi(v[strings.LastIndexByte(v, '.')+1:])
	return n
}

// check refuses a list that could write outside Lantern's folder or fetch from elsewhere.
func (r *release) check() error {
	if !baseForm.MatchString(r.Base) || r.App != "" && !appForm.MatchString(r.App) {
		return errors.New("The list of the new version is not complete")
	}
	return r.checkFiles()
}

func (r *release) checkFiles() error {
	if number(r.Version) < 1 || len(r.Files) == 0 || len(r.Files) > 5000 {
		return errors.New("The list of the new version is not complete")
	}
	seen := map[string]bool{}
	for _, f := range r.Files {
		low := strings.ToLower(f.Path)
		if !fs.ValidPath(f.Path) || f.Path == "." || !filepath.IsLocal(filepath.FromSlash(f.Path)) || strings.ContainsAny(f.Path, `\:*?"<>|`) || strings.HasPrefix(low, "update/") || seen[low] || !sumForm.MatchString(f.Sum) || f.Size < 0 || f.Size > maxFile {
			return fmt.Errorf("The list of the new version names a file it may not: %q", f.Path)
		}
		seen[low] = true
	}
	return nil
}

func (r *release) sums() map[string]string {
	m := map[string]string{}
	if r != nil {
		for _, f := range r.Files {
			m[f.Path] = f.Sum
		}
	}
	return m
}

func readJSON(path string, v any) error {
	b, err := os.ReadFile(path)
	if err == nil {
		err = json.Unmarshal(b, v)
	}
	return err
}

// writeJSON replaces a file in one step, so that it is never half written.
func writeJSON(path string, v any) error {
	b, err := json.MarshalIndent(v, "", " ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	f, err := os.Create(path + ".tmp")
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	return os.Rename(path+".tmp", path)
}

func readRelease(path string) *release {
	r := &release{}
	if readJSON(path, r) != nil || r.check() != nil {
		return nil
	}
	return r
}

// readInstalled reads the list that came with the files that are here (version.json).
func readInstalled(path string) *release {
	r := &release{}
	if readJSON(path, r) != nil || r.checkFiles() != nil {
		return nil
	}
	return r
}

func exists(path string) bool { _, err := os.Lstat(path); return err == nil }

// sumOf is empty for a file that is not there or cannot be read.
func sumOf(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return ""
	}
	return hex.EncodeToString(h.Sum(nil))
}

// fetch saves one file. What arrives cut short or changed is thrown away.
func fetch(ctx context.Context, url, sum, path string, limit int64, got func(int64)) error {
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	quiet := time.AfterFunc(60*time.Second, stop) // no byte for a minute: the connection is dead
	defer quiet.Stop()
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return errors.New("Could not reach the internet. Check your connection")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("It is not available now (%d)", res.StatusCode)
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
	_, err = io.Copy(io.MultiWriter(&saver{f: f}, h, progress{quiet, got}), io.LimitReader(res.Body, limit+1))
	if e := f.Sync(); err == nil && e != nil {
		err = &diskError{e}
	}
	if e := f.Close(); err == nil && e != nil {
		err = &diskError{e}
	}
	var disk *diskError
	if errors.As(err, &disk) {
		return fmt.Errorf("Could not save to disk: %w", disk.error)
	}
	if err != nil {
		return errors.New("The connection was lost. Try again")
	}
	if hex.EncodeToString(h.Sum(nil)) != sum {
		return errors.New("It did not arrive in one piece. Try again")
	}
	return os.Rename(path+".part", path)
}

type diskError struct{ error }
type saver struct{ f *os.File }

func (s *saver) Write(b []byte) (int, error) {
	n, err := s.f.Write(b)
	if err != nil {
		err = &diskError{err}
	}
	return n, err
}

type progress struct {
	quiet *time.Timer
	got   func(int64)
}

func (p progress) Write(b []byte) (int, error) {
	p.quiet.Reset(60 * time.Second)
	if p.got != nil {
		p.got(int64(len(b)))
	}
	return len(b), nil
}

// updater looks for new versions while Lantern is open.
type updater struct {
	list  string // where update.json is, in the repository
	work  string // the folder in which a new version is gathered
	have  string // the version in use, which on a phone can be newer than the app
	phone bool
	// need lists the files to fetch, and the files the reader has changed by hand.
	need func(r *release) (get []relFile, edited []string, err error)
	// ready is called when every file is in work/new. It makes the version wait for the next start.
	ready func(r *release, edited []string) error
	apply func() error // opens the version that waits
	auto  func() bool  // whether the reader wants this

	busy sync.Mutex // one search at a time
	mu   sync.Mutex
	said updateState
	last time.Time
}

// updateState is what the page shows.
type updateState struct {
	Version string   `json:"version"`
	State   string   `json:"state"`             // off, current, getting, ready, ask, sidestore, or error
	Next    string   `json:"next,omitempty"`    // the version that is coming
	Got     int64    `json:"got,omitempty"`     // bytes
	Total   int64    `json:"total,omitempty"`   // bytes
	Edited  []string `json:"edited,omitempty"`  // files changed by hand that the new version would replace
	App     string   `json:"app,omitempty"`     // what SideStore should install
	Error   string   `json:"error,omitempty"`   // why it did not work this time
	Checked int64    `json:"checked,omitempty"` // when, in milliseconds
	New     bool     `json:"new,omitempty"`     // this version opened for the first time
	Failed  string   `json:"failed,omitempty"`  // a version that did not open and was taken back
}

func (u *updater) say(f func(*updateState)) {
	u.mu.Lock()
	defer u.mu.Unlock()
	f(&u.said)
}

func (u *updater) state() updateState {
	if u == nil {
		return updateState{Version: version, State: "off"}
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	s := u.said
	s.Version = u.have
	if s.State == "" {
		s.State = "current"
	}
	return s
}

func (u *updater) bad() string {
	b, _ := os.ReadFile(filepath.Join(u.work, "bad.txt"))
	return strings.TrimSpace(string(b))
}

// biggest update that a phone, which may be on mobile data, gets without asking.
const quietSize = 40 << 20

// look asks for the newest version and gathers it. sure means that the reader pressed a button for it.
func (u *updater) look(ctx context.Context, sure bool) {
	if !u.busy.TryLock() {
		return
	}
	defer u.busy.Unlock()
	err := u.gather(ctx, sure)
	u.say(func(s *updateState) {
		s.Checked, u.last = time.Now().UnixMilli(), time.Now()
		if err != nil {
			log.Print("update: ", err)
			if s.State != "ready" { // a version that waits can still be opened
				s.State, s.Error = "error", err.Error()
			}
		}
	})
}

func (u *updater) gather(ctx context.Context, sure bool) error {
	r, err := u.newest(ctx)
	if err != nil {
		return err
	}
	if number(r.Version) <= number(u.have) || r.Version == u.bad() {
		u.say(func(s *updateState) { *s = updateState{New: s.New, Failed: s.Failed} })
		return nil
	}
	if waits := readRelease(filepath.Join(u.work, "ready.json")); waits != nil && waits.Version == r.Version {
		u.say(func(s *updateState) { s.State, s.Next, s.Error = "ready", r.Version, "" })
		return nil
	}
	if u.phone && r.Program != program {
		u.say(func(s *updateState) {
			*s = updateState{State: "sidestore", Next: r.Version, App: rawURL + r.App, New: s.New, Failed: s.Failed}
		})
		return nil
	}
	get, edited, err := u.need(r)
	if err != nil {
		return err
	}
	var total int64
	for _, f := range get {
		total += f.Size
	}
	if !sure && (len(edited) > 0 || u.phone && total > quietSize) {
		u.say(func(s *updateState) {
			*s = updateState{State: "ask", Next: r.Version, Total: total, Edited: edited, New: s.New, Failed: s.Failed}
		})
		return nil
	}
	u.say(func(s *updateState) {
		*s = updateState{State: "getting", Next: r.Version, Total: total, New: s.New, Failed: s.Failed}
	})
	os.Remove(filepath.Join(u.work, "ready.json"))
	if err := u.get(ctx, r, get); err != nil {
		return err
	}
	if err := u.ready(r, edited); err != nil {
		return err
	}
	if err := writeJSON(filepath.Join(u.work, "ready.json"), r); err != nil {
		return err
	}
	u.say(func(s *updateState) { s.State, s.Error = "ready", "" })
	return nil
}

func (u *updater) newest(ctx context.Context) (*release, error) {
	ctx, stop := context.WithTimeout(ctx, time.Minute)
	defer stop()
	req, err := http.NewRequestWithContext(ctx, "GET", repoURL(u.list), nil)
	if err != nil {
		return nil, err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, errors.New("Could not reach the internet. Check your connection")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("The list of versions is not available now (%d)", res.StatusCode)
	}
	r := &release{}
	if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(r); err != nil {
		return nil, errors.New("The list of versions could not be read")
	}
	return r, r.check()
}

// get fetches files into work/new, four at a time. Files that an earlier try left there whole are kept.
func (u *updater) get(ctx context.Context, r *release, files []relFile) error {
	dir, keep := filepath.Join(u.work, "new"), map[string]bool{}
	for _, f := range files {
		keep[filepath.Join(dir, filepath.FromSlash(f.Path))] = true
	}
	filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && !keep[p] {
			os.Remove(p)
		}
		return nil
	})
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("Lantern may not change its own folder: %w", err)
	}
	var wg sync.WaitGroup
	var once sync.Once
	var first error
	turn := make(chan struct{}, 4)
	count := func(n int64) { u.say(func(s *updateState) { s.Got += n }) }
	for _, f := range files {
		wg.Add(1)
		go func() {
			defer wg.Done()
			turn <- struct{}{}
			defer func() { <-turn }()
			path := filepath.Join(dir, filepath.FromSlash(f.Path))
			if sumOf(path) == f.Sum {
				count(f.Size)
				return
			}
			if err := fetch(ctx, repoURL(r.Base+escape(f.Path)), f.Sum, path, f.Size, count); err != nil {
				once.Do(func() { first = err }) // the others go on, so that the next try has less to do
			}
		}()
	}
	wg.Wait()
	return first
}

func escape(path string) string {
	var b strings.Builder
	for i := 0; i < len(path); i++ {
		c := path[i]
		if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte("-_.~/", c) >= 0 {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

// whole tells whether every file of a gathered version is still as it was published.
func whole(dir string, files []relFile) bool {
	for _, f := range files {
		if sumOf(filepath.Join(dir, filepath.FromSlash(f.Path))) != f.Sum {
			return false
		}
	}
	return true
}

// run looks for a new version soon after the start and then every hour, or sooner after a failure.
func (u *updater) run() {
	for time.Sleep(4 * time.Second); ; time.Sleep(10 * time.Minute) {
		u.again()
	}
}

// again looks when the last time is a while ago. An iPhone app calls it when it comes back to the front.
func (u *updater) again() {
	if u == nil {
		return
	}
	u.mu.Lock()
	old := time.Since(u.last) > time.Hour || u.said.State == "error"
	u.mu.Unlock()
	if old && u.auto() {
		go u.look(context.Background(), false)
	}
}

// ---------- what the page can ask

func (a *app) updates(m *http.ServeMux) {
	m.HandleFunc("GET /api/update", func(w http.ResponseWriter, r *http.Request) { send(w, a.up.state()) })
	m.HandleFunc("POST /api/update/look", func(w http.ResponseWriter, r *http.Request) {
		if a.up != nil {
			go a.up.look(context.Background(), r.URL.Query().Get("sure") == "1")
			time.Sleep(300 * time.Millisecond)
		}
		send(w, a.up.state())
	})
	m.HandleFunc("POST /api/update/apply", func(w http.ResponseWriter, r *http.Request) {
		if a.up.state().State != "ready" {
			fail(w, 409, errors.New("There is no new version waiting"))
			return
		}
		if err := a.up.apply(); err != nil {
			fail(w, 500, err)
			return
		}
		send(w, true)
	})
	// The page is up, so this version works.
	m.HandleFunc("POST /api/update/ok", func(w http.ResponseWriter, r *http.Request) {
		if a.opened != nil {
			a.opened()
		}
		send(w, true)
	})
}

// wantsUpdates reads the switch in Settings. It is on until the reader turns it off.
func (a *app) wantsUpdates() bool {
	var s struct {
		NoUpdates bool `json:"noupdates"`
	}
	json.Unmarshal(a.st.get("settings"), &s)
	return !s.NoUpdates
}

func sorted(m map[string]string) []string {
	out := []string{}
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

var step = func() {} // the tests cut the power here

// move renames a file. A virus scanner or a program that is just closing can hold it for a moment.
func move(from, to string) error {
	step()
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		return err
	}
	var err error
	for i := 0; i < 50; i++ {
		if err = os.Rename(from, to); err == nil || runtime.GOOS != "windows" || !exists(from) {
			return err
		}
		time.Sleep(200 * time.Millisecond)
	}
	return err
}

func copyFile(from, to string) error {
	if err := os.MkdirAll(filepath.Dir(to), 0o700); err != nil {
		return err
	}
	r, err := os.Open(from)
	if err != nil {
		return err
	}
	defer r.Close()
	w, err := os.Create(to)
	if err != nil {
		return err
	}
	_, err = io.Copy(w, r)
	if e := w.Close(); err == nil {
		err = e
	}
	return err
}
