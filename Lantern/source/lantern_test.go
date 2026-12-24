package main

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"lantern/library"
)

func testBooks() []bookInfo {
	long := make([]int, 150)
	for i := range long {
		long[i] = 17
	}
	return []bookInfo{{N: 1, Name: "Psalms", Osis: "Ps", ID: "PSA", Ch: 150, V: long}, {N: 2, Name: "Ruth", Osis: "Ruth", ID: "RUT", Ch: 4, V: []int{22, 23, 18, 22}}, {N: 3, Name: "John", Osis: "John", ID: "JHN", Ch: 21, V: make([]int, 21)}, {N: 4, Name: "Jude", Osis: "Jude", ID: "JUD", Ch: 1, V: []int{25}}}
}

// The ESV terms cap what an application may hold: 500 verses, or half a book.
func TestCacheStaysWithinTerms(t *testing.T) {
	e := &esv{books: testBooks()}
	add := func(b, c int) {
		e.remember(esvChapter{Key: strings.Repeat("x", b) + "." + strings.Repeat("y", c), Book: b, Verses: e.books[b-1].V[c-1]})
	}
	for c := 1; c <= 60; c++ {
		add(1, c)
	}
	for c := 1; c <= 4; c++ {
		add(2, c)
	}
	add(4, 1)
	total, ruth := 0, 0
	for _, x := range e.cache {
		total += x.Verses
		if x.Book == 2 {
			ruth += x.Verses
		}
	}
	if total > 500 || ruth > 42 || len(e.cache) < 10 {
		t.Fatalf("total %d, Ruth %d, chapters %d", total, ruth, len(e.cache))
	}
}

func TestRecentChaptersSurviveRestart(t *testing.T) {
	d := t.TempDir()
	os.WriteFile(filepath.Join(d, "esv-key.txt"), []byte("k"), 0o600)
	e := newESV(d, testBooks())
	for c := 1; c <= 60; c++ {
		e.remember(esvChapter{"1." + strconv.Itoa(c), 1, 17, "text", time.Now()})
	}
	e.cache[len(e.cache)-1].Got = time.Now().Add(-40 * 24 * time.Hour)
	e.saveRecent()
	n := len(e.cache)
	if got := newESV(d, testBooks()); len(got.cache) != n-1 {
		t.Fatalf("kept %d of %d", len(got.cache), n)
	}
	if err := e.setKey(context.Background(), ""); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(e.recent); !os.IsNotExist(err) {
		t.Fatal("removing the key must remove the saved text")
	}
}

func TestPlainImport(t *testing.T) {
	a := &app{books: testBooks()}
	p, err := library.ReadPlain("Mine", "## John 3:16-18\nGod **loved**.\n\nIn 3 days <b>x</b>\nRuth 1\nWhole chapter\nJohn 4:1: short note", a.lookup)
	if err != nil {
		t.Fatal(err)
	}
	e := p.Chapters["3/3"][0]
	if e.From != 16 || e.To != 18 || !strings.Contains(e.HTML, "<b>loved</b>") || strings.Contains(e.HTML, "<b>x") {
		t.Fatalf("%+v", e)
	}
	if p.Chapters["2/1"][0].From != 0 || !strings.Contains(p.Chapters["3/4"][0].HTML, "short note") {
		t.Fatalf("%+v", p.Chapters)
	}
	if _, err := library.ReadPlain("x", "nothing here", a.lookup); err == nil {
		t.Fatal("want an error")
	}
}

func TestMarkupIsSafe(t *testing.T) {
	for in, want := range map[string]string{
		`<p onclick="x()">Hi <script>alert(1)</script><img src=x onerror=y>there</p>`: `<p>Hi there</p>`,
		`<reference osisRef="John.3.16">Jn 3:16</reference> &lt;b&gt;`:                `<a data-ref="John.3.16">Jn 3:16</a> &lt;b&gt;`,
		`<hi type="bold">a<hi type="italic">b</hi></hi>`:                              `<b>a<i>b</i></b>`,
		`<reference osisRef="&quot;&gt;&lt;script&gt;">x</reference>`:                 `<a data-ref="&#34;&gt;&lt;script&gt;">x</a>`,
	} {
		if got := library.CleanMarkup(in); got != want {
			t.Errorf("%s\n got %s\nwant %s", in, got, want)
		}
	}
}

// Every format must give the same two verses.
func TestBibleFormats(t *testing.T) {
	a := &app{books: testBooks()}
	max := [][]int{make([]int, 150), make([]int, 4), make([]int, 21), make([]int, 1)}
	for name, src := range map[string]string{
		"osis milestones": `<osis><osisText osisIDWork="T"><verse sID="a" osisID="John.3.16"/>God <note>no</note>so<l>loved</l><verse eID="a"/><title>no</title><verse sID="b" osisID="John.3.17"/>For<verse eID="b"/></osisText></osis>`,
		"osis containers": `<osis><osisText><chapter osisID="John.3"><verse osisID="John.3.16">God so <w lemma="x">loved</w></verse> no <verse osisID="John.3.17">For</verse></chapter></osisText></osis>`,
		"zefania":         `<XMLBIBLE><BIBLEBOOK bnumber="3"><CHAPTER cnumber="3"><CAPTION>no</CAPTION><VERS vnumber="16">God so loved</VERS><VERS vnumber="17">For</VERS></CHAPTER></BIBLEBOOK></XMLBIBLE>`,
		"usfx":            `<usfx><book id="John"><id id="John">no</id><c id="3"/><s>no</s><p><v id="16"/>God so<f><ft>no</ft></f> loved<ve/><v id="17"/>For<ve/></p></book></usfx>`,
		"opensong":        `<bible><b n="John"><c n="3"><v n="16">God so loved</v><v n="17">For</v></c></b></bible>`,
		"other xml":       `<bible><testament><book number="3"><chapter number="3"><verse number="16">God so loved</verse><verse number="17">For</verse></chapter></book></testament></bible>`,
		"usfm":            "\\id John\n\\h no\n\\c 3\n\\s1 no\n\\p\n\\v 16 God \\w so|x=\"1\"\\w* loved\\f + \\ft no\\f*\n\\v 17 For\n",
		"json rows":       `{"verses":[{"book_name":"John","book":9,"chapter":3,"verse":16,"text":"God so loved"},{"book_name":"John","chapter":3,"verse":17,"text":"For"}]}`,
		"json tree":       `{"John":{"3":{"16":"God so loved","17":"For"}}}`,
		"json refs":       `{"John 3:16":"God so loved","John 3:17":"For"}`,
		"json table":      `{"resultset":{"row":[{"field":[1,3,3,16,"God so loved"]},{"field":[2,3,3,17,"For"]}]}}`,
		"csv headings":    "Text,Verse,Chapter,Book\n\"God so loved\",16,3,John\nFor,17,3,John\n",
		"csv bare":        "John,3,16,God so loved\nJohn,3,17,For\n",
		"tabs":            "John 3:16\tGod so loved\r\nJohn 3:17\tFor\r\n",
		"headed text":     "# John\n\n[3:16] God so\nloved\n[3:17] For\n",
		"numbered text":   "",
		"utf-16":          "\xff\xfeJ\x00o\x00h\x00n\x00 \x003\x00:\x001\x006\x00 \x00G\x00o\x00d\x00 \x00s\x00o\x00 \x00l\x00o\x00v\x00e\x00d\x00 \x003\x00:\x001\x007\x00 \x00F\x00o\x00r\x00",
	} {
		if name == "numbered text" {
			src = "John 3\n1 x\n2 God so loved\n3 For\n"
			p, _, err := library.ReadBible("t", []byte(src), max, a.lookup)
			if err != nil || p.Verses[3003002] != "God so loved" || p.Verses[3003003] != "For" {
				t.Errorf("%s: %v %v", name, p, err)
			}
			continue
		}
		p, skipped, err := library.ReadBible("t", []byte(src), max, a.lookup)
		if err != nil || len(p.Verses) != 2 || p.Verses[3003016] != "God so loved" || p.Verses[3003017] != "For" || skipped != 0 {
			t.Errorf("%s: %+v skipped %d %v", name, p, skipped, err)
		}
	}
	for _, bad := range []string{"", "hello", "%PDF-1.4", `{"a":1}`, "<html></html>", "SQLite format 3\x00", "<osis><verse osisID='John.3.16'>a</vers", "PK\x03\x04"} {
		if p, _, err := library.ReadBible("t", []byte(bad), max, a.lookup); err == nil {
			t.Errorf("%q gave %v", bad, p.Verses)
		}
	}
}

func TestMyBible(t *testing.T) {
	b, err := os.ReadFile("test/mini.SQLite3")
	if err != nil {
		t.Fatal(err)
	}
	max := make([][]int, 66)
	max[42] = make([]int, 21)
	read := func(b []byte) (*library.Pack, int, error) {
		return library.ReadBible("t", b, max, func(string) int { return 0 })
	}
	p, skipped, err := read(b)
	if err != nil || p.Name != "Mini (test)" || p.Count != 36 || skipped != 1 || p.Verses[43003001] != "Verse 1 long long long" || strings.Count(p.Verses[43003016], "long") != 300 {
		t.Fatalf("%+v %d %v", p, skipped, err)
	}
	for i := range b { // damaged files must fail or read, never crash or hang
		c := append([]byte{}, b...)
		c[i] ^= 0xff
		read(c)
	}
}
