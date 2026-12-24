package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"encoding/xml"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"lantern/library"
)

func testApp(t *testing.T) *app {
	d := t.TempDir()
	os.MkdirAll(filepath.Join(d, "library"), 0o700)
	st, _ := openStore(filepath.Join(d, "userdata.json"))
	a := &app{dir: d, books: testBooks(), st: st, packs: map[string]*pack{}, files: map[string]*zip.File{}}
	a.esv = newESV(d, a.books)
	t.Cleanup(a.close) // Windows cannot delete files that are open
	return a
}

func call(f http.HandlerFunc, url string, body []byte) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	f(w, httptest.NewRequest("POST", url, bytes.NewReader(body)))
	return w
}

func TestBackupRoundTrip(t *testing.T) {
	a := testApp(t)
	a.st.set("notes", []byte(`[{"ref":1,"text":"first"}]`))
	os.WriteFile(a.esv.keyFile, []byte("secret-key"), 0o600)
	os.WriteFile(a.esv.recent, []byte(`"saved ESV chapters"`), 0o600)
	p := &library.Pack{}
	p.ID, p.Name, p.Kind, p.User = "mybook", "My book", "commentary", true
	if err := p.Write(filepath.Join(a.dir, "library")); err != nil {
		t.Fatal(err)
	}
	if err := a.addPack(filepath.Join(a.dir, "library", "mybook.zip"), true); err != nil {
		t.Fatal(err)
	}
	plain, full := call(a.getBackup, "/", nil).Body.Bytes(), call(a.getBackup, "/?books=1&key=1", nil).Body.Bytes()
	z, _ := zip.NewReader(bytes.NewReader(plain), int64(len(plain)))
	if len(z.File) != 1 {
		t.Fatal("a plain backup must hold only the reader's work, without the key")
	}
	if bytes.Contains(full, []byte("saved ESV")) {
		t.Fatal("ESV text in a backup")
	}

	b := testApp(t)
	b.st.set("notes", []byte(`[{"ref":2,"text":"other"}]`))
	w := call(b.openBackup, "/", full)
	var got struct {
		State map[string]json.RawMessage
		Books []string
		Key   bool
	}
	json.Unmarshal(w.Body.Bytes(), &got)
	if w.Code != 200 || !got.Key || len(got.Books) != 1 || !strings.Contains(string(got.State["notes"]), "first") {
		t.Fatal(w.Code, w.Body)
	}
	if string(b.st.data["notes"]) != `[{"ref":2,"text":"other"}]` {
		t.Fatal("opening a backup must not change anything")
	}
	in, _ := json.Marshal(map[string]any{"state": got.State, "books": true, "key": true})
	if w = call(b.applyBackup, "/", in); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if b.packs["mybook"] == nil || b.esv.token != "secret-key" || !strings.Contains(string(b.st.all()), "first") {
		t.Fatal("not restored", string(b.st.all()))
	}
	copies, _ := filepath.Glob(filepath.Join(b.copyDir(), "before-restore-*.zip"))
	if len(copies) != 1 {
		t.Fatal("no safety copy")
	}
	bk, _, _, err := b.readBackup(copies[0])
	if err != nil || !strings.Contains(string(bk.State["notes"]), "other") {
		t.Fatal("the safety copy must hold the work from before", err)
	}
	if w = call(b.openBackup, "/", []byte("not a zip")); w.Code != 400 {
		t.Fatal("a wrong file must be refused")
	}
	for _, p := range b.packs {
		p.z.Close()
	}
}

func TestFindWords(t *testing.T) {
	a := testApp(t)
	x := &a.words
	x.once.Do(func() {})
	x.tags = map[string]int{"verb": 0, "imperative": 1, "noun": 2}
	x.forms = []map[int]bool{{0: true}, {0: true, 1: true}, {2: true}}
	g := func(s, f uint16, at uint8) token { return token{20000 + s, f, at} }
	x.verses = []tokenVerse{{45001001, []token{g(26, 2, 0), g(1, 0, 1), g(1, 0, 2), g(2316, 2, 4)}}, {45012001, []token{g(5, 1, 0), g(2316, 2, 1), g(26, 2, 3)}}}
	find := func(q string) (int, string) {
		w := call(a.findWords, "/", []byte(q))
		var r struct{ Verses int }
		json.Unmarshal(w.Body.Bytes(), &r)
		return r.Verses, w.Body.String()
	}
	for _, c := range []struct {
		q string
		n int
	}{
		{`{"terms":[{"words":["G26"]},{"words":["G2316"]}]}`, 2},
		{`{"terms":[{"words":["G26"]},{"words":["G2316"]}],"near":2}`, 1},
		{`{"terms":[{"words":["G26"]},{"words":["G2316"]}],"ordered":true}`, 1},
		{`{"terms":[{"grammar":["verb","imperative"]}]}`, 1},
		{`{"terms":[{"words":["G26"]},{"grammar":["imperative"],"not":true}]}`, 1},
		{`{"terms":[{"words":["G26"]}],"from":45002000}`, 1},
		{`{"terms":[{"words":["G26"]},{"words":["G26"]}]}`, 0},
	} {
		if n, body := find(c.q); n != c.n {
			t.Errorf("%s: %d verses, want %d: %s", c.q, n, c.n, body)
		}
	}
}

func TestDocxIsWellFormed(t *testing.T) {
	var b bytes.Buffer
	if err := writeDocx(&b, "Grace & <truth>", []docPara{{Style: "Title", Runs: []docRun{{Text: "Grace & <truth>\x01"}}}, {Style: "Quote", Runs: []docRun{{Text: "חֶסֶד", Lang: "he"}, {Text: "two\nlines", I: true}}}, {Indent: 2, Runs: []docRun{{Text: "a supporting line"}}}}); err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(b.Bytes()), int64(b.Len()))
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range z.File {
		r, _ := f.Open()
		d := xml.NewDecoder(r)
		for {
			if _, err := d.Token(); err == io.EOF {
				break
			} else if err != nil {
				t.Fatal(f.Name, err)
			}
		}
	}
}
