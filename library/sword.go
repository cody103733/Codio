// Package library reads SWORD modules and plain-text commentaries and stores
// them as "packs": a zip with meta.json plus one small JSON file per chapter.
package library

import (
	"archive/zip"
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Files is a flat view of a module: slash path to content.
type Files map[string][]byte

type Meta struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Abbr    string `json:"abbr,omitempty"`
	Kind    string `json:"kind"` // commentary, dictionary, bible or book
	About   string `json:"about,omitempty"`
	License string `json:"license,omitempty"`
	User    bool   `json:"user,omitempty"`
	Books   []int  `json:"books,omitempty"`
	Count   int    `json:"count"`
}

// Entry covers verses From..To of one chapter; verse 0 is the introduction.
type Entry struct {
	From int
	To   int
	HTML string
}

func (e Entry) MarshalJSON() ([]byte, error) { return marshal([]any{e.From, e.To, e.HTML}) }
func (e *Entry) UnmarshalJSON(b []byte) error {
	var raw []json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	if len(raw) != 3 {
		return errors.New("bad entry")
	}
	return errors.Join(json.Unmarshal(raw[0], &e.From), json.Unmarshal(raw[1], &e.To), json.Unmarshal(raw[2], &e.HTML))
}

func marshal(v any) ([]byte, error) {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	err := e.Encode(v)
	return bytes.TrimSpace(b.Bytes()), err
}

const maxUnpacked = 400 << 20

func ZipFiles(data []byte) (Files, error) {
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, err
	}
	out, total := Files{}, int64(0)
	for _, f := range z.File {
		if f.FileInfo().IsDir() {
			continue
		}
		r, err := f.Open()
		if err != nil {
			return nil, err
		}
		b, err := io.ReadAll(io.LimitReader(r, maxUnpacked-total+1))
		r.Close()
		if err != nil {
			return nil, err
		}
		if total += int64(len(b)); total > maxUnpacked {
			return nil, errors.New("the file is too large once unpacked")
		}
		out[strings.ToLower(strings.TrimPrefix(path.Clean("/"+strings.ReplaceAll(f.Name, "\\", "/")), "/"))] = b
	}
	return out, nil
}

func DirFiles(root string) (Files, error) {
	out := Files{}
	err := filepath.Walk(root, func(p string, i os.FileInfo, err error) error {
		if err != nil || i.IsDir() {
			return err
		}
		b, err := os.ReadFile(p)
		rel, _ := filepath.Rel(root, p)
		out[strings.ToLower(filepath.ToSlash(rel))] = b
		return err
	})
	return out, err
}

func parseConf(b []byte) map[string]string {
	c := map[string]string{}
	s := toUTF8(b, false)
	s = strings.ReplaceAll(s, "\\\r\n", " ")
	s = strings.ReplaceAll(s, "\\\n", " ")
	for _, l := range strings.Split(s, "\n") {
		l = strings.TrimSpace(l)
		if strings.HasPrefix(l, "[") && strings.HasSuffix(l, "]") && c["id"] == "" {
			c["id"] = strings.Trim(l, "[]")
			continue
		}
		if k, v, ok := strings.Cut(l, "="); ok {
			k = strings.ToLower(strings.TrimSpace(k))
			if _, dup := c[k]; !dup {
				c[k] = strings.TrimSpace(v)
			}
		}
	}
	return c
}

func toUTF8(b []byte, declared bool) string {
	if utf8.Valid(b) {
		return string(b)
	}
	if declared {
		return strings.ToValidUTF8(string(b), "")
	}
	hi := []rune("€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ")
	var s strings.Builder
	for _, c := range b {
		if c >= 0x80 && c < 0xa0 {
			s.WriteRune(hi[c-0x80])
		} else {
			s.WriteRune(rune(c))
		}
	}
	return s.String()
}

// HasModule reports whether the files include a SWORD module.
func (f Files) HasModule() bool {
	for n := range f {
		if strings.HasSuffix(n, ".conf") {
			return true
		}
	}
	return false
}

// ErrNoModule means the archive holds no SWORD configuration.
var ErrNoModule = errors.New("no SWORD module (.conf file) was found inside this zip")

// ReadSword converts every commentary, dictionary or Bible module in f.
func ReadSword(f Files, verses [][]int) ([]*Pack, error) {
	var confs []string
	for n := range f {
		if strings.HasSuffix(n, ".conf") {
			confs = append(confs, n)
		}
	}
	if len(confs) == 0 {
		return nil, ErrNoModule
	}
	sort.Strings(confs)
	var out []*Pack
	var errs []error
	for _, n := range confs {
		p, err := readModule(f, parseConf(f[n]), verses)
		if err != nil {
			errs = append(errs, fmt.Errorf("%s: %w", path.Base(n), err))
			continue
		}
		out = append(out, p)
	}
	return out, errors.Join(errs...)
}

func find(f Files, dir, suffix string) []byte {
	want := strings.ToLower(dir) + suffix
	for n, b := range f {
		if n == want || strings.HasSuffix(n, "/"+want) {
			return b
		}
	}
	return nil
}

func readModule(f Files, c map[string]string, verses [][]int) (*Pack, error) {
	if c["cipherkey"] != "" || hasKey(c, "cipherkey") {
		return nil, errors.New("this module is locked and needs a purchase key")
	}
	dir := strings.TrimPrefix(strings.TrimPrefix(c["datapath"], "./"), "/")
	id := regexp.MustCompile(`[^a-z0-9]+`).ReplaceAllString(strings.ToLower(c["id"]), "")
	if id == "" {
		return nil, errors.New("the module has no name")
	}
	p := &Pack{Meta: Meta{ID: id, Name: c["description"], License: c["distributionlicense"], About: cleanAbout(c["about"])}}
	utf := strings.EqualFold(c["encoding"], "UTF-8")
	drv := strings.ToLower(c["moddrv"])
	if ct := strings.ToUpper(c["compresstype"]); strings.HasPrefix(drv, "z") && ct != "" && ct != "ZIP" {
		return nil, fmt.Errorf("its %s compression is not supported", ct)
	}
	switch drv {
	case "zcom", "zcom4", "rawcom", "rawcom4", "ztext", "ztext4", "rawtext", "rawtext4":
		switch v := strings.ToUpper(c["versification"]); v {
		case "", "KJV":
		case "NRSV", "NRSVA": // the same but for two chapters; any Apocrypha follows Malachi
			own := append([][]int{}, verses...)
			for _, d := range [][3]int{{64, 1, 15}, {66, 12, 18}} {
				own[d[0]-1] = append([]int{}, own[d[0]-1]...)
				own[d[0]-1][d[1]-1] = d[2]
			}
			verses = own
		default:
			return nil, fmt.Errorf("it numbers verses by the %s system, and only the standard English (KJV) numbering is supported", v)
		}
		dir = strings.TrimSuffix(dir, "/") + "/"
		if strings.Contains(drv, "text") {
			x := &bible{name: p.Name, abbr: c["abbreviation"], rights: c["shortcopyright"], v: Verses{}, max: verses}
			if x.abbr == "" {
				x.abbr = c["id"]
			}
			if x.rights == "" {
				x.rights = c["copyright"]
			}
			err := readVerses(p, f, dir, strings.Replace(drv, "text", "com", 1), utf, verses, x)
			q := x.pack()
			q.About = p.About
			if q.License == "" {
				q.License = p.License
			}
			if err == nil && q.Count == 0 {
				err = errors.New("the module holds no readable verses")
			}
			return q, err
		}
		p.Kind = "commentary"
		return p, readVerses(p, f, dir, drv, utf, verses, nil)
	case "zld", "rawld", "rawld4":
		p.Kind = "dictionary"
		return p, readDict(p, f, dir, drv, utf)
	}
	return nil, fmt.Errorf("it is a %q module, not a Bible, commentary or dictionary", c["moddrv"])
}

func hasKey(c map[string]string, k string) bool { _, ok := c[k]; return ok }

func cleanAbout(s string) string {
	s = regexp.MustCompile(`\\(par|pard|qc)\b ?`).ReplaceAllString(s, " ")
	s = regexp.MustCompile(`<[^>]*>`).ReplaceAllString(s, " ")
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > 600 {
		s = string(r[:600]) + "…"
	}
	return s
}

func inflate(b []byte, limit int64) ([]byte, error) {
	r, err := zlib.NewReader(bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	defer r.Close()
	return io.ReadAll(io.LimitReader(r, limit))
}

func slice(b []byte, off, n uint32) []byte {
	if uint64(off)+uint64(n) > uint64(len(b)) {
		return nil
	}
	return b[off : off+n]
}

type cell struct{ block, start, size uint32 }

// readVerses walks a module verse by verse, filling into for a Bible and p otherwise.
func readVerses(p *Pack, f Files, dir, drv string, utf bool, verses [][]int, into *bible) error {
	le := binary.LittleEndian
	found := false
	for t, books := range [][2]int{{0, 39}, {39, 66}} {
		name := []string{"ot", "nt"}[t]
		var idx, data, blocks []byte
		z := drv[0] == 'z'
		if z {
			for _, k := range []string{"b", "c", "v"} {
				if v := find(f, dir, name+"."+k+"zv"); v != nil {
					idx, blocks, data = v, find(f, dir, name+"."+k+"zs"), find(f, dir, name+"."+k+"zz")
					break
				}
			}
		} else {
			idx, data = find(f, dir, name+".vss"), find(f, dir, name)
		}
		if idx == nil || data == nil {
			continue
		}
		found = true
		width := map[string]int{"zcom": 10, "zcom4": 12, "rawcom": 6, "rawcom4": 8}[drv]
		get := func(i int) cell {
			if (i+1)*width > len(idx) {
				return cell{}
			}
			r := idx[i*width:]
			switch drv {
			case "zcom":
				return cell{le.Uint32(r), le.Uint32(r[4:]), uint32(le.Uint16(r[8:]))}
			case "zcom4":
				return cell{le.Uint32(r), le.Uint32(r[4:]), le.Uint32(r[8:])}
			case "rawcom":
				return cell{0, le.Uint32(r), uint32(le.Uint16(r[4:]))}
			}
			return cell{0, le.Uint32(r), le.Uint32(r[4:])}
		}
		cur, curN := []byte(nil), -1
		text := func(c cell) (string, error) {
			if c.size == 0 {
				return "", nil
			}
			src := data
			if z {
				if curN != int(c.block) {
					if (int(c.block)+1)*12 > len(blocks) {
						return "", errors.New("the module's index is damaged")
					}
					r := blocks[c.block*12:]
					b, err := inflate(slice(data, le.Uint32(r), le.Uint32(r[4:])), maxUnpacked)
					if err != nil {
						return "", fmt.Errorf("could not unpack the module: %w", err)
					}
					cur, curN = b, int(c.block)
				}
				src = cur
			}
			raw := toUTF8(slice(src, c.start, c.size), utf)
			if into != nil {
				return raw, nil
			}
			return CleanMarkup(raw), nil
		}
		i := 2
		var carry cell // the last entry of the chapter before
		for b := books[0]; b < books[1]; b++ {
			intro, err := text(get(i))
			if err != nil {
				return err
			}
			i++
			for ch, n := range verses[b] {
				var es []Entry
				var last cell
				for v := 0; v <= n; v++ {
					c := get(i)
					i++
					if c.size > 0 && v > 1 && c == last && (len(es) > 0 || into != nil) {
						if into != nil {
							continue
						}
						es[len(es)-1].To = v
						continue
					}
					last = c
					if c == carry && len(es) == 0 {
						continue // some modules point empty verses at the previous chapter's last note
					}
					h, err := text(c)
					if err != nil {
						return err
					}
					if into != nil {
						into.setModule(b+1, ch+1, v, h)
						continue
					}
					if v == 0 && ch == 0 && intro != "" {
						h = intro + h
					}
					if h != "" {
						es = append(es, Entry{v, v, h})
					}
				}
				if last.size > 0 {
					carry = last
				}
				p.Add(b+1, ch+1, es)
			}
		}
	}
	if !found {
		return errors.New("the module's data files are missing")
	}
	if p.Count == 0 && into == nil {
		return errors.New("the module holds no readable entries")
	}
	return nil
}

func readDict(p *Pack, f Files, dir, drv string, utf bool) error {
	le := binary.LittleEndian
	idx, dat := find(f, dir, ".idx"), find(f, dir, ".dat")
	if idx == nil || dat == nil {
		return errors.New("the module's data files are missing")
	}
	width := 8
	if drv == "rawld" {
		width = 6
	}
	zdx, zdt := find(f, dir, ".zdx"), find(f, dir, ".zdt")
	cache := map[uint32][]byte{}
	for i := 0; (i+1)*width <= len(idx); i++ {
		off := le.Uint32(idx[i*width:])
		n := uint32(le.Uint16(idx[i*width+4:]))
		if width == 8 {
			n = le.Uint32(idx[i*width+4:])
		}
		rec := slice(dat, off, n)
		k, body, ok := bytes.Cut(rec, []byte("\n"))
		if !ok {
			continue
		}
		key := strings.TrimSpace(toUTF8(k, utf))
		if drv == "zld" {
			if len(body) < 8 {
				continue
			}
			bn, en := le.Uint32(body), le.Uint32(body[4:])
			if cache[bn] == nil {
				if (int(bn)+1)*8 > len(zdx) {
					continue
				}
				b, err := inflate(slice(zdt, le.Uint32(zdx[bn*8:]), le.Uint32(zdx[bn*8+4:])), maxUnpacked)
				if err != nil {
					return fmt.Errorf("could not unpack the dictionary: %w", err)
				}
				cache = map[uint32][]byte{bn: b}
			}
			b := cache[bn]
			if len(b) < int(4+en*8+8) {
				continue
			}
			body = slice(b, le.Uint32(b[4+en*8:]), le.Uint32(b[8+en*8:]))
		}
		h := CleanMarkup(strings.TrimRight(toUTF8(body, utf), "\x00"))
		if key != "" && h != "" {
			p.Terms = append(p.Terms, Term{key, h})
		}
	}
	p.Count = len(p.Terms)
	if p.Count == 0 {
		return errors.New("the dictionary holds no readable entries")
	}
	return nil
}

type Term struct{ Key, HTML string }

type Pack struct {
	Meta
	Chapters map[string][]Entry
	Terms    []Term
	Verses   Verses
}

func (p *Pack) Add(b, c int, es []Entry) {
	if len(es) == 0 {
		return
	}
	if p.Chapters == nil {
		p.Chapters = map[string][]Entry{}
	}
	k := strconv.Itoa(b) + "/" + strconv.Itoa(c)
	p.Chapters[k] = append(p.Chapters[k], es...)
	p.Count += len(es)
	if len(p.Books) == 0 || p.Books[len(p.Books)-1] != b {
		p.Books = append(p.Books, b)
	}
}

const TermsPerFile = 50

// Write stores the pack as dir/<id>.zip.
func (p *Pack) Write(dir string) error {
	tmp := filepath.Join(dir, p.ID+".tmp")
	w, err := os.Create(tmp)
	if err != nil {
		return err
	}
	z := zip.NewWriter(w)
	put := func(n string, v any) {
		if err != nil {
			return
		}
		var b []byte
		if b, err = marshal(v); err != nil {
			return
		}
		var e io.Writer
		if e, err = z.Create(n); err == nil {
			_, err = e.Write(b)
		}
	}
	put("meta.json", p.Meta)
	keys := make([]string, 0, len(p.Chapters))
	for k := range p.Chapters {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		put(k+".json", p.Chapters[k])
	}
	chapters := map[string]map[string]string{}
	for id, t := range p.Verses {
		k := strconv.Itoa(id/1000000) + "/" + strconv.Itoa(id/1000%1000)
		if chapters[k] == nil {
			chapters[k] = map[string]string{}
		}
		chapters[k][strconv.Itoa(id%1000)] = t
	}
	for k, c := range chapters {
		put(k+".json", c)
	}
	if p.Kind == "dictionary" || p.Kind == "book" {
		names := make([]string, len(p.Terms))
		for i, t := range p.Terms {
			names[i] = t.Key
		}
		put("index.json", names)
		for i := 0; i < len(p.Terms); i += TermsPerFile {
			var hs []string
			for _, t := range p.Terms[i:min(i+TermsPerFile, len(p.Terms))] {
				hs = append(hs, t.HTML)
			}
			put("t/"+strconv.Itoa(i/TermsPerFile)+".json", hs)
		}
	}
	err = errors.Join(err, z.Close(), w.Close())
	if err != nil {
		os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, filepath.Join(dir, p.ID+".zip"))
}
