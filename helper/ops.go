package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

var imageExtMIME = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".gif":  "image/gif",
	".webp": "image/webp",
	".bmp":  "image/bmp",
	".ico":  "image/x-icon",
	".svg":  "image/svg+xml",
	".avif": "image/avif",
}

func detectImageMIME(name string, data []byte) (string, bool) {
	ext := strings.ToLower(filepath.Ext(name))
	if ext == ".svg" {
		trimmed := strings.TrimSpace(string(data))
		if strings.Contains(trimmed, "<svg") {
			return "image/svg+xml", true
		}
		return "", false
	}
	detected := http.DetectContentType(data)
	if strings.HasPrefix(detected, "image/") {
		return detected, true
	}
	if mime, ok := imageExtMIME[ext]; ok {
		// Check AVIF/HEIF/ICO magic bytes that http.DetectContentType may not know.
		if ext == ".avif" && len(data) >= 12 && string(data[4:8]) == "ftyp" {
			return mime, true
		}
		if ext == ".ico" && len(data) >= 4 && data[0] == 0 && data[1] == 0 && data[2] == 1 && data[3] == 0 {
			return mime, true
		}
	}
	return "", false
}

func (s scope) readImage(p string) object {
	lim := s.q.imageLimit()
	f, _ := s.open(p)
	defer f.Close()
	info, e := f.Stat()
	must(e)
	if !info.Mode().IsRegular() {
		fail("Expected a regular image file")
	}
	if info.Size() > lim {
		fail(fmt.Sprintf("Image exceeds %d MiB limit", lim>>20))
	}
	data, e := io.ReadAll(io.LimitReader(f, lim+1))
	must(e)
	if int64(len(data)) > lim {
		fail(fmt.Sprintf("Image exceeds %d MiB limit", lim>>20))
	}
	mime, ok := detectImageMIME(p, data)
	if !ok {
		fail("File is not a supported image")
	}
	if s.q.Preview {
		return object{"mimeType": mime, "size": len(data)}
	}
	return object{
		"base64":   base64.StdEncoding.EncodeToString(data),
		"mimeType": mime,
		"size":     len(data),
	}
}

func (s scope) readBinary(p string) object {
	f, _ := s.open(p)
	defer f.Close()
	info, e := f.Stat()
	must(e)
	if !info.Mode().IsRegular() {
		fail("Expected a regular file")
	}
	total := info.Size()
	off := int64(s.q.Offset)
	if off < 0 || off > total {
		fail("Offset out of range")
	}
	chunkLim := s.q.binaryLimit()
	reqLen := int64(s.q.Length)
	if reqLen <= 0 || reqLen > chunkLim {
		reqLen = chunkLim
	}
	if s.q.Preview {
		return object{"size": total, "offset": off, "length": min(reqLen, total-off)}
	}
	if off > 0 {
		_, e = f.Seek(off, io.SeekStart)
		must(e)
	}
	data, e := io.ReadAll(io.LimitReader(f, reqLen))
	must(e)
	sum := sha256.Sum256(data)
	mime := "application/octet-stream"
	if len(data) > 0 {
		mime = http.DetectContentType(data)
	}
	return object{
		"base64":   base64.StdEncoding.EncodeToString(data),
		"mimeType": mime,
		"size":     total,
		"offset":   off,
		"length":   len(data),
		"eof":      off+int64(len(data)) >= total,
		"sha256":   hex.EncodeToString(sum[:]),
	}
}

func (q Request) allowedIn(root, p string) bool {
	if p != "." && (!validRelPath(p)) {
		return false
	}
	full := filepath.Join(root, filepath.FromSlash(p))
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

func validRelPath(p string) bool {
	if p == "" || strings.HasPrefix(p, "/") || strings.HasSuffix(p, "/") {
		return false
	}
	for _, part := range strings.Split(p, "/") {
		if part == "" || part == "." || part == ".." {
			return false
		}
	}
	return filepath.IsLocal(filepath.FromSlash(p))
}

func openValidatedRoot(rootPath, expectedID string) (*os.Root, string) {
	canonical, e := filepath.EvalSymlinks(rootPath)
	must(e)
	if !filepath.IsAbs(rootPath) || canonical != rootPath {
		fail("Location changed. Select it again.")
	}
	root, e := os.OpenRoot(rootPath)
	must(e)
	d, e := root.Open(".")
	if e != nil {
		root.Close()
		must(e)
	}
	defer d.Close()
	info, e := d.Stat()
	if e != nil {
		root.Close()
		must(e)
	}
	dev, ino, _ := identity(d, info)
	if !validHandle(d, rootPath) {
		root.Close()
		fail("Unsupported location or mount")
	}
	id := dev + ":" + ino
	if expectedID != "" && expectedID != id {
		root.Close()
		fail("Workspace changed. Select it again.")
	}
	return root, dev
}

func (s scope) renameItem(p string) object {
	newName := s.q.NewName
	if newName == "" || newName == "." || newName == ".." || strings.ContainsAny(newName, "/\\:\x00\r\n") || sensitive(newName) {
		fail("Invalid new name")
	}
	destRel := newName
	if dir := filepath.ToSlash(filepath.Dir(filepath.FromSlash(s.q.Path))); dir != "." {
		destRel = dir + "/" + newName
	}
	if !s.q.allowed(destRel) {
		fail("Destination path outside the allowed scope")
	}
	f, _ := s.open(p)
	f.Close()
	if _, e := s.Lstat(newName); !os.IsNotExist(e) {
		fail("Target already exists")
	}
	if s.q.Preview {
		return object{"parent": s.q.Parent, "destination": destRel}
	}
	s.checkParent()
	must(s.Rename(p, newName))
	return object{"renamed": true, "path": s.q.Path, "destination": destRel}
}

func descendParent(root *os.Root, rootPath, dev string, q Request, rel string) (scope, string, func()) {
	parts := strings.Split(rel, "/")
	cur := scope{root, rootPath, dev, q}
	var toClose []*os.Root
	for i := 0; i < len(parts)-1; i++ {
		next := cur.child(parts[i])
		toClose = append(toClose, next.Root)
		cur = next
	}
	cleanup := func() {
		for i := len(toClose) - 1; i >= 0; i-- {
			toClose[i].Close()
		}
	}
	return cur, parts[len(parts)-1], cleanup
}

func copyBetweenScopes(srcScope scope, srcName string, dstScope scope, dstName string, lim int64) int64 {
	srcFile, _ := srcScope.open(srcName)
	defer srcFile.Close()
	info, e := srcFile.Stat()
	must(e)
	if !info.Mode().IsRegular() {
		fail("Only regular files can be copied")
	}
	if lim > 0 && info.Size() > lim {
		fail(fmt.Sprintf("File exceeds %d MiB copy limit", lim>>20))
	}
	if _, e := dstScope.Lstat(dstName); !os.IsNotExist(e) {
		fail("Destination already exists")
	}
	dstFile, e := dstScope.OpenFile(dstName, os.O_CREATE|os.O_EXCL|os.O_WRONLY, info.Mode().Perm())
	must(e)
	ok := false
	defer func() {
		dstFile.Close()
		if !ok {
			dstScope.Remove(dstName)
		}
	}()
	var reader io.Reader = srcFile
	if lim > 0 {
		reader = io.LimitReader(srcFile, lim+1)
	}
	written, e := io.Copy(dstFile, reader)
	must(e)
	if lim > 0 && written > lim {
		fail(fmt.Sprintf("File exceeds %d MiB copy limit", lim>>20))
	}
	must(dstFile.Chmod(info.Mode().Perm()))
	must(dstFile.Sync())
	must(dstFile.Close())
	ok = true
	return written
}

func (q Request) copyOrMove(root *os.Root, dev string) object {
	dest := q.Destination
	if dest == "" || dest == "." || !validRelPath(dest) {
		fail("Invalid destination path")
	}
	destRootPath := q.DestRoot
	destID := q.DestID
	sameWorkspace := destRootPath == "" || destRootPath == q.Root
	if sameWorkspace {
		destRootPath = q.Root
		destID = q.ID
	}
	if !q.allowedIn(destRootPath, dest) {
		fail("Destination path outside the allowed scope")
	}
	if sameWorkspace && dest == q.Path {
		fail("Source and destination are the same")
	}
	srcScope, srcName, closeSrc := descendParent(root, q.Root, dev, q, q.Path)
	defer closeSrc()
	srcScope.checkParent()

	var dstRoot *os.Root
	var dstDev string
	if sameWorkspace {
		dstRoot = root
		dstDev = dev
	} else {
		dstRoot, dstDev = openValidatedRoot(destRootPath, destID)
		defer dstRoot.Close()
	}
	dstScope, dstName, closeDst := descendParent(dstRoot, destRootPath, dstDev, q, dest)
	defer closeDst()
	dstScope.checkParent()

	// Validate source exists and destination does not exist.
	srcFile, _ := srcScope.open(srcName)
	srcInfo, e := srcFile.Stat()
	srcFile.Close()
	must(e)
	if q.Op == "copy_file" && !srcInfo.Mode().IsRegular() {
		fail("Only regular files can be copied")
	}
	cLim := q.copyLimit()
	needsCopy := q.Op == "copy_file" || !sameWorkspace
	if needsCopy && cLim > 0 && srcInfo.Mode().IsRegular() && srcInfo.Size() > cLim {
		fail(fmt.Sprintf("File exceeds %d MiB copy limit", cLim>>20))
	}
	if _, e := dstScope.Lstat(dstName); !os.IsNotExist(e) {
		fail("Destination already exists")
	}
	if q.Preview {
		return object{"destination": dest, "size": srcInfo.Size()}
	}

	if q.Op == "copy_file" {
		size := copyBetweenScopes(srcScope, srcName, dstScope, dstName, cLim)
		return object{"copied": true, "path": q.Path, "destination": dest, "size": size}
	}

	// move_file
	if sameWorkspace {
		// Rename within the same os.Root safely after validating both parent scopes.
		must(root.Rename(filepath.FromSlash(q.Path), filepath.FromSlash(dest)))
		return object{"moved": true, "path": q.Path, "destination": dest}
	}
	if !srcInfo.Mode().IsRegular() {
		fail("Moving folders across workspaces is not supported")
	}
	size := copyBetweenScopes(srcScope, srcName, dstScope, dstName, cLim)
	must(srcScope.Remove(srcName))
	return object{"moved": true, "path": q.Path, "destination": dest, "size": size}
}

func (q Request) resolveCwd(root *os.Root, dev string) object {
	rel := q.Path
	if rel == "" {
		rel = "."
	}
	if !q.allowed(rel) {
		fail("Working directory outside the allowed scope")
	}
	s := scope{root, q.Root, dev, q}
	if rel != "." {
		parts := strings.Split(rel, "/")
		for _, part := range parts {
			s = s.child(part)
			defer s.Close()
		}
	}
	f, _ := s.open(".")
	defer f.Close()
	info, e := f.Stat()
	must(e)
	if !info.IsDir() {
		fail("Working directory is not a folder")
	}
	full := q.Root
	if rel != "." {
		full = filepath.Join(q.Root, filepath.FromSlash(rel))
	}
	canonical, e := filepath.EvalSymlinks(full)
	must(e)
	if canonical != full {
		fail("Working directory contains a symlink")
	}
	return object{"cwd": full, "id": fmt.Sprintf("%s:%s", q.ID, rel)}
}
