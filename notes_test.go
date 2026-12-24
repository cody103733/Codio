package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func reopen(t *testing.T, dir string) *store {
	t.Helper()
	s, err := openStore(filepath.Join(dir, "userdata.json"))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// texts gives the notes as "id=text id=text", in their order.
func texts(t *testing.T, s *store) string {
	t.Helper()
	var v struct {
		Notes []struct{ ID, Text string }
	}
	if err := json.Unmarshal(s.all(), &v); err != nil {
		t.Fatal(err, string(s.all()))
	}
	out := []string{}
	for _, n := range v.Notes {
		out = append(out, n.ID+"="+n.Text)
	}
	return strings.Join(out, " ")
}

func wantNotes(t *testing.T, s *store, want string) {
	t.Helper()
	if got := texts(t, s); got != want {
		t.Fatalf("notes are\n %s\nwant\n %s", got, want)
	}
}

func put(t *testing.T, s *store, id, text string) {
	t.Helper()
	b, _ := json.Marshal(map[string]string{"id": id, "text": text})
	if err := s.saveNotes([]json.RawMessage{b}, nil); err != nil {
		t.Fatal(err)
	}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func write(t *testing.T, dir, name, text string) {
	t.Helper()
	must(t, os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600))
}

func readText(dir, name string) string {
	b, _ := os.ReadFile(filepath.Join(dir, name))
	return string(b)
}

const oldData = `{"marks":{"1":2},"notes":[{"ref":43003016,"text":"old\nlines"},{"id":"a","text":"one"},{"id":"a","text":"two"},{"id":"a","text":"one"},{"text":"lost"},null],"topics":[]}`

func TestNotesMoveOut(t *testing.T) {
	d := t.TempDir()
	write(t, d, "userdata.json", oldData)
	s := reopen(t, d)
	got := texts(t, s)
	if !strings.HasPrefix(got, "v43003016=old\nlines a=one a-2=two n") || !strings.HasSuffix(got, "=lost") {
		t.Fatal(got)
	}
	if readText(d, "userdata-before-notes.json") != oldData {
		t.Fatal("no untouched copy")
	}
	if u := readText(d, "userdata.json"); strings.Contains(u, "notes") || !strings.Contains(u, "marks") {
		t.Fatal(u)
	}
	must(t, s.saveNotes(nil, []string{"a"}))
	// The .bak of userdata.json still has the notes from before; they must not come back.
	write(t, d, "userdata.json", "{damaged")
	s = reopen(t, d)
	if g := texts(t, s); g != strings.Replace(got, " a=one", "", 1) {
		t.Fatal(g)
	}
	if !strings.Contains(string(s.all()), "marks") || readText(d, "userdata.json.damaged") != "{damaged" {
		t.Fatal("the rest was not read from the copy")
	}
}

// The program may stop after any step of the move.
func TestNotesMoveCutShort(t *testing.T) {
	whole := t.TempDir()
	write(t, whole, "userdata.json", oldData)
	want := texts(t, reopen(t, whole))
	steps := []string{"userdata-before-notes.json", "notes.json.bak", "notes.json", "userdata.json.bak"}
	for i := range steps {
		d := t.TempDir()
		write(t, d, "userdata.json", oldData)
		for _, n := range steps[:i+1] {
			write(t, d, n, readText(whole, n))
		}
		write(t, d, "notes.json.tmp", "[{")
		wantNotes(t, reopen(t, d), want)
		wantNotes(t, reopen(t, d), want)
		if m, _ := filepath.Glob(filepath.Join(d, "userdata-before*")); len(m) != 1 {
			t.Fatal(m)
		}
	}
}

// Someone may use an older version for a while, which saves notes in userdata.json.
func TestNotesFromOlderVersionJoin(t *testing.T) {
	d := t.TempDir()
	write(t, d, "userdata.json", `{"notes":[{"id":"a","text":"a1","updated":5},{"id":"b","text":"b1","updated":5}]}`)
	reopen(t, d)
	write(t, d, "userdata.json", `{"notes":[{"id":"a","text":"a2","updated":9},{"id":"b","text":"b0","updated":1},{"id":"c","text":"c1"}]}`)
	wantNotes(t, reopen(t, d), "a=a2 b=b1 c=c1")
	wantNotes(t, reopen(t, d), "a=a2 b=b1 c=c1")
	if m, _ := filepath.Glob(filepath.Join(d, "userdata-before*")); len(m) != 2 {
		t.Fatal("both old files must be kept", m)
	}
}

func TestNotesJournal(t *testing.T) {
	d := t.TempDir()
	s := reopen(t, d)
	if string(s.all()) != "{}" {
		t.Fatal(string(s.all()))
	}
	put(t, s, "a", "1")
	put(t, s, "b", "2")
	put(t, s, "c", "3 \u2028\n<b>")
	put(t, s, "a", "4")
	must(t, s.saveNotes(nil, []string{"b", "none"}))
	must(t, s.set("settings", []byte(`{"x":1}`)))
	if strings.Contains(readText(d, "userdata.json"), "text") {
		t.Fatal("settings and notes must be apart")
	}
	want := "a=4 c=3 \u2028\n<b>"
	wantNotes(t, s, want)
	wantNotes(t, reopen(t, d), want)

	// A line cut off anywhere is dropped, and the next one is written in its place.
	j := readText(d, "notes.journal")
	line := `{"put":[{"id":"z","text":"torn"}]}`
	for i := 1; i <= len(line); i += 7 {
		write(t, d, "notes.journal", j+line[:i])
		s = reopen(t, d)
		wantNotes(t, s, want)
		put(t, s, "d", "5")
		wantNotes(t, reopen(t, d), want+" d=5")
	}

	// A damaged line in the middle is kept aside, and the lines after it still count.
	bad := `{"put":[{"id":"q","te` + "\x00\n"
	write(t, d, "notes.journal", j+bad+`{"put":[{"id":"e","text":"6"}]}`+"\n")
	wantNotes(t, reopen(t, d), want+" e=6")
	if !strings.Contains(readText(d, "notes.journal.damaged"), bad) || readText(d, "notes.journal") != "" {
		t.Fatal("the damaged journal was not kept")
	}

	// The program stopped after writing notes.json, before the journal was emptied.
	s = reopen(t, d)
	put(t, s, "f", "7")
	must(t, s.saveNotes(nil, []string{"a"}))
	put(t, s, "a", "8")
	j = readText(d, "notes.journal")
	must(t, s.notes.fold())
	write(t, d, "notes.journal", j)
	wantNotes(t, reopen(t, d), "c=3 \u2028\n<b> e=6 f=7 a=8")
}

func TestNotesReplace(t *testing.T) {
	d := t.TempDir()
	s := reopen(t, d)
	put(t, s, "a", "1")
	must(t, s.set("notes", []byte(` [ {"id":"b", "text":"2"}, {"ref":7,"text":"3"} ] `)))
	wantNotes(t, s, "b=2 v7=3")
	put(t, s, "c", "4")
	wantNotes(t, reopen(t, d), "b=2 v7=3 c=4")
	must(t, s.replace(map[string]json.RawMessage{"marks": []byte("{}"), "notes": []byte(`[{"id":"x","text":"5"}]`)}))
	s = reopen(t, d)
	wantNotes(t, s, "x=5")
	must(t, s.set("notes", []byte("[]")))
	if got := string(reopen(t, d).all()); got != `{"notes":[],"marks":{}}` {
		t.Fatal(got)
	}
	for _, bad := range []string{"null", "{}", "[1]", `[{"text":"no id"}]`, "3"} {
		if s.set("notes", []byte(bad)) == nil {
			t.Error("accepted", bad)
		}
	}
}

func TestNotesDamagedSnapshot(t *testing.T) {
	d := t.TempDir()
	write(t, d, "userdata.json", `{"notes":[{"id":"a","text":"1"}]}`)
	s := reopen(t, d)
	put(t, s, "b", "2")
	must(t, s.notes.fold())
	put(t, s, "c", "3")
	for i, bad := range []string{`[{"id":"a"`, `{"v":2}`} {
		write(t, d, "notes.json", bad)
		s = reopen(t, d)
		wantNotes(t, s, "a=1 b=2 c=3")
		wantNotes(t, reopen(t, d), "a=1 b=2 c=3")
		if readText(d, []string{"notes.json.damaged", "notes.json-2.damaged"}[i]) != bad {
			m, _ := os.ReadDir(d)
			t.Fatal("the damaged file was not kept", m)
		}
	}
	os.Remove(filepath.Join(d, "notes.json"))
	wantNotes(t, reopen(t, d), "a=1 b=2 c=3")
}

// Whatever fails on the disk is reported, and nothing seems saved that is not.
func TestNotesDiskErrors(t *testing.T) {
	d := t.TempDir()
	s := reopen(t, d)
	put(t, s, "a", "1")
	j := filepath.Join(d, "notes.journal")
	good := readText(d, "notes.journal")
	fails := func(f func() error) {
		t.Helper()
		if f() == nil {
			t.Fatal("an error on the disk was not reported")
		}
		wantNotes(t, s, "a=1")
	}
	one := func() error { return s.saveNotes([]json.RawMessage{[]byte(`{"id":"b"}`)}, []string{"a"}) }
	if _, err := os.Stat("/dev/full"); err == nil { // a full disk
		s.notes.size = 0
		os.Remove(j)
		must(t, os.Symlink("/dev/full", j))
		fails(one)
		os.Remove(j)
		s.notes.size = int64(len(good))
	}
	os.Remove(j)
	// Without its journal the store writes everything again.
	put(t, s, "a", "1")
	wantNotes(t, reopen(t, d), "a=1")
	os.Remove(j)
	must(t, os.Mkdir(j, 0o700))
	s.notes.size = 0
	fails(one)
	fails(func() error { return s.set("notes", []byte("[]")) })
	os.Remove(j)

	// userdata.json cannot be written: the notes go back too.
	must(t, os.Mkdir(filepath.Join(d, "userdata.json.tmp"), 0o700))
	fails(func() error { return s.replace(map[string]json.RawMessage{"notes": []byte(`[{"id":"x"}]`)}) })
	fails(func() error { return s.set("marks", []byte("{}")) })
	if strings.Contains(string(s.all()), "marks") {
		t.Fatal("marks seem saved")
	}
	os.Remove(filepath.Join(d, "userdata.json.tmp"))
	wantNotes(t, reopen(t, d), "a=1")
}

// With a full disk at the first start, everything is readable, nothing is lost,
// and the next save finishes the move.
func TestNotesMoveWithFullDisk(t *testing.T) {
	d := t.TempDir()
	write(t, d, "userdata.json", `{"marks":{},"notes":[{"id":"a","text":"1"}]}`)
	for _, block := range []string{"userdata-before-notes.json.tmp", "notes.json.tmp", "userdata.json.tmp"} {
		b := filepath.Join(d, block)
		must(t, os.Mkdir(b, 0o700))
		s := reopen(t, d)
		wantNotes(t, s, "a=1")
		if s.set("marks", []byte(`{"9":1}`)) == nil || s.saveNotes(nil, []string{"a"}) == nil {
			t.Fatal("saved before the notes were safe")
		}
		if !strings.Contains(readText(d, "userdata.json"), `"text":"1"`) {
			t.Fatal("the notes left userdata.json")
		}
		os.Remove(b)
	}
	s := reopen(t, d)
	must(t, s.saveNotes(nil, []string{"a"}))
	wantNotes(t, reopen(t, d), "")
}

func TestNotesAtOnce(t *testing.T) {
	d := t.TempDir()
	s := reopen(t, d)
	s.notes.next = 2000 // fold often
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Go(func() {
			for k := range 20 {
				b := fmt.Appendf(nil, `{"id":"n%d-%d","text":"%d"}`, i, k, k)
				if err := s.saveNotes([]json.RawMessage{b}, nil); err != nil {
					t.Error(err)
				}
				if err := s.set("settings", b); err != nil {
					t.Error(err)
				}
				s.all()
			}
		})
	}
	wg.Wait()
	if n := len(strings.Fields(texts(t, reopen(t, d)))); n != 160 {
		t.Fatal(n)
	}
}

func TestNotesTenThousand(t *testing.T) {
	d := t.TempDir()
	var b bytes.Buffer
	b.WriteString(`{"notes":[`)
	text := strings.Repeat("word \\n", 214)
	for i := range 10000 {
		if i > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, `{"id":"n%d","title":"Note %d","text":"%s","tags":[{"k":"verse","a":%d,"z":%d}],"updated":%d}`, i, i, text, i, i, i)
	}
	b.WriteString("]}")
	write(t, d, "userdata.json", b.String())
	at := time.Now()
	s := reopen(t, d)
	t.Log("move:", time.Since(at))
	one := []json.RawMessage{fmt.Appendf(nil, `{"id":"n5000","text":"%s"}`, text)}
	at = time.Now()
	for range 100 {
		must(t, s.saveNotes(one, nil))
	}
	each := time.Since(at) / 100
	probe := filepath.Join(d, "probe")
	at = time.Now()
	for range 100 { // what the disk itself takes
		f, _ := os.OpenFile(probe, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
		f.Write(one[0])
		f.Sync()
		f.Close()
	}
	disk := time.Since(at) / 100
	t.Log("one note:", each, "of which the disk:", disk)
	if each-disk > 10*time.Millisecond {
		t.Error("saving one note is slow")
	}
	at = time.Now()
	s.all()
	t.Log("all:", time.Since(at))
	at = time.Now()
	s = reopen(t, d)
	t.Log("open:", time.Since(at))
	at = time.Now()
	must(t, s.notes.fold())
	t.Log("fold:", time.Since(at))
	if len(s.notes.at) != 10000 || strings.Count(readText(d, "notes.json"), "\n") != 9999 {
		t.Fatal("notes are missing")
	}
}

func ask(a *app, method, path string, body []byte) *httptest.ResponseRecorder {
	a.host, a.token = "127.0.0.1:1", "t"
	r := httptest.NewRequest(method, "http://127.0.0.1:1"+path, bytes.NewReader(body))
	r.Header.Set("Cookie", "lantern=t")
	w := httptest.NewRecorder()
	a.handler().ServeHTTP(w, r)
	return w
}

var tinyPNG = []byte("\x89PNG\r\n\x1a\n and some content")

func TestNotesAndFilesRoutes(t *testing.T) {
	a := testApp(t)
	if w := ask(a, "PUT", "/api/notes", []byte(`{"put":[{"id":"a","text":"1"},{"id":"b","text":"2"}],"del":["b"]}`)); w.Code != 200 || strings.TrimSpace(w.Body.String()) != "true" {
		t.Fatal(w.Code, w.Body)
	}
	for _, bad := range []string{"", "[]", `{"put":[{"id":"c"},{"text":"x"}]}`, `{"put":["x"]}`, `{"del":[1]}`} {
		if w := ask(a, "PUT", "/api/notes", []byte(bad)); w.Code != 400 {
			t.Error(bad, w.Code)
		}
	}
	if w := ask(a, "PUT", "/api/state/notes", []byte("null")); w.Code != 400 {
		t.Error(w.Code)
	}
	wantNotes(t, a.st, "a=1")

	upload := func(b []byte) (int, string) {
		w := ask(a, "POST", "/api/files", b)
		var v struct{ URL string }
		json.Unmarshal(w.Body.Bytes(), &v)
		return w.Code, v.URL
	}
	for ext, b := range map[string][]byte{".png": tinyPNG, ".jpg": []byte("\xff\xd8\xff\xe0 jpeg"), ".gif": []byte("GIF89a gif"), ".webp": []byte("RIFF\x10\x00\x00\x00WEBPVP8 x")} {
		code, u := upload(b)
		if code != 200 || !pictureName.MatchString(strings.TrimPrefix(u, "/files/")) || !strings.HasSuffix(u, ext) {
			t.Error(ext, code, u)
			continue
		}
		w := ask(a, "GET", u, nil)
		if want := map[string]string{".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"}[ext]; w.Code != 200 || !bytes.Equal(w.Body.Bytes(), b) || w.Header().Get("Content-Type") != want || w.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Error(ext, w.Code, w.Header())
		}
	}
	for _, bad := range []string{"", "text", "<svg xmlns='http://www.w3.org/2000/svg'/>", "<html>", "%PDF-1.4", "BM bitmap"} {
		if code, _ := upload([]byte(bad)); code != 415 {
			t.Error(bad, code)
		}
	}
	if code, _ := upload(append(tinyPNG, make([]byte, maxPicture)...)); code != 413 {
		t.Error("too large:", code)
	}
	write(t, a.filesDir(), "note.html", "x")
	for _, bad := range []string{"/files/note.html", "/files/..%2fuserdata.json", "/files/..%5cuserdata.json", "/files/" + strings.Repeat("a", 24) + ".png", "/files/" + strings.Repeat("A", 24) + ".png", "/files/"} {
		if w := ask(a, "GET", bad, nil); w.Code == 200 {
			t.Error(bad, w.Code)
		}
	}
	r := httptest.NewRequest("POST", "http://127.0.0.1:1/api/files", bytes.NewReader(tinyPNG))
	w := httptest.NewRecorder()
	a.handler().ServeHTTP(w, r)
	if w.Code != 403 {
		t.Error("open to others:", w.Code)
	}
}

func TestBackupWithPictures(t *testing.T) {
	a, b := testApp(t), testApp(t)
	name := nameOfPicture(tinyPNG)
	must(t, a.keepPicture(name, tinyPNG))
	hurt := strings.Repeat("0", 24) + ".png"
	write(t, a.filesDir(), hurt, "\x89PNG\r\n\x1a\n not its hash")
	put(t, a.st, "a", "![x](/files/"+name+")")
	put(t, b.st, "b", "2")
	put(t, b.st, "c", "3")
	made := ask(a, "GET", "/api/backup", nil).Body.Bytes()
	w := ask(b, "POST", "/api/backup/open", made)
	var got struct {
		State    json.RawMessage
		Pictures int
	}
	json.Unmarshal(w.Body.Bytes(), &got)
	if w.Code != 200 || got.Pictures != 1 {
		t.Fatal(w.Code, w.Body)
	}
	if w = ask(b, "POST", "/api/backup/apply", []byte(`{"state":`+string(got.State)+`}`)); w.Code != 200 || !strings.Contains(w.Body.String(), `"lostPictures":0`) {
		t.Fatal(w.Code, w.Body)
	}
	if readText(b.filesDir(), name) != string(tinyPNG) {
		t.Fatal("the picture did not come back")
	}
	wantNotes(t, reopen(t, b.dir), "a=![x](/files/"+name+")")
	if _, err := os.Stat(filepath.Join(b.dir, "restore.tmp")); err == nil {
		t.Error("restore.tmp stayed")
	}
	copies, _ := filepath.Glob(filepath.Join(b.copyDir(), "before-restore-*.zip"))
	bk, _, _, err := b.readBackup(copies[0])
	if err != nil || !strings.Contains(string(bk.State["notes"]), `"3"`) {
		t.Fatal("safety copy", err)
	}
	must(t, b.keepCopy("day"))
	if bk, _, _, err = b.readBackup(filepath.Join(b.copyDir(), "day.zip")); err != nil || bk.pictures != 0 || len(bk.State["notes"]) < 10 {
		t.Fatal("automatic copies hold the notes and leave pictures out", err)
	}

	// A backup made by someone else may hold anything.
	zipped := zipOf(t, map[string]string{"lantern.json": `{"app":"Lantern","state":{}}`, "files/" + hurt: "\x89PNG\r\n\x1a\n other", "files/../x.png": string(tinyPNG), "files/x.html": "x"})
	if w = ask(b, "POST", "/api/backup/open", zipped); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if w = ask(b, "POST", "/api/backup/apply", []byte(`{"state":{}}`)); w.Code != 200 || !strings.Contains(w.Body.String(), `"lostPictures":1`) {
		t.Fatal(w.Code, w.Body)
	}
	if n, _ := b.pictures(); len(n) != 1 {
		t.Fatal(n)
	}
}

func zipOf(t *testing.T, files map[string]string) []byte {
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	for n, text := range files {
		f, err := z.Create(n)
		must(t, err)
		f.Write([]byte(text))
	}
	must(t, z.Close())
	return b.Bytes()
}
