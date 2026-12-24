package library

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

// ReadBook reads a Word document, Markdown or plain text file as a book: one section for each main heading.
func ReadBook(name, ext string, data []byte) (*Pack, error) {
	p := &Pack{Meta: Meta{Kind: "book", Name: name}}
	var paras []para
	var err error
	switch ext {
	case ".docx":
		paras, err = docxParas(data)
	case ".txt", ".md", ".markdown":
		s := toUTF8(data, false)
		paras = textParas(strings.TrimPrefix(s, "\ufeff"), ext != ".txt")
	case ".doc":
		err = errors.New("this is the older Word format. Open it in Word, choose Save As, pick Word Document (.docx), and add that file")
	default:
		err = errors.New("a document can be a Word file (.docx), .md or .txt")
	}
	if err != nil {
		return nil, err
	}
	p.sections(paras)
	if len(p.Terms) == 0 {
		return nil, errors.New("no text was found in this file")
	}
	p.Count = len(p.Terms)
	return p, nil
}

type para struct {
	level int // 0 for text, 1 for the highest heading; 9 for the title
	list  bool
	html  string
}

const plainSection = 6000 // letters in one part of a document that has no headings

var tagsOnly = regexp.MustCompile(`<[^>]*>`)

// PlainText takes the tags out of a section and keeps its paragraphs apart.
func PlainText(s string) string {
	s = regexp.MustCompile(`</(?:p|li|h4)>|<br>`).ReplaceAllString(s, "\n")
	return strings.TrimSpace(html.UnescapeString(tagsOnly.ReplaceAllString(s, "")))
}

func (p *Pack) sections(paras []para) {
	top := 0 // headings of this level and the next one start a new section
	for _, x := range paras {
		if x.level > 0 && x.level < 9 && (top == 0 || x.level < top) {
			top = x.level
		}
	}
	title, body, size := "", strings.Builder{}, 0
	flush := func() {
		if t := body.String(); PlainText(t) != "" {
			if title == "" {
				title = "Beginning"
				if top == 0 {
					title = fmt.Sprintf("Part %d", len(p.Terms)+1)
				}
			}
			p.Terms = append(p.Terms, Term{Key: title, HTML: t})
		} else if title != "" { // a heading with nothing under it is kept with what follows
			p.Terms = append(p.Terms, Term{Key: title, HTML: ""})
		}
		title, size = "", 0
		body.Reset()
	}
	for _, x := range paras {
		plain := PlainText(x.html)
		switch {
		case plain == "":
		case x.level == 9:
			if len(p.Terms) == 0 && body.Len() == 0 {
				p.Name = plain
			} else {
				body.WriteString("<h4>" + x.html + "</h4>")
			}
		case x.level > 0 && x.level <= top+1:
			flush()
			title = cut(plain, 160)
		case x.level > 0:
			body.WriteString("<h4>" + x.html + "</h4>")
		case x.list:
			body.WriteString("<li>" + x.html + "</li>")
		default:
			if top == 0 && size > plainSection {
				flush()
			}
			body.WriteString("<p>" + x.html + "</p>")
		}
		size += len(plain)
	}
	flush()
}

func textParas(s string, md bool) []para {
	var out []para
	s = strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n")
	blank := regexp.MustCompile(`\n\s*\n`)
	chapter := regexp.MustCompile(`^(?i:chapter|part|lesson|week|session)\s+(?:\d+|[IVXLC]+|[a-z]+)\b.{0,80}$`)
	bold, ital := regexp.MustCompile(`\*\*([^*\n]+)\*\*`), regexp.MustCompile(`\*([^*\n]+)\*`)
	for _, b := range blank.Split(s, -1) {
		b = strings.Trim(b, "\n")
		for md && strings.HasPrefix(b, "#") {
			line, rest, _ := strings.Cut(b, "\n")
			n := len(line) - len(strings.TrimLeft(line, "#"))
			out = append(out, para{level: min(n, 6), html: html.EscapeString(strings.Trim(line, "# "))})
			b = strings.TrimLeft(rest, "\n")
		}
		if strings.TrimSpace(b) == "" {
			continue
		}
		if !md && !strings.Contains(b, "\n") && chapter.MatchString(strings.TrimSpace(b)) {
			out = append(out, para{level: 1, html: html.EscapeString(strings.TrimSpace(b))})
			continue
		}
		var text []string
		done := func() {
			if len(text) > 0 {
				out = append(out, para{html: strings.Join(text, "<br>")})
			}
			text = nil
		}
		for _, l := range strings.Split(b, "\n") {
			t := html.EscapeString(strings.TrimSpace(l))
			if md {
				t = ital.ReplaceAllString(bold.ReplaceAllString(t, "<b>$1</b>"), "<i>$1</i>")
			}
			if len(t) > 2 && strings.ContainsRune("-*•", []rune(t)[0]) && strings.HasPrefix(strings.TrimLeft(t, "-*•"), " ") {
				done()
				out = append(out, para{list: true, html: strings.TrimSpace(strings.TrimLeft(t, "-*•"))})
			} else if t != "" {
				text = append(text, t)
			}
		}
		done()
	}
	return out
}

func attr(e xml.StartElement, name string) string {
	for _, a := range e.Attr {
		if a.Name.Local == name {
			return a.Value
		}
	}
	return ""
}

func off(e xml.StartElement) bool {
	v := attr(e, "val")
	return v == "0" || v == "false" || v == "none"
}

// docxStyles finds the heading level of each style. Word translates the names people see, but not the ones in the file.
func docxStyles(b []byte) map[string]int {
	level, based := map[string]int{}, map[string]string{}
	d := xml.NewDecoder(bytes.NewReader(b))
	id := ""
	for {
		t, err := d.Token()
		if err != nil {
			break
		}
		e, ok := t.(xml.StartElement)
		if !ok {
			continue
		}
		switch e.Name.Local {
		case "style":
			id = attr(e, "styleId")
		case "name":
			n := strings.ToLower(attr(e, "val"))
			if n == "title" {
				level[id] = 9
			} else if k, err := strconv.Atoi(strings.TrimPrefix(n, "heading ")); err == nil && strings.HasPrefix(n, "heading ") {
				level[id] = k
			}
		case "basedOn":
			based[id] = attr(e, "val")
		case "outlineLvl":
			if k, err := strconv.Atoi(attr(e, "val")); err == nil && k < 8 && level[id] == 0 {
				level[id] = k + 1
			}
		}
	}
	for id := range based {
		for at, n := id, 0; level[id] == 0 && based[at] != "" && n < 10; n++ {
			at = based[at]
			level[id] = level[at]
		}
	}
	return level
}

func docxParas(data []byte) ([]para, error) {
	f, err := ZipFiles(data)
	if err != nil {
		return nil, errors.New("this is not a Word document, or it is damaged or has a password")
	}
	doc := f["word/document.xml"]
	if doc == nil {
		return nil, errors.New("this is not a Word document")
	}
	styles := docxStyles(f["word/styles.xml"])
	var out []para
	var text strings.Builder
	var cur para
	var bold, ital, inRun, inText bool
	skip, depth := 0, 0
	d := xml.NewDecoder(bytes.NewReader(doc))
	for {
		t, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, errors.New("this Word document is damaged")
		}
		switch e := t.(type) {
		case xml.StartElement:
			if skip > 0 {
				skip++
				continue
			}
			switch e.Name.Local {
			case "del", "moveFrom", "Fallback", "instrText", "pict", "rPrChange", "pPrChange": // deleted text, pictures and field codes
				skip = 1
			case "p":
				if depth++; depth == 1 {
					cur, text = para{}, strings.Builder{}
				}
			case "pStyle":
				if depth == 1 {
					cur.level = styles[attr(e, "val")]
				}
			case "outlineLvl":
				if k, err := strconv.Atoi(attr(e, "val")); err == nil && k < 8 && cur.level == 0 && !inRun {
					cur.level = k + 1
				}
			case "numPr":
				cur.list = true
			case "r":
				inRun, bold, ital = true, false, false
			case "b":
				bold = inRun && !off(e)
			case "i":
				ital = inRun && !off(e)
			case "t":
				inText = true
			case "tab":
				if inRun {
					text.WriteString(" ")
				}
			case "br", "cr":
				if inRun {
					text.WriteString("<br>")
				}
			case "noBreakHyphen":
				text.WriteString("-")
			}
		case xml.EndElement:
			if skip > 0 {
				skip--
				continue
			}
			switch e.Name.Local {
			case "p":
				if depth--; depth == 0 {
					cur.html = strings.TrimSpace(strings.NewReplacer("</b><b>", "", "</i><i>", "").Replace(text.String()))
					if cur.level > 0 {
						cur.list, cur.html = false, tagsOnly.ReplaceAllString(cur.html, "")
					}
					out = append(out, cur)
				}
			case "r":
				inRun = false
			case "t":
				inText = false
			}
		case xml.CharData:
			if skip > 0 || !inText {
				continue
			}
			s := html.EscapeString(strings.ToValidUTF8(string(e), string(utf8.RuneError)))
			if s != "" && ital {
				s = "<i>" + s + "</i>"
			}
			if s != "" && bold {
				s = "<b>" + s + "</b>"
			}
			text.WriteString(s)
		}
	}
	return out, nil
}
