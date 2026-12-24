//go:build !windows

package main

import (
	"context"
	"io"
	"net/http"
	"net/http/cookiejar"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// onPhone makes an app 1.0.10 with the real texts, and a site that offers newer versions of its pages.
func phoneApp(t *testing.T) (*phone, *site, string, string) {
	set(t, &version, "1.0.10")
	set(t, &program, "p1")
	root, dir := t.TempDir(), filepath.Join(t.TempDir(), "Lantern")
	here, _ := os.Getwd()
	os.Symlink(filepath.Join(here, "library-packs"), filepath.Join(root, "library"))
	os.Mkdir(filepath.Join(root, "data"), 0o755)
	names, _ := filepath.Glob("data/*.zip")
	for _, n := range names {
		if b := filepath.Base(n); b != "fathers.zip" && b != "spurgeon.zip" {
			os.Symlink(filepath.Join(here, n), filepath.Join(root, n))
		}
	}
	inside := map[string]string{"web/app.js": "inside", "web/listen.js": "inside"}
	writeJSON(filepath.Join(root, "version.json"), releaseOf("1.0.10", inside))
	p := &phone{}
	t.Cleanup(func() {
		if p.ln != nil {
			p.ln.Close()
		}
	})
	return p, newSite(t), root, dir
}

func offer(s *site, v, prog string, files map[string]string, later ...string) {
	r := releaseOf(v, files)
	r.Program, r.Base, r.App = prog, commit+"/", "lantern-app/Lantern-"+v+".ipa"
	for i, f := range r.Files {
		r.Files[i].Later = has(later, f.Path)
	}
	s.publish("lantern-app/update.json", r, files)
}

type page struct {
	t    *testing.T
	c    http.Client
	host string
}

func openPage(t *testing.T, u string) *page {
	t.Helper()
	jar, _ := cookiejar.New(nil)
	g := &page{t: t, c: http.Client{Jar: jar}, host: u[:strings.Index(u, "/?")]}
	if r, err := g.c.Get(u); err != nil || r.StatusCode != 200 {
		t.Fatal(r, err)
	}
	return g
}

func (g *page) get(path string) string {
	r, err := g.c.Get(g.host + path)
	if err != nil {
		g.t.Fatal(err)
	}
	defer r.Body.Close()
	b, _ := io.ReadAll(r.Body)
	return string(b)
}

func (g *page) post(path string) int {
	r, err := g.c.Post(g.host+path, "", nil)
	if err != nil {
		g.t.Fatal(err)
	}
	r.Body.Close()
	return r.StatusCode
}

func start(t *testing.T, p *phone, root, dir string) *page {
	t.Helper()
	u, err := p.start(root, dir)
	if err != nil {
		t.Fatal(err)
	}
	return openPage(t, u)
}

func TestNewPagesOnPhone(t *testing.T) {
	p, s, root, dir := phoneApp(t)
	g := start(t, p, root, dir)
	g.post("/api/update/ok")
	if !strings.Contains(g.get("/app.js"), "putWords") {
		t.Fatal("the page inside the app is missing")
	}
	offer(s, "1.0.11", "p1", map[string]string{"web/app.js": "new page", "web/listen.js": "inside", "web/more.js": "more"})
	p.a.up.look(context.Background(), false)
	if x := p.a.up.state(); x.State != "ready" || x.Next != "1.0.11" {
		t.Fatalf("%+v", x)
	}
	if s.asked[commit+"/web/listen.js"] != 0 {
		t.Error("fetched a file that the app has")
	}
	if g.post("/api/update/apply") != 200 {
		t.Fatal("not opened")
	}
	// the same address and the same cookie go on
	if g.get("/app.js") != "new page" || g.get("/more.js") != "more" || !strings.Contains(g.get("/app.css"), "dialog") {
		t.Error("the new pages are not in use")
	}
	if x := g.get("/api/update"); !strings.Contains(x, `"version":"1.0.11"`) || !strings.Contains(x, `"new":true`) {
		t.Error(x)
	}
	g.post("/api/update/ok")

	// the next start of the app
	q := &phone{}
	h := start(t, q, root, dir)
	if h.get("/app.js") != "new page" {
		t.Error("forgotten at the next start")
	}
	h.post("/api/update/ok")

	// a version whose page never comes up goes away at the third start
	offer(s, "1.0.12", "p1", map[string]string{"web/app.js": "broken", "web/more.js": "more"})
	q.a.up.look(context.Background(), false)
	for i, want := range []string{"broken", "broken", "new page", "new page"} {
		q = &phone{}
		if h = start(t, q, root, dir); h.get("/app.js") != want {
			t.Fatalf("start %d: %s", i+1, h.get("/app.js"))
		}
		if i == 2 {
			h.post("/api/update/ok")
		}
	}
	if x := q.a.up.state(); x.Failed != "1.0.12" || x.Version != "1.0.11" {
		t.Errorf("%+v", x)
	}
	q.a.up.look(context.Background(), false)
	if x := q.a.up.state(); x.State != "current" {
		t.Errorf("tries it again: %+v", x)
	}

	// one that cannot even open its texts goes away at once
	offer(s, "1.0.13", "p1", map[string]string{"web/app.js": "newer", "data/bibles.zip": "no zip"})
	q.a.up.look(context.Background(), false)
	q = &phone{}
	if h = start(t, q, root, dir); h.get("/app.js") != "new page" || !strings.Contains(h.get("/data/books.json"), "Genesis") {
		t.Error("did not go back at once")
	}

	// a change of the app's core has to come through SideStore
	offer(s, "1.0.14", "p2", map[string]string{"web/app.js": "needs a new core"})
	q.a.up.look(context.Background(), false)
	if x := q.a.up.state(); x.State != "sidestore" || x.App != rawURL+"lantern-app/Lantern-1.0.14.ipa" {
		t.Errorf("%+v", x)
	}
	// and when it did, the kept pages go
	version, program = "1.0.14", "p2"
	q = &phone{}
	if h = start(t, q, root, dir); !strings.Contains(h.get("/app.js"), "putWords") || exists(filepath.Join(dir, "update", "live")) {
		t.Error("an old page is used with a new app")
	}
}

func TestPacksOnPhone(t *testing.T) {
	p, s, root, dir := phoneApp(t)
	fathers, _ := os.ReadFile("data/fathers.zip")
	files := map[string]string{"web/app.js": "new page", "data/fathers.zip": string(fathers) + "x", "data/spurgeon.zip": "not wanted"}
	os.MkdirAll(filepath.Join(dir, "extra"), 0o700)
	os.WriteFile(filepath.Join(dir, "extra", "fathers.zip"), fathers, 0o600)
	start(t, p, root, dir)
	offer(s, "1.0.11", "p1", files, "data/fathers.zip", "data/spurgeon.zip")
	p.a.up.look(context.Background(), false)
	if x := p.a.up.state(); x.State != "ready" || s.asked[commit+"/data/spurgeon.zip"] != 0 {
		t.Fatalf("%+v %v", x, s.asked)
	}
	if err := p.renew(); err != nil {
		t.Fatal(err)
	}
	if got := p.a.missing(); got["fathers"] != 0 || got["spurgeon"] == 0 {
		t.Error(got)
	}
	if !exists(filepath.Join(dir, "update", "live", "data", "fathers.zip")) {
		t.Error("the newer pack is not there")
	}
}
