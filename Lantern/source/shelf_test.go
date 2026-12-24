package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"lantern/library"
)

func docx(t *testing.T, body string) []byte {
	t.Helper()
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	for n, s := range map[string]string{
		"word/styles.xml":   `<w:styles xmlns:w="w"><w:style w:styleId="berschrift1"><w:name w:val="heading 1"/></w:style><w:style w:styleId="My"><w:name w:val="My heading"/><w:basedOn w:val="berschrift1"/></w:style><w:style w:styleId="H3"><w:name w:val="heading 3"/></w:style></w:styles>`,
		"word/document.xml": `<w:document xmlns:w="w"><w:body>` + body + `</w:body></w:document>`,
	} {
		f, _ := z.Create(n)
		f.Write([]byte(s))
	}
	z.Close()
	return b.Bytes()
}

func TestWordDocumentBecomesABook(t *testing.T) {
	p := func(style, runs string) string {
		return `<w:p><w:pPr><w:pStyle w:val="` + style + `"/></w:pPr>` + runs + `</w:p>`
	}
	run := func(s string) string { return `<w:r><w:t xml:space="preserve">` + s + `</w:t></w:r>` }
	b, err := library.ReadBook("Notes", ".docx", docx(t, p("", run("Before."))+p("berschrift1", run("Grace"))+
		p("", run("See ")+`<w:r><w:rPr><w:b/></w:rPr><w:t>Romans 8:28-30</w:t></w:r><w:del><w:r><w:t>gone</w:t></w:r></w:del>`+run(" &lt;script&gt; and 1 John 4:8; 5:3."))+
		p("H3", run("Small"))+p("My", run("Mercy"))+`<w:tbl><w:tr><w:tc>`+p("", run("In a table, Jude 3."))+`</w:tc></w:tr></w:tbl>`))
	if err != nil {
		t.Fatal(err)
	}
	if len(b.Terms) != 3 || b.Terms[0].Key != "Beginning" || b.Terms[1].Key != "Grace" || b.Terms[2].Key != "Mercy" {
		t.Fatalf("sections: %+v", b.Terms)
	}
	if h := b.Terms[1].HTML; !strings.Contains(h, "<b>Romans 8:28-30</b>") || strings.Contains(h, "gone") || strings.Contains(h, "<script") || !strings.Contains(h, "<h4>Small</h4>") {
		t.Fatal(h)
	}
	for _, bad := range [][]byte{nil, []byte("hello"), docx(t, "")} {
		if _, err := library.ReadBook("x", ".docx", bad); err == nil {
			t.Error("an empty or damaged file was accepted")
		}
	}
	if _, err := library.ReadBook("x", ".doc", []byte("x")); err == nil || !strings.Contains(err.Error(), "Save As") {
		t.Error(err)
	}
}

func TestOwnBooksAreFound(t *testing.T) {
	a := testApp(t)
	body := "# First\n\nThe **lamp** is lit. See Psalms 8:12-14 and John 3.\n\n# Second\n\n- one\n- two\n\nThe wick burns low."
	r := call(a.importPack, "/api/library?kind=book&name=My%20talks.md", []byte(body))
	if r.Code != 200 {
		t.Fatal(r.Body)
	}
	find := func(q string) (out []bookHit) {
		json.Unmarshal(call(a.bookSearch, "/api/books?"+q, nil).Body.Bytes(), &out)
		return
	}
	for q, want := range map[string]int{"q=lamp": 1, "q=LAMP+lit": 1, "q=lamp+wick": 0, "q=%22the+wick%22": 1, "from=1008013&to=1008013": 1, "from=1008015&to=1008015": 0, "from=3003016&to=3003016": 1, "q=": 0} {
		if got := find(q); len(got) != want {
			t.Errorf("%s: %d, want %d", q, len(got), want)
		}
	}
	if d := call(a.dict, "/api/dict?q=first", nil).Body.String(); strings.Contains(d, "First") {
		t.Error("the parts of a document are listed as dictionary articles")
	}
}

func TestBarcodeLookup(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("bibkeys") == "ISBN:9780980200447" {
			w.Write([]byte(`{"ISBN:9780980200447":{"title":"Slow reading","authors":[{"name":"John Miedema"}],"publish_date":"March 2009","number_of_pages":92}}`))
			return
		}
		w.Write([]byte(`{}`))
	}))
	defer s.Close()
	a := testApp(t)
	a.openLibrary = s.URL
	ask := func(n string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/", nil)
		r.SetPathValue("n", n)
		w := httptest.NewRecorder()
		a.isbn(w, r)
		return w
	}
	if w := ask("978-0-9802004-4-7"); !strings.Contains(w.Body.String(), `"author":"John Miedema"`) || !strings.Contains(w.Body.String(), `"year":"2009"`) {
		t.Error(w.Body)
	}
	for n, code := range map[string]int{"123": 400, "9780000000002": 404} {
		if w := ask(n); w.Code != code {
			t.Error(n, w.Code)
		}
	}
}

func TestSearchByMeaning(t *testing.T) {
	a := testApp(t)
	z, err := zip.OpenReader("data/more.zip")
	if err != nil {
		t.Skip(err)
	}
	defer z.Close()
	for _, f := range z.File {
		a.files[f.Name] = f
	}
	m, err := a.meanings()
	if err != nil {
		t.Fatal(err)
	}
	all := &verseText{text: map[int]string{}}
	for _, id := range m.ids {
		all.text[id] = "x"
	}
	for q, want := range map[string][2]int{"How do I forgive someone who hurt me?": {40018021, 40018035}, "Jesus calms a storm": {40008023, 40008027}} {
		ok := false
		for _, p := range m.nearest(m.place(q), 1, 66, 0, all)[:12] {
			ok = ok || p.ID <= want[1] && p.End >= want[0]
		}
		if !ok {
			t.Error(q, "did not find", want)
		}
	}
	if m.place("!!! ???") != nil || len(m.nearest(nil, 1, 66, 0, all)) != 0 {
		t.Error("no words should find nothing")
	}
}
