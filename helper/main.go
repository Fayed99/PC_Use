package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

const defaultTextLimit = 1 << 20

type Limits struct {
	TextMB   int `json:"textMB"`
	ImageMB  int `json:"imageMB"`
	BinaryMB int `json:"binaryMB"`
	DocMB    int `json:"docMB"`
	CopyMB   int `json:"copyMB"`
}

func (q Request) textLimit() int64 {
	if q.Limits != nil && q.Limits.TextMB > 0 {
		mb := min(q.Limits.TextMB, 64)
		return int64(mb) << 20
	}
	return defaultTextLimit
}
func (q Request) imageLimit() int64 {
	if q.Limits != nil && q.Limits.ImageMB > 0 {
		mb := min(q.Limits.ImageMB, 100)
		return int64(mb) << 20
	}
	return 10 << 20
}
func (q Request) binaryLimit() int64 {
	if q.Limits != nil && q.Limits.BinaryMB > 0 {
		mb := min(q.Limits.BinaryMB, 50)
		return int64(mb) << 20
	}
	return 4 << 20
}
func (q Request) docLimit() int64 {
	if q.Limits != nil && q.Limits.DocMB > 0 {
		mb := min(q.Limits.DocMB, 200)
		return int64(mb) << 20
	}
	return 20 << 20
}
func (q Request) copyLimit() int64 {
	if q.Limits != nil {
		if q.Limits.CopyMB == 0 {
			return 0 // unlimited
		}
		if q.Limits.CopyMB > 0 {
			return int64(q.Limits.CopyMB) << 20
		}
	}
	return 4 << 30
}

type IndexFile struct {
	Path    string `json:"path"`
	Version string `json:"version"`
}

type object = map[string]any
type Request struct {
	Root, ID, Key, Op, Path, Query, Version, Text, Find, Stage string
	Base64                                                     string
	Parent, StageID                                            string
	Destination, DestRoot, DestID, NewName                     string
	NativeTrash                                                bool
	Block                                                      []string
	Content, Folder, Preview                                   bool
	Offset, Length, MaxChars                                   int
	MaxFiles, MaxGroups, MaxPaths                              int
	MaxBytes                                                   int64
	Limits                                                     *Limits
	IndexFiles                                                 []IndexFile `json:"indexFiles"`
}
type failure string

func fail(s string) { panic(failure(s)) }
func must(e error) {
	if e != nil {
		if os.IsExist(e) {
			fail("Target already exists")
		}
		if os.IsNotExist(e) {
			fail("Target does not exist")
		}
		fail("Path unavailable or access denied")
	}
}
func main() {
	defer func() {
		if e := recover(); e != nil {
			s, ok := e.(failure)
			if !ok {
				s = "File operation failed"
			}
			json.NewEncoder(os.Stdout).Encode(object{"error": s})
		}
	}()
	var q Request
	must(json.NewDecoder(io.LimitReader(os.Stdin, 128<<20)).Decode(&q))
	json.NewEncoder(os.Stdout).Encode(q.run())
}
func sensitive(n string) bool {
	n = strings.ToLower(n)
	if strings.ContainsAny(n, "\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069") || strings.HasPrefix(n, ".trash-") || n == "trash" || n == ".pki" || n == ".mozilla" || n == ".cache" || n == ".git-credentials" || n == ".bash_history" || n == ".zsh_history" {
		return true
	}
	if strings.ContainsAny(n, ":\\\x00\r\n") || strings.HasSuffix(n, ".") || strings.HasSuffix(n, " ") || strings.HasPrefix(n, ".folderport-") || strings.HasPrefix(n, ".env") || strings.HasSuffix(n, ".pem") || strings.HasSuffix(n, ".key") {
		return true
	}
	switch n {
	case "pc-use-relay.json", ".ssh", ".aws", ".gnupg", ".kube", ".docker", ".config", ".local", ".git", ".codex", ".azure", ".npmrc", ".netrc", ".password-store", "appdata", "keychains", "credentials", "system volume information", "$recycle.bin", ".trash", "id_rsa", "id_ed25519", "proc", "sys", "dev", "run", "etc", "windows", "programdata", "library", "boot", "root", "lost+found", "node_modules":
		return true
	}
	return false
}
func (q Request) allowed(p string) bool {
	if p != "." && (!fs.ValidPath(p) || !filepath.IsLocal(filepath.FromSlash(p))) {
		return false
	}
	full := filepath.Join(q.Root, filepath.FromSlash(p))
	for _, b := range q.Block {
		a, c := strings.ToLower(full), strings.ToLower(filepath.Clean(b))
		if a == c || strings.HasPrefix(a, c+string(os.PathSeparator)) {
			return false
		}
	}
	for _, n := range strings.Split(filepath.ToSlash(full), "/") {
		if n != "" && !strings.HasSuffix(n, ":") && sensitive(n) {
			return false
		}
	}
	return !strings.ContainsAny(p, ":\\") && len(p) < 4096
}

type scope struct {
	*os.Root
	path string
	dev  string
	q    Request
}

func (s scope) open(p string) (*os.File, string) {
	i, e := s.Lstat(p)
	must(e)
	if !i.IsDir() && !i.Mode().IsRegular() {
		fail("Unsupported file or link")
	}
	f, e := s.OpenFile(p, readFlags, 0)
	must(e)
	info, e := f.Stat()
	must(e)
	dev, id, links := identity(f, info)
	if !os.SameFile(i, info) || dev != s.dev || !validHandle(f, filepath.Join(s.path, p)) || (!i.IsDir() && links != 1) {
		f.Close()
		fail("File identity, mount or link is not allowed")
	}
	return f, id
}
func (s scope) child(p string) scope {
	f, id := s.open(p)
	defer f.Close()
	next, e := s.OpenRoot(p)
	must(e)
	sub := scope{next, filepath.Join(s.path, p), s.dev, s.q}
	d, actual := sub.open(".")
	d.Close()
	if actual != id {
		next.Close()
		fail("Directory changed")
	}
	return sub
}
func (s scope) checkParent() string {
	f, id := s.open(".")
	defer f.Close()
	info, e := f.Stat()
	must(e)
	current, e := os.Lstat(s.path)
	must(e)
	if !os.SameFile(info, current) || (s.q.Parent != "" && s.q.Parent != id) {
		fail("Parent directory changed")
	}
	return id
}
func (s scope) read(p string) (string, string, fs.FileMode) {
	lim := s.q.textLimit()
	f, id := s.open(p)
	defer f.Close()
	i, e := f.Stat()
	must(e)
	if !i.Mode().IsRegular() || i.Size() > lim {
		fail(fmt.Sprintf("Expected a text file up to %d MiB", lim>>20))
	}
	b, e := io.ReadAll(io.LimitReader(f, lim+1))
	must(e)
	after, e := f.Stat()
	must(e)
	if i.Size() != int64(len(b)) || after.Size() != i.Size() || after.ModTime() != i.ModTime() || after.Mode() != i.Mode() {
		fail("Version conflict")
	}
	if int64(len(b)) > lim || !utf8.Valid(b) || bytes.IndexByte(b, 0) >= 0 {
		fail(fmt.Sprintf("Expected UTF-8 text up to %d MiB", lim>>20))
	}
	h := hmac.New(sha256.New, []byte(s.q.Key))
	fmt.Fprintf(h, "%s:%s:%s:%s:%d:%d:", s.q.ID, s.q.Parent, id, s.q.Path, i.ModTime().UnixNano(), i.Mode())
	h.Write(b)
	return string(b), hex.EncodeToString(h.Sum(nil)), i.Mode().Perm()
}
func (q Request) run() object {
	if !q.allowed(q.Path) {
		fail("Path outside the allowed scope")
	}
	canonical, e := filepath.EvalSymlinks(q.Root)
	must(e)
	if !filepath.IsAbs(q.Root) || canonical != q.Root {
		fail("Location changed. Select it again.")
	}
	root, e := os.OpenRoot(q.Root)
	must(e)
	defer root.Close()
	d, e := root.Open(".")
	must(e)
	defer d.Close()
	info, e := d.Stat()
	must(e)
	dev, ino, _ := identity(d, info)
	if !validHandle(d, q.Root) {
		fail("Unsupported location or mount")
	}
	id := dev + ":" + ino
	if q.Op == "inspect" {
		return object{"id": id, "mount": volumeRoot(d)}
	}
	if q.ID != id {
		fail("Workspace changed. Select it again.")
	}
	if q.Op == "resolve_cwd" {
		return q.resolveCwd(root, dev)
	}
	if q.Op == "copy_file" || q.Op == "move_file" {
		if q.Path == "." {
			fail("Choose a file")
		}
		return q.copyOrMove(root, dev)
	}
	if q.Op == "compress_zip" {
		return q.compressZip(root, dev)
	}
	if q.Op == "extract_zip" {
		if q.Path == "." {
			fail("Choose a file")
		}
		return q.extractZip(root, dev)
	}
	s := scope{root, q.Root, dev, q}
	parts := strings.Split(q.Path, "/")
	for i := 0; i < len(parts)-1; i++ {
		s = s.child(parts[i])
		defer s.Close()
	}
	p := parts[len(parts)-1]
	if q.Op == "browse" || q.Op == "search" {
		if p != "." {
			s = s.child(p)
			defer s.Close()
		}
		id := s.checkParent()
		if q.Preview {
			return object{"parent": id}
		}
		return s.list(".")
	}
	if q.Op == "snapshot" || q.Op == "index_batch" {
		if p != "." {
			f, _ := s.open(p)
			info, e := f.Stat()
			f.Close()
			must(e)
			if !info.IsDir() {
				fail("Expected a directory")
			}
			s = s.child(p)
			defer s.Close()
		}
		id := s.checkParent()
		if q.Preview {
			return object{"parent": id}
		}
		if q.Op == "index_batch" {
			return s.indexBatch()
		}
		result := s.snapshot()
		result["parent"] = id
		return result
	}
	if q.Op == "duplicates" {
		if p != "." {
			f, _ := s.open(p)
			info, e := f.Stat()
			f.Close()
			must(e)
			if !info.IsDir() {
				fail("Expected a directory")
			}
			s = s.child(p)
			defer s.Close()
		}
		id := s.checkParent()
		if q.Preview {
			return object{"parent": id, "path": q.Path}
		}
		return s.findDuplicates()
	}
	if q.Op == "metadata" {
		s.q.Parent = s.checkParent()
		return s.metadata(p)
	}
	if p == "." {
		fail("Choose a file")
	}
	s.q.Parent = s.checkParent()
	switch q.Op {
	case "upload_binary":
		data, err := base64.StdEncoding.Strict().DecodeString(q.Base64)
		if err != nil || len(data) > 4<<20 || int64(len(data)) > q.binaryLimit() {
			fail("Invalid or oversized binary upload")
		}
		if _, err := s.Lstat(p); !os.IsNotExist(err) {
			fail("Destination already exists")
		}
		if q.Preview {
			return object{"parent": s.q.Parent, "bytes": len(data), "sha256": fmt.Sprintf("%x", sha256.Sum256(data))}
		}
		create(s, p, string(data), 0600)
		return object{"created": true, "bytes": len(data)}
	case "read_image":
		return s.readImage(p)
	case "read_binary":
		return s.readBinary(p)
	case "extract_document":
		return s.extractDocument(p)
	case "rename_file":
		return s.renameItem(p)
	}
	if q.Op == "verify" || q.Op == "restore" {
		if !validStage(q.Stage) {
			fail("Invalid staging path")
		}
		stage := s.child(q.Stage)
		defer stage.Close()
		stage.q.Parent = q.StageID
		stage.checkParent()
		stage.q.Parent = q.Parent
		_, version, _ := stage.read(p)
		if version != q.Version {
			fail("Staged item changed")
		}
		if q.Op == "restore" {
			target := filepath.Join(q.Stage, p)
			must(s.Link(target, p))
			must(s.Remove(target))
			s.Remove(q.Stage)
		}
		return object{"ok": true}
	}
	if int64(len(q.Text)) > q.textLimit() || strings.ContainsRune(q.Text, 0) {
		fail("Text too large or invalid")
	}
	if q.Op == "create" {
		if _, e := s.Lstat(p); !os.IsNotExist(e) {
			fail("Target already exists or unavailable")
		}
		if q.Preview {
			return object{"after": q.Text, "parent": s.q.Parent}
		}
		if q.Folder {
			must(s.Mkdir(p, 0700))
		} else {
			create(s, p, q.Text, 0600)
		}
		return object{"created": true}
	}
	before, ver, mode := s.read(p)
	if q.Op == "read" {
		if q.Preview {
			return object{"version": ver}
		}
		return object{"text": before, "version": ver}
	}
	if q.Op == "version" {
		return object{"version": ver}
	}
	if ver != q.Version {
		fail("Version conflict. Get a fresh version.")
	}
	switch q.Op {
	case "delete":
		if q.Preview {
			return object{"trash": true}
		}
		if q.NativeTrash {
			return s.trash(p)
		}
		if !validStage(q.Stage) {
			fail("Invalid staging path")
		}
		must(s.Mkdir(q.Stage, 0700))
		stage := s.child(q.Stage)
		defer stage.Close()
		stage.q.Parent = ""
		stageID := stage.checkParent()
		s.checkParent()
		target := filepath.Join(q.Stage, p)
		if err := s.Rename(p, target); err != nil {
			s.Remove(q.Stage)
			must(err)
		}
		return object{"staged": true, "parent": s.q.Parent, "stageID": stageID}
	case "modify":
		if q.Find == "" || q.Find == before || strings.Index(before, q.Find) < 0 || strings.Index(before, q.Find) != strings.LastIndex(before, q.Find) {
			fail("Provide one unique, partial match")
		}
		q.Text = strings.Replace(before, q.Find, q.Text, 1)
	case "write":
	default:
		fail("Unsupported operation")
	}
	if int64(len(q.Text)) > q.textLimit() {
		fail(fmt.Sprintf("Result exceeds %d MiB", q.textLimit()>>20))
	}
	if q.Preview {
		return object{"before": before, "after": q.Text}
	}
	tmp := fmt.Sprintf(".folderport-%x", rand.Text())
	create(s, tmp, q.Text, mode)
	defer func() {
		if tmp != "" {
			s.Remove(tmp)
		}
	}()
	_, again, _ := s.read(p)
	if again != ver {
		fail("Version conflict")
	}
	s.checkParent()
	staged := tmp
	tmp = ""
	s.replace(staged, p)
	return object{"updated": true}
}
func validStage(stage string) bool {
	return strings.HasPrefix(stage, ".folderport-") && len(stage) == len(".folderport-")+36 && !sensitive(strings.TrimPrefix(stage, ".folderport-")) && !strings.ContainsAny(stage, "/\\")
}
func create(s scope, p, text string, mode fs.FileMode) {
	f, e := s.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
	must(e)
	ok := false
	defer func() {
		f.Close()
		if !ok {
			s.Remove(p)
		}
	}()
	_, e = f.WriteString(text)
	must(e)
	must(f.Chmod(mode))
	must(f.Sync())
	must(f.Close())
	ok = true
}
func (s scope) list(p string) object {
	q := s.q
	items := []object{}
	seen := 0
	partial := false
	deadline := time.Now().Add(5 * time.Second)
	needle := strings.ToLower(q.Query)
	if q.Op == "search" && needle == "" {
		fail("Enter a search term")
	}
	var walk func(scope, string, string, int)
	walk = func(cur scope, dir, prefix string, depth int) {
		f, _ := cur.open(dir)
		defer f.Close()
		i, e := f.Stat()
		must(e)
		if !i.IsDir() {
			fail("Expected a directory")
		}
		for !partial {
			entries, e := f.ReadDir(64)
			if e == io.EOF {
				return
			}
			must(e)
			for _, entry := range entries {
				seen++
				if seen > 10000 || len(items) >= 100 || time.Now().After(deadline) {
					partial = true
					return
				}
				name := entry.Name()
				rel := name
				if prefix != "." {
					rel = prefix + "/" + name
				}
				if !q.allowed(rel) || entry.Type()&os.ModeSymlink != 0 {
					continue
				}
				func() {
					defer func() { recover() }()
					child := filepath.Join(dir, name)
					check, _ := cur.open(child)
					defer check.Close()
					info, e := check.Stat()
					must(e)
					match := q.Op == "browse" || strings.Contains(strings.ToLower(name), needle)
					if q.Op == "search" && q.Content && !info.IsDir() {
						text, _, _ := cur.read(child)
						match = strings.Contains(strings.ToLower(text), needle)
					}
					if match {
						if q.Offset > 0 {
							q.Offset--
						} else {
							items = append(items, object{"path": rel, "folder": info.IsDir(), "size": info.Size()})
						}
					}
					if info.IsDir() && q.Op == "search" {
						if depth >= 48 {
							partial = true
							return
						}
						next := cur.child(child)
						defer next.Close()
						walk(next, ".", rel, depth+1)
					}
				}()
			}
		}
	}
	walk(s, p, q.Path, 0)
	return object{"items": items, "partial": partial}
}
