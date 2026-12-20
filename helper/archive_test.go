package main

import (
	"archive/zip"
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func buildCustomZip(t *testing.T, dest string, entries []struct {
	name string
	body []byte
	mode os.FileMode
}) {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, e := range entries {
		hdr := &zip.FileHeader{
			Name:   e.name,
			Method: zip.Deflate,
		}
		if e.mode != 0 {
			hdr.SetMode(e.mode)
		}
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			t.Fatalf("create zip header %s: %v", e.name, err)
		}
		if len(e.body) > 0 {
			if _, err := w.Write(e.body); err != nil {
				t.Fatalf("write zip body %s: %v", e.name, err)
			}
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("close zip: %v", err)
	}
	mustWriteFile(t, dest, buf.Bytes(), 0644)
}

func assertNoStageLeftovers(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("readdir %s: %v", dir, err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".folderport-") {
			t.Fatalf("found leftover staging entry %q in %s", e.Name(), dir)
		}
	}
}

func TestCompressAndExtractZipRoundTrip(t *testing.T) {
	root, id := setupRoot(t)
	blocked := filepath.Join(root, "src", "blocked")

	mustWriteFile(t, filepath.Join(root, "src", "hello.txt"), []byte("hello zip world"), 0644)
	mustWriteFile(t, filepath.Join(root, "src", "sub", "data.bin"), []byte{0, 1, 2, 3, 255}, 0640)
	if err := os.MkdirAll(filepath.Join(root, "src", "empty"), 0755); err != nil {
		t.Fatalf("mkdir empty: %v", err)
	}

	// Sensitive, blocked, symlink, and hardlink items must be excluded from archive
	mustWriteFile(t, filepath.Join(root, "src", ".env"), []byte("SECRET=1"), 0600)
	mustWriteFile(t, filepath.Join(root, "src", ".ssh", "id_rsa"), []byte("key"), 0600)
	mustWriteFile(t, filepath.Join(root, "src", "node_modules", "pkg", "a.js"), []byte("js"), 0644)
	mustWriteFile(t, filepath.Join(blocked, "nope.txt"), []byte("blocked"), 0644)
	if err := os.Symlink(filepath.Join(root, "src", "hello.txt"), filepath.Join(root, "src", "sym.txt")); err != nil {
		t.Fatalf("symlink file: %v", err)
	}
	if err := os.Symlink(filepath.Join(root, "src", "sub"), filepath.Join(root, "src", "sym-dir")); err != nil {
		t.Fatalf("symlink dir: %v", err)
	}
	mustWriteFile(t, filepath.Join(root, "src", "hl1.txt"), []byte("hardlink"), 0644)
	if err := os.Link(filepath.Join(root, "src", "hl1.txt"), filepath.Join(root, "src", "hl2.txt")); err != nil {
		t.Fatalf("hardlink: %v", err)
	}

	// Preview compress_zip
	prev, errMsg := runReq(Request{Op: "compress_zip", Root: root, ID: id, Path: "src", Destination: "out/archive.zip", Preview: true, Block: []string{blocked}})
	if errMsg == "" {
		t.Fatalf("expected error because parent dir out does not exist yet")
	}
	if err := os.MkdirAll(filepath.Join(root, "out"), 0755); err != nil {
		t.Fatalf("mkdir out: %v", err)
	}
	prev, errMsg = runReq(Request{Op: "compress_zip", Root: root, ID: id, Path: "src", Destination: "out/archive.zip", Preview: true, Block: []string{blocked}})
	if errMsg != "" {
		t.Fatalf("compress preview failed: %s", errMsg)
	}
	if _, err := os.Stat(filepath.Join(root, "out", "archive.zip")); !os.IsNotExist(err) {
		t.Fatalf("preview must not create zip file")
	}
	if _, errMsg := runReq(Request{Op: "compress_zip", Root: root, ID: id, Path: "src", Destination: "out/archive.zip", Parent: "bad-parent", Block: []string{blocked}}); errMsg == "" {
		t.Fatalf("expected parent mismatch error")
	}

	// Execute compress_zip with pinned parent
	comp, errMsg := runReq(Request{Op: "compress_zip", Root: root, ID: id, Path: "src", Destination: "out/archive.zip", Parent: prev["parent"].(string), Block: []string{blocked}})
	if errMsg != "" {
		t.Fatalf("compress_zip failed: %s", errMsg)
	}
	if comp["compressed"] != true || comp["uncompressedBytes"].(int64) != 20 {
		t.Fatalf("unexpected compress result: %#v", comp)
	}
	// No overwrite on existing zip
	if _, errMsg := runReq(Request{Op: "compress_zip", Root: root, ID: id, Path: "src", Destination: "out/archive.zip"}); !strings.Contains(errMsg, "exists") {
		t.Fatalf("expected destination exists error, got %q", errMsg)
	}

	// Preview extract_zip
	exPrev, errMsg := runReq(Request{Op: "extract_zip", Root: root, ID: id, Path: "out/archive.zip", Destination: "unpacked", Preview: true})
	if errMsg != "" {
		t.Fatalf("extract preview failed: %s", errMsg)
	}
	if exPrev["uncompressedBytes"].(int64) != 20 {
		t.Fatalf("unexpected extract preview: %#v", exPrev)
	}
	if _, err := os.Stat(filepath.Join(root, "unpacked")); !os.IsNotExist(err) {
		t.Fatalf("extract preview must not create destination dir")
	}

	// Execute extract_zip with pinned parent
	ex, errMsg := runReq(Request{Op: "extract_zip", Root: root, ID: id, Path: "out/archive.zip", Destination: "unpacked", Parent: exPrev["parent"].(string)})
	if errMsg != "" {
		t.Fatalf("extract_zip failed: %s", errMsg)
	}
	if ex["extracted"] != true || ex["uncompressedBytes"].(int64) != 20 {
		t.Fatalf("unexpected extract result: %#v", ex)
	}

	// Verify extracted contents & excluded items absent
	gotHello, err := os.ReadFile(filepath.Join(root, "unpacked", "hello.txt"))
	if err != nil || string(gotHello) != "hello zip world" {
		t.Fatalf("unexpected hello.txt: %q err=%v", gotHello, err)
	}
	gotBin, err := os.ReadFile(filepath.Join(root, "unpacked", "sub", "data.bin"))
	if err != nil || !bytes.Equal(gotBin, []byte{0, 1, 2, 3, 255}) {
		t.Fatalf("unexpected data.bin: %v err=%v", gotBin, err)
	}
	if st, err := os.Stat(filepath.Join(root, "unpacked", "empty")); err != nil || !st.IsDir() {
		t.Fatalf("expected empty dir to be preserved")
	}
	for _, excluded := range []string{".env", ".ssh", "node_modules", "blocked", "sym.txt", "sym-dir", "hl1.txt", "hl2.txt"} {
		if _, err := os.Lstat(filepath.Join(root, "unpacked", excluded)); !os.IsNotExist(err) {
			t.Fatalf("excluded entry %q should not be in extracted archive", excluded)
		}
	}

	// No overwrite on existing destination directory
	if _, errMsg := runReq(Request{Op: "extract_zip", Root: root, ID: id, Path: "out/archive.zip", Destination: "unpacked"}); !strings.Contains(errMsg, "exists") {
		t.Fatalf("expected destination exists error, got %q", errMsg)
	}

	// Compressing workspace root "." into "root.zip" works without self-inclusion
	rootComp, errMsg := runReq(Request{Op: "compress_zip", Root: root, ID: id, Path: ".", Destination: "root.zip", Block: []string{blocked}})
	if errMsg != "" {
		t.Fatalf("compress root failed: %s", errMsg)
	}
	if rootComp["compressed"] != true {
		t.Fatalf("unexpected root compress result: %#v", rootComp)
	}
	assertNoStageLeftovers(t, root)
	assertNoStageLeftovers(t, filepath.Join(root, "out"))
}

func TestExtractZipSecurityAndCleanup(t *testing.T) {
	root, id := setupRoot(t)

	cases := []struct {
		name    string
		entries []struct {
			name string
			body []byte
			mode os.FileMode
		}
		wantErr string
	}{
		{
			name: "zip-slip-dotdot",
			entries: []struct {
				name string
				body []byte
				mode os.FileMode
			}{
				{name: "../escape.txt", body: []byte("evil")},
			},
			wantErr: "Unsafe path",
		},
		{
			name: "zip-slip-nested-dotdot",
			entries: []struct {
				name string
				body []byte
				mode os.FileMode
			}{
				{name: "a/../../escape.txt", body: []byte("evil")},
			},
			wantErr: "Unsafe path",
		},
		{
			name: "zip-slip-absolute",
			entries: []struct {
				name string
				body []byte
				mode os.FileMode
			}{
				{name: "/etc/passwd", body: []byte("evil")},
			},
			wantErr: "Unsafe path",
		},
		{
			name: "zip-slip-backslash",
			entries: []struct {
				name string
				body []byte
				mode os.FileMode
			}{
				{name: `a\b.txt`, body: []byte("evil")},
			},
			wantErr: "Unsafe path",
		},
		{
			name: "symlink-entry",
			entries: []struct {
				name string
				body []byte
				mode os.FileMode
			}{
				{name: "link", body: []byte("/etc/passwd"), mode: os.ModeSymlink | 0777},
			},
			wantErr: "symlink",
		},
		{
			name: "sensitive-env",
			entries: []struct {
				name string
				body []byte
				mode os.FileMode
			}{
				{name: "sub/.env", body: []byte("SECRET=1")},
			},
			wantErr: "sensitive",
		},
		{
			name: "sensitive-ssh",
			entries: []struct {
				name string
				body []byte
				mode os.FileMode
			}{
				{name: ".ssh/authorized_keys", body: []byte("ssh-ed25519")},
			},
			wantErr: "sensitive",
		},
		{
			name: "duplicate-entry",
			entries: []struct {
				name string
				body []byte
				mode os.FileMode
			}{
				{name: "dup.txt", body: []byte("one")},
				{name: "dup.txt", body: []byte("two")},
			},
			wantErr: "duplicate",
		},
		{
			name: "file-dir-collision",
			entries: []struct {
				name string
				body []byte
				mode os.FileMode
			}{
				{name: "item", body: []byte("file")},
				{name: "item/nested.txt", body: []byte("nested")},
			},
			wantErr: "conflicting",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			zipRel := tc.name + ".zip"
			destRel := "dest-" + tc.name
			buildCustomZip(t, filepath.Join(root, zipRel), tc.entries)
			_, errMsg := runReq(Request{Op: "extract_zip", Root: root, ID: id, Path: zipRel, Destination: destRel})
			if !strings.Contains(strings.ToLower(errMsg), strings.ToLower(tc.wantErr)) {
				t.Fatalf("expected error containing %q, got %q", tc.wantErr, errMsg)
			}
			if _, err := os.Lstat(filepath.Join(root, destRel)); !os.IsNotExist(err) {
				t.Fatalf("destination %s must not exist after failed extract", destRel)
			}
			assertNoStageLeftovers(t, root)
		})
	}
}

func TestZipHardCapsAndCleanup(t *testing.T) {
	root, id := setupRoot(t)

	// Entry cap & uncompressed byte cap on compress_zip
	for i := 0; i < 6; i++ {
		mustWriteFile(t, filepath.Join(root, "many", fmt.Sprintf("f%d.txt", i)), bytes.Repeat([]byte("a"), 50), 0644)
	}
	if _, errMsg := runReq(Request{Op: "compress_zip", Root: root, ID: id, Path: "many", Destination: "cap-entries.zip", MaxFiles: 3}); !strings.Contains(errMsg, "entries") {
		t.Fatalf("expected entries cap error, got %q", errMsg)
	}
	if _, err := os.Lstat(filepath.Join(root, "cap-entries.zip")); !os.IsNotExist(err) {
		t.Fatalf("failed compress must not leave zip behind")
	}
	assertNoStageLeftovers(t, root)

	if _, errMsg := runReq(Request{Op: "compress_zip", Root: root, ID: id, Path: "many", Destination: "cap-bytes.zip", MaxBytes: 120}); !strings.Contains(errMsg, "uncompressed") {
		t.Fatalf("expected uncompressed bytes cap error, got %q", errMsg)
	}
	assertNoStageLeftovers(t, root)

	// Depth cap on compress_zip (> 48 nested folders)
	deep := filepath.Join(root, "deep")
	for i := 0; i < maxZipDepth+2; i++ {
		deep = filepath.Join(deep, "d")
	}
	mustWriteFile(t, filepath.Join(deep, "leaf.txt"), []byte("x"), 0644)
	if _, errMsg := runReq(Request{Op: "compress_zip", Root: root, ID: id, Path: "deep", Destination: "deep.zip"}); !strings.Contains(errMsg, "depth") {
		t.Fatalf("expected depth cap error, got %q", errMsg)
	}
	assertNoStageLeftovers(t, root)

	// Valid archive tested against extract_zip caps (entries, bytes, depth)
	if _, errMsg := runReq(Request{Op: "compress_zip", Root: root, ID: id, Path: "many", Destination: "ok.zip"}); errMsg != "" {
		t.Fatalf("compress ok.zip failed: %s", errMsg)
	}
	if _, errMsg := runReq(Request{Op: "extract_zip", Root: root, ID: id, Path: "ok.zip", Destination: "ex-entries", MaxFiles: 3}); !strings.Contains(errMsg, "entries") {
		t.Fatalf("expected extract entries cap error, got %q", errMsg)
	}
	if _, errMsg := runReq(Request{Op: "extract_zip", Root: root, ID: id, Path: "ok.zip", Destination: "ex-bytes", MaxBytes: 120}); !strings.Contains(errMsg, "uncompressed") {
		t.Fatalf("expected extract bytes cap error, got %q", errMsg)
	}
	deepEntry := strings.Repeat("d/", maxZipDepth+1) + "leaf.txt"
	buildCustomZip(t, filepath.Join(root, "deep-in.zip"), []struct {
		name string
		body []byte
		mode os.FileMode
	}{{name: deepEntry, body: []byte("x")}})
	if _, errMsg := runReq(Request{Op: "extract_zip", Root: root, ID: id, Path: "deep-in.zip", Destination: "ex-deep"}); !strings.Contains(errMsg, "depth") {
		t.Fatalf("expected extract depth cap error, got %q", errMsg)
	}
	assertNoStageLeftovers(t, root)
}

func TestZipRootedSymlinkAndTypeValidation(t *testing.T) {
	root, id := setupRoot(t)
	outside := t.TempDir()
	mustWriteFile(t, filepath.Join(root, "dir", "a.txt"), []byte("ok"), 0644)
	if _, errMsg := runReq(Request{Op: "compress_zip", Root: root, ID: id, Path: "dir", Destination: "dir.zip"}); errMsg != "" {
		t.Fatalf("compress dir.zip failed: %s", errMsg)
	}

	if err := os.Symlink(outside, filepath.Join(root, "sym-out")); err != nil {
		t.Fatalf("symlink dir: %v", err)
	}
	if err := os.Symlink(filepath.Join(root, "dir.zip"), filepath.Join(root, "sym.zip")); err != nil {
		t.Fatalf("symlink zip: %v", err)
	}

	// Regular file as compress_zip source must fail
	if _, errMsg := runReq(Request{Op: "compress_zip", Root: root, ID: id, Path: "dir/a.txt", Destination: "bad.zip"}); !strings.Contains(errMsg, "directory") {
		t.Fatalf("expected directory error, got %q", errMsg)
	}
	// Symlinked source dir, symlinked dest parent, symlinked source zip must fail
	if _, errMsg := runReq(Request{Op: "compress_zip", Root: root, ID: id, Path: "sym-out", Destination: "bad2.zip"}); errMsg == "" {
		t.Fatalf("expected error for symlink source dir")
	}
	if _, errMsg := runReq(Request{Op: "compress_zip", Root: root, ID: id, Path: "dir", Destination: "sym-out/bad.zip"}); errMsg == "" {
		t.Fatalf("expected error for symlink dest parent")
	}
	if _, errMsg := runReq(Request{Op: "extract_zip", Root: root, ID: id, Path: "sym.zip", Destination: "ex-sym"}); errMsg == "" {
		t.Fatalf("expected error for symlink source zip")
	}
	if _, errMsg := runReq(Request{Op: "extract_zip", Root: root, ID: id, Path: "dir.zip", Destination: "sym-out/ex"}); errMsg == "" {
		t.Fatalf("expected error for symlink extract dest parent")
	}
	if _, errMsg := runReq(Request{Op: "extract_zip", Root: root, ID: id, Path: ".", Destination: "ex-dot"}); errMsg == "" {
		t.Fatalf("expected error for extract_zip on root dir")
	}
	assertNoStageLeftovers(t, root)
}
