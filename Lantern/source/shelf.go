package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"lantern/library"
)

// The reader's own documents, kept as books, and looking up a printed book by its barcode.

type bookPart struct {
	key, text, low string
	refs           [][2]int
}

var refInText = regexp.MustCompile(`((?:[1-3]|I{1,3})?\s?\p{Lu}\p{L}+\.?(?:\sof\s(?:Songs|Solomon))?)\s(\d{1,3})(?::(\d{1,3})(?:\s?[-–]\s?(\d{1,3}))?)?((?:[,;]\s?\d{1,3}:\d{1,3}(?:\s?[-–]\s?\d{1,3})?)*)`)
var moreRefs = regexp.MustCompile(`(\d{1,3}):(\d{1,3})(?:\s?[-–]\s?(\d{1,3}))?`)

// refs lists the passages that a text names, as first and last verse.
func (a *app) refs(s string) [][2]int {
	var out [][2]int
	add := func(b int, c, v, z string) {
		cn, _ := strconv.Atoi(c)
		vn, _ := strconv.Atoi(v)
		zn, _ := strconv.Atoi(z)
		if cn < 1 || cn > a.books[b-1].Ch {
			return
		}
		if vn == 0 {
			out = append(out, [2]int{b*1000000 + cn*1000, b*1000000 + cn*1000 + 999})
		} else {
			out = append(out, [2]int{b*1000000 + cn*1000 + vn, b*1000000 + cn*1000 + max(vn, zn)})
		}
	}
	for _, m := range refInText.FindAllStringSubmatch(s, -1) {
		b := a.lookup(m[1])
		if b == 0 {
			continue
		}
		if m[3] == "" && a.books[b-1].Ch == 1 { // Jude 3
			add(b, "1", m[2], m[4])
		} else {
			add(b, m[2], m[3], m[4])
		}
		for _, x := range moreRefs.FindAllStringSubmatch(m[5], -1) {
			add(b, x[1], x[2], x[3])
		}
	}
	return out
}

// parts reads a document once and keeps its plain text for searching.
func (a *app) parts(p *pack) []bookPart {
	p.once.Do(func() {
		for i := 0; i < len(p.terms); i += library.TermsPerFile {
			var hs []string
			if unzip(p.files[fmt.Sprintf("t/%d.json", i/library.TermsPerFile)], &hs) != nil {
				return
			}
			for k, h := range hs {
				t := library.PlainText(h)
				p.parts = append(p.parts, bookPart{p.terms[i+k], t, strings.ToLower(strings.ReplaceAll(t, "’", "'")), a.refs(t)})
			}
		}
	})
	return p.parts
}

func (a *app) documents() []*pack {
	var out []*pack
	for _, p := range a.packs {
		if p.Kind == "book" {
			out = append(out, p)
		}
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	return out
}

func (a *app) bookContents(w http.ResponseWriter, r *http.Request) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	p := a.packs[r.PathValue("id")]
	if p == nil || p.Kind != "book" {
		fail(w, 404, errors.New("this document is not in the library"))
		return
	}
	type part struct {
		Name  string `json:"name"`
		Words int    `json:"words"`
	}
	out := []part{}
	for _, x := range a.parts(p) {
		out = append(out, part{x.key, len(strings.Fields(x.text))})
	}
	send(w, map[string]any{"name": p.Name, "parts": out})
}

type bookHit struct {
	ID   string   `json:"id"`
	Book string   `json:"book"`
	N    int      `json:"n"`
	Key  string   `json:"key"`
	Text string   `json:"text"`
	Refs [][2]int `json:"refs,omitempty"` // the passages of the chapter that it mentions
}

// around cuts the words near one place out of a text, at spaces.
func around(s string, at, size int) string {
	from, to := max(0, at-size/3), min(len(s), at+size)
	for from > 0 && s[from-1] != ' ' && s[from-1] != '\n' {
		from--
	}
	for to < len(s) && s[to] != ' ' && s[to] != '\n' {
		to++
	}
	out := strings.Join(strings.Fields(s[from:to]), " ")
	if from > 0 {
		out = "… " + out
	}
	if to < len(s) {
		out += " …"
	}
	return out
}

// bookSearch finds words (q) or passages that touch some verses (from, to) in the reader's documents.
func (a *app) bookSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.ToLower(strings.TrimSpace(strings.ReplaceAll(r.URL.Query().Get("q"), "’", "'")))
	from, _ := strconv.Atoi(r.URL.Query().Get("from"))
	to, _ := strconv.Atoi(r.URL.Query().Get("to"))
	phrase := len(q) > 2 && q[0] == '"' && q[len(q)-1] == '"'
	want := strings.FieldsFunc(q, func(c rune) bool { return !unicode.IsLetter(c) && !unicode.IsDigit(c) && c != '\'' })
	if phrase {
		want = []string{strings.Trim(q, `"`)}
	}
	out := []bookHit{}
	a.mu.RLock()
	defer a.mu.RUnlock()
	for _, p := range a.documents() {
		for i, x := range a.parts(p) {
			at, cited := -1, [][2]int(nil)
			if from > 0 {
				for _, z := range x.refs {
					if z[0] <= max(from, to) && z[1] >= from && (z[1]%1000 != 999 || from == to || from%1000 == 0) {
						name := a.books[z[0]/1000000-1].Name
						if at < 0 {
							at = max(0, strings.Index(x.text, fmt.Sprintf("%s %d", name, z[0]/1000%1000)))
						}
						cited = append(cited, [2]int{z[0], z[1]})
					}
				}
			} else if len(want) > 0 {
				all := true
				for _, s := range want {
					k := strings.Index(x.low, s)
					if k < 0 && !strings.Contains(strings.ToLower(x.key), s) {
						all = false
						break
					}
					if at < 0 {
						at = max(0, k)
					}
				}
				if !all {
					at = -1
				}
			}
			if at >= 0 && len(out) < 200 {
				out = append(out, bookHit{p.ID, p.Name, i, x.key, around(x.text, min(at, len(x.text)), 200), cited})
			}
		}
	}
	send(w, out)
}

// isbn asks the Open Library which book a barcode number belongs to. Only the number is sent.
func (a *app) isbn(w http.ResponseWriter, r *http.Request) {
	n := strings.ToUpper(regexp.MustCompile(`[^0-9Xx]`).ReplaceAllString(r.PathValue("n"), ""))
	if len(n) != 13 && len(n) != 10 {
		fail(w, 400, errors.New("an ISBN has 10 or 13 digits"))
		return
	}
	c := http.Client{Timeout: 15 * time.Second}
	res, err := c.Get(a.openLibrary + "/api/books?jscmd=data&format=json&bibkeys=" + url.QueryEscape("ISBN:"+n))
	if err != nil {
		fail(w, 502, errors.New("the Open Library could not be reached. You can type the title yourself"))
		return
	}
	defer res.Body.Close()
	var got map[string]struct {
		Title    string `json:"title"`
		Subtitle string `json:"subtitle"`
		Authors  []struct {
			Name string `json:"name"`
		} `json:"authors"`
		Date  string `json:"publish_date"`
		Pages int    `json:"number_of_pages"`
	}
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&got) != nil {
		fail(w, 502, errors.New("the Open Library did not answer properly. You can type the title yourself"))
		return
	}
	b, ok := got["ISBN:"+n]
	if !ok || b.Title == "" {
		fail(w, 404, errors.New("the Open Library does not know this number. You can type the title yourself"))
		return
	}
	names := []string{}
	for _, x := range b.Authors {
		names = append(names, x.Name)
	}
	if b.Subtitle != "" {
		b.Title += ": " + b.Subtitle
	}
	send(w, map[string]any{"isbn": n, "title": b.Title, "author": strings.Join(names, ", "), "year": regexp.MustCompile(`\d{4}`).FindString(b.Date), "pages": b.Pages})
}
