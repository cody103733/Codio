package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Crossway's terms allow an application to hold at most 500 verses, or half of
// a book, and ask that saved text be cleared from time to time. The most recently
// read chapters are kept, also between runs, and the oldest are dropped.
const (
	maxCachedVerses = 500
	maxCacheAge     = 30 * 24 * time.Hour
)

type esvChapter struct {
	Key    string    `json:"key"`
	Book   int       `json:"book"`
	Verses int       `json:"verses"`
	HTML   string    `json:"html"`
	Got    time.Time `json:"got"`
}

type esv struct {
	base    string
	keyFile string
	recent  string // file with the last chapters read
	client  *http.Client
	books   []bookInfo
	mu      sync.Mutex
	token   string
	cache   []esvChapter
}

type bookInfo struct {
	N    int    `json:"n"`
	ID   string `json:"id"`
	Osis string `json:"osis"`
	Name string `json:"name"`
	Ch   int    `json:"ch"`
	V    []int  `json:"v"`
}

func newESV(dir string, books []bookInfo) *esv {
	e := &esv{base: "https://api.esv.org", keyFile: filepath.Join(dir, "esv-key.txt"), recent: filepath.Join(dir, "esv-recent.json"), books: books, client: &http.Client{Timeout: 20 * time.Second}}
	if b := os.Getenv("LANTERN_ESV_BASE"); b != "" {
		e.base = b
	}
	if b, err := os.ReadFile(e.keyFile); err == nil {
		e.token = strings.TrimSpace(string(b))
	}
	e.loadRecent()
	return e
}

func (e *esv) hasKey() bool { e.mu.Lock(); defer e.mu.Unlock(); return e.token != "" }

type esvError struct {
	Code string
	Msg  string
}

func (e *esvError) Error() string { return e.Msg }

func (e *esv) get(ctx context.Context, token, path string, q url.Values, out any) error {
	req, err := http.NewRequestWithContext(ctx, "GET", e.base+path+"?"+q.Encode(), nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Token "+token)
	res, err := e.client.Do(req)
	if err != nil {
		return &esvError{"offline", "Could not reach the ESV server. Check your internet connection."}
	}
	defer res.Body.Close()
	switch {
	case res.StatusCode == 401 || res.StatusCode == 403:
		return &esvError{"key", "The ESV server did not accept this key."}
	case res.StatusCode == 429:
		return &esvError{"limit", "The ESV server's hourly limit was reached. Try again in a few minutes."}
	case res.StatusCode != 200:
		return &esvError{"server", "The ESV server answered with an error (" + strconv.Itoa(res.StatusCode) + ")."}
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 8<<20)).Decode(out); err != nil {
		return &esvError{"server", "The ESV server sent an answer that could not be read."}
	}
	return nil
}

func (e *esv) current() (string, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.token == "" {
		return "", &esvError{"nokey", "Add your free ESV key to read the ESV."}
	}
	return e.token, nil
}

func (e *esv) fetch(ctx context.Context, token string, b, c int) (string, error) {
	bk := e.books[b-1]
	name := bk.Name
	if b == 19 {
		name = "Psalm"
	}
	if bk.Ch > 1 {
		name += " " + strconv.Itoa(c)
	}
	q := url.Values{"q": {name}}
	for k, v := range map[string]bool{"include-passage-references": false, "include-footnotes": true, "include-footnote-body": true,
		"include-headings": true, "include-verse-numbers": true, "include-first-verse-numbers": true, "include-chapter-numbers": true,
		"include-short-copyright": false, "include-copyright": false, "include-audio-link": false, "include-css-link": false,
		"include-book-titles": false, "include-crossrefs": false, "include-subheadings": true} {
		q.Set(k, strconv.FormatBool(v))
	}
	var r struct {
		Passages []string `json:"passages"`
	}
	if err := e.get(ctx, token, "/v3/passage/html/", q, &r); err != nil {
		return "", err
	}
	if len(r.Passages) == 0 || strings.TrimSpace(r.Passages[0]) == "" {
		return "", &esvError{"server", "The ESV server returned no text for this chapter."}
	}
	return r.Passages[0], nil
}

func (e *esv) chapter(ctx context.Context, b, c int) (string, error) {
	token, err := e.current()
	if err != nil {
		return "", err
	}
	key := strconv.Itoa(b) + "." + strconv.Itoa(c)
	e.mu.Lock()
	for i, x := range e.cache {
		if x.Key == key && time.Since(x.Got) < maxCacheAge {
			e.cache = append(append(e.cache[:i:i], e.cache[i+1:]...), x)
			e.saveRecent()
			e.mu.Unlock()
			return x.HTML, nil
		}
	}
	e.mu.Unlock()
	h, err := e.fetch(ctx, token, b, c)
	if err != nil {
		return "", err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.remember(esvChapter{key, b, e.books[b-1].V[c-1], h, time.Now()})
	e.saveRecent()
	return h, nil
}

// remember adds a chapter, then drops the oldest ones until the limits hold.
func (e *esv) remember(ch esvChapter) {
	for i, x := range e.cache {
		if x.Key == ch.Key {
			e.cache = append(e.cache[:i:i], e.cache[i+1:]...)
			break
		}
	}
	e.cache = append(e.cache, ch)
	half := 0
	for _, n := range e.books[ch.Book-1].V {
		half += n
	}
	half /= 2
	for i := 0; i < len(e.cache)-1; {
		total, same := 0, 0
		for _, x := range e.cache {
			total += x.Verses
			if x.Book == ch.Book {
				same += x.Verses
			}
		}
		if total > maxCachedVerses || (same > half && e.cache[i].Book == ch.Book) {
			e.cache = append(e.cache[:i:i], e.cache[i+1:]...)
			continue
		}
		i++
	}
}

// loadRecent reads the saved chapters back through remember, so a changed or
// oversized file can never put more on this computer than the limits allow.
func (e *esv) loadRecent() {
	if e.token == "" {
		return
	}
	b, err := os.ReadFile(e.recent)
	var old []esvChapter
	if err != nil || json.Unmarshal(b, &old) != nil {
		return
	}
	for _, x := range old {
		if x.Book < 1 || x.Book > len(e.books) || time.Since(x.Got) > maxCacheAge {
			continue
		}
		e.remember(x)
	}
}

func (e *esv) saveRecent() {
	b, err := json.Marshal(e.cache)
	if err != nil {
		return
	}
	// Written without a backup copy, which would double what is stored.
	if os.WriteFile(e.recent+".tmp", b, 0o600) == nil {
		os.Rename(e.recent+".tmp", e.recent)
	}
}

func (e *esv) setKey(ctx context.Context, key string) error {
	key = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(key), "Token "))
	if key == "" {
		e.mu.Lock()
		defer e.mu.Unlock()
		e.token, e.cache = "", nil
		os.Remove(e.recent)
		if err := os.Remove(e.keyFile); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	if strings.ContainsAny(key, " \r\n\t") || len(key) > 200 {
		return &esvError{"key", "That does not look like an ESV key. Copy only the key itself."}
	}
	if _, err := e.fetch(ctx, key, 19, 117); err != nil {
		return err
	}
	if err := writeFile(e.keyFile, []byte(key)); err != nil {
		return err
	}
	os.Remove(e.keyFile + ".bak")
	e.mu.Lock()
	e.token = key
	e.mu.Unlock()
	return nil
}

// useKey takes a key from a backup. Crossway checks it when the next chapter opens.
func (e *esv) useKey(key string) {
	if key == "" || strings.ContainsAny(key, " \r\n\t") || len(key) > 200 || writeFile(e.keyFile, []byte(key)) != nil {
		return
	}
	os.Remove(e.keyFile + ".bak")
	e.mu.Lock()
	e.token = key
	e.mu.Unlock()
}

func (e *esv) search(ctx context.Context, text string, page int) (any, error) {
	token, err := e.current()
	if err != nil {
		return nil, err
	}
	var r struct {
		Page       int `json:"page"`
		Total      int `json:"total_results"`
		TotalPages int `json:"total_pages"`
		Results    []struct {
			Reference string `json:"reference"`
			Content   string `json:"content"`
		} `json:"results"`
	}
	err = e.get(ctx, token, "/v3/passage/search/", url.Values{"q": {text}, "page": {strconv.Itoa(page)}, "page-size": {"50"}}, &r)
	return r, err
}

// audio returns the address of the spoken chapter that the ESV server redirects to.
func (e *esv) audio(ctx context.Context, b, c int) (string, error) {
	token, err := e.current()
	if err != nil {
		return "", err
	}
	name := e.books[b-1].Name
	if e.books[b-1].Ch > 1 {
		name += " " + strconv.Itoa(c)
	}
	req, err := http.NewRequestWithContext(ctx, "GET", e.base+"/v3/passage/audio/?"+url.Values{"q": {name}}.Encode(), nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Token "+token)
	cl := *e.client
	cl.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	res, err := cl.Do(req)
	if err != nil {
		return "", &esvError{"offline", "Could not reach the ESV server. Check your internet connection."}
	}
	res.Body.Close()
	u, err := res.Location()
	if err != nil || u.Scheme != "https" && !strings.HasPrefix(e.base, "http:") {
		return "", errors.New("no audio is available for this chapter")
	}
	return u.String(), nil
}
