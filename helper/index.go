package main

import (
	"crypto/hmac"
	"io/fs"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	indexBatchMaxFiles      = 24
	indexMaxFileBytes       = 256 << 10
	indexMaxTextBytes       = 32768
	indexBatchMaxTotalBytes = int64(indexBatchMaxFiles) * indexMaxFileBytes
	indexBatchDeadline      = 5 * time.Second
)

func truncateUTF8(s string, maxBytes int) (string, bool) {
	if len(s) <= maxBytes {
		return s, false
	}
	cut := maxBytes
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut], true
}

func relativeToSelected(selectedDir, itemPath string) (string, bool) {
	if itemPath == "" || itemPath == "." {
		return "", false
	}
	if selectedDir == "." {
		if !fs.ValidPath(itemPath) {
			return "", false
		}
		return itemPath, true
	}
	prefix := selectedDir + "/"
	if !strings.HasPrefix(itemPath, prefix) {
		return "", false
	}
	rel := strings.TrimPrefix(itemPath, prefix)
	if rel == "" || rel == "." || !fs.ValidPath(rel) {
		return "", false
	}
	return rel, true
}

func (s scope) indexBatch() object {
	q := s.q
	if len(q.IndexFiles) > indexBatchMaxFiles {
		fail("Too many files in index batch")
	}

	deadline := time.Now().Add(indexBatchDeadline)
	entries := make([]object, 0, len(q.IndexFiles))
	seen := make(map[string]struct{}, len(q.IndexFiles))
	var totalRead int64

	for _, item := range q.IndexFiles {
		if time.Now().After(deadline) || totalRead >= indexBatchMaxTotalBytes {
			break
		}
		if _, dup := seen[item.Path]; dup {
			continue
		}
		seen[item.Path] = struct{}{}

		if !q.allowed(item.Path) {
			continue
		}
		rel, ok := relativeToSelected(q.Path, item.Path)
		if !ok {
			continue
		}

		var entry object
		var bytesRead int64
		func() {
			defer func() { recover() }()

			parts := strings.Split(rel, "/")
			cur := s
			cur.q.Parent = ""
			for i := 0; i < len(parts)-1; i++ {
				ancestor := strings.Join(parts[:i+1], "/")
				if q.Path != "." {
					ancestor = q.Path + "/" + ancestor
				}
				if !q.allowed(ancestor) {
					return
				}
				next := cur.child(parts[i])
				defer next.Close()
				cur = next
				cur.q.Parent = ""
			}

			leaf := parts[len(parts)-1]
			// Pre-check regular file and <= 256 KiB bound before reading via secure scope.read.
			f, _ := cur.open(leaf)
			info, err := f.Stat()
			f.Close()
			must(err)
			if !info.Mode().IsRegular() || info.Size() > indexMaxFileBytes {
				return
			}
			if totalRead+info.Size() > indexBatchMaxTotalBytes {
				return
			}

			fileScope := cur
			fileScope.q.Path = item.Path
			fileScope.q.Parent = cur.checkParent()
			fileScope.q.Limits = &Limits{TextMB: 1}

			fullText, version, _ := fileScope.read(leaf)
			if int64(len(fullText)) > indexMaxFileBytes {
				return
			}
			bytesRead = int64(len(fullText))

			snippet, truncated := truncateUTF8(fullText, indexMaxTextBytes)
			res := object{
				"path":      item.Path,
				"version":   version,
				"truncated": truncated,
			}
			if item.Version == "" || !hmac.Equal([]byte(item.Version), []byte(version)) {
				res["text"] = snippet
			}
			entry = res
		}()

		if entry != nil {
			totalRead += bytesRead
			entries = append(entries, entry)
		}
	}

	return object{"entries": entries}
}
