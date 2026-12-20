package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	defaultDupMaxFiles   = 10000
	hardDupMaxFiles      = 10000
	defaultDupMaxBytes   = int64(256 << 20) // 256 MiB
	hardDupMaxBytes      = int64(512 << 20) // 512 MiB
	defaultDupMaxGroups  = 100
	hardDupMaxGroups     = 100
	defaultDupMaxPaths   = 100
	hardDupMaxPaths      = 100
	maxDupDepth          = 48
	dupScanDeadline      = 8 * time.Second
)

func (q Request) dupMaxFiles() int {
	if q.MaxFiles > 0 {
		return min(q.MaxFiles, hardDupMaxFiles)
	}
	return defaultDupMaxFiles
}

func (q Request) dupMaxBytes() int64 {
	if q.MaxBytes > 0 {
		return min(q.MaxBytes, hardDupMaxBytes)
	}
	return defaultDupMaxBytes
}

func (q Request) dupMaxGroups() int {
	if q.MaxGroups > 0 {
		return min(q.MaxGroups, hardDupMaxGroups)
	}
	return defaultDupMaxGroups
}

func (q Request) dupMaxPaths() int {
	if q.MaxPaths > 0 {
		return min(q.MaxPaths, hardDupMaxPaths)
	}
	return defaultDupMaxPaths
}

func (s scope) metadata(p string) object {
	f, _ := s.open(p)
	defer f.Close()
	info, e := f.Stat()
	must(e)
	if s.q.Preview {
		return object{
			"parent": s.q.Parent,
			"path":   s.q.Path,
			"folder": info.IsDir(),
			"size":   info.Size(),
		}
	}
	kind := "file"
	ext := ""
	if info.IsDir() {
		kind = "folder"
	} else {
		ext = strings.ToLower(filepath.Ext(info.Name()))
	}
	perm := info.Mode().Perm()
	mod := info.ModTime().UTC()
	return object{
		"path":        s.q.Path,
		"name":        info.Name(),
		"folder":      info.IsDir(),
		"type":        kind,
		"size":        info.Size(),
		"extension":   ext,
		"modified":    mod.Format(time.RFC3339Nano),
		"modifiedMs":  mod.UnixMilli(),
		"permissions": fmt.Sprintf("%04o", perm),
		"mode":        info.Mode().String(),
		"readonly":    perm&0222 == 0,
	}
}

type dupCandidate struct {
	rel    string
	subRel string
	size   int64
}

type dupGroup struct {
	sha256      string
	size        int64
	wastedBytes int64
	count       int
	paths       []string
}

func (s scope) findDuplicates() object {
	q := s.q
	maxFiles := q.dupMaxFiles()
	maxEntries := max(maxFiles*4, 20000)
	maxBytes := q.dupMaxBytes()
	maxGroups := q.dupMaxGroups()
	maxPaths := q.dupMaxPaths()
	deadline := time.Now().Add(dupScanDeadline)

	bySize := map[int64][]dupCandidate{}
	filesScanned := 0
	entriesSeen := 0
	partial := false

	var walk func(scope, string, string, int)
	walk = func(cur scope, wsPrefix, subPrefix string, depth int) {
		f, _ := cur.open(".")
		defer f.Close()
		info, e := f.Stat()
		must(e)
		if !info.IsDir() {
			fail("Expected a directory")
		}
		for !partial {
			entries, e := f.ReadDir(64)
			if e == io.EOF {
				return
			}
			must(e)
			for _, entry := range entries {
				entriesSeen++
				if entriesSeen > maxEntries || time.Now().After(deadline) {
					partial = true
					return
				}
				name := entry.Name()
				wsRel := name
				if wsPrefix != "." {
					wsRel = wsPrefix + "/" + name
				}
				subRel := name
				if subPrefix != "" {
					subRel = subPrefix + "/" + name
				}
				if !q.allowed(wsRel) || entry.Type()&os.ModeSymlink != 0 {
					continue
				}
				var isDir bool
				var size int64
				var ok bool
				func() {
					defer func() { recover() }()
					check, _ := cur.open(name)
					defer check.Close()
					st, err := check.Stat()
					must(err)
					isDir = st.IsDir()
					size = st.Size()
					ok = true
				}()
				if !ok {
					continue
				}
				if isDir {
					if depth >= maxDupDepth {
						partial = true
						continue
					}
					func() {
						defer func() { recover() }()
						next := cur.child(name)
						defer next.Close()
						walk(next, wsRel, subRel, depth+1)
					}()
					if partial {
						return
					}
					continue
				}
				if filesScanned >= maxFiles {
					partial = true
					return
				}
				filesScanned++
				bySize[size] = append(bySize[size], dupCandidate{
					rel:    wsRel,
					subRel: subRel,
					size:   size,
				})
			}
		}
	}

	walk(s, q.Path, "", 0)

	// Collect candidate size buckets with at least 2 files, sorted by size ascending.
	sizes := make([]int64, 0, len(bySize))
	for sz, list := range bySize {
		if len(list) >= 2 {
			sizes = append(sizes, sz)
		}
	}
	sort.Slice(sizes, func(i, j int) bool { return sizes[i] < sizes[j] })

	filesHashed := 0
	var bytesHashed int64
	buf := make([]byte, 32*1024)
	var allGroups []dupGroup

	for _, sz := range sizes {
		if time.Now().After(deadline) {
			partial = true
			break
		}
		candidates := bySize[sz]
		sort.Slice(candidates, func(i, j int) bool { return candidates[i].rel < candidates[j].rel })
		// Need room for at least 2 files of this size to form a duplicate group.
		if sz > 0 && (sz > maxBytes || bytesHashed+sz*2 > maxBytes) {
			partial = true
			continue
		}
		byHash := map[string][]string{}
		for _, cand := range candidates {
			if time.Now().After(deadline) {
				partial = true
				break
			}
			if sz > 0 && bytesHashed+sz > maxBytes {
				partial = true
				break
			}
			digest, n, hashed := s.hashCandidate(cand, buf)
			if !hashed {
				continue
			}
			filesHashed++
			bytesHashed += n
			byHash[digest] = append(byHash[digest], cand.rel)
		}
		for digest, paths := range byHash {
			if len(paths) < 2 {
				continue
			}
			sort.Strings(paths)
			allGroups = append(allGroups, dupGroup{
				sha256:      digest,
				size:        sz,
				wastedBytes: sz * int64(len(paths)-1),
				count:       len(paths),
				paths:       paths,
			})
		}
	}

	sort.Slice(allGroups, func(i, j int) bool {
		if allGroups[i].wastedBytes != allGroups[j].wastedBytes {
			return allGroups[i].wastedBytes > allGroups[j].wastedBytes
		}
		if allGroups[i].size != allGroups[j].size {
			return allGroups[i].size > allGroups[j].size
		}
		return allGroups[i].sha256 < allGroups[j].sha256
	})

	start := q.Offset
	if start < 0 {
		start = 0
	}
	if start > len(allGroups) {
		start = len(allGroups)
	}
	sliced := allGroups[start:]
	if len(sliced) > maxGroups {
		sliced = sliced[:maxGroups]
		partial = true
	}

	groups := make([]object, 0, len(sliced))
	duplicateFiles := 0
	var wastedBytes int64
	for _, g := range sliced {
		paths := g.paths
		if len(paths) > maxPaths {
			paths = paths[:maxPaths]
			partial = true
		}
		duplicateFiles += g.count - 1
		wastedBytes += g.wastedBytes
		groups = append(groups, object{
			"sha256":      g.sha256,
			"size":        g.size,
			"count":       g.count,
			"wastedBytes": g.wastedBytes,
			"paths":       paths,
		})
	}

	return object{
		"path":           q.Path,
		"groups":         groups,
		"filesScanned":   filesScanned,
		"filesHashed":    filesHashed,
		"bytesHashed":    bytesHashed,
		"duplicateFiles": duplicateFiles,
		"wastedBytes":    wastedBytes,
		"partial":        partial,
	}
}

func (s scope) hashCandidate(cand dupCandidate, buf []byte) (digest string, readBytes int64, ok bool) {
	defer func() {
		if recover() != nil {
			digest = ""
			readBytes = 0
			ok = false
		}
	}()
	if !s.q.allowed(cand.rel) {
		return "", 0, false
	}
	parts := strings.Split(cand.subRel, "/")
	cur := s
	var toClose []*os.Root
	defer func() {
		for i := len(toClose) - 1; i >= 0; i-- {
			toClose[i].Close()
		}
	}()
	for i := 0; i < len(parts)-1; i++ {
		next := cur.child(parts[i])
		toClose = append(toClose, next.Root)
		cur = next
	}
	f, _ := cur.open(parts[len(parts)-1])
	defer f.Close()
	info, e := f.Stat()
	must(e)
	if !info.Mode().IsRegular() || info.Size() != cand.size {
		return "", 0, false
	}
	h := sha256.New()
	n, e := io.CopyBuffer(h, io.LimitReader(f, cand.size+1), buf)
	must(e)
	after, e := f.Stat()
	must(e)
	if n != cand.size || after.Size() != cand.size || after.ModTime() != info.ModTime() {
		return "", 0, false
	}
	return hex.EncodeToString(h.Sum(nil)), n, true
}
