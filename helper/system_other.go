//go:build !linux

package main

import (
	"os"
	"path/filepath"
	"strings"
)

const readFlags = os.O_RDONLY

func mount(*os.File) uint64 { return 0 }
func volumeRoot(f *os.File) bool {
	parent, e := os.Open(filepath.Dir(f.Name()))
	if e != nil {
		return true
	}
	defer parent.Close()
	i, e := f.Stat()
	must(e)
	j, e := parent.Stat()
	must(e)
	a, _, _ := identity(f, i)
	b, _, _ := identity(parent, j)
	return a != b
}
func validHandle(f *os.File, name string) bool {
	resolved, e := filepath.EvalSymlinks(name)
	if e != nil || !strings.EqualFold(resolved, name) {
		return false
	}
	i, e := os.Lstat(name)
	if e != nil {
		return false
	}
	j, e := f.Stat()
	return e == nil && os.SameFile(i, j)
}
func (s scope) replace(tmp, p string) { must(s.Rename(tmp, p)) }
func (s scope) trash(p string) object { fail("Trash unavailable"); return nil }
