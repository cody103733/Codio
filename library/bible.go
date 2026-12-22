package library

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf16"
)

// Verses maps b*1000000 + c*1000 + v to plain text. Verse 0 is a psalm's title.
type Verses map[int]string

// bible collects verses from any file format.
type bible struct {
	name, abbr, rights string
	v                  Verses
	skipped            int     // verses outside the 66 books, or that could not be placed
	max                [][]int // verses per chapter, to know which chapters exist
	book               Lookup
}

func (x *bible) id(b, c, v int) int {
	if b < 1 || b > len(x.max) || c < 1 || c > len(x.max[b-1]) || v < 0 || v > 200 {
		return 0
	}
	return b*1000000 + c*1000 + v
}

// set stores a whole verse. The first copy wins, so a repeated record cannot double the text.
func (x *bible) set(b, c, v int, s string) {
	id := x.id(b, c, v)
	if s = tidy(s); s == "" {
		return
	}
	if id == 0 {
		x.skipped++
	} else if x.v[id] == "" {
		x.v[id] = s
	}
}

var (
	spaces    = regexp.MustCompile(`[\s\x{a0}]+`)
	beforeDot = regexp.MustCompile(` +([,.])`)
)

func tidy(s string) string {
	s = strings.NewReplacer("¶", " ", "\u200b", "", "\ufeff", "", "\u00ad", "").Replace(s)
	return beforeDot.ReplaceAllString(strings.TrimSpace(spaces.ReplaceAllString(s, " ")), "$1")
}

// decode turns a text file of any common encoding into a string.
func decode(b []byte) string {
	if len(b) > 1 && (b[0] == 0xff && b[1] == 0xfe || b[0] == 0xfe && b[1] == 0xff) {
		u := make([]uint16, 0, len(b)/2)
		for i := 2; i+1 < len(b); i += 2 {
			if b[0] == 0xff {
				u = append(u, uint16(b[i])|uint16(b[i+1])<<8)
			} else {
				u = append(u, uint16(b[i])<<8|uint16(b[i+1]))
			}
		}
		return string(utf16.Decode(u))
	}
	return strings.TrimPrefix(toUTF8(b, false), "\ufeff")
}

var errUnknown = errors.New("Lantern did not recognize a Bible in this file. It reads OSIS, Zefania, USFX, OpenSong, USFM, JSON, CSV and plain text files, SWORD modules, and MyBible, MySword or e-Sword Bibles")

// ReadBible reads a translation from a file, whatever common format it is in.
func ReadBible(name string, data []byte, verses [][]int, book Lookup) (*Pack, int, error) {
	x := &bible{v: Verses{}, max: verses, book: book}
	if err := x.read(data, 0); err != nil {
		return nil, 0, err
	}
	if len(x.v) == 0 {
		return nil, 0, errUnknown
	}
	if x.name == "" || strings.ContainsAny(x.name, "/\\") {
		x.name = regexp.MustCompile(`(?i)[._-](osis|usfx|usfm|zefania|bblx|bbli|bbl|mybible|xml)$`).ReplaceAllString(name, "")
		x.name = regexp.MustCompile(`(?i)[._-](osis|usfx|usfm|zefania|bblx|bbli|bbl|mybible)$`).ReplaceAllString(x.name, "")
	}
	if i := strings.LastIndex(x.abbr, "."); i >= 0 { // "en.kjv"
		x.abbr = x.abbr[i+1:]
	}
	if x.abbr = strings.TrimSpace(x.abbr); x.abbr == "" || len(x.abbr) > 10 || strings.Contains(x.abbr, "/") {
		x.abbr = shortName(x.name)
	}
	if x.abbr == strings.ToLower(x.abbr) {
		x.abbr = strings.ToUpper(x.abbr)
	}
	return x.pack(), x.skipped, nil
}

func (x *bible) pack() *Pack {
	p := &Pack{Meta: Meta{Kind: "bible", Name: cut(x.name, 120), Abbr: cut(x.abbr, 10), License: cut(tidy(x.rights), 600), Count: len(x.v)}, Verses: x.v}
	seen := map[int]bool{}
	for id := range x.v {
		if b := id / 1000000; !seen[b] {
			seen[b] = true
			p.Books = append(p.Books, b)
		}
	}
	sort.Ints(p.Books)
	return p
}

func cut(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return strings.TrimSpace(string(r[:n]))
	}
	return s
}

// shortName makes a label such as "NIV" from a full name or a file name.
func shortName(name string) string {
	if m := regexp.MustCompile(`\b[A-Z]{2,}\d{0,4}\b`).FindString(name); m != "" && m != "XML" {
		return m
	}
	ws := strings.FieldsFunc(name, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
	if len(ws) < 3 || len(ws) < 5 && name == strings.ToLower(name) {
		if len(ws) == 0 {
			return "Mine"
		}
		return ws[len(ws)-1]
	}
	s := ""
	for _, w := range ws {
		if r := []rune(w)[0]; unicode.IsUpper(r) {
			s += string(r)
		}
	}
	if len(s) < 2 {
		return ws[0]
	}
	return s
}

func (x *bible) read(data []byte, depth int) error {
	if bytes.HasPrefix(data, []byte("SQLite format 3\x00")) {
		return x.sqlite(data)
	}
	if bytes.HasPrefix(data, []byte("PK\x03\x04")) {
		if depth > 0 {
			return nil
		}
		f, err := ZipFiles(data)
		if err != nil {
			return errors.New("this zip file could not be opened: " + err.Error())
		}
		if f["meta-inf/container.xml"] != nil {
			return errors.New("e-books (EPUB) do not mark verses in a standard way, so Lantern cannot add them")
		}
		names := []string{}
		for n := range f {
			if !strings.Contains(n, "__macosx") && !strings.HasPrefix(path.Base(n), ".") {
				names = append(names, n)
			}
		}
		sort.Strings(names)
		var first error
		for _, n := range names {
			if err := x.read(f[n], depth+1); err != nil && first == nil {
				first = err
			}
		}
		if len(x.v) == 0 {
			return first
		}
		return nil
	}
	if bytes.HasPrefix(data, []byte("%PDF")) {
		return errors.New("PDF files do not mark verses, so Lantern cannot add them")
	}
	s := decode(data)
	head := strings.TrimSpace(s[:min(len(s), 4096)])
	if strings.ContainsRune(head, 0) {
		return errUnknown
	}
	switch {
	case head == "":
		return errUnknown
	case head[0] == '<':
		return x.xml(s)
	case head[0] == '{' || head[0] == '[' && !regexp.MustCompile(`^\[\d+:\d+\]`).MatchString(head):
		var v any
		if err := json.Unmarshal([]byte(s), &v); err != nil {
			return errors.New("this JSON file could not be read: " + err.Error())
		}
		if m, ok := v.(map[string]any); ok {
			for _, k := range []string{"translation", "version", "name", "title"} {
				if t, _ := m[k].(string); t != "" && x.name == "" {
					x.name = tidy(t)
				}
			}
			x.abbr, _ = m["abbreviation"].(string)
			x.rights, _ = m["copyright"].(string)
		}
		x.json(v, 0, 0)
		return nil
	case regexp.MustCompile(`(?m)^\s*\\id\s`).MatchString(head):
		x.usfm(s)
		return nil
	}
	if !x.csv(s) {
		x.text(s)
	}
	return nil
}

func leading(s string) int {
	s = strings.TrimSpace(s)
	i := 0
	for i < len(s) && i < 4 && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	n, err := strconv.Atoi(s[:i])
	if err != nil {
		return -1
	}
	return n
}

func (x *bible) bookOf(s string) int {
	if n, err := strconv.Atoi(strings.TrimSpace(s)); err == nil {
		return n
	}
	if strings.TrimSpace(s) == "" {
		return 0
	}
	return x.book(s)
}

// ---------- XML: OSIS, Zefania, USFX, OpenSong and look-alikes

var (
	skipTags  = set("note f x fe h id ide header title caption toc information prolog remark xref s ms mr r sr mt cl cp vp figure fig rdg languagecode")
	blockTags = set("l lg p q lb br b div row cell table li item")
	headStyle = regexp.MustCompile(`^(mt|ms|mr|s|r|sr|sp|cl|cd|i[a-z]+|h|toc|rem|qa)\d?$`)
)

func set(s string) map[string]bool {
	m := map[string]bool{}
	for _, w := range strings.Fields(s) {
		m[w] = true
	}
	return m
}

func (x *bible) xml(s string) error {
	d := xml.NewDecoder(strings.NewReader(s))
	d.Strict = false
	d.Entity = xml.HTMLEntity
	d.CharsetReader = func(_ string, r io.Reader) (io.Reader, error) { return r, nil }
	b, c, v, open, canon := 0, 0, 0, false, false
	root, depth, skip, verseAt, canonAt := "", 0, 0, 0, 0
	meta := ""
	text := map[int]*strings.Builder{}
	add := func(t string) {
		id := 0
		if canon {
			id = x.id(b, c, 0)
		} else if open {
			id = x.id(b, c, v)
		}
		if id > 0 {
			if text[id] == nil {
				text[id] = &strings.Builder{}
			}
			text[id].WriteString(t)
		}
	}
	start := func(milestone bool) {
		open = true
		verseAt = 0
		if !milestone {
			verseAt = depth
		}
		if x.id(b, c, v) == 0 {
			x.skipped++
		}
	}
	for {
		t, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			if len(text) == 0 {
				return errors.New("this XML file is damaged: " + err.Error())
			}
			return fmt.Errorf("this XML file is damaged after %d verses, so nothing was added: %w", len(text), err)
		}
		switch t := t.(type) {
		case xml.StartElement:
			depth++
			n := strings.ToLower(t.Name.Local)
			at := map[string]string{}
			for _, a := range t.Attr {
				at[strings.ToLower(a.Name.Local)] = a.Value
			}
			get := func(ks ...string) string {
				for _, k := range ks {
					if at[k] != "" {
						return at[k]
					}
				}
				return ""
			}
			if root == "" {
				root = n
				if n == "html" {
					return errUnknown
				}
				if r := get("biblename", "name", "translation"); r != "" {
					x.name = tidy(r)
				}
				x.abbr = get("abbreviation", "abbrev")
			}
			if n == "osistext" && len(get("osisidwork")) > 0 {
				x.abbr = strings.TrimPrefix(get("osisidwork"), "Bible.")
			}
			meta = n
			if skip > 0 {
				continue
			}
			style := get("sfm", "style")
			if n == "title" && at["canonical"] == "true" || n == "d" && root == "usfx" || n == "p" && style == "d" {
				// A psalm's title stands before verse 1; the same tag later on is part of the verse.
				if !open {
					canon, canonAt = true, depth
				}
				continue
			}
			if skipTags[n] && !(n == "s" && root != "usfx") || n == "p" && root == "usfx" && headStyle.MatchString(style) {
				skip = depth
				continue
			}
			switch {
			case n == "biblebook" || n == "book" || n == "b" && root == "bible":
				b, c, open = x.bookOf(get("bnumber", "number")), 0, false
				if b == 0 {
					b = x.bookOf(get("id", "bname", "name", "n", "bsname", "abbrev", "code"))
				}
				if b == 0 {
					b = -1
				}
				continue
			case n == "chapter" || n == "c":
				if at["eid"] != "" {
					open = false
					continue
				}
				if o := strings.Split(get("osisid", "osisref"), "."); len(o) > 1 && x.book(o[len(o)-2]) > 0 {
					b, c = x.book(o[len(o)-2]), leading(o[len(o)-1])
				} else if k := leading(get("cnumber", "number", "n", "id", "name")); k > 0 {
					c = k
				}
				open = false
				continue
			case n == "ve", n == "verse" && at["eid"] != "":
				open = false
				continue
			case n == "verse" || n == "vers" || n == "v":
				if id := strings.Fields(at["osisid"]); len(id) > 0 {
					o := strings.Split(id[0][strings.LastIndex(id[0], ":")+1:], ".")
					if len(o) >= 3 {
						if b = x.book(o[0]); b == 0 {
							b = -1
						}
						c, v = leading(o[1]), leading(o[2])
					}
				} else {
					v = leading(get("vnumber", "number", "n", "id", "name"))
				}
				start(at["sid"] != "" || root == "usfx")
				continue
			}
			if n == "q" && (at["sid"] != "" || at["eid"] != "") {
				add(at["marker"])
			} else if blockTags[n] {
				add(" ")
			}
		case xml.EndElement:
			n := strings.ToLower(t.Name.Local)
			switch depth {
			case skip:
				skip = 0
			case canonAt:
				canon, canonAt = false, 0
			case verseAt:
				open, verseAt = false, 0
			}
			if skip == 0 && blockTags[n] {
				add(" ")
			}
			depth--
			meta = ""
		case xml.CharData:
			if skip == 0 {
				add(string(t))
			}
			if b == 0 && len(text) == 0 {
				if s := tidy(string(t)); s != "" {
					switch meta {
					case "title":
						if x.name == "" {
							x.name = s
						}
					case "identifier":
						if x.abbr == "" && len(s) < 11 {
							x.abbr = s
						}
					case "rights", "copyright":
						if x.rights == "" {
							x.rights = s
						}
					}
				}
			}
		}
	}
	for id, t := range text {
		x.set(id/1000000, id/1000%1000, id%1000, t.String())
	}
	return nil
}

// ---------- JSON

var (
	bookKeys    = []string{"bookname", "book", "booknr", "booknumber", "bookid", "b", "bookabbreviation"}
	chapterKeys = []string{"chapter", "chapternumber", "chapternr", "chapterid", "c", "number", "nr", "id"}
	verseKeys   = []string{"verse", "versenumber", "versenr", "v", "verseid", "number", "nr"}
	textKeys    = []string{"text", "t", "content", "scripture", "versetext", "value"}
	refText     = regexp.MustCompile(`^(.*?\p{L})\.?\s*(\d{1,3})\s*[:.]\s*(\d{1,3})$`)
)

func str(v any) string {
	switch v := v.(type) {
	case string:
		return v
	case float64:
		return strconv.Itoa(int(v))
	case []any:
		var s []string
		for _, e := range v {
			s = append(s, str(e))
		}
		return strings.Join(s, " ")
	case map[string]any:
		return str(v["text"])
	}
	return ""
}

func pick(m map[string]any, keys []string) string {
	for _, k := range keys {
		if s, ok := m[k]; ok {
			switch s.(type) {
			case string, float64:
				return str(s)
			}
		}
	}
	return ""
}

func (x *bible) json(n any, b, c int) {
	switch n := n.(type) {
	case map[string]any:
		m := map[string]any{}
		for k, v := range n {
			m[strings.ToLower(strings.NewReplacer("_", "", "-", "", " ", "").Replace(k))] = v
		}
		if k := pick(m, []string{"bookname"}); k != "" && x.bookOf(k) > 0 {
			b = x.bookOf(k)
		} else if k := pick(m, bookKeys); k != "" && x.bookOf(k) > 0 {
			b = x.bookOf(k)
		}
		kids := func(keys ...string) any {
			for _, k := range keys {
				switch m[k].(type) {
				case []any, map[string]any:
					return m[k]
				}
			}
			return nil
		}
		if k := kids("chapters"); k != nil {
			if nb := x.bookOf(pick(m, []string{"name", "bookname", "title"})); nb > 0 {
				b = nb
			} else if nb := x.bookOf(pick(m, []string{"abbrev", "abbreviation", "id", "code", "number", "nr"})); nb > 0 {
				b = nb
			}
			x.json(k, b, 0)
			return
		}
		if k := kids("verses"); k != nil {
			if nc := leading(pick(m, chapterKeys)); nc > 0 {
				c = nc
			}
			x.json(k, b, c)
			return
		}
		if t, ok := first(m, textKeys); ok {
			vs, cs := leading(pick(m, verseKeys)), leading(pick(m, []string{"chapter", "chapternumber", "chapternr", "chapterid", "c"}))
			if cs > 0 {
				c = cs
			}
			if r := refText.FindStringSubmatch(pick(m, []string{"reference", "ref", "citation", "verse", "name"})); r != nil && (vs < 0 || b == 0) {
				b, c, vs = x.bookOf(r[1]), leading(r[2]), leading(r[3])
			}
			if vs >= 0 {
				x.set(b, c, vs, cleanVerse(str(t)))
				return
			}
		}
		for k, v := range n {
			num, err := strconv.Atoi(strings.TrimSpace(k))
			s, isText := v.(string)
			switch r := refText.FindStringSubmatch(k); {
			case isText && r != nil && x.book(r[1]) > 0:
				x.set(x.book(r[1]), leading(r[2]), leading(r[3]), cleanVerse(s))
			case err == nil && isText && b > 0 && c > 0:
				x.set(b, c, num, cleanVerse(s))
			case err == nil && !isText && b > 0 && c == 0:
				x.json(v, b, num)
			case err == nil && !isText && b > 0:
				x.json(map[string]any{"verse": float64(num), "text": str(v)}, b, c)
			case err == nil && !isText && b == 0:
				x.json(v, num, 0)
			case !isText && b == 0 && x.book(k) > 0:
				x.json(v, x.book(k), 0)
			case !isText:
				x.json(v, b, c)
			}
		}
	case []any:
		if len(n) >= 4 && len(n) <= 6 { // a table row: [id,] book, chapter, verse, text
			if t, ok := n[len(n)-1].(string); ok {
				_, isNum := n[len(n)-2].(float64)
				_, isNum2 := n[len(n)-3].(float64)
				if isNum && isNum2 {
					x.set(x.bookOf(str(n[len(n)-4])), int(n[len(n)-3].(float64)), int(n[len(n)-2].(float64)), cleanVerse(t))
					return
				}
			}
		}
		for i, v := range n {
			switch t := v.(type) {
			case string:
				if b > 0 && c > 0 {
					x.set(b, c, i+1, cleanVerse(t))
				}
			case []any:
				if b > 0 && c == 0 {
					x.json(t, b, i+1)
				} else if b == 0 && len(n) == 66 {
					x.json(t, i+1, 0)
				} else {
					x.json(t, b, c)
				}
			case map[string]any:
				before := b
				if b == 0 && len(n) == 66 {
					before = i + 1 // book names may be in another language
				}
				nc := c
				if b > 0 && c == 0 && t["verses"] != nil {
					nc = i + 1
				}
				x.json(t, before, nc)
			}
		}
	}
}

func first(m map[string]any, keys []string) (any, bool) {
	for _, k := range keys {
		switch v := m[k].(type) {
		case string:
			return v, true
		case []any:
			return v, true
		}
	}
	return nil, false
}

// ---------- tables

func (x *bible) csv(s string) bool {
	line, _, _ := strings.Cut(strings.TrimSpace(s), "\n")
	sep := ','
	for _, r := range "\t|;" {
		if strings.Count(line, string(r)) >= 3 || r == '\t' && strings.Count(line, "\t") >= 1 {
			sep = r
			break
		}
	}
	r := csv.NewReader(strings.NewReader(s))
	r.Comma, r.LazyQuotes, r.FieldsPerRecord, r.ReuseRecord = sep, true, -1, true
	bi, ci, vi, ti := -1, -1, -1, -1
	rows, good := 0, 0
	for {
		f, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return good > 0
		}
		rows++
		if rows == 1 {
			for i, h := range f {
				h = strings.ToLower(strings.NewReplacer("_", "", " ", "").Replace(h))
				switch {
				case bi < 0 && (h == "b" || h == "book" || h == "bookname" || h == "booknumber" || h == "bookid"):
					bi = i
				case ci < 0 && (h == "c" || h == "chapter" || h == "chapternumber"):
					ci = i
				case vi < 0 && (h == "v" || h == "verse" || h == "versenumber"):
					vi = i
				case ti < 0 && in(textKeys, h):
					ti = i
				}
			}
			if bi >= 0 && ci >= 0 && vi >= 0 && ti >= 0 {
				continue
			}
			bi = -1
		}
		B, C, V, T := bi, ci, vi, ti
		if bi < 0 { // no headings: find chapter, verse, text side by side
			for i := 1; i+2 < len(f); i++ {
				if number(f[i]) && number(f[i+1]) && !number(f[i+2]) && x.bookOf(f[i-1]) > 0 {
					B, C, V, T = i-1, i, i+1, i+2
				}
			}
			if B < 0 {
				if rows > 20 && good == 0 {
					return false
				}
				continue
			}
		}
		if max(B, C, V, T) >= len(f) || leading(f[C]) < 1 || leading(f[V]) < 0 {
			continue
		}
		t := f[T]
		if T == len(f)-2 && bi < 0 || sep != ',' && T < len(f)-1 && bi < 0 {
			t = strings.Join(f[T:], string(sep))
		}
		good++
		x.set(x.bookOf(f[B]), leading(f[C]), leading(f[V]), cleanVerse(t))
	}
	return good > 0
}

func number(s string) bool {
	_, err := strconv.Atoi(strings.TrimSpace(s))
	return err == nil
}

func in(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}

// ---------- plain text

var (
	fullLine   = regexp.MustCompile(`^[\W_]*((?:[1-3]|I{1,3})?\s*\p{L}[\p{L}. ]*?)\.?\s*(\d{1,3})\s*[:.]\s*(\d{1,3})(?:\D|$)`)
	shortLine  = regexp.MustCompile(`^[\W_]*(\d{1,3}):(\d{1,3})(?:\D|$)`)
	numberLine = regexp.MustCompile(`^[\W_]*(\d{1,3})[\]\).*\s]`)
	headLine   = regexp.MustCompile(`^[#=*\s]*(.*?\p{L}[\p{L}. ]*?)\s*(\d{1,3})?[#=*:\s]*$`)
	mdMarks    = regexp.MustCompile(`^[\]\)*\s:|,;–—-]+`)
)

// IsBibleText tells a translation from a commentary: nearly every line is a verse.
func IsBibleText(data []byte, verses [][]int, book Lookup) bool {
	x := &bible{v: Verses{}, max: verses, book: book}
	s := decode(data)
	if !x.csv(s) {
		x.text(s)
	}
	lines := 0
	for _, l := range strings.Split(s, "\n") {
		if strings.TrimSpace(l) != "" {
			lines++
		}
	}
	return len(x.v) >= 20 && len(x.v)*10 >= lines*8
}

func (x *bible) text(s string) {
	b, c, v, last := 0, 0, 0, 0
	var cur strings.Builder
	flush := func() {
		t := cur.String()
		for v > 0 { // some files run several verses together: "... earth. 1:2 And ..."
			mark := fmt.Sprintf(" %d:%d ", c, v+1)
			i := strings.Index(t, mark)
			if i < 0 {
				x.set(b, c, v, t)
				last = v
				break
			}
			x.set(b, c, v, t[:i])
			t = t[i+len(mark):]
			v++
		}
		cur.Reset()
		v = 0
	}
	verse := func(nb, nc, nv int, t string) {
		flush()
		b, c, v, last = nb, nc, nv, nv
		t = mdMarks.ReplaceAllString(t, "")
		cur.WriteString(t)
	}
	for _, l := range strings.Split(strings.ReplaceAll(s, "\r", "\n"), "\n") {
		l = strings.TrimSpace(l)
		if l == "" {
			continue
		}
		if m := shortLine.FindStringSubmatchIndex(l); m != nil {
			nc, nv := leading(l[m[2]:m[3]]), leading(l[m[4]:m[5]])
			if nc == 1 && nv == 1 && last > 0 && b > 0 && (c > 1 || last > 1) {
				b = -1 // a new book began without a name Lantern knows
			}
			verse(b, nc, nv, l[m[5]:])
			continue
		}
		if m := fullLine.FindStringSubmatchIndex(l); m != nil {
			if nb := x.book(l[m[2]:m[3]]); nb > 0 {
				verse(nb, leading(l[m[4]:m[5]]), leading(l[m[6]:m[7]]), l[m[7]:])
				continue
			}
		}
		if m := headLine.FindStringSubmatch(l); m != nil && len(l) < 50 {
			name := strings.TrimSpace(m[1])
			if nb := x.book(name); nb > 0 && len(name) > 2 {
				flush()
				b, c, last = nb, max(leading(m[2]), 0), 0
				continue
			}
			if k := strings.ToLower(name); (k == "chapter" || k == "psalm") && m[2] != "" {
				flush()
				c, last = leading(m[2]), 0
				continue
			}
		}
		if m := numberLine.FindStringSubmatchIndex(l); m != nil && c > 0 && leading(l[m[2]:m[3]]) == last+1 {
			verse(b, c, last+1, l[m[3]:])
			continue
		}
		if l[0] == '#' {
			if x.name == "" && b == 0 {
				x.name = strings.Trim(l, "# ")
			}
			flush()
			continue
		}
		if v > 0 {
			cur.WriteString(" " + l)
		}
	}
	flush()
}

// ---------- USFM

var (
	usfmNotes  = regexp.MustCompile(`(?s)\\(f|fe|x|ef|rq|fig|va|vp)\s.*?\\(f|fe|x|ef|rq|fig|va|vp)\*`)
	usfmWord   = regexp.MustCompile(`(\\\+?\w+\s[^\\|]*)\|[^\\]*(\\\+?\w+\*)`)
	usfmMarker = regexp.MustCompile(`\\(\+?[a-z]+)(\d*)(\*|[ \t]?)`)
)

func (x *bible) usfm(s string) {
	s = strings.ReplaceAll(s, "\r", "")
	s = usfmWord.ReplaceAllString(usfmNotes.ReplaceAllString(s, ""), "$1$2")
	b, c, v, drop := 0, 0, -1, true
	var cur strings.Builder
	flush := func() {
		if v >= 0 {
			x.set(b, c, v, strings.ReplaceAll(cur.String(), "~", " "))
		}
		cur.Reset()
	}
	at := 0
	text := func(t string) {
		if !drop {
			cur.WriteString(t)
		}
	}
	for _, m := range usfmMarker.FindAllStringSubmatchIndex(s, -1) {
		if m[0] < at {
			continue
		}
		text(s[at:m[0]])
		at = m[1]
		tag, end := s[m[2]:m[3]], s[m[6]:m[7]] == "*"
		word := func() string { // the marker's own value
			rest := s[at:]
			i := strings.IndexAny(rest, " \n\\")
			if i < 0 {
				i = len(rest)
			}
			at += i
			return rest[:i]
		}
		switch {
		case end:
		case tag == "id":
			flush()
			b, c, v, drop = x.book(word()), 0, -1, true
			if b == 0 {
				b = -1
			}
		case tag == "c":
			flush()
			c, v, drop = leading(word()), -1, true
		case tag == "v":
			flush()
			v, drop = max(leading(word()), 0), false
			if v == 0 {
				v, drop = -1, true
			}
		case tag == "d":
			if v < 0 && c > 0 {
				v, drop = 0, false
			}
		case headStyle.MatchString(tag) || in([]string{"ide", "rem", "sts", "usfm"}, tag):
			drop = true
		case len(tag) > 0 && in([]string{"p", "m", "q", "qr", "qc", "qm", "pi", "mi", "nb", "li", "b", "pm", "pmo", "pmc", "pmr", "pc", "tr", "tc"}, tag):
			drop = v < 0
			if v == 0 {
				flush()
				v, drop = -1, true
			}
			text(" ")
		}
	}
	text(s[at:])
	flush()
}

// ---------- markup inside one verse: SWORD, MyBible, MySword, e-Sword

var (
	psalmTitle = regexp.MustCompile(`(?s)<title\b[^>]*canonical="true"[^>]*>(.*?)</title>`)
	dropParts  = regexp.MustCompile(`(?s)<note\b[^>]*/>|<note\b.*?</note>|<title\b.*?</title>|<RF\b.*?<Rf>|<TS\d?>.*?<Ts\d?>|<S>.*?</S>|<m>.*?</m>|<f>.*?</f>|<n>.*?</n>|<h>.*?</h>|<sup\b.*?</sup>|<script\b.*?</script>|<style\b.*?</style>`)
	markers    = regexp.MustCompile(`<q\b[^>]*\bmarker="([^"]*)"[^>]*>`)
	breaks     = regexp.MustCompile(`(?i)<(/?(l|lg|p|lb|br|div|t|pb)\b|CM|CI|CL|PI|PF)[^>]*>`)
	anyTag     = regexp.MustCompile(`</?[A-Za-z!][^<>]*>`)
	rtfSuper   = regexp.MustCompile(`\{\\super[^{}]*\}|\\super [^\\{}]*\\nosupersub`)
	rtfByte    = regexp.MustCompile(`\\'([0-9a-fA-F]{2})`)
	rtfRune    = regexp.MustCompile(`\\u(-?\d+) ?\??`)
	rtfWord    = regexp.MustCompile(`\\([a-z]+)-?\d* ?|[{}]`)
)

func cleanVerse(s string) string {
	if strings.Contains(s, `\`) && rtfWord.MatchString(s) {
		s = rtfSuper.ReplaceAllString(s, "")
		s = rtfByte.ReplaceAllStringFunc(s, func(m string) string {
			n, _ := strconv.ParseUint(m[2:], 16, 8)
			return toUTF8([]byte{byte(n)}, false)
		})
		s = rtfRune.ReplaceAllStringFunc(s, func(m string) string {
			n, _ := strconv.Atoi(rtfRune.FindStringSubmatch(m)[1])
			return string(rune(uint16(n)))
		})
		s = rtfWord.ReplaceAllStringFunc(s, func(m string) string {
			if strings.HasPrefix(m, `\par`) || strings.HasPrefix(m, `\line`) {
				return " "
			}
			return ""
		})
	}
	if strings.Contains(s, "<") {
		s = dropParts.ReplaceAllString(s, "")
		s = markers.ReplaceAllString(s, "$1")
		s = breaks.ReplaceAllString(s, " ")
		s = anyTag.ReplaceAllString(s, "")
	}
	return html.UnescapeString(s)
}

// setModule stores one entry of a SWORD Bible, moving a psalm's title to verse 0.
func (x *bible) setModule(b, c, v int, raw string) {
	if m := psalmTitle.FindStringSubmatch(raw); m != nil && v <= 1 {
		x.set(b, c, 0, cleanVerse(m[1]))
	}
	if v > 0 {
		x.set(b, c, v, cleanVerse(raw))
	}
}
