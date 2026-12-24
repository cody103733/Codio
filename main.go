// Lantern is a Bible study program. It serves its own window from this
// computer only: nothing it stores leaves the machine, and the only outside
// server it talks to is the ESV API, with the reader's own key.
package main

import (
	"archive/zip"
	"context"
	"crypto/rand"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"lantern/library"
)

//go:embed web
var webFS embed.FS

type app struct {
	token       string
	host        string
	root        string // the program's folder
	dir         string // the reader's own files
	files       map[string]*zip.File
	books       []bookInfo
	kjv         [][]int
	st          *store
	esv         *esv
	listen      *listen
	more        map[string]*zip.File // packs added on this device
	adding      sync.Mutex
	mu          sync.RWMutex
	packs       map[string]*pack
	windows     atomic.Int32
	seen        atomic.Bool
	search      sync.Map // version to *verseText
	meaning     meaningIndex
	openLibrary string // where printed books are looked up
	words       wordIndex
}

type pack struct {
	library.Meta
	path  string
	z     *zip.ReadCloser
	files map[string]*zip.File
	terms []string
	once  sync.Once // for parts
	parts []bookPart
}

func init() {
	// Windows reads file types from the registry, where other programs may have changed them.
	for ext, t := range map[string]string{".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2"} {
		mime.AddExtensionType(ext, t)
	}
}

func main() {
	exe, _ := os.Executable()
	root := env("LANTERN_ROOT", filepath.Dir(exe))
	conf, err := os.UserConfigDir()
	if err != nil {
		conf = root
	}
	dir := env("LANTERN_HOME", filepath.Join(conf, "Lantern"))
	if err := os.MkdirAll(filepath.Join(dir, "library"), 0o700); err != nil {
		fatal("Lantern could not create its folder: " + err.Error())
	}
	if f, err := os.Create(filepath.Join(dir, "log.txt")); err == nil {
		log.SetOutput(io.MultiWriter(f, os.Stderr))
	}
	inst := filepath.Join(dir, "running.txt")
	if b, err := os.ReadFile(inst); err == nil && alive(string(b)) {
		openWindow(string(b), dir)
		return
	}
	a, err := newApp(root, dir)
	if err != nil {
		fatal(err.Error())
	}
	ln, err := net.Listen("tcp", "127.0.0.1:"+env("LANTERN_PORT", "0"))
	if err != nil {
		fatal("Lantern could not start: " + err.Error())
	}
	a.host = ln.Addr().String()
	url := "http://" + a.host + "/?t=" + a.token
	os.WriteFile(inst, []byte(url), 0o600)
	srv := &http.Server{Handler: a.handler(), ReadHeaderTimeout: 10 * time.Second}
	if os.Getenv("LANTERN_NO_WINDOW") == "" {
		openWindow(url, dir)
		go a.quitWhenClosed(srv)
	} else {
		fmt.Println(url)
	}
	if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
		log.Print(err)
	}
	os.Remove(inst)
}

func env(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

func alive(u string) bool {
	c := http.Client{Timeout: 2 * time.Second}
	r, err := c.Get(strings.Replace(strings.TrimSpace(u), "/?t=", "/ping?t=", 1))
	if err != nil {
		return false
	}
	defer r.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(r.Body, 20))
	return r.StatusCode == 200 && string(b) == "lantern"
}

// openWindow shows the program in an app window of Edge or Chrome, or else in
// the default browser.
func openWindow(url, dir string) {
	var names []string
	if runtime.GOOS == "windows" {
		for _, r := range []string{os.Getenv("ProgramFiles(x86)"), os.Getenv("ProgramFiles"), os.Getenv("LocalAppData")} {
			if r != "" {
				names = append(names, r+`\Microsoft\Edge\Application\msedge.exe`, r+`\Google\Chrome\Application\chrome.exe`)
			}
		}
	}
	for _, n := range names {
		if _, err := os.Stat(n); err != nil {
			continue
		}
		c := exec.Command(n, "--app="+url, "--user-data-dir="+filepath.Join(dir, "window"), "--no-first-run", "--no-default-browser-check", "--window-size=1440,920")
		if c.Start() == nil {
			go c.Wait()
			return
		}
	}
	switch runtime.GOOS {
	case "windows":
		exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	case "darwin":
		exec.Command("open", url).Start()
	default:
		exec.Command("xdg-open", url).Start()
	}
}

// quitWhenClosed ends the program shortly after its last window closes.
func (a *app) quitWhenClosed(srv *http.Server) {
	idle := 0
	for range time.Tick(time.Second) {
		if a.windows.Load() > 0 {
			idle = 0
			continue
		}
		idle++
		if a.seen.Load() && idle > 12 || idle > 180 {
			ctx, stop := context.WithTimeout(context.Background(), 3*time.Second)
			srv.Shutdown(ctx)
			stop()
			return
		}
	}
}

func newApp(root, dir string) (*app, error) {
	t := make([]byte, 24)
	rand.Read(t)
	a := &app{token: hex.EncodeToString(t), root: root, dir: dir, openLibrary: "https://openlibrary.org", files: map[string]*zip.File{}, packs: map[string]*pack{}}
	for _, n := range []string{"bibles", "original", "reference"} {
		z, err := zip.OpenReader(filepath.Join(root, "data", n+".zip"))
		if err != nil {
			return nil, fmt.Errorf("Lantern is missing its file data\\%s.zip.\n\nIf you opened the program from inside the zip, extract the whole folder first, then open Lantern again", n)
		}
		for _, f := range z.File {
			a.files[f.Name] = f
		}
	}
	// study: the guide, the atlas and the word index. deeper: speakers, quotations, manuscripts, the Gospels
	// side by side and the Greek Old Testament. more: the subject pages and search by meaning.
	// confessions: creeds, confessions and catechisms.
	// fathers: the early church writers. ancient: the Greek Old Testament and the Vulgate. grammar: the parts
	// of every sentence. spurgeon: his sermons. The iPhone app adds these four later (extra.go).
	// Without these files the rest still works.
	for _, n := range []string{"study", "deeper", "more", "confessions", "fathers", "ancient", "grammar", "spurgeon"} {
		z, err := zip.OpenReader(filepath.Join(root, "data", n+".zip"))
		if err != nil {
			log.Print(n+".zip: ", err)
			continue
		}
		for _, f := range z.File {
			a.files[f.Name] = f
		}
	}
	if err := a.read("books.json", &a.books); err != nil {
		return nil, err
	}
	if err := a.read("kjv-verses.json", &a.kjv); err != nil {
		return nil, err
	}
	for _, d := range []string{filepath.Join(root, "library"), filepath.Join(dir, "library")} {
		names, _ := filepath.Glob(filepath.Join(d, "*.zip"))
		for _, n := range names {
			if err := a.addPack(n, d != filepath.Join(root, "library")); err != nil {
				log.Printf("%s: %v", n, err)
			}
		}
	}
	var err error
	if a.st, err = openStore(filepath.Join(dir, "userdata.json")); err != nil {
		return nil, err
	}
	a.esv = newESV(dir, a.books)
	a.listen = newListen(dir)
	a.openExtras()
	a.dailyCopy()
	return a, nil
}

func unzip(f *zip.File, v any) error {
	if f == nil {
		return fs.ErrNotExist
	}
	r, err := f.Open()
	if err != nil {
		return err
	}
	defer r.Close()
	return json.NewDecoder(r).Decode(v)
}

func (a *app) read(name string, v any) error { return unzip(a.files[name], v) }

func (a *app) addPack(path string, user bool) error {
	z, err := zip.OpenReader(path)
	if err != nil {
		return err
	}
	p := &pack{path: path, z: z, files: map[string]*zip.File{}}
	for _, f := range z.File {
		p.files[f.Name] = f
	}
	err = unzip(p.files["meta.json"], &p.Meta)
	if err == nil && (p.Kind == "dictionary" || p.Kind == "book") {
		err = unzip(p.files["index.json"], &p.terms)
	}
	if err != nil {
		z.Close()
		return err
	}
	p.User = user
	a.mu.Lock()
	defer a.mu.Unlock()
	if old := a.packs[p.ID]; old != nil {
		old.z.Close()
	}
	a.packs[p.ID] = p
	return nil
}

func (a *app) handler() http.Handler {
	m := http.NewServeMux()
	// A web folder beside the program wins over the built-in copy, so the
	// interface can be edited in place: save a file, then press F5.
	web, _ := fs.Sub(webFS, "web")
	if _, err := os.Stat(filepath.Join(a.root, "web", "index.html")); err == nil {
		web = os.DirFS(filepath.Join(a.root, "web"))
	}
	m.Handle("GET /", http.FileServerFS(web))
	m.HandleFunc("GET /ping", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "lantern") })
	m.HandleFunc("GET /data/{path...}", a.serveData)
	m.HandleFunc("GET /api/start", a.start)
	m.HandleFunc("POST /api/extra/{name}", a.getExtra)
	m.HandleFunc("GET /api/alive", a.alive)
	m.HandleFunc("PUT /api/state/{key}", a.putState)
	m.HandleFunc("PUT /api/notes", a.putNotes)
	m.HandleFunc("POST /api/files", a.addFile)
	m.HandleFunc("GET /files/{name}", a.serveFile)
	m.HandleFunc("POST /api/key", a.putKey)
	m.HandleFunc("GET /api/esv/{b}/{c}", a.esvChapter)
	m.HandleFunc("GET /api/listen/{v}/{b}/{c}/sound.mp3", a.serveReading)
	m.HandleFunc("GET /api/listen/{v}/{b}/{c}/pauses", a.readingPauses)
	m.HandleFunc("GET /api/esvsearch", a.esvSearch)
	m.HandleFunc("GET /api/search", a.textSearch)
	m.HandleFunc("GET /api/verses", a.verses)
	m.HandleFunc("GET /api/meaning", a.meaningSearch)
	m.HandleFunc("GET /api/bible/{id}/{b}/{c}", a.bibleChapter)
	m.HandleFunc("GET /api/commentary/{id}/{b}/{c}", a.commentary)
	m.HandleFunc("GET /api/dict", a.dict)
	m.HandleFunc("GET /api/dict/{id}/{n}", a.dictEntry)
	m.HandleFunc("GET /api/book/{id}", a.bookContents)
	m.HandleFunc("GET /api/books", a.bookSearch)
	m.HandleFunc("GET /api/isbn/{n}", a.isbn)
	m.HandleFunc("POST /api/find", a.findWords)
	m.HandleFunc("POST /api/docx", a.docx)
	m.HandleFunc("GET /api/backup", a.getBackup)
	m.HandleFunc("GET /api/backup/copies", a.listCopies)
	m.HandleFunc("POST /api/backup/open", a.openBackup)
	m.HandleFunc("POST /api/backup/apply", a.applyBackup)
	m.HandleFunc("POST /api/library", a.importPack)
	m.HandleFunc("DELETE /api/library/{id}", a.deletePack)
	return a.guard(m)
}

// guard lets in only the program's own window: other sites open in the
// browser cannot read notes or use the ESV key.
func (a *app) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cache-Control", "no-store")
		h.Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		if r.Host != a.host {
			http.Error(w, "forbidden", 403)
			return
		}
		if o := r.Header.Get("Origin"); o != "" && o != "http://"+a.host {
			http.Error(w, "forbidden", 403)
			return
		}
		if r.URL.Query().Get("t") == a.token {
			if r.URL.Path == "/ping" {
				next.ServeHTTP(w, r)
				return
			}
			http.SetCookie(w, &http.Cookie{Name: "lantern", Value: a.token, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode})
			http.Redirect(w, r, "/", http.StatusSeeOther)
			return
		}
		if c, err := r.Cookie("lantern"); err != nil || c.Value != a.token {
			http.Error(w, "Open Lantern from its own icon to use it.", 403)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func send(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	e := json.NewEncoder(w)
	e.SetEscapeHTML(false)
	e.Encode(v)
}

func fail(w http.ResponseWriter, status int, err error) {
	code := ""
	var x *esvError
	if errors.As(err, &x) {
		code = x.Code
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]string{"error": err.Error(), "code": code})
}

func (a *app) serveData(w http.ResponseWriter, r *http.Request) {
	f := a.file(r.PathValue("path"))
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if f == nil {
		io.WriteString(w, "null")
		return
	}
	rc, err := f.Open()
	if err != nil {
		fail(w, 500, err)
		return
	}
	defer rc.Close()
	io.Copy(w, rc)
}

func (a *app) metas() []library.Meta {
	a.mu.RLock()
	defer a.mu.RUnlock()
	out := []library.Meta{}
	for _, p := range a.packs {
		out = append(out, p.Meta)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func (a *app) start(w http.ResponseWriter, r *http.Request) {
	send(w, map[string]any{"books": a.books, "library": a.metas(), "extras": a.missing(), "hasKey": a.esv.hasKey(), "state": json.RawMessage(a.st.all()), "folder": a.dir, "platform": env("LANTERN_PLATFORM", runtime.GOOS)})
}

// alive stays open as long as a window does.
func (a *app) alive(w http.ResponseWriter, r *http.Request) {
	a.windows.Add(1)
	a.seen.Store(true)
	defer a.windows.Add(-1)
	w.Header().Set("Content-Type", "text/event-stream")
	f, _ := w.(http.Flusher)
	for {
		if _, err := io.WriteString(w, ": here\n\n"); err != nil {
			return
		}
		if f != nil {
			f.Flush()
		}
		select {
		case <-r.Context().Done():
			return
		case <-time.After(15 * time.Second):
		}
	}
}

var stateKey = regexp.MustCompile(`^[a-z]{1,20}$`)

func (a *app) putState(w http.ResponseWriter, r *http.Request) {
	k := r.PathValue("key")
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<20))
	if err != nil || !stateKey.MatchString(k) || !json.Valid(b) {
		fail(w, 400, errors.New("this could not be saved"))
		return
	}
	if err := a.st.set(k, b); err != nil {
		failSave(w, err)
		return
	}
	send(w, true)
}

func (a *app) putKey(w http.ResponseWriter, r *http.Request) {
	var in struct{ Key string }
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in); err != nil {
		fail(w, 400, err)
		return
	}
	if err := a.esv.setKey(r.Context(), in.Key); err != nil {
		fail(w, 400, err)
		return
	}
	send(w, map[string]bool{"hasKey": a.esv.hasKey()})
}

func (a *app) place(r *http.Request) (b, c int, ok bool) {
	b, _ = strconv.Atoi(r.PathValue("b"))
	c, _ = strconv.Atoi(r.PathValue("c"))
	return b, c, b >= 1 && b <= len(a.books) && c >= 1 && c <= a.books[b-1].Ch
}

func (a *app) esvChapter(w http.ResponseWriter, r *http.Request) {
	b, c, ok := a.place(r)
	if !ok {
		fail(w, 404, errors.New("no such chapter"))
		return
	}
	h, err := a.esv.chapter(r.Context(), b, c)
	if err != nil {
		fail(w, 502, err)
		return
	}
	send(w, map[string]string{"html": h})
}

func (a *app) esvSearch(w http.ResponseWriter, r *http.Request) {
	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	v, err := a.esv.search(r.Context(), r.URL.Query().Get("q"), max(page, 1))
	if err != nil {
		fail(w, 502, err)
		return
	}
	send(w, v)
}

func (a *app) commentary(w http.ResponseWriter, r *http.Request) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	b, c, ok := a.place(r)
	p := a.packs[r.PathValue("id")]
	if !ok || p == nil {
		fail(w, 404, errors.New("this commentary is not in your library"))
		return
	}
	es := []library.Entry{}
	if err := unzip(p.files[fmt.Sprintf("%d/%d.json", b, c)], &es); err != nil && !errors.Is(err, fs.ErrNotExist) {
		fail(w, 500, err)
		return
	}
	send(w, es)
}

// bibleChapter returns one chapter of a translation the reader added.
func (a *app) bibleChapter(w http.ResponseWriter, r *http.Request) {
	b, c, ok := a.place(r)
	a.mu.RLock()
	defer a.mu.RUnlock()
	p := a.packs[r.PathValue("id")]
	if !ok || p == nil || p.Kind != "bible" {
		fail(w, 404, errors.New("this Bible is not in your library"))
		return
	}
	vs := map[string]string{}
	if err := unzip(p.files[fmt.Sprintf("%d/%d.json", b, c)], &vs); err != nil && !errors.Is(err, fs.ErrNotExist) {
		fail(w, 500, err)
		return
	}
	send(w, vs)
}

func (a *app) dict(w http.ResponseWriter, r *http.Request) {
	q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	type hit struct {
		ID   string `json:"id"`
		Book string `json:"book"`
		N    int    `json:"n"`
		Key  string `json:"key"`
		rank int
	}
	out := []hit{}
	if q != "" {
		a.mu.RLock()
		for _, p := range a.packs {
			if p.Kind == "book" {
				continue
			}
			for i, t := range p.terms {
				k := strings.ToLower(t)
				rank := -1
				switch {
				case k == q:
					rank = 0
				case strings.HasPrefix(k, q):
					rank = 1
				case strings.Contains(k, " "+q):
					rank = 2
				}
				if rank >= 0 {
					out = append(out, hit{p.ID, p.Name, i, t, rank})
				}
			}
		}
		a.mu.RUnlock()
	}
	sort.Slice(out, func(i, j int) bool {
		x, y := out[i], out[j]
		if x.rank != y.rank {
			return x.rank < y.rank
		}
		if len(x.Key) != len(y.Key) {
			return len(x.Key) < len(y.Key)
		}
		if x.Key != y.Key {
			return x.Key < y.Key
		}
		return x.ID < y.ID
	})
	send(w, out[:min(len(out), 120)])
}

func (a *app) dictEntry(w http.ResponseWriter, r *http.Request) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	p := a.packs[r.PathValue("id")]
	n, err := strconv.Atoi(r.PathValue("n"))
	if p == nil || err != nil || n < 0 || n >= len(p.terms) {
		fail(w, 404, errors.New("no such entry"))
		return
	}
	var hs []string
	if err := unzip(p.files[fmt.Sprintf("t/%d.json", n/library.TermsPerFile)], &hs); err != nil {
		fail(w, 500, err)
		return
	}
	send(w, map[string]string{"key": p.terms[n], "book": p.Name, "html": hs[n%library.TermsPerFile]})
}

func (a *app) lookup(s string) int {
	k := strings.ToLower(strings.Join(strings.Fields(s), ""))
	for _, p := range [][2]string{{"iii", "3"}, {"ii", "2"}, {"i", "1"}} {
		if strings.HasPrefix(strings.ToLower(s), p[0]+" ") {
			k = p[1] + k[len(p[0]):]
			break
		}
	}
	k = strings.Trim(k, ".")
	k = strings.TrimPrefix(strings.TrimPrefix(k, "the"), "bookof")
	for _, end := range []string{"oftheapostles", "ofjohn", "ofsolomon", "ofjeremiah"} {
		if len(k) > len(end) {
			k = strings.TrimSuffix(k, end)
		}
	}
	alias := map[string]int{"songs": 22, "sos": 22, "jhn": 43, "mrk": 41, "jud": 65, "jdg": 7, "judg": 7, "ps": 19, "pr": 20, "is": 23, "ac": 44, "ro": 45, "re": 66, "1sm": 9, "2sm": 10, "1kgs": 11, "2kgs": 12, "ec": 21, "so": 22, "da": 27, "ho": 28, "am": 30, "ob": 31, "na": 34, "lk": 42, "phlm": 57, "phil": 50, "jn": 43, "mt": 40, "mk": 41, "psalm": 19, "pss": 19, "songofsongs": 22, "canticles": 22, "phm": 57, "php": 50, "jas": 59, "revelations": 66, "rv": 66, "dt": 5, "ex": 2, "gn": 1, "lv": 3, "nm": 4, "ezk": 26, "ez": 26, "1jn": 62, "2jn": 63, "3jn": 64}
	if n := alias[k]; n > 0 {
		return n
	}
	hit := 0
	for _, b := range a.books {
		full := strings.ToLower(strings.ReplaceAll(b.Name, " ", ""))
		if k == full || k == strings.ToLower(b.Osis) || k == strings.ToLower(b.ID) {
			return b.N
		}
		if len(k) >= 3 && strings.HasPrefix(full, k) && hit == 0 {
			hit = b.N
		}
	}
	return hit
}

// slug makes a file name from a title. Titles in other scripts get a number.
func slug(s string) string {
	id := regexp.MustCompile(`[^a-z0-9]+`).ReplaceAllString(strings.ToLower(s), "")
	if len(id) < 3 {
		h := fnv.New32a()
		h.Write([]byte(s))
		id += strconv.Itoa(int(h.Sum32()))
	}
	return id[:min(len(id), 40)]
}

const maxImport = 200 << 20

func (a *app) importPack(w http.ResponseWriter, r *http.Request) {
	name := filepath.Base(strings.ReplaceAll(r.URL.Query().Get("name"), "\\", "/"))
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxImport))
	if err != nil {
		fail(w, 400, errors.New("this file is larger than 200 MB"))
		return
	}
	title := strings.TrimSpace(strings.TrimSuffix(name, filepath.Ext(name)))
	var packs []*library.Pack
	skipped := 0
	bible := r.URL.Query().Get("kind") == "bible"
	if !bible && r.URL.Query().Get("kind") == "" { // dropped, so work out what it is
		switch strings.ToLower(filepath.Ext(name)) {
		case ".zip":
			f, e := library.ZipFiles(b)
			bible = e == nil && !f.HasModule()
		case ".txt", ".md", ".markdown", ".json":
			bible = library.IsBibleText(b, a.kjv, a.lookup)
		default:
			bible = true
		}
	}
	if bible && strings.EqualFold(filepath.Ext(name), ".zip") { // a SWORD Bible is read below, with its settings
		if f, e := library.ZipFiles(b); e == nil && f.HasModule() {
			bible = false
		}
	}
	if ext := strings.ToLower(filepath.Ext(name)); r.URL.Query().Get("kind") == "book" || ext == ".docx" || ext == ".doc" {
		var p *library.Pack
		if p, err = library.ReadBook(title, ext, b); err == nil {
			p.ID = "doc" + slug(title)
			packs = append(packs, p)
		}
	} else if bible {
		var p *library.Pack
		if p, skipped, err = library.ReadBible(title, b, a.kjv, a.lookup); err == nil {
			packs = append(packs, p)
		}
	} else {
		switch ext := strings.ToLower(filepath.Ext(name)); ext {
		case ".zip":
			var f library.Files
			if f, err = library.ZipFiles(b); err == nil {
				packs, err = library.ReadSword(f, a.kjv)
			}
		case ".txt", ".md", ".markdown", ".json":
			var p *library.Pack
			if ext == ".json" {
				p, err = library.ReadJSON(title, b, a.lookup)
			} else {
				p, err = library.ReadPlain(title, strings.TrimPrefix(strings.ToValidUTF8(string(b), ""), "\ufeff"), a.lookup)
			}
			if err == nil {
				p.ID = "my" + slug(p.Name)
				packs = append(packs, p)
			}
		default:
			err = errors.New("a commentary can be a .zip (SWORD module), .txt, .md or .json file")
		}
	}
	if len(packs) == 0 {
		if err == nil {
			err = errors.New("nothing could be read from this file")
		}
		fail(w, 400, err)
		return
	}
	var added []string
	for _, p := range packs {
		if p.Kind == "bible" {
			p.ID = "bible" + slug(p.Name)
		}
		a.mu.Lock()
		old := a.packs[p.ID]
		if old != nil && !old.User {
			p.ID = "my" + p.ID
			old = a.packs[p.ID]
		}
		if old != nil { // Windows cannot replace a file that is open
			old.z.Close()
			delete(a.packs, p.ID)
		}
		a.mu.Unlock()
		p.User = true
		dir := filepath.Join(a.dir, "library")
		if e := p.Write(dir); e != nil {
			fail(w, 500, e)
			return
		}
		if e := a.addPack(filepath.Join(dir, p.ID+".zip"), true); e != nil {
			fail(w, 500, e)
			return
		}
		a.search.Delete(p.ID)
		added = append(added, p.ID)
	}
	res := map[string]any{"added": added, "library": a.metas(), "skipped": skipped}
	if err != nil {
		res["warning"] = err.Error()
	}
	send(w, res)
}

func (a *app) deletePack(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	p := a.packs[r.PathValue("id")]
	if p == nil || !p.User {
		a.mu.Unlock()
		fail(w, 400, errors.New("only works you added can be removed"))
		return
	}
	p.z.Close()
	delete(a.packs, p.ID)
	a.search.Delete(p.ID)
	err := os.Remove(p.path)
	a.mu.Unlock()
	if err != nil {
		fail(w, 500, err)
		return
	}
	send(w, a.metas())
}
