package main

import (
	"io"
	"os"
	"sort"
	"time"
)

const (
	defaultSnapshotMaxEntries = 3000
	hardSnapshotMaxEntries    = 3000
	maxSnapshotDepth          = 48
	snapshotDeadline          = 5 * time.Second
)

func (q Request) snapshotMaxEntries() int {
	if q.MaxFiles > 0 {
		return min(q.MaxFiles, hardSnapshotMaxEntries)
	}
	return defaultSnapshotMaxEntries
}

func (s scope) snapshot() object {
	q := s.q
	maxEntries := q.snapshotMaxEntries()
	maxSeen := max(maxEntries*4, 12000)
	deadline := time.Now().Add(snapshotDeadline)

	entries := make([]object, 0)
	seen := 0
	partial := false

	var walk func(scope, string, int)
	walk = func(cur scope, prefix string, depth int) {
		f, _ := cur.open(".")
		defer f.Close()
		info, e := f.Stat()
		must(e)
		if !info.IsDir() {
			fail("Expected a directory")
		}
		for !partial {
			dirEntries, e := f.ReadDir(64)
			if e == io.EOF {
				return
			}
			must(e)
			for _, entry := range dirEntries {
				seen++
				if seen > maxSeen || time.Now().After(deadline) {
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

				var st os.FileInfo
				var ok bool
				func() {
					defer func() { recover() }()
					check, _ := cur.open(name)
					defer check.Close()
					sinfo, err := check.Stat()
					must(err)
					st = sinfo
					ok = true
				}()
				if !ok {
					continue
				}

				if len(entries) >= maxEntries {
					partial = true
					return
				}
				entries = append(entries, object{
					"path":     rel,
					"size":     st.Size(),
					"modified": st.ModTime().UTC().Format(time.RFC3339Nano),
					"folder":   st.IsDir(),
				})

				if st.IsDir() {
					if depth >= maxSnapshotDepth {
						partial = true
						continue
					}
					func() {
						defer func() { recover() }()
						next := cur.child(name)
						defer next.Close()
						walk(next, rel, depth+1)
					}()
					if partial {
						return
					}
				}
			}
		}
	}

	walk(s, q.Path, 0)

	sort.Slice(entries, func(i, j int) bool {
		return entries[i]["path"].(string) < entries[j]["path"].(string)
	})

	return object{
		"entries": entries,
		"partial": partial,
	}
}
