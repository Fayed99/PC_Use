package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func runReq(q Request) (res object, errMsg string) {
	defer func() {
		if r := recover(); r != nil {
			if f, ok := r.(failure); ok {
				errMsg = string(f)
			} else {
				errMsg = fmt.Sprintf("panic: %v", r)
			}
		}
	}()
	return q.run(), ""
}

func setupRoot(t *testing.T) (string, string) {
	t.Helper()
	dir := t.TempDir()
	realDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatalf("eval symlinks: %v", err)
	}
	res, errMsg := runReq(Request{Op: "inspect", Root: realDir, Path: "."})
	if errMsg != "" {
		t.Fatalf("inspect failed: %s", errMsg)
	}
	return realDir, res["id"].(string)
}

func mustWriteFile(t *testing.T, p string, data []byte, perm os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(p, data, perm); err != nil {
		t.Fatalf("write %s: %v", p, err)
	}
}

func TestMetadataOperation(t *testing.T) {
	root, id := setupRoot(t)
	blocked := filepath.Join(root, "blocked")
	mustWriteFile(t, filepath.Join(root, "docs", "note.TXT"), []byte("hello\x00world"), 0640)
	mustWriteFile(t, filepath.Join(blocked, "secret.txt"), []byte("no"), 0600)
	mustWriteFile(t, filepath.Join(root, ".ssh", "id_rsa"), []byte("key"), 0600)
	mustWriteFile(t, filepath.Join(root, ".env"), []byte("SECRET=1"), 0600)

	// Regular binary-like file metadata without contents
	res, errMsg := runReq(Request{Op: "metadata", Root: root, ID: id, Path: "docs/note.TXT", Block: []string{blocked}})
	if errMsg != "" {
		t.Fatalf("metadata file failed: %s", errMsg)
	}
	if res["path"] != "docs/note.TXT" || res["name"] != "note.TXT" {
		t.Fatalf("unexpected path/name: %#v", res)
	}
	if res["folder"] != false || res["type"] != "file" {
		t.Fatalf("expected file type: %#v", res)
	}
	if res["size"].(int64) != 11 {
		t.Fatalf("expected size 11, got %v", res["size"])
	}
	if res["extension"] != ".txt" {
		t.Fatalf("expected .txt extension, got %v", res["extension"])
	}
	if _, hasText := res["text"]; hasText {
		t.Fatalf("metadata must not include text")
	}
	if _, hasB64 := res["base64"]; hasB64 {
		t.Fatalf("metadata must not include base64")
	}
	if _, err := time.Parse(time.RFC3339Nano, res["modified"].(string)); err != nil {
		t.Fatalf("invalid modified timestamp: %v", err)
	}
	info, err := os.Stat(filepath.Join(root, "docs", "note.TXT"))
	if err != nil {
		t.Fatal(err)
	}
	if res["permissions"] != fmt.Sprintf("%04o", info.Mode().Perm()) {
		t.Fatalf("expected file permissions, got %v", res["permissions"])
	}

	// Folder and workspace root metadata
	dirRes, errMsg := runReq(Request{Op: "metadata", Root: root, ID: id, Path: "docs"})
	if errMsg != "" {
		t.Fatalf("metadata dir failed: %s", errMsg)
	}
	if dirRes["folder"] != true || dirRes["type"] != "folder" || dirRes["extension"] != "" {
		t.Fatalf("unexpected folder metadata: %#v", dirRes)
	}
	rootRes, errMsg := runReq(Request{Op: "metadata", Root: root, ID: id, Path: "."})
	if errMsg != "" {
		t.Fatalf("metadata root failed: %s", errMsg)
	}
	if rootRes["folder"] != true || rootRes["path"] != "." {
		t.Fatalf("unexpected root metadata: %#v", rootRes)
	}

	// Preview mode for ask + parent pinning
	prev, errMsg := runReq(Request{Op: "metadata", Root: root, ID: id, Path: "docs/note.TXT", Preview: true})
	if errMsg != "" {
		t.Fatalf("metadata preview failed: %s", errMsg)
	}
	parentID, ok := prev["parent"].(string)
	if !ok || parentID == "" {
		t.Fatalf("expected parent id in preview, got %#v", prev)
	}
	if _, errMsg := runReq(Request{Op: "metadata", Root: root, ID: id, Path: "docs/note.TXT", Parent: parentID}); errMsg != "" {
		t.Fatalf("metadata with pinned parent failed: %s", errMsg)
	}
	if _, errMsg := runReq(Request{Op: "metadata", Root: root, ID: id, Path: "docs/note.TXT", Parent: "wrong-parent"}); errMsg == "" {
		t.Fatalf("expected parent mismatch error")
	}

	// Exclusions, symlinks, hardlinks, and traversal
	if err := os.Symlink(filepath.Join(root, "docs", "note.TXT"), filepath.Join(root, "sym.txt")); err != nil {
		t.Fatalf("symlink: %v", err)
	}
	if err := os.Link(filepath.Join(root, "docs", "note.TXT"), filepath.Join(root, "hard.txt")); err != nil {
		t.Fatalf("hardlink: %v", err)
	}
	for _, bad := range []string{"../", "/etc/passwd", "sym.txt", "hard.txt", ".ssh/id_rsa", ".env", "blocked/secret.txt", "missing.txt", "a\\b", "x:ads"} {
		if _, errMsg := runReq(Request{Op: "metadata", Root: root, ID: id, Path: bad, Block: []string{blocked}}); errMsg == "" {
			t.Fatalf("expected error for %q", bad)
		}
	}
}

func TestDuplicatesOperation(t *testing.T) {
	root, id := setupRoot(t)
	blocked := filepath.Join(root, "blocked")
	dupA := []byte("duplicate payload alpha")
	dupB := []byte("duplicate payload beta!!")
	sameSizeDiff := []byte("different payload alpha") // same len as dupA (23 bytes)

	mustWriteFile(t, filepath.Join(root, "a", "one.txt"), dupA, 0644)
	mustWriteFile(t, filepath.Join(root, "b", "nested", "two.txt"), dupA, 0644)
	mustWriteFile(t, filepath.Join(root, "b", "diff.txt"), sameSizeDiff, 0644)
	mustWriteFile(t, filepath.Join(root, "c", "x.bin"), dupB, 0644)
	mustWriteFile(t, filepath.Join(root, "c", "y.bin"), dupB, 0644)
	mustWriteFile(t, filepath.Join(root, "c", "z.bin"), dupB, 0644)
	mustWriteFile(t, filepath.Join(root, "unique.txt"), []byte("only-one-size"), 0644)

	// Excluded files with identical content to dupA must not appear
	mustWriteFile(t, filepath.Join(root, ".ssh", "copy.txt"), dupA, 0600)
	mustWriteFile(t, filepath.Join(root, ".env"), dupA, 0600)
	mustWriteFile(t, filepath.Join(root, "node_modules", "pkg", "copy.txt"), dupA, 0644)
	mustWriteFile(t, filepath.Join(blocked, "copy.txt"), dupA, 0644)

	// Symlink to file & symlink to dir must be ignored
	if err := os.Symlink(filepath.Join(root, "a", "one.txt"), filepath.Join(root, "sym-copy.txt")); err != nil {
		t.Fatalf("symlink file: %v", err)
	}
	if err := os.Symlink(filepath.Join(root, "a"), filepath.Join(root, "sym-dir")); err != nil {
		t.Fatalf("symlink dir: %v", err)
	}
	// Hardlink pair has nlink=2, so both links are excluded by rooted open
	mustWriteFile(t, filepath.Join(root, "hl1.txt"), []byte("hardlinked-content"), 0644)
	if err := os.Link(filepath.Join(root, "hl1.txt"), filepath.Join(root, "hl2.txt")); err != nil {
		t.Fatalf("hardlink: %v", err)
	}

	res, errMsg := runReq(Request{Op: "duplicates", Root: root, ID: id, Path: ".", Block: []string{blocked}})
	if errMsg != "" {
		t.Fatalf("duplicates failed: %s", errMsg)
	}
	if res["partial"] != false {
		t.Fatalf("expected partial=false, got %v", res["partial"])
	}
	groups := res["groups"].([]object)
	if len(groups) != 2 {
		t.Fatalf("expected 2 groups, got %d: %#v", len(groups), groups)
	}

	// Group 0 should be dupB (wastedBytes = 24*2 = 48 > 23*1 = 23)
	sumB := sha256.Sum256(dupB)
	sumA := sha256.Sum256(dupA)
	if groups[0]["sha256"] != hex.EncodeToString(sumB[:]) {
		t.Fatalf("expected dupB first, got %#v", groups[0])
	}
	if !reflect.DeepEqual(groups[0]["paths"], []string{"c/x.bin", "c/y.bin", "c/z.bin"}) {
		t.Fatalf("unexpected group 0 paths: %#v", groups[0]["paths"])
	}
	if groups[0]["wastedBytes"].(int64) != int64(len(dupB)*2) {
		t.Fatalf("unexpected group 0 wastedBytes: %v", groups[0]["wastedBytes"])
	}

	if groups[1]["sha256"] != hex.EncodeToString(sumA[:]) {
		t.Fatalf("expected dupA second, got %#v", groups[1])
	}
	if !reflect.DeepEqual(groups[1]["paths"], []string{"a/one.txt", "b/nested/two.txt"}) {
		t.Fatalf("unexpected group 1 paths: %#v", groups[1]["paths"])
	}

	// Unique-sized file must not be hashed (6 files hashed: 3 of dupB + 2 of dupA + 1 sameSizeDiff)
	if res["filesHashed"].(int) != 6 {
		t.Fatalf("expected 6 files hashed, got %v", res["filesHashed"])
	}
	if res["duplicateFiles"].(int) != 3 {
		t.Fatalf("expected 3 duplicateFiles, got %v", res["duplicateFiles"])
	}

	// Subdirectory scope
	subRes, errMsg := runReq(Request{Op: "duplicates", Root: root, ID: id, Path: "c"})
	if errMsg != "" {
		t.Fatalf("duplicates sub failed: %s", errMsg)
	}
	subGroups := subRes["groups"].([]object)
	if len(subGroups) != 1 || !reflect.DeepEqual(subGroups[0]["paths"], []string{"c/x.bin", "c/y.bin", "c/z.bin"}) {
		t.Fatalf("unexpected sub groups: %#v", subGroups)
	}

	// Preview mode for ask
	prev, errMsg := runReq(Request{Op: "duplicates", Root: root, ID: id, Path: "c", Preview: true})
	if errMsg != "" {
		t.Fatalf("duplicates preview failed: %s", errMsg)
	}
	if prev["parent"] == "" || prev["path"] != "c" {
		t.Fatalf("unexpected preview: %#v", prev)
	}
	if _, hasGroups := prev["groups"]; hasGroups {
		t.Fatalf("preview must not scan or return groups")
	}
	if _, errMsg := runReq(Request{Op: "duplicates", Root: root, ID: id, Path: "c", Parent: prev["parent"].(string)}); errMsg != "" {
		t.Fatalf("duplicates with pinned parent failed: %s", errMsg)
	}
	if _, errMsg := runReq(Request{Op: "duplicates", Root: root, ID: id, Path: "c", Parent: "bad-parent"}); errMsg == "" {
		t.Fatalf("expected parent mismatch error")
	}

	// Reject regular file, excluded path, symlink dir
	if _, errMsg := runReq(Request{Op: "duplicates", Root: root, ID: id, Path: "unique.txt"}); !strings.Contains(errMsg, "directory") {
		t.Fatalf("expected directory error, got %q", errMsg)
	}
	for _, bad := range []string{"../", ".ssh", "sym-dir", "blocked"} {
		if _, errMsg := runReq(Request{Op: "duplicates", Root: root, ID: id, Path: bad, Block: []string{blocked}}); errMsg == "" {
			t.Fatalf("expected error for %q", bad)
		}
	}
}

func TestDuplicatesCaps(t *testing.T) {
	root, id := setupRoot(t)
	for g := 0; g < 4; g++ {
		payload := []byte(strings.Repeat(fmt.Sprintf("%d", g), 40+g*20))
		for i := 0; i < 4; i++ {
			mustWriteFile(t, filepath.Join(root, fmt.Sprintf("g%d", g), fmt.Sprintf("f%d.txt", i)), payload, 0644)
		}
	}

	// Cap files
	fileCap, errMsg := runReq(Request{Op: "duplicates", Root: root, ID: id, Path: ".", MaxFiles: 5})
	if errMsg != "" {
		t.Fatalf("file cap failed: %s", errMsg)
	}
	if fileCap["partial"] != true || fileCap["filesScanned"].(int) > 5 {
		t.Fatalf("expected partial with <=5 scanned, got %#v", fileCap)
	}

	// Cap bytes
	byteCap, errMsg := runReq(Request{Op: "duplicates", Root: root, ID: id, Path: ".", MaxBytes: 120})
	if errMsg != "" {
		t.Fatalf("byte cap failed: %s", errMsg)
	}
	if byteCap["partial"] != true || byteCap["bytesHashed"].(int64) > 120 {
		t.Fatalf("expected partial with <=120 bytes hashed, got %#v", byteCap)
	}

	// Cap output groups and paths per group
	outCap, errMsg := runReq(Request{Op: "duplicates", Root: root, ID: id, Path: ".", MaxGroups: 2, MaxPaths: 2})
	if errMsg != "" {
		t.Fatalf("output cap failed: %s", errMsg)
	}
	groups := outCap["groups"].([]object)
	if outCap["partial"] != true || len(groups) != 2 {
		t.Fatalf("expected partial with 2 groups, got %#v", outCap)
	}
	for _, g := range groups {
		if len(g["paths"].([]string)) != 2 || g["count"].(int) != 4 {
			t.Fatalf("expected 2 capped paths and count 4, got %#v", g)
		}
	}
}
