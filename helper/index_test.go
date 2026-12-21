package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

func setupIndexWorkspace(t *testing.T) (string, string) {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(dir, "work")
	if err := os.Mkdir(root, 0755); err != nil {
		t.Fatal(err)
	}
	res := Request{Root: root, Op: "inspect", Path: "."}.run()
	return root, res["id"].(string)
}

func runExpectFail(t *testing.T, fn func()) (msg string) {
	t.Helper()
	defer func() {
		r := recover()
		if r == nil {
			t.Fatal("expected failure panic, got none")
		}
		if f, ok := r.(failure); ok {
			msg = string(f)
		} else {
			t.Fatalf("expected failure type, got %T: %v", r, r)
		}
	}()
	fn()
	return ""
}

func TestIndexBatchPreviewPinAndCacheHit(t *testing.T) {
	root, id := setupIndexWorkspace(t)
	docs := filepath.Join(root, "docs")
	nested := filepath.Join(docs, "sub")
	if err := os.MkdirAll(nested, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(docs, "a.txt"), []byte("hello world"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(nested, "b.txt"), []byte("nested note"), 0644); err != nil {
		t.Fatal(err)
	}

	// Preview returns parent pin
	prev := Request{Root: root, ID: id, Key: "k", Op: "index_batch", Path: "docs", Preview: true}.run()
	parent, ok := prev["parent"].(string)
	if !ok || parent == "" {
		t.Fatalf("expected parent pin, got %#v", prev)
	}

	// Non-preview snapshot also returns the same parent pin for subsequent index_batch calls
	snap := Request{Root: root, ID: id, Key: "k", Op: "snapshot", Path: "docs"}.run()
	if snap["parent"] != parent {
		t.Fatalf("expected snapshot parent %q, got %#v", parent, snap["parent"])
	}

	// Wrong parent pin fails
	runExpectFail(t, func() {
		Request{Root: root, ID: id, Key: "k", Op: "index_batch", Path: "docs", Parent: "wrong-pin"}.run()
	})

	// Initial batch read returns text and version
	out := Request{
		Root:   root,
		ID:     id,
		Key:    "k",
		Op:     "index_batch",
		Path:   "docs",
		Parent: parent,
		IndexFiles: []IndexFile{
			{Path: "docs/a.txt"},
			{Path: "docs/sub/b.txt"},
		},
	}.run()

	entries := out["entries"].([]object)
	if len(entries) != 2 {
		t.Fatalf("expected 2 entries, got %d: %#v", len(entries), entries)
	}
	if entries[0]["text"] != "hello world" || entries[0]["truncated"] != false {
		t.Fatalf("unexpected first entry: %#v", entries[0])
	}
	if entries[1]["text"] != "nested note" || entries[1]["truncated"] != false {
		t.Fatalf("unexpected second entry: %#v", entries[1])
	}
	verA := entries[0]["version"].(string)
	verB := entries[1]["version"].(string)
	if verA == "" || verB == "" {
		t.Fatal("expected non-empty versions")
	}

	// Cache hit: matching non-empty version omits text; stale version returns new text
	if err := os.WriteFile(filepath.Join(nested, "b.txt"), []byte("updated note"), 0644); err != nil {
		t.Fatal(err)
	}
	cached := Request{
		Root:   root,
		ID:     id,
		Key:    "k",
		Op:     "index_batch",
		Path:   "docs",
		Parent: parent,
		IndexFiles: []IndexFile{
			{Path: "docs/a.txt", Version: verA},
			{Path: "docs/sub/b.txt", Version: verB},
		},
	}.run()
	cEntries := cached["entries"].([]object)
	if len(cEntries) != 2 {
		t.Fatalf("expected 2 cached entries, got %d", len(cEntries))
	}
	if _, hasText := cEntries[0]["text"]; hasText {
		t.Fatalf("expected text to be omitted on cache hit, got %#v", cEntries[0])
	}
	if cEntries[0]["version"] != verA {
		t.Fatalf("expected matching version %s, got %#v", verA, cEntries[0]["version"])
	}
	if cEntries[1]["text"] != "updated note" || cEntries[1]["version"] == verB {
		t.Fatalf("expected refreshed text and version for modified file, got %#v", cEntries[1])
	}
}

func TestIndexBatchUTF8Truncation(t *testing.T) {
	root, id := setupIndexWorkspace(t)
	// Build a file > 32768 bytes where a 4-byte emoji straddles byte 32768.
	content := strings.Repeat("a", 32766) + "🌳" + strings.Repeat("b", 100)
	if err := os.WriteFile(filepath.Join(root, "big.txt"), []byte(content), 0644); err != nil {
		t.Fatal(err)
	}

	out := Request{
		Root:       root,
		ID:         id,
		Key:        "k",
		Op:         "index_batch",
		Path:       ".",
		IndexFiles: []IndexFile{{Path: "big.txt"}},
	}.run()

	entries := out["entries"].([]object)
	if len(entries) != 1 {
		t.Fatalf("expected 1 entry, got %d", len(entries))
	}
	text := entries[0]["text"].(string)
	if !utf8.ValidString(text) {
		t.Fatal("truncated text is not valid UTF-8")
	}
	if len(text) != 32766 {
		t.Fatalf("expected UTF-8 safe cut at 32766 bytes, got %d", len(text))
	}
	if entries[0]["truncated"] != true {
		t.Fatalf("expected truncated=true, got %#v", entries[0]["truncated"])
	}
}

func TestIndexBatchOmitsUnsafeAndEnforcesBatchLimit(t *testing.T) {
	root, id := setupIndexWorkspace(t)
	docs := filepath.Join(root, "docs")
	other := filepath.Join(root, "other")
	if err := os.MkdirAll(docs, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(other, 0755); err != nil {
		t.Fatal(err)
	}

	okFile := filepath.Join(docs, "ok.txt")
	if err := os.WriteFile(okFile, []byte("safe"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(docs, "too-big.txt"), make([]byte, (256<<10)+1), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(docs, "binary.bin"), []byte("a\x00b"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(docs, "badutf8.txt"), []byte{0xff, 0xfe}, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(docs, ".env"), []byte("SECRET=1"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(other, "sibling.txt"), []byte("outside"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(okFile, filepath.Join(docs, "link.txt")); err != nil {
		t.Fatal(err)
	}
	linkedTarget := filepath.Join(docs, "hard.txt")
	if err := os.WriteFile(linkedTarget, []byte("dup"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(linkedTarget, filepath.Join(docs, "hard2.txt")); err != nil {
		t.Fatal(err)
	}

	out := Request{
		Root: root,
		ID:   id,
		Key:  "k",
		Op:   "index_batch",
		Path: "docs",
		IndexFiles: []IndexFile{
			{Path: "docs/ok.txt"},
			{Path: "docs/too-big.txt"},
			{Path: "docs/binary.bin"},
			{Path: "docs/badutf8.txt"},
			{Path: "docs/.env"},
			{Path: "docs/link.txt"},
			{Path: "docs/hard.txt"},
			{Path: "other/sibling.txt"},
			{Path: "../outside.txt"},
			{Path: "docs/missing.txt"},
		},
	}.run()

	entries := out["entries"].([]object)
	if len(entries) != 1 || entries[0]["path"] != "docs/ok.txt" {
		t.Fatalf("expected only docs/ok.txt, got %#v", entries)
	}

	// Exceeding 24 files in a batch fails
	tooMany := make([]IndexFile, 25)
	for i := range tooMany {
		tooMany[i] = IndexFile{Path: "docs/ok.txt"}
	}
	runExpectFail(t, func() {
		Request{Root: root, ID: id, Key: "k", Op: "index_batch", Path: "docs", IndexFiles: tooMany}.run()
	})
}
