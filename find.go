package main

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"sync"
)

// token is one Hebrew or Greek word: its Strong's number (Greek plus 20000),
// its grammar row and its place in the verse.
type token struct {
	strong, form uint16
	at           uint8
}

type tokenVerse struct {
	id   int
	toks []token
}

type wordIndex struct {
	once   sync.Once
	err    error
	verses []tokenVerse
	tags   map[string]int
	forms  []map[int]bool
}

func (a *app) loadWords() (*wordIndex, error) {
	x := &a.words
	x.once.Do(func() {
		var t struct {
			Tags  []string
			Forms [][]int
		}
		if x.err = a.read("tags.json", &t); x.err != nil {
			return
		}
		x.tags = map[string]int{}
		for i, n := range t.Tags {
			x.tags[n] = i
		}
		for _, f := range t.Forms {
			m := map[int]bool{}
			for _, n := range f {
				m[n] = true
			}
			x.forms = append(x.forms, m)
		}
		r, err := a.files["tokens.bin"].Open()
		if err != nil {
			x.err = err
			return
		}
		defer r.Close()
		b, err := io.ReadAll(r)
		if err != nil {
			x.err = err
			return
		}
		le := binary.LittleEndian
		for len(b) >= 6 {
			v := tokenVerse{id: int(le.Uint32(b))}
			n := int(le.Uint16(b[4:]))
			b = b[6:]
			for i := 0; i < n && len(b) >= 5; i++ {
				v.toks = append(v.toks, token{le.Uint16(b), le.Uint16(b[2:]), b[4]})
				b = b[5:]
			}
			x.verses = append(x.verses, v)
		}
	})
	return x, x.err
}

var strongCode = regexp.MustCompile(`^([HG])(\d{1,5})$`)

func strongNo(s string) (uint16, bool) {
	m := strongCode.FindStringSubmatch(s)
	if m == nil {
		return 0, false
	}
	n, _ := strconv.Atoi(m[2])
	if m[1] == "G" {
		n += 20000
	}
	return uint16(n), n < 65536
}

type findTerm struct {
	Words   []string // Strong's numbers, any of them. Empty means any word.
	Grammar []string // all of them
	Not     bool     // the verse must not have it
	strongs map[uint16]bool
	tags    []int
}

func (t *findTerm) fits(x *wordIndex, k token) bool {
	if len(t.strongs) > 0 && !t.strongs[k.strong] {
		return false
	}
	for _, g := range t.tags {
		if !x.forms[k.form][g] {
			return false
		}
	}
	return true
}

// match finds a set of words, one for each term, that keep within the distance
// and order asked for. Every word that belongs to such a set is marked.
func match(at [][]int, near int, ordered bool, mark map[int]bool, chosen []int) bool {
	k := len(chosen)
	if k == len(at) {
		for _, i := range chosen {
			mark[i] = true
		}
		return true
	}
	hit := false
	for _, i := range at[k] {
		ok := true
		lo, hi := i, i
		for _, j := range chosen {
			ok = ok && i != j
			lo, hi = min(lo, j), max(hi, j)
		}
		if !ok || ordered && k > 0 && i < chosen[k-1] || near > 0 && k > 0 && hi-lo > near {
			continue
		}
		if match(at, near, ordered, mark, append(chosen, i)) {
			hit = true
		}
	}
	return hit
}

func (a *app) findWords(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Terms    []findTerm
		Near     int
		Ordered  bool
		From, To int // verse ids
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&in); err != nil || len(in.Terms) == 0 || len(in.Terms) > 4 {
		fail(w, 400, errors.New("choose at least one word or form"))
		return
	}
	x, err := a.loadWords()
	if err != nil {
		fail(w, 500, errors.New("the word index is missing from the data folder"))
		return
	}
	var want, never []*findTerm
	for i := range in.Terms {
		t := &in.Terms[i]
		t.strongs = map[uint16]bool{}
		for _, s := range t.Words {
			n, ok := strongNo(s)
			if !ok {
				fail(w, 400, errors.New("unknown word "+s))
				return
			}
			t.strongs[n] = true
		}
		for _, g := range t.Grammar {
			n, ok := x.tags[g]
			if !ok {
				fail(w, 400, errors.New("unknown form "+g))
				return
			}
			t.tags = append(t.tags, n)
		}
		if len(t.strongs)+len(t.tags) == 0 {
			fail(w, 400, errors.New("each line needs a word or a form"))
			return
		}
		if t.Not {
			never = append(never, t)
		} else {
			want = append(want, t)
		}
	}
	if len(want) > 3 {
		fail(w, 400, errors.New("three lines to find is the most that fits one search"))
		return
	}
	if len(want) == 0 {
		fail(w, 400, errors.New("at least one line must be something to find"))
		return
	}
	type result struct {
		ID int   `json:"id"`
		At []int `json:"at"`
	}
	out, verses, total := []result{}, 0, 0
	books, lemmas := map[int]int{}, map[uint16]int{}
	at := make([][]int, len(want))
verse:
	for _, v := range x.verses {
		if v.id < in.From || in.To > 0 && v.id > in.To {
			continue
		}
		for i := range at {
			at[i] = at[i][:0]
		}
		for i, k := range v.toks {
			for _, t := range never {
				if t.fits(x, k) {
					continue verse
				}
			}
			for n, t := range want {
				if t.fits(x, k) {
					at[n] = append(at[n], i)
				}
			}
		}
		for i := range at {
			if len(at[i]) == 0 {
				continue verse
			}
		}
		mark := map[int]bool{}
		if !match(at, in.Near, in.Ordered, mark, make([]int, 0, 4)) {
			continue
		}
		verses++
		books[v.id/1000000]++
		res := result{ID: v.id}
		for i, k := range v.toks {
			if mark[i] {
				res.At = append(res.At, int(k.at))
				if want[0].fits(x, k) {
					total++
					lemmas[k.strong]++
				}
			}
		}
		if len(out) < 2000 {
			out = append(out, res)
		}
	}
	names := map[string]int{}
	for s, n := range lemmas {
		if s >= 20000 {
			names["G"+strconv.Itoa(int(s)-20000)] = n
		} else {
			names["H"+strconv.Itoa(int(s))] = n
		}
	}
	send(w, map[string]any{"verses": verses, "uses": total, "results": out, "books": books, "words": names})
}
