package library

import (
	"encoding/json"
	"errors"
	"html"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// Lookup resolves a book name or abbreviation to its number, 0 when unknown.
type Lookup func(string) int

var refLine = regexp.MustCompile(`^\s*(?:#{1,6}\s*|\*\*|\[)?((?:[1-3I]{1,3}\s*)?[A-Za-z][A-Za-z ]*?)\.?\s*(\d{1,3})(?:[:.](\d{1,3}))?(?:\s*[-–—]\s*(?:(\d{1,3})[:.])?(\d{1,3}))?(?:\*\*|\])?\s*(?:[:.\t|–—-]+\s*|$|\s+)(.*)$`)

// ReadPlain reads notes in a text file where each section starts with a
// reference such as "John 3:16" or "Romans 8:28-30: comment…".
func ReadPlain(name, src string, book Lookup) (*Pack, error) {
	p := &Pack{Meta: Meta{Kind: "commentary", Name: name}}
	type sec struct {
		b, c, from, to int
		lines          []string
	}
	var secs []*sec
	for _, l := range strings.Split(strings.ReplaceAll(src, "\r\n", "\n"), "\n") {
		if m := refLine.FindStringSubmatch(l); m != nil {
			if b := book(m[1]); b > 0 {
				s := &sec{b: b}
				s.c, _ = strconv.Atoi(m[2])
				s.from, _ = strconv.Atoi(m[3])
				s.to = s.from
				if m[5] != "" && m[4] == "" && m[3] != "" {
					s.to, _ = strconv.Atoi(m[5])
				}
				s.to = max(s.to, s.from)
				if t := strings.TrimSpace(m[6]); t != "" {
					s.lines = append(s.lines, t)
				}
				secs = append(secs, s)
				continue
			}
		}
		if len(secs) > 0 {
			secs[len(secs)-1].lines = append(secs[len(secs)-1].lines, l)
		}
	}
	sort.SliceStable(secs, func(i, j int) bool {
		a, b := secs[i], secs[j]
		return a.b*1000000+a.c*1000+a.from < b.b*1000000+b.c*1000+b.from
	})
	for _, s := range secs {
		var h strings.Builder
		for _, para := range regexp.MustCompile(`\n\s*\n`).Split(strings.TrimSpace(strings.Join(s.lines, "\n")), -1) {
			if para = strings.TrimSpace(para); para != "" {
				t := html.EscapeString(para)
				t = regexp.MustCompile(`\*\*([^*\n]+)\*\*`).ReplaceAllString(t, "<b>$1</b>")
				t = regexp.MustCompile(`\*([^*\n]+)\*`).ReplaceAllString(t, "<i>$1</i>")
				h.WriteString("<p>" + strings.ReplaceAll(t, "\n", "<br>") + "</p>")
			}
		}
		if h.Len() > 0 {
			p.Add(s.b, s.c, []Entry{{s.from, s.to, h.String()}})
		}
	}
	if p.Count == 0 {
		return nil, errors.New("no sections were found. Start each section with a reference on its own line, such as John 3:16")
	}
	return p, nil
}

// ReadJSON reads {"name": "...", "entries": [{"ref": "John 3:16", "text": "..."}]}.
func ReadJSON(name string, b []byte, book Lookup) (*Pack, error) {
	var d struct {
		Name    string `json:"name"`
		Entries []struct {
			Ref  string `json:"ref"`
			Text string `json:"text"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(b, &d); err != nil {
		return nil, errors.New("this JSON file could not be read: " + err.Error())
	}
	if d.Name != "" {
		name = d.Name
	}
	var s strings.Builder
	for _, e := range d.Entries {
		s.WriteString(e.Ref + "\n" + e.Text + "\n")
	}
	return ReadPlain(name, s.String(), book)
}
