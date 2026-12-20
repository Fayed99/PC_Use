package main

import (
	"archive/zip"
	"bytes"
	"compress/zlib"
	"encoding/xml"
	"fmt"
	"html"
	"io"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"
)

const (
	maxDecompressedXML = 10 << 20 // 10 MiB zip-bomb guard
	defaultMaxChars    = 200000
	hardMaxChars       = 500000
)

func (s scope) extractDocument(p string) object {
	lim := s.q.docLimit()
	f, _ := s.open(p)
	defer f.Close()
	info, e := f.Stat()
	must(e)
	if !info.Mode().IsRegular() {
		fail("Expected a regular document file")
	}
	if info.Size() > lim {
		fail(fmt.Sprintf("Document exceeds %d MiB limit", lim>>20))
	}
	data, e := io.ReadAll(io.LimitReader(f, lim+1))
	must(e)
	if int64(len(data)) > lim {
		fail(fmt.Sprintf("Document exceeds %d MiB limit", lim>>20))
	}

	ext := strings.ToLower(filepath.Ext(p))
	format := strings.TrimPrefix(ext, ".")
	if format == "" {
		format = "text"
	}
	if s.q.Preview {
		return object{"format": format, "size": len(data)}
	}

	var text string
	switch ext {
	case ".pdf":
		text = extractPDF(data)
		format = "pdf"
	case ".docx":
		text = extractDOCX(data)
		format = "docx"
	case ".odt":
		text = extractODT(data)
		format = "odt"
	case ".xlsx":
		text = extractXLSX(data)
		format = "xlsx"
	case ".pptx":
		text = extractPPTX(data)
		format = "pptx"
	case ".html", ".htm", ".xhtml":
		text = extractHTML(string(data))
		format = "html"
	case ".rtf":
		text = extractRTF(string(data))
		format = "rtf"
	default:
		if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
			fail("Unsupported binary document format: " + format)
		}
		text = string(data)
	}

	maxChars := s.q.MaxChars
	if maxChars <= 0 {
		maxChars = defaultMaxChars
	}
	if maxChars > hardMaxChars {
		maxChars = hardMaxChars
	}
	truncated := false
	runes := []rune(text)
	if len(runes) > maxChars {
		text = string(runes[:maxChars])
		truncated = true
	}
	return object{
		"text":      strings.TrimSpace(text),
		"format":    format,
		"size":      len(data),
		"truncated": truncated,
	}
}

func readZipLimited(f *zip.File, budget *int64) ([]byte, error) {
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	if *budget <= 0 {
		fail("Document decompressed size exceeds limit")
	}
	b, err := io.ReadAll(io.LimitReader(rc, *budget+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > *budget {
		fail("Document decompressed size exceeds limit")
	}
	*budget -= int64(len(b))
	return b, nil
}

func xmlText(data []byte, blockTags map[string]bool) string {
	dec := xml.NewDecoder(bytes.NewReader(data))
	var out strings.Builder
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.CharData:
			out.Write(t)
		case xml.EndElement:
			if blockTags[t.Name.Local] {
				out.WriteByte('\n')
			}
		case xml.StartElement:
			if t.Name.Local == "tab" {
				out.WriteByte('\t')
			} else if t.Name.Local == "br" || t.Name.Local == "line-break" {
				out.WriteByte('\n')
			}
		}
	}
	return out.String()
}

func extractDOCX(data []byte) string {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		fail("Invalid DOCX archive")
	}
	budget := int64(maxDecompressedXML)
	var parts []string
	var docXML []byte
	for _, f := range zr.File {
		if f.Name == "word/document.xml" {
			b, err := readZipLimited(f, &budget)
			must(err)
			docXML = b
		}
	}
	if docXML == nil {
		fail("Missing word/document.xml in DOCX")
	}
	parts = append(parts, xmlText(docXML, map[string]bool{"p": true, "tr": true}))
	return strings.Join(parts, "\n")
}

func extractODT(data []byte) string {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		fail("Invalid ODT archive")
	}
	budget := int64(maxDecompressedXML)
	for _, f := range zr.File {
		if f.Name == "content.xml" {
			b, err := readZipLimited(f, &budget)
			must(err)
			return xmlText(b, map[string]bool{"p": true, "h": true, "table-row": true})
		}
	}
	fail("Missing content.xml in ODT")
	return ""
}

func extractPPTX(data []byte) string {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		fail("Invalid PPTX archive")
	}
	var slides []*zip.File
	for _, f := range zr.File {
		if strings.HasPrefix(f.Name, "ppt/slides/slide") && strings.HasSuffix(f.Name, ".xml") {
			slides = append(slides, f)
		}
	}
	sort.Slice(slides, func(i, j int) bool { return slides[i].Name < slides[j].Name })
	budget := int64(maxDecompressedXML)
	var out []string
	for _, f := range slides {
		b, err := readZipLimited(f, &budget)
		must(err)
		if t := strings.TrimSpace(xmlText(b, map[string]bool{"p": true})); t != "" {
			out = append(out, t)
		}
	}
	return strings.Join(out, "\n\n")
}

func extractXLSX(data []byte) string {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		fail("Invalid XLSX archive")
	}
	budget := int64(maxDecompressedXML)
	var shared []string
	var sheets []*zip.File
	for _, f := range zr.File {
		if f.Name == "xl/sharedStrings.xml" {
			b, err := readZipLimited(f, &budget)
			must(err)
			dec := xml.NewDecoder(bytes.NewReader(b))
			var cur strings.Builder
			inSI := false
			for {
				tok, err := dec.Token()
				if err != nil {
					break
				}
				switch t := tok.(type) {
				case xml.StartElement:
					if t.Name.Local == "si" {
						inSI = true
						cur.Reset()
					}
				case xml.CharData:
					if inSI {
						cur.Write(t)
					}
				case xml.EndElement:
					if t.Name.Local == "si" {
						shared = append(shared, cur.String())
						inSI = false
					}
				}
			}
		} else if strings.HasPrefix(f.Name, "xl/worksheets/sheet") && strings.HasSuffix(f.Name, ".xml") {
			sheets = append(sheets, f)
		}
	}
	sort.Slice(sheets, func(i, j int) bool { return sheets[i].Name < sheets[j].Name })
	var out strings.Builder
	for _, f := range sheets {
		b, err := readZipLimited(f, &budget)
		must(err)
		dec := xml.NewDecoder(bytes.NewReader(b))
		cellType := ""
		inVal := false
		var val strings.Builder
		firstInRow := true
		for {
			tok, err := dec.Token()
			if err != nil {
				break
			}
			switch t := tok.(type) {
			case xml.StartElement:
				switch t.Name.Local {
				case "row":
					firstInRow = true
				case "c":
					cellType = ""
					for _, a := range t.Attr {
						if a.Name.Local == "t" {
							cellType = a.Value
						}
					}
				case "v", "t":
					inVal = true
					val.Reset()
				}
			case xml.CharData:
				if inVal {
					val.Write(t)
				}
			case xml.EndElement:
				switch t.Name.Local {
				case "v", "t":
					if inVal {
						if !firstInRow {
							out.WriteByte('\t')
						}
						firstInRow = false
						text := val.String()
						if cellType == "s" {
							idx := 0
							for _, ch := range text {
								if ch >= '0' && ch <= '9' {
									idx = idx*10 + int(ch-'0')
								}
							}
							if idx >= 0 && idx < len(shared) {
								text = shared[idx]
							}
						}
						out.WriteString(text)
						inVal = false
					}
				case "row":
					out.WriteByte('\n')
				}
			}
		}
		out.WriteByte('\n')
	}
	return out.String()
}

var (
	reScriptStyle = regexp.MustCompile(`(?is)<(script|style)[^>]*>.*?</(script|style)>`)
	reHTMLTag     = regexp.MustCompile(`<[^>]+>`)
	reRTFGroup    = regexp.MustCompile(`\{\\(?:fonttbl|colortbl|stylesheet|info)[^}]*\}`)
	reRTFCtrl     = regexp.MustCompile(`\\[a-zA-Z]+-?\d*\s?|[{}]`)
)

func extractHTML(s string) string {
	s = reScriptStyle.ReplaceAllString(s, " ")
	s = reHTMLTag.ReplaceAllString(s, " ")
	return html.UnescapeString(s)
}

func extractRTF(s string) string {
	s = reRTFGroup.ReplaceAllString(s, "")
	s = strings.ReplaceAll(s, `\par`, "\n")
	s = strings.ReplaceAll(s, `\line`, "\n")
	s = reRTFCtrl.ReplaceAllString(s, "")
	return s
}

func extractPDF(data []byte) string {
	// Prefer system pdftotext if installed, piping bytes via stdin so it never accesses disk.
	if bin, err := exec.LookPath("pdftotext"); err == nil {
		cmd := exec.Command(bin, "-", "-")
		cmd.Stdin = bytes.NewReader(data)
		var out bytes.Buffer
		cmd.Stdout = &out
		if err := cmd.Run(); err == nil && out.Len() > 0 {
			return out.String()
		}
	}
	// Pure-Go fallback: scan PDF streams (raw and FlateDecode) for Tj / TJ text operators.
	return extractPDFFallback(data)
}

func extractPDFFallback(data []byte) string {
	var out strings.Builder
	pos := 0
	for {
		idx := bytes.Index(data[pos:], []byte("stream"))
		if idx < 0 {
			break
		}
		start := pos + idx + len("stream")
		if start < len(data) && data[start] == '\r' {
			start++
		}
		if start < len(data) && data[start] == '\n' {
			start++
		}
		endIdx := bytes.Index(data[start:], []byte("endstream"))
		if endIdx < 0 {
			break
		}
		raw := data[start : start+endIdx]
		pos = start + endIdx + len("endstream")

		chunk := raw
		if r, err := zlib.NewReader(bytes.NewReader(raw)); err == nil {
			if dec, err := io.ReadAll(io.LimitReader(r, 4<<20)); err == nil && len(dec) > 0 {
				chunk = dec
			}
			r.Close()
		}
		extractPDFTextOps(chunk, &out)
	}
	if out.Len() == 0 {
		// Try scanning top-level data directly in case of uncompressed inline content.
		extractPDFTextOps(data, &out)
	}
	return out.String()
}

func extractPDFTextOps(content []byte, out *strings.Builder) {
	// Extract literal strings (...) inside BT ... ET blocks.
	i := 0
	for i < len(content) {
		bt := bytes.Index(content[i:], []byte("BT"))
		if bt < 0 {
			break
		}
		i += bt + 2
		et := bytes.Index(content[i:], []byte("ET"))
		if et < 0 {
			et = len(content) - i
		}
		block := content[i : i+et]
		i += et + 2
		wrote := false
		for j := 0; j < len(block); j++ {
			if block[j] == '(' {
				j++
				depth := 1
				for j < len(block) && depth > 0 {
					c := block[j]
					if c == '\\' && j+1 < len(block) {
						j++
						switch block[j] {
						case 'n':
							out.WriteByte('\n')
						case 'r':
							out.WriteByte('\r')
						case 't':
							out.WriteByte('\t')
						default:
							out.WriteByte(block[j])
						}
						wrote = true
					} else if c == '(' {
						depth++
						out.WriteByte(c)
						wrote = true
					} else if c == ')' {
						depth--
						if depth > 0 {
							out.WriteByte(c)
						}
					} else if c >= 32 && c < 127 {
						out.WriteByte(c)
						wrote = true
					}
					j++
				}
			}
		}
		if wrote {
			out.WriteByte('\n')
		}
	}
}
