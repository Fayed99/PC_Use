package main

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestSnapshotOperation(t *testing.T) {
	root, id := setupRoot(t)
	blocked := filepath.Join(root, "blocked")

	mustWriteFile(t, filepath.Join(root, "a.txt"), []byte("alpha"), 0644)
	mustWriteFile(t, filepath.Join(root, "sub", "nested", "b.txt"), []byte("beta-123"), 0644)
	mustWriteFile(t, filepath.Join(root, ".env"), []byte("SECRET=1"), 0600)
	mustWriteFile(t, filepath.Join(root, ".ssh", "id_rsa"), []byte("key"), 0600)
	mustWriteFile(t, filepath.Join(root, "node_modules", "pkg", "x.js"), []byte("js"), 0644)
	mustWriteFile(t, filepath.Join(blocked, "secret.txt"), []byte("no"), 0644)

	if err := os.Symlink(filepath.Join(root, "a.txt"), filepath.Join(root, "sym.txt")); err != nil {
		t.Fatalf("symlink file: %v", err)
	}
	if err := os.Symlink(filepath.Join(root, "sub"), filepath.Join(root, "sym-dir")); err != nil {
		t.Fatalf("symlink dir: %v", err)
	}
	mustWriteFile(t, filepath.Join(root, "hl1.txt"), []byte("hard"), 0644)
	if err := os.Link(filepath.Join(root, "hl1.txt"), filepath.Join(root, "hl2.txt")); err != nil {
		t.Fatalf("hardlink: %v", err)
	}

	res, errMsg := runReq(Request{Op: "snapshot", Root: root, ID: id, Path: ".", Block: []string{blocked}})
	if errMsg != "" {
		t.Fatalf("snapshot root failed: %s", errMsg)
	}
	if res["partial"] != false {
		t.Fatalf("expected partial=false, got %v", res["partial"])
	}
	entries := res["entries"].([]object)
	gotPaths := make([]string, len(entries))
	for i, e := range entries {
		gotPaths[i] = e["path"].(string)
		if _, err := time.Parse(time.RFC3339Nano, e["modified"].(string)); err != nil {
			t.Fatalf("invalid modified timestamp for %s: %v", gotPaths[i], err)
		}
	}
	wantPaths := []string{"a.txt", "sub", "sub/nested", "sub/nested/b.txt"}
	if !reflect.DeepEqual(gotPaths, wantPaths) {
		t.Fatalf("unexpected snapshot paths: got %v, want %v", gotPaths, wantPaths)
	}
	if entries[0]["folder"] != false || entries[0]["size"].(int64) != 5 {
		t.Fatalf("unexpected a.txt entry: %#v", entries[0])
	}
	if entries[1]["folder"] != true {
		t.Fatalf("expected sub to be folder: %#v", entries[1])
	}

	// Subdirectory snapshot returns workspace-relative paths
	subRes, errMsg := runReq(Request{Op: "snapshot", Root: root, ID: id, Path: "sub"})
	if errMsg != "" {
		t.Fatalf("snapshot sub failed: %s", errMsg)
	}
	subEntries := subRes["entries"].([]object)
	subPaths := make([]string, len(subEntries))
	for i, e := range subEntries {
		subPaths[i] = e["path"].(string)
	}
	if !reflect.DeepEqual(subPaths, []string{"sub/nested", "sub/nested/b.txt"}) {
		t.Fatalf("unexpected sub snapshot paths: %v", subPaths)
	}

	// Detect high-precision mtime & size change on subsequent poll
	beforeMod := entries[0]["modified"].(string)
	nextTime := time.Now().UTC().Add(123456789 * time.Nanosecond)
	mustWriteFile(t, filepath.Join(root, "a.txt"), []byte("alpha-updated"), 0644)
	if err := os.Chtimes(filepath.Join(root, "a.txt"), nextTime, nextTime); err != nil {
		t.Fatalf("chtimes: %v", err)
	}
	afterRes, errMsg := runReq(Request{Op: "snapshot", Root: root, ID: id, Path: ".", Block: []string{blocked}})
	if errMsg != "" {
		t.Fatalf("snapshot after modify failed: %s", errMsg)
	}
	afterA := afterRes["entries"].([]object)[0]
	if afterA["size"].(int64) != 13 || afterA["modified"].(string) == beforeMod {
		t.Fatalf("expected updated size and mtime, got %#v (before %s)", afterA, beforeMod)
	}

	// Preview mode returns parent without entries
	prev, errMsg := runReq(Request{Op: "snapshot", Root: root, ID: id, Path: "sub", Preview: true})
	if errMsg != "" {
		t.Fatalf("snapshot preview failed: %s", errMsg)
	}
	parentID, ok := prev["parent"].(string)
	if !ok || parentID == "" {
		t.Fatalf("expected parent id in preview, got %#v", prev)
	}
	if _, hasEntries := prev["entries"]; hasEntries {
		t.Fatalf("preview must not return entries")
	}
	if _, errMsg := runReq(Request{Op: "snapshot", Root: root, ID: id, Path: "sub", Parent: parentID}); errMsg != "" {
		t.Fatalf("snapshot with pinned parent failed: %s", errMsg)
	}
	if _, errMsg := runReq(Request{Op: "snapshot", Root: root, ID: id, Path: "sub", Parent: "bad-parent"}); errMsg == "" {
		t.Fatalf("expected parent mismatch error")
	}

	// Reject regular file, excluded paths, traversal, symlinked dir
	if _, errMsg := runReq(Request{Op: "snapshot", Root: root, ID: id, Path: "a.txt"}); !strings.Contains(errMsg, "directory") {
		t.Fatalf("expected directory error, got %q", errMsg)
	}
	for _, bad := range []string{"../", ".ssh", "sym-dir", "blocked"} {
		if _, errMsg := runReq(Request{Op: "snapshot", Root: root, ID: id, Path: bad, Block: []string{blocked}}); errMsg == "" {
			t.Fatalf("expected error for %q", bad)
		}
	}
}

func TestSnapshotCaps(t *testing.T) {
	root, id := setupRoot(t)

	for i := 0; i < 10; i++ {
		mustWriteFile(t, filepath.Join(root, "many", fmt.Sprintf("f%02d.txt", i)), []byte("x"), 0644)
	}
	capped, errMsg := runReq(Request{Op: "snapshot", Root: root, ID: id, Path: "many", MaxFiles: 4})
	if errMsg != "" {
		t.Fatalf("snapshot cap failed: %s", errMsg)
	}
	if capped["partial"] != true || len(capped["entries"].([]object)) != 4 {
		t.Fatalf("expected partial=true with 4 entries, got %#v", capped)
	}

	// Depth cap (> 48 nested directories)
	deep := filepath.Join(root, "deep")
	for i := 0; i < maxSnapshotDepth+2; i++ {
		deep = filepath.Join(deep, "d")
	}
	mustWriteFile(t, filepath.Join(deep, "leaf.txt"), []byte("x"), 0644)
	deepRes, errMsg := runReq(Request{Op: "snapshot", Root: root, ID: id, Path: "deep"})
	if errMsg != "" {
		t.Fatalf("snapshot deep failed: %s", errMsg)
	}
	if deepRes["partial"] != true {
		t.Fatalf("expected partial=true on depth cap, got %#v", deepRes)
	}
}
