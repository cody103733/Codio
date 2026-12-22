package library

import (
	"encoding/binary"
	"errors"
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"
)

// A small read-only SQLite reader: enough to walk the tables of the Bible
// files that MyBible, MySword and e-Sword use.
type sqliteDB struct {
	b       []byte
	page    int
	usable  int
	wide    binary.ByteOrder // set when text is UTF-16
	visited int
}

type table struct {
	name string
	cols []string
	key  int // column that stands for the row number, or -1
	root int
}

var errDamaged = errors.New("this Bible file is damaged")

func openSQLite(b []byte) (*sqliteDB, error) {
	if len(b) < 512 {
		return nil, errDamaged
	}
	d := &sqliteDB{b: b, page: int(binary.BigEndian.Uint16(b[16:]))}
	if d.page == 1 {
		d.page = 65536
	}
	d.usable = d.page - int(b[20])
	if d.page < 512 || d.usable < 480 {
		return nil, errDamaged
	}
	switch b[59] {
	case 2:
		d.wide = binary.LittleEndian
	case 3:
		d.wide = binary.BigEndian
	}
	return d, nil
}

func varint(b []byte) (uint64, int) {
	var v uint64
	for i := 0; i < 9 && i < len(b); i++ {
		if i == 8 {
			return v<<8 | uint64(b[i]), 9
		}
		v = v<<7 | uint64(b[i]&0x7f)
		if b[i] < 0x80 {
			return v, i + 1
		}
	}
	return 0, 0
}

func (d *sqliteDB) get(n int) []byte {
	if n < 1 || n > len(d.b)/d.page {
		return nil
	}
	return d.b[(n-1)*d.page : n*d.page]
}

// walk visits every row of the table that starts at page n.
func (d *sqliteDB) walk(n, depth int, row func(id int64, v []any) error) error {
	p := d.get(n)
	d.visited++
	if p == nil || depth > 40 || d.visited > 4*len(d.b)/d.page+100 {
		return errDamaged
	}
	h := p
	if n == 1 {
		h = p[100:]
	}
	cells, at := int(binary.BigEndian.Uint16(h[3:])), 8
	if h[0] == 5 {
		at = 12
	} else if h[0] != 13 {
		return errDamaged
	}
	for i := 0; i < cells; i++ {
		if at+i*2+2 > len(h) {
			return errDamaged
		}
		o := int(binary.BigEndian.Uint16(h[at+i*2:]))
		if o+4 > len(p) {
			return errDamaged
		}
		c := p[o:]
		if h[0] == 5 {
			if err := d.walk(int(binary.BigEndian.Uint32(c)), depth+1, row); err != nil {
				return err
			}
			continue
		}
		size, a := varint(c)
		id, b := varint(c[a:])
		if a == 0 || b == 0 || size > uint64(len(d.b)) {
			return errDamaged
		}
		body, err := d.payload(c[a+b:], int(size))
		if err != nil {
			return err
		}
		v, err := d.record(body)
		if err != nil {
			return err
		}
		if err := row(int64(id), v); err != nil {
			return err
		}
	}
	if h[0] == 5 {
		return d.walk(int(binary.BigEndian.Uint32(h[8:])), depth+1, row)
	}
	return nil
}

func (d *sqliteDB) payload(c []byte, size int) ([]byte, error) {
	local := size
	if size > d.usable-35 {
		least := (d.usable-12)*32/255 - 23
		if local = least + (size-least)%(d.usable-4); local > d.usable-35 {
			local = least
		}
	}
	if local > len(c) {
		return nil, errDamaged
	}
	if local == size {
		return c[:size], nil
	}
	if local+4 > len(c) {
		return nil, errDamaged
	}
	out := append(make([]byte, 0, size), c[:local]...)
	for next := int(binary.BigEndian.Uint32(c[local:])); len(out) < size; {
		p := d.get(next)
		if p == nil {
			return nil, errDamaged
		}
		next = int(binary.BigEndian.Uint32(p))
		out = append(out, p[4:4+min(d.usable-4, size-len(out))]...)
	}
	return out, nil
}

func (d *sqliteDB) record(b []byte) ([]any, error) {
	head, n := varint(b)
	if n == 0 || head > uint64(len(b)) {
		return nil, errDamaged
	}
	var out []any
	body := b[head:]
	for at := n; at < int(head); {
		t, k := varint(b[at:])
		if k == 0 {
			return nil, errDamaged
		}
		at += k
		size := 0
		switch {
		case t <= 4:
			size = int(t)
		case t == 5:
			size = 6
		case t == 6 || t == 7:
			size = 8
		case t >= 12:
			if t > uint64(len(d.b))*2+13 {
				return nil, errDamaged
			}
			size = int(t-12) / 2
		}
		if size > len(body) {
			return nil, errDamaged
		}
		f := body[:size]
		body = body[size:]
		switch {
		case t == 0:
			out = append(out, nil)
		case t == 8 || t == 9:
			out = append(out, int64(t-8))
		case t == 7:
			out = append(out, int64(math.Float64frombits(binary.BigEndian.Uint64(f))))
		case t < 7:
			v := int64(int8(f[0]))
			for _, x := range f[1:] {
				v = v<<8 | int64(x)
			}
			out = append(out, v)
		case t%2 == 0:
			out = append(out, append([]byte{}, f...))
		case d.wide != nil:
			u := make([]uint16, len(f)/2)
			for i := range u {
				u[i] = d.wide.Uint16(f[i*2:])
			}
			out = append(out, string(utf16.Decode(u)))
		default:
			out = append(out, toUTF8(f, false))
		}
	}
	return out, nil
}

var sqlName = regexp.MustCompile("^\\s*(?:\"([^\"]+)\"|\\[([^\\]]+)\\]|`([^`]+)`|'([^']+)'|([^\\s,()]+))")

func (d *sqliteDB) tables() (map[string]table, error) {
	out := map[string]table{}
	err := d.walk(1, 0, func(_ int64, v []any) error {
		if len(v) < 5 || v[0] != "table" {
			return nil
		}
		name, _ := v[1].(string)
		root, _ := v[3].(int64)
		sql, _ := v[4].(string)
		i := strings.IndexByte(sql, '(')
		if i < 0 || regexp.MustCompile(`(?i)without\s+rowid\s*$`).MatchString(sql) {
			return nil
		}
		t := table{name: name, key: -1, root: int(root)}
		depth, from := 0, i+1
		for j := i; j < len(sql); j++ {
			switch sql[j] {
			case '(':
				depth++
				continue
			case ')':
				depth--
			case ',':
			default:
				continue
			}
			if depth == 1 && sql[j] == ',' || depth == 0 {
				def := sql[from:j]
				from = j + 1
				if m := sqlName.FindStringSubmatch(def); m != nil {
					c := strings.ToLower(m[1] + m[2] + m[3] + m[4] + m[5])
					if !(m[5] != "" && in([]string{"primary", "unique", "check", "foreign", "constraint"}, c)) {
						if regexp.MustCompile(`(?i)\sinteger\s+(not\s+null\s+)?primary\s+key`).MatchString(def) {
							t.key = len(t.cols)
						}
						t.cols = append(t.cols, c)
					}
				}
				if depth == 0 {
					break
				}
			}
		}
		out[strings.ToLower(name)] = t
		return nil
	})
	return out, err
}

func (t table) col(names ...string) int {
	for _, n := range names {
		for i, c := range t.cols {
			if strings.ReplaceAll(c, "_", "") == n {
				return i
			}
		}
	}
	return -1
}

func (d *sqliteDB) rows(t table, f func(get func(int) any)) error {
	return d.walk(t.root, 0, func(id int64, v []any) error {
		f(func(i int) any {
			if i == t.key && i >= 0 {
				return id
			}
			if i < 0 || i >= len(v) {
				return nil
			}
			return v[i]
		})
		return nil
	})
}

// MyBible numbers books in steps of ten, leaving gaps for the Apocrypha.
var myBible = func() map[int]int {
	m := map[int]int{190: 17}
	n := 0
	for _, r := range [][2]int{{10, 160}, {190, 190}, {220, 260}, {290, 310}, {330, 460}, {470, 730}} {
		for k := r[0]; k <= r[1]; k += 10 {
			n++
			m[k] = n
		}
	}
	return m
}()

func (x *bible) sqlite(b []byte) error {
	d, err := openSQLite(b)
	if err != nil {
		return err
	}
	ts, err := d.tables()
	if err != nil {
		return err
	}
	var main *table
	var bi, ci, vi, ti int
	for _, t := range ts {
		bi, ci, vi, ti = t.col("book", "booknumber", "bookid", "b"), t.col("chapter", "c"), t.col("verse", "v"), t.col("scripture", "text", "t")
		if bi >= 0 && ci >= 0 && vi >= 0 && ti >= 0 {
			main = &t
			break
		}
	}
	if main == nil {
		return errors.New("this database has no table of Bible verses that Lantern can read")
	}
	names := map[int]int{}
	for _, t := range ts {
		id, name := t.col("booknumber", "bookid", "id"), t.col("longname", "name", "bookname")
		if t.name != main.name && strings.Contains(strings.ToLower(t.name), "book") && id >= 0 && name >= 0 {
			d.rows(t, func(get func(int) any) {
				if n, ok := get(id).(int64); ok {
					if s, _ := get(name).(string); x.book(s) > 0 {
						names[int(n)] = x.book(s)
					}
				}
			})
		}
	}
	type row struct {
		b, c, v int
		t       string
	}
	var all []row
	locked, top := 0, 0
	num := func(v any) int {
		switch v := v.(type) {
		case int64:
			return int(v)
		case string:
			n, _ := strconv.Atoi(v)
			return n
		}
		return -1
	}
	d.visited = 0
	err = d.rows(*main, func(get func(int) any) {
		r := row{b: num(get(bi)), c: num(get(ci)), v: num(get(vi))}
		if s, ok := get(bi).(string); ok && r.b == 0 {
			r.b = x.book(s)
		}
		switch t := get(ti).(type) {
		case string:
			r.t = t
		case []byte:
			locked++
			return
		}
		top = max(top, r.b)
		all = append(all, r)
	})
	if err != nil {
		return err
	}
	if locked > len(all) {
		return errors.New("this Bible is locked to the app it was made for, so Lantern cannot read it")
	}
	for _, r := range all {
		b := r.b
		if n := names[b]; n > 0 {
			b = n
		} else if top > 100 {
			b = myBible[b]
		} else if len(names) > 60 {
			b = -1 // a book this file names but the 66 do not include
		}
		x.set(b, r.c, r.v, cleanVerse(r.t))
	}
	if t, ok := ts["details"]; ok { // e-Sword and MySword
		d.rows(t, func(get func(int) any) {
			for _, f := range []struct {
				to *string
				i  int
			}{{&x.name, t.col("description", "title")}, {&x.abbr, t.col("abbreviation")}, {&x.rights, t.col("copyright")}} {
				if s, _ := get(f.i).(string); s != "" && *f.to == "" {
					*f.to = tidy(cleanVerse(s))
				}
			}
		})
	}
	if t, ok := ts["info"]; ok { // MyBible
		k, v := t.col("name"), t.col("value")
		d.rows(t, func(get func(int) any) {
			if s, _ := get(v).(string); s != "" {
				switch get(k) {
				case "description":
					x.name = tidy(cleanVerse(s))
				case "rights", "copyright":
					x.rights = cleanVerse(s)
				}
			}
		})
	}
	return nil
}
