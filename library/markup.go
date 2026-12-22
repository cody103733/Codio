package library

import (
	"html"
	"regexp"
	"strings"
)

var (
	tagRe   = regexp.MustCompile(`(?s)<!--.*?-->|<(/?)([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(/?)>`)
	attrRe  = regexp.MustCompile(`([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')`)
	spaceRe = regexp.MustCompile(`[ \t\r\n]+`)
	emptyRe = regexp.MustCompile(`(?:<p>\s*</p>|<h4>\s*</h4>|<b>\s*</b>|<i>\s*</i>|<li>\s*</li>)`)
	brRe    = regexp.MustCompile(`(?:<br>\s*){3,}`)
)

// CleanMarkup turns OSIS, ThML, TEI or HTML into a small safe set of HTML tags.
// Everything it emits is either escaped text or one of its own literal tags.
func CleanMarkup(s string) string {
	var out strings.Builder
	type open struct{ name, close string }
	var stack []open
	skip := 0
	text := func(t string) {
		if skip == 0 && t != "" {
			out.WriteString(html.EscapeString(spaceRe.ReplaceAllString(html.UnescapeString(t), " ")))
		}
	}
	pos := 0
	for _, m := range tagRe.FindAllStringSubmatchIndex(s, -1) {
		text(s[pos:m[0]])
		pos = m[1]
		if m[4] < 0 {
			continue // comment
		}
		closing, name := m[3] > m[2], strings.ToLower(s[m[4]:m[5]])
		self := m[9] > m[8]
		if closing {
			for i := len(stack) - 1; i >= 0; i-- {
				if stack[i].name != name {
					continue
				}
				for j := len(stack) - 1; j >= i; j-- {
					if stack[j].close == "skip" {
						skip--
					} else if skip == 0 {
						out.WriteString(stack[j].close)
					}
				}
				stack = stack[:i]
				break
			}
			continue
		}
		at := map[string]string{}
		for _, a := range attrRe.FindAllStringSubmatch(s[m[6]:m[7]], -1) {
			at[strings.ToLower(a[1])] = html.UnescapeString(a[2] + a[3])
		}
		o, c := "", ""
		switch name {
		case "br", "lb":
			if skip == 0 {
				out.WriteString("<br>")
			}
			continue
		case "p":
			if self || at["eid"] != "" {
				o = "<br>"
			} else {
				o, c = "<p>", "</p>"
			}
		case "div":
			if at["type"] == "x-p" || at["type"] == "paragraph" {
				if at["eid"] != "" || self {
					o = "<br>"
				} else {
					o, c = "<p>", "</p>"
				}
			}
		case "title", "head", "h1", "h2", "h3", "h4", "h5", "h6":
			o, c = "<h4>", "</h4>"
		case "b", "strong", "orth":
			o, c = "<b>", "</b>"
		case "i", "em", "foreign", "cite":
			o, c = "<i>", "</i>"
		case "hi":
			r := at["type"] + at["rend"]
			if strings.Contains(r, "bold") {
				o, c = "<b>", "</b>"
			} else if strings.Contains(r, "super") {
				o, c = "<sup>", "</sup>"
			} else {
				o, c = "<i>", "</i>"
			}
		case "sup":
			o, c = "<sup>", "</sup>"
		case "ul", "ol", "list":
			o, c = "<ul>", "</ul>"
		case "li", "item":
			o, c = "<li>", "</li>"
		case "blockquote":
			o, c = "<blockquote>", "</blockquote>"
		case "l":
			c = "<br>"
		case "note":
			o, c = "<small> (", ")</small>"
		case "reference", "scripref", "ref":
			r := at["osisref"]
			if r == "" {
				r = at["passage"]
			}
			if r == "" {
				r = at["parsed"]
			}
			o, c = `<a data-ref="`+html.EscapeString(r)+`">`, "</a>"
		case "script", "style", "teiheader":
			c = "skip"
		}
		if self {
			continue
		}
		if c == "skip" {
			skip++
		} else if skip == 0 {
			out.WriteString(o)
		}
		stack = append(stack, open{name, c})
	}
	text(s[pos:])
	for j := len(stack) - 1; j >= 0; j-- {
		if stack[j].close == "skip" {
			skip--
		} else if skip == 0 {
			out.WriteString(stack[j].close)
		}
	}
	r := out.String()
	for {
		n := emptyRe.ReplaceAllString(r, "")
		if n == r {
			break
		}
		r = n
	}
	r = strings.TrimSpace(brRe.ReplaceAllString(r, "<br><br>"))
	for strings.HasPrefix(r, "<br>") {
		r = strings.TrimSpace(r[4:])
	}
	for strings.HasSuffix(r, "<br>") {
		r = strings.TrimSpace(r[:len(r)-4])
	}
	return r
}
