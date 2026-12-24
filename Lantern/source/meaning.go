package main

import (
	"encoding/binary"
	"errors"
	"io"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"
)

// Search by meaning. tools/meaning.py gave every verse of the Berean Standard Bible, and every word
// a person might type, a place in the same space of meaning. A question goes where its words point,
// and the nearest verses are the answer. Nothing leaves the device and no AI runs here.
type meaningIndex struct {
	once  sync.Once
	err   error
	dim   int
	word  map[string]int
	size  []float32 // how large each row of words is
	words []int8
	ids   []int
	verse []int8
	long  []float32 // the length of each row of verse
}

func (a *app) readBytes(name string) ([]byte, error) {
	f := a.files[name]
	if f == nil {
		return nil, errors.New("search by meaning is missing from Lantern's data folder")
	}
	r, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer r.Close()
	return io.ReadAll(r)
}

// halves reads two numbers from -7 to 7 out of each byte.
func halves(b []byte) []int8 {
	out := make([]int8, 0, 2*len(b))
	for _, x := range b {
		out = append(out, int8(x&15)-8, int8(x>>4)-8)
	}
	return out
}

func (a *app) meanings() (*meaningIndex, error) {
	m := &a.meaning
	m.once.Do(func() {
		var list, words, verses []byte
		for _, x := range []struct {
			name string
			to   *[]byte
		}{{"meaning/words.txt", &list}, {"meaning/words.bin", &words}, {"meaning/verses.bin", &verses}} {
			if *x.to, m.err = a.readBytes(x.name); m.err != nil {
				return
			}
		}
		// each file begins with the number of rows and of columns
		n, dim := int(binary.LittleEndian.Uint32(words)), int(binary.LittleEndian.Uint32(words[4:]))
		nv := int(binary.LittleEndian.Uint32(verses))
		if dim%2 != 0 || len(words) != 8+4*n+n*dim/2 || len(verses) != 8+4*nv+nv*dim/2 {
			m.err = errors.New("the data for search by meaning is damaged")
			return
		}
		m.dim, m.word = dim, make(map[string]int, n)
		for i, w := range strings.Split(strings.TrimSuffix(string(list), "\n"), "\n") {
			m.word[w] = i
		}
		for i := range n {
			m.size = append(m.size, math.Float32frombits(binary.LittleEndian.Uint32(words[8+4*i:])))
		}
		for i := range nv {
			m.ids = append(m.ids, int(binary.LittleEndian.Uint32(verses[8+4*i:])))
		}
		m.words, m.verse = halves(words[8+4*n:]), halves(verses[8+4*nv:])
		for i := range nv {
			var sum float64
			for _, x := range m.verse[i*dim : (i+1)*dim] {
				sum += float64(x) * float64(x)
			}
			m.long = append(m.long, float32(max(math.Sqrt(sum), 1)))
		}
	})
	return m, m.err
}

// pieces splits a question into known words, and unknown words into known parts.
// The interface has already taken the accents off their letters.
func (m *meaningIndex) pieces(q string) []int {
	q = strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Mn, r) {
			return -1
		}
		return r
	}, strings.ToLower(q))
	var out []int
	for _, w := range strings.FieldsFunc(q, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		if i, ok := m.word[w]; ok {
			out = append(out, i)
			continue
		}
		var parts []int
		for at := 0; at < len(w); {
			end, pre := len(w), ""
			if at > 0 {
				pre = "##"
			}
			for ; end > at; end-- {
				if end < len(w) && !utf8.RuneStart(w[end]) {
					continue
				}
				if i, ok := m.word[pre+w[at:end]]; ok {
					parts = append(parts, i)
					break
				}
			}
			if end == at {
				parts = nil
				break
			}
			at = end
		}
		out = append(out, parts...)
	}
	return out
}

func (m *meaningIndex) place(q string) []float32 {
	v, sum := make([]float32, m.dim), 0.0
	for _, i := range m.pieces(q) {
		for k, x := range m.words[i*m.dim : (i+1)*m.dim] {
			v[k] += m.size[i] * float32(x)
		}
	}
	for _, x := range v {
		sum += float64(x) * float64(x)
	}
	if sum == 0 {
		return nil
	}
	for k := range v {
		v[k] /= float32(math.Sqrt(sum))
	}
	return v
}

type passage struct {
	ID    int     `json:"id"`
	End   int     `json:"end"`
	Text  string  `json:"text"`
	Score float32 `json:"score"`
}

func (a *app) meaningSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	m, err := a.meanings()
	if err != nil {
		fail(w, 500, err)
		return
	}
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
	var v []float32
	skip := 0
	if id, _ := strconv.Atoi(q.Get("like")); id > 0 { // more like this verse
		i := sort.SearchInts(m.ids, id)
		if i < len(m.ids) && m.ids[i] == id {
			skip = id
			for _, x := range m.verse[i*m.dim : (i+1)*m.dim] {
				v = append(v, float32(x)/m.long[i])
			}
		}
	} else {
		v = m.place(q.Get("q"))
	}
	send(w, m.nearest(v, from, to, skip, t))
}

// nearest lists the best passages, joining verses that stand next to each other.
func (m *meaningIndex) nearest(v []float32, from, to, skip int, t *verseText) []passage {
	out := []passage{}
	if v == nil {
		return out
	}
	type near struct {
		id    int
		score float32
	}
	all := make([]near, 0, len(m.ids))
	for i, id := range m.ids {
		if b := id / 1000000; b < from || b > to || id == skip {
			continue
		}
		var s float32
		for k, x := range m.verse[i*m.dim : (i+1)*m.dim] {
			s += v[k] * float32(x)
		}
		all = append(all, near{id, s / m.long[i]})
	}
	sort.Slice(all, func(i, j int) bool { return all[i].score > all[j].score })
	for _, x := range all[:min(len(all), 90)] {
		joined := false
		for i := range out {
			p := &out[i]
			if (x.id == p.End+1 || x.id == p.ID-1) && p.End-p.ID < 3 {
				p.ID, p.End, joined = min(p.ID, x.id), max(p.End, x.id), true
				break
			}
		}
		if !joined && len(out) < 60 {
			out = append(out, passage{ID: x.id, End: x.id, Score: x.score})
		}
	}
	kept := out[:0]
	for _, p := range out {
		var s []string
		for id := p.ID; id <= p.End; id++ {
			if x := t.text[id]; x != "" {
				s = append(s, x)
			}
		}
		if p.Text = strings.Join(s, " "); p.Text != "" {
			kept = append(kept, p)
		}
	}
	return kept
}
