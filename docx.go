package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

// A study as the interface sends it: paragraphs of plain runs.
type docRun struct {
	Text string `json:"t"`
	B    bool   `json:"b"`
	I    bool   `json:"i"`
	Soft bool   `json:"soft"`
	Lang string `json:"lang"` // he or grc
}
type docPara struct {
	Style  string   `json:"style"` // Title, Subtitle, Heading1, Heading2, Quote, Note, Small, Bullet or empty
	Runs   []docRun `json:"runs"`
	Indent int      `json:"indent"` // level in a passage diagram
}

func esc(s string) string {
	var b bytes.Buffer
	xml.EscapeText(&b, []byte(strings.ToValidUTF8(s, "")))
	return b.String()
}

const wns = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`
const xmlHead = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` + "\n"

func writeDocx(w io.Writer, title string, paras []docPara) error {
	var b strings.Builder
	b.WriteString(xmlHead + `<w:document ` + wns + `><w:body>`)
	for _, p := range paras {
		b.WriteString(`<w:p>`)
		if p.Style != "" {
			b.WriteString(`<w:pPr><w:pStyle w:val="` + esc(p.Style) + `"/></w:pPr>`)
		} else if p.Indent > 0 {
			b.WriteString(fmt.Sprintf(`<w:pPr><w:ind w:left="%d"/></w:pPr>`, 440*min(p.Indent, 12)))
		}
		for _, r := range p.Runs {
			b.WriteString(`<w:r><w:rPr>`)
			switch r.Lang {
			case "he":
				b.WriteString(`<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>`)
			case "grc":
				b.WriteString(`<w:rFonts w:ascii="Cambria" w:hAnsi="Cambria" w:cs="Times New Roman"/>`)
			}
			if r.B {
				b.WriteString(`<w:b/>`)
			}
			if r.I {
				b.WriteString(`<w:i/>`)
			}
			if r.Soft {
				b.WriteString(`<w:color w:val="5A6664"/>`)
			}
			if r.Lang == "he" {
				b.WriteString(`<w:szCs w:val="28"/><w:rtl/><w:lang w:bidi="he-IL"/>`)
			} else if r.Lang == "grc" {
				b.WriteString(`<w:lang w:val="el-GR"/>`)
			}
			b.WriteString(`</w:rPr>`)
			for i, line := range strings.Split(r.Text, "\n") {
				if i > 0 {
					b.WriteString(`<w:br/>`)
				}
				b.WriteString(`<w:t xml:space="preserve">` + esc(line) + `</w:t>`)
			}
			b.WriteString(`</w:r>`)
		}
		b.WriteString(`</w:p>`)
	}
	b.WriteString(`<w:sectPr><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1300" w:right="1440" w:bottom="1300" w:left="1440" w:header="720" w:footer="600" w:gutter="0"/></w:sectPr></w:body></w:document>`)

	style := func(id, name, ppr, rpr string) string {
		return fmt.Sprintf(`<w:style w:type="paragraph" w:styleId="%s"><w:name w:val="%s"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr>%s</w:pPr><w:rPr>%s</w:rPr></w:style>`, id, name, ppr, rpr)
	}
	styles := xmlHead + `<w:styles ` + wns + `><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Times New Roman"/><w:sz w:val="23"/><w:szCs w:val="23"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="288" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
		`<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
		style("Title", "Title", `<w:spacing w:after="60" w:line="240" w:lineRule="auto"/>`, `<w:rFonts w:ascii="Cambria" w:hAnsi="Cambria"/><w:b/><w:sz w:val="48"/>`) +
		style("Subtitle", "Subtitle", `<w:spacing w:after="320"/>`, `<w:color w:val="5A6664"/><w:sz w:val="22"/>`) +
		style("Heading1", "heading 1", `<w:keepNext/><w:spacing w:before="340" w:after="100"/><w:outlineLvl w:val="0"/>`, `<w:rFonts w:ascii="Cambria" w:hAnsi="Cambria"/><w:b/><w:color w:val="0F5C56"/><w:sz w:val="30"/>`) +
		style("Heading2", "heading 2", `<w:keepNext/><w:spacing w:before="220" w:after="60"/><w:outlineLvl w:val="1"/>`, `<w:b/><w:sz w:val="24"/>`) +
		style("Quote", "Quote", `<w:pBdr><w:left w:val="single" w:sz="18" w:space="12" w:color="D9A93C"/></w:pBdr><w:ind w:left="360" w:right="240"/>`, `<w:rFonts w:ascii="Cambria" w:hAnsi="Cambria"/>`) +
		style("Note", "Lantern Note", `<w:ind w:left="360"/>`, ``) +
		style("Bullet", "Lantern Bullet", `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="60"/><w:ind w:left="500" w:hanging="260"/>`, ``) +
		style("Small", "Lantern Small", `<w:spacing w:before="60" w:after="60"/>`, `<w:color w:val="5A6664"/><w:sz w:val="17"/>`) + `</w:styles>`
	files := [][2]string{
		{"[Content_Types].xml", xmlHead + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`},
		{"_rels/.rels", xmlHead + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`},
		{"docProps/core.xml", xmlHead + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>` + esc(title) + `</dc:title></cp:coreProperties>`},
		{"word/_rels/document.xml.rels", xmlHead + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>`},
		{"word/document.xml", b.String()},
		{"word/styles.xml", styles},
		{"word/numbering.xml", xmlHead + `<w:numbering ` + wns + `><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="500" w:hanging="260"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`},
		{"word/footer1.xml", xmlHead + `<w:ftr ` + wns + `><w:p><w:pPr><w:pStyle w:val="Small"/><w:jc w:val="center"/></w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`},
	}
	z := zip.NewWriter(w)
	for _, f := range files {
		x, err := z.Create(f[0])
		if err != nil {
			return err
		}
		if _, err := io.WriteString(x, f[1]); err != nil {
			return err
		}
	}
	return z.Close()
}

func (a *app) docx(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Title string
		Paras []docPara
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<20)).Decode(&in); err != nil || len(in.Paras) == 0 {
		fail(w, 400, errors.New("this study is empty"))
		return
	}
	var b bytes.Buffer
	if err := writeDocx(&b, in.Title, in.Paras); err != nil {
		fail(w, 500, err)
		return
	}
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
	w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(in.Title)+".docx")
	w.Write(b.Bytes())
}
