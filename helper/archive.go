package main

import (
	"archive/zip"
	"crypto/rand"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"strings"
)

const (
	maxZipDepth          = 48
	defaultZipMaxEntries = 10000
	hardZipMaxEntries    = 10000
	defaultZipMaxBytes   = int64(256 << 20) // 256 MiB uncompressed
	hardZipMaxBytes      = int64(512 << 20) // 512 MiB uncompressed
	maxZipArchiveBytes   = int64(256 << 20) // 256 MiB compressed archive
)

func (q Request) zipMaxEntries() int {
	if q.MaxFiles > 0 {
		return min(q.MaxFiles, hardZipMaxEntries)
	}
	return defaultZipMaxEntries
}

func (q Request) zipMaxBytes() int64 {
	if q.MaxBytes > 0 {
		return min(q.MaxBytes, hardZipMaxBytes)
	}
	return defaultZipMaxBytes
}

func (q Request) compressZip(root *os.Root, dev string) object {
	dest := q.Destination
	if dest == "" || dest == "." || !validRelPath(dest) {
		fail("Invalid destination path")
	}
	if !q.allowed(dest) {
		fail("Destination path outside the allowed scope")
	}

	// Descend to source directory strictly via os.Root.
	srcScope := scope{root, q.Root, dev, q}
	var srcClose []*os.Root
	defer func() {
		for i := len(srcClose) - 1; i >= 0; i-- {
			srcClose[i].Close()
		}
	}()
	if q.Path != "." {
		for _, part := range strings.Split(q.Path, "/") {
			f, _ := srcScope.open(part)
			info, e := f.Stat()
			f.Close()
			must(e)
			if !info.IsDir() {
				fail("Expected a directory")
			}
			next := srcScope.child(part)
			srcClose = append(srcClose, next.Root)
			srcScope = next
		}
	}
	srcID := srcScope.checkParent()

	// Validate destination parent directory and ensure no overwrite.
	dstScope, dstName, closeDst := descendParent(root, q.Root, dev, q, dest)
	defer closeDst()
	dstScope.q.Parent = ""
	dstScope.checkParent()
	if _, e := dstScope.Lstat(dstName); !os.IsNotExist(e) {
		fail("Destination already exists")
	}

	if q.Preview {
		return object{
			"parent":      srcID,
			"path":        q.Path,
			"destination": dest,
		}
	}

	maxEntries := q.zipMaxEntries()
	maxBytes := q.zipMaxBytes()

	tmp := fmt.Sprintf(".folderport-%x", rand.Text())
	tmpFile, e := dstScope.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	must(e)
	ok := false
	defer func() {
		if tmpFile != nil {
			tmpFile.Close()
		}
		if !ok {
			dstScope.Remove(tmp)
		}
	}()

	zw := zip.NewWriter(tmpFile)
	entries := 0
	var totalBytes int64
	buf := make([]byte, 32*1024)

	var walk func(scope, string, string, int)
	walk = func(cur scope, wsPrefix, zipPrefix string, depth int) {
		f, _ := cur.open(".")
		defer f.Close()
		info, e := f.Stat()
		must(e)
		if !info.IsDir() {
			fail("Expected a directory")
		}
		dirEntries, e := f.ReadDir(-1)
		must(e)
		sort.Slice(dirEntries, func(i, j int) bool {
			return dirEntries[i].Name() < dirEntries[j].Name()
		})
		for _, entry := range dirEntries {
			name := entry.Name()
			wsRel := name
			if wsPrefix != "." {
				wsRel = wsPrefix + "/" + name
			}
			zipRel := name
			if zipPrefix != "" {
				zipRel = zipPrefix + "/" + name
			}
			if wsRel == dest || !q.allowed(wsRel) || entry.Type()&os.ModeSymlink != 0 {
				continue
			}

			var st os.FileInfo
			var openOK bool
			func() {
				defer func() { recover() }()
				check, _ := cur.open(name)
				defer check.Close()
				sinfo, err := check.Stat()
				must(err)
				st = sinfo
				openOK = true
			}()
			if !openOK {
				continue
			}

			if st.IsDir() {
				if depth >= maxZipDepth {
					fail(fmt.Sprintf("Archive exceeds maximum directory depth (%d)", maxZipDepth))
				}
				if entries >= maxEntries {
					fail(fmt.Sprintf("Archive exceeds %d entries limit", maxEntries))
				}
				hdr, err := zip.FileInfoHeader(st)
				must(err)
				hdr.Name = zipRel + "/"
				_, err = zw.CreateHeader(hdr)
				must(err)
				entries++

				next := cur.child(name)
				func() {
					defer next.Close()
					walk(next, wsRel, zipRel, depth+1)
				}()
				continue
			}

			if !st.Mode().IsRegular() {
				continue
			}
			if entries >= maxEntries {
				fail(fmt.Sprintf("Archive exceeds %d entries limit", maxEntries))
			}
			remaining := maxBytes - totalBytes
			if st.Size() > remaining {
				fail("Archive exceeds uncompressed size limit")
			}

			srcFile, _ := cur.open(name)
			func() {
				defer srcFile.Close()
				curInfo, err := srcFile.Stat()
				must(err)
				if !curInfo.Mode().IsRegular() || curInfo.Size() > remaining {
					fail("Archive exceeds uncompressed size limit")
				}
				hdr, err := zip.FileInfoHeader(curInfo)
				must(err)
				hdr.Name = zipRel
				hdr.Method = zip.Deflate
				w, err := zw.CreateHeader(hdr)
				must(err)
				n, err := io.CopyBuffer(w, io.LimitReader(srcFile, remaining+1), buf)
				must(err)
				if n > remaining || totalBytes+n > maxBytes {
					fail("Archive exceeds uncompressed size limit")
				}
				totalBytes += n
				entries++
			}()
		}
	}

	walk(srcScope, q.Path, "", 0)

	must(zw.Close())
	must(tmpFile.Chmod(0600))
	must(tmpFile.Sync())
	st, e := tmpFile.Stat()
	must(e)
	compressedSize := st.Size()
	must(tmpFile.Close())
	tmpFile = nil

	dstScope.checkParent()
	if _, e := dstScope.Lstat(dstName); !os.IsNotExist(e) {
		fail("Destination already exists")
	}
	must(dstScope.Link(tmp, dstName))
	dstScope.Remove(tmp)
	ok = true

	return object{
		"compressed":        true,
		"path":              q.Path,
		"destination":       dest,
		"entries":           entries,
		"uncompressedBytes": totalBytes,
		"size":              compressedSize,
	}
}

type validatedZipEntry struct {
	file    *zip.File
	rel     string
	isDir   bool
}

func validateZipEntryName(raw string) (string, bool) {
	if raw == "" || strings.ContainsAny(raw, "\\:\x00\r\n") {
		return "", false
	}
	isDir := strings.HasSuffix(raw, "/")
	trimmed := strings.TrimSuffix(raw, "/")
	if trimmed == "" || trimmed == "." || strings.HasPrefix(trimmed, "/") {
		return "", false
	}
	if path.Clean(trimmed) != trimmed || !validRelPath(trimmed) {
		return "", false
	}
	return trimmed, isDir
}

func (q Request) extractZip(root *os.Root, dev string) object {
	dest := q.Destination
	if dest == "" || dest == "." || !validRelPath(dest) {
		fail("Invalid destination path")
	}
	if !q.allowed(dest) {
		fail("Destination path outside the allowed scope")
	}
	if dest == q.Path {
		fail("Source and destination are the same")
	}

	// Open and validate source ZIP strictly via os.Root.
	srcScope, srcName, closeSrc := descendParent(root, q.Root, dev, q, q.Path)
	defer closeSrc()
	srcParentID := srcScope.checkParent()

	srcFile, _ := srcScope.open(srcName)
	defer srcFile.Close()
	srcInfo, e := srcFile.Stat()
	must(e)
	if !srcInfo.Mode().IsRegular() {
		fail("Expected a regular ZIP file")
	}
	if srcInfo.Size() > maxZipArchiveBytes {
		fail(fmt.Sprintf("ZIP archive exceeds %d MiB limit", maxZipArchiveBytes>>20))
	}

	zr, e := zip.NewReader(srcFile, srcInfo.Size())
	if e != nil {
		fail("Invalid ZIP archive")
	}

	// Validate destination parent directory and ensure destination does not exist.
	dstParent, dstName, closeDst := descendParent(root, q.Root, dev, q, dest)
	defer closeDst()
	dstParent.q.Parent = ""
	dstParent.checkParent()
	if _, e := dstParent.Lstat(dstName); !os.IsNotExist(e) {
		fail("Destination already exists")
	}

	maxEntries := q.zipMaxEntries()
	maxBytes := q.zipMaxBytes()
	if len(zr.File) > maxEntries {
		fail(fmt.Sprintf("Archive exceeds %d entries limit", maxEntries))
	}

	entries := make([]validatedZipEntry, 0, len(zr.File))
	seenFiles := map[string]bool{}
	seenDirs := map[string]bool{}
	var declaredBytes int64

	for _, f := range zr.File {
		trimmed, trailingSlash := validateZipEntryName(f.Name)
		if trimmed == "" {
			fail("Unsafe path in ZIP archive")
		}
		isDir := trailingSlash || f.FileInfo().IsDir()

		mode := f.Mode()
		if mode&os.ModeSymlink != 0 {
			fail("ZIP archive contains unsupported symlink")
		}
		if !isDir && mode&(os.ModeDevice|os.ModeCharDevice|os.ModeNamedPipe|os.ModeSocket) != 0 {
			fail("ZIP archive contains unsupported special file")
		}

		parts := strings.Split(trimmed, "/")
		if len(parts) > maxZipDepth {
			fail(fmt.Sprintf("Archive exceeds maximum directory depth (%d)", maxZipDepth))
		}

		wsRel := dest + "/" + trimmed
		if !q.allowed(wsRel) {
			fail("ZIP archive contains excluded or sensitive path")
		}

		norm := strings.ToLower(trimmed)
		if isDir {
			if seenFiles[norm] {
				fail("ZIP archive contains conflicting entry")
			}
			seenDirs[norm] = true
		} else {
			if seenFiles[norm] || seenDirs[norm] {
				fail("ZIP archive contains duplicate or conflicting entry")
			}
			seenFiles[norm] = true
			if f.UncompressedSize64 > uint64(maxBytes) || declaredBytes+int64(f.UncompressedSize64) > maxBytes {
				fail("Archive exceeds uncompressed size limit")
			}
			declaredBytes += int64(f.UncompressedSize64)
		}

		// Record ancestor directories and reject file/directory path collisions.
		for i := 1; i < len(parts); i++ {
			anc := strings.ToLower(strings.Join(parts[:i], "/"))
			if seenFiles[anc] {
				fail("ZIP archive contains conflicting entry")
			}
			seenDirs[anc] = true
		}

		entries = append(entries, validatedZipEntry{
			file:  f,
			rel:   trimmed,
			isDir: isDir,
		})
	}

	if q.Preview {
		return object{
			"parent":            srcParentID,
			"path":              q.Path,
			"destination":       dest,
			"entries":           len(entries),
			"uncompressedBytes": declaredBytes,
			"size":              srcInfo.Size(),
		}
	}

	// Extract into an isolated staging directory under dstParent, then rename into place.
	stage := fmt.Sprintf(".folderport-%x", rand.Text())
	must(dstParent.Mkdir(stage, 0700))
	ok := false
	var stageRoot *scope
	defer func() {
		if stageRoot != nil {
			stageRoot.Close()
		}
		if !ok {
			dstParent.RemoveAll(stage)
		}
	}()

	sr := dstParent.child(stage)
	stageRoot = &sr

	buf := make([]byte, 32*1024)
	var totalWritten int64
	extracted := 0

	for _, entry := range entries {
		if entry.isDir {
			_, cleanup := ensureDirInScope(*stageRoot, entry.rel)
			cleanup()
			extracted++
			continue
		}

		dir := path.Dir(entry.rel)
		name := path.Base(entry.rel)
		targetScope := *stageRoot
		cleanup := func() {}
		if dir != "." {
			targetScope, cleanup = ensureDirInScope(*stageRoot, dir)
		}
		func() {
			defer cleanup()
			perm := entry.file.Mode().Perm() & 0644
			if perm == 0 {
				perm = 0644
			}
			perm |= 0600

			out, err := targetScope.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, perm)
			must(err)
			defer out.Close()

			rc, err := entry.file.Open()
			if err != nil {
				fail("Invalid ZIP archive")
			}
			defer rc.Close()

			remaining := maxBytes - totalWritten
			n, err := io.CopyBuffer(out, io.LimitReader(rc, remaining+1), buf)
			if err != nil {
				fail("Invalid ZIP archive")
			}
			if n > remaining || totalWritten+n > maxBytes {
				fail("Archive exceeds uncompressed size limit")
			}
			must(out.Chmod(perm))
			must(out.Sync())
			totalWritten += n
			extracted++
		}()
	}

	stageRoot.Close()
	stageRoot = nil

	dstParent.checkParent()
	if _, e := dstParent.Lstat(dstName); !os.IsNotExist(e) {
		fail("Destination already exists")
	}
	must(dstParent.Rename(stage, dstName))
	ok = true

	return object{
		"extracted":         true,
		"path":              q.Path,
		"destination":       dest,
		"entries":           extracted,
		"uncompressedBytes": totalWritten,
	}
}

func ensureDirInScope(root scope, dirRel string) (scope, func()) {
	cur := root
	var toClose []*os.Root
	cleanup := func() {
		for i := len(toClose) - 1; i >= 0; i-- {
			toClose[i].Close()
		}
	}
	for _, part := range strings.Split(dirRel, "/") {
		if _, e := cur.Lstat(part); os.IsNotExist(e) {
			must(cur.Mkdir(part, 0700))
		}
		next := cur.child(part)
		toClose = append(toClose, next.Root)
		cur = next
	}
	return cur, cleanup
}
