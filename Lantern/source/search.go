package main

import (
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"unicode"
)

type verseText struct {
	once sync.Once
	ids  []int
	text map[int]string
}

var versions = map[string]string{"BSB": "bsb", "KJV": "KJV", "ASV": "ASV", "YLT": "YLT"}

// load reads a whole translation, built in or added by the reader, into memory, once.
func (a *app) load(v string) *verseText {
	dir, ok := versions[v]
	read := a.read
	if !ok {
		a.mu.RLock()
		p := a.packs[v]
		a.mu.RUnlock()
		if p == nil || p.Kind != "bible" {
			return nil
		}
		read = func(name string, out any) error {
			a.mu.RLock() // the file must not be closed while it is read
			defer a.mu.RUnlock()
			return unzip(p.files[strings.TrimPrefix(name, "/")], out)
		}
	}
	x, _ := a.search.LoadOrStore(v, &verseText{})
	t := x.(*verseText)
	t.once.Do(func() {
		t.text = map[int]string{}
		for _, b := range a.books {
			for c := 1; c <= b.Ch; c++ {
				name := fmt.Sprintf("%s/%d/%d.json", dir, b.N, c)
				got := map[string]string{}
				if v == "BSB" {
					raw := map[string][][]any{}
					if read(name, &raw) != nil {
						continue
					}
					for k, toks := range raw {
						got[k] = joinTokens(toks)
					}
				} else if read(name, &got) != nil {
					continue
				}
				for n := 0; n <= 200; n++ {
					if s, ok := got[strconv.Itoa(n)]; ok {
						id := b.N*1000000 + c*1000 + n
						t.ids = append(t.ids, id)
						t.text[id] = s
					}
				}
			}
		}
	})
	return t
}

var spaceBefore = regexp.MustCompile(` +([,.;:!?’”)])`)

func joinTokens(toks [][]any) string {
	var s strings.Builder
	for _, t := range toks {
		if len(t) < 2 {
			continue
		}
		if w, _ := t[0].(string); w != "" {
			if s.Len() > 0 && !strings.HasSuffix(s.String(), "—") && !strings.HasSuffix(s.String(), "“") && !strings.HasSuffix(s.String(), "‘") {
				s.WriteByte(' ')
			}
			s.WriteString(w)
		}
		p, _ := t[1].(string)
		s.WriteString(p)
	}
	return spaceBefore.ReplaceAllString(s.String(), "$1")
}

func words(s string) []string {
	return strings.FieldsFunc(strings.ToLower(strings.ReplaceAll(s, "’", "'")), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '\'' })
}

type found struct {
	ID   int    `json:"id"`
	Text string `json:"text"`
}

func (a *app) textSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	t := a.load(q.Get("v"))
	if t == nil {
		http.Error(w, "unknown version", 400)
		return
	}
	from, _ := strconv.Atoi(q.Get("from"))
	to, _ := strconv.Atoi(q.Get("to"))
	if to == 0 {
		to = 66
	}
	most := 300
	if n, _ := strconv.Atoi(q.Get("max")); n > 0 {
		most = n
	}
	s := strings.TrimSpace(q.Get("q"))
	phrase := len(s) > 2 && s[0] == '"' && s[len(s)-1] == '"'
	want := words(s)
	out, total, books := []found{}, 0, map[int]int{}
	if len(want) > 0 {
		for _, id := range t.ids {
			if b := id / 1000000; b < from || b > to {
				continue
			}
			have := words(t.text[id])
			ok := true
			if phrase {
				ok = strings.Contains(" "+strings.Join(have, " ")+" ", " "+strings.Join(want, " ")+" ")
			} else {
				for _, x := range want {
					hit := false
					for _, h := range have {
						if h == x {
							hit = true
							break
						}
					}
					if !hit {
						ok = false
						break
					}
				}
			}
			if ok {
				total++
				books[id/1000000]++
				if len(out) < most {
					out = append(out, found{id, t.text[id]})
				}
			}
		}
	}
	send(w, map[string]any{"total": total, "results": out, "books": books})
}

// verses returns the text of verses given as id or first-last pairs.
func (a *app) verses(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	t := a.load(q.Get("v"))
	if t == nil {
		http.Error(w, "unknown version", 400)
		return
	}
	out := []found{}
	for i, p := range strings.Split(q.Get("ids"), ",") {
		if i >= 400 {
			break
		}
		x, y, two := strings.Cut(p, "-")
		id, _ := strconv.Atoi(x)
		end := id
		if two {
			end, _ = strconv.Atoi(y)
		}
		if id/1000 != end/1000 || end-id > 12 {
			end = min(id+4, id/1000*1000+999)
		}
		var s []string
		for ; id <= end; id++ {
			if v := t.text[id]; v != "" {
				s = append(s, v)
			}
		}
		id, _ = strconv.Atoi(x)
		out = append(out, found{id, strings.Join(s, " ")})
	}
	send(w, out)
}
