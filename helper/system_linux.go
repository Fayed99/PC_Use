package main

import (
	"crypto/rand"
	"fmt"
	"golang.org/x/sys/unix"
	"net/url"
	"os"
	"path/filepath"
	"time"
)

const readFlags = unix.O_NONBLOCK | unix.O_NOFOLLOW

func mount(f *os.File) uint64 {
	var st unix.Statx_t
	must(unix.Statx(int(f.Fd()), "", unix.AT_EMPTY_PATH, unix.STATX_MNT_ID, &st))
	if st.Mask&unix.STATX_MNT_ID == 0 {
		fail("Cannot verify mount")
	}
	return st.Mnt_id
}
func volumeRoot(f *os.File) bool {
	parent, e := os.Open(filepath.Dir(filepath.Clean(f.Name())))
	if e != nil {
		return true
	}
	defer parent.Close()
	return mount(parent) != mount(f)
}
func validHandle(f *os.File, name string) bool {
	actual, e := os.Readlink(fmt.Sprintf("/proc/self/fd/%d", f.Fd()))
	if e != nil || actual != name {
		return false
	}
	var st unix.Statfs_t
	must(unix.Fstatfs(int(f.Fd()), &st))
	switch st.Type {
	case unix.EXT4_SUPER_MAGIC, unix.BTRFS_SUPER_MAGIC, unix.XFS_SUPER_MAGIC, unix.F2FS_SUPER_MAGIC, unix.TMPFS_MAGIC, unix.OVERLAYFS_SUPER_MAGIC, 0x2fc12fc1 /* ZFS */, unix.MSDOS_SUPER_MAGIC, unix.EXFAT_SUPER_MAGIC:
		return true
	}
	return false
}

// Verify the displaced object before discarding it. An exchange cannot
// silently create a missing target, unlike ordinary rename.
func (s scope) matches(p string) (ok bool) {
	defer func() { recover() }()
	_, version, _ := s.read(p)
	return version == s.q.Version
}
func (s scope) replace(tmp, p string) {
	d, _ := s.open(".")
	defer d.Close()
	fd := int(d.Fd())
	exchange := func() error { return unix.Renameat2(fd, tmp, fd, p, unix.RENAME_EXCHANGE) }
	if e := exchange(); e != nil {
		s.Remove(tmp)
		must(e)
	}
	if !s.matches(tmp) {
		if exchange() != nil {
			fail("Conflict. Check recovery file " + tmp)
		}
		s.Remove(tmp)
		fail("Version conflict")
	}
	must(s.Remove(tmp))
}

// Freedesktop home Trash: write restore metadata before moving the file.
// Refuse cross-device moves; never copy then unlink.
func (s scope) trash(p string) object {
	home := os.Getenv("XDG_DATA_HOME")
	if home == "" {
		h, e := os.UserHomeDir()
		must(e)
		home = filepath.Join(h, ".local", "share")
	}
	if !filepath.IsAbs(home) {
		fail("Trash unavailable")
	}
	base := filepath.Join(home, "Trash")
	for _, name := range []string{base, filepath.Join(base, "info"), filepath.Join(base, "files")} {
		must(os.MkdirAll(name, 0700))
		i, e := os.Lstat(name)
		must(e)
		if !i.IsDir() || i.Mode().Perm()&0077 != 0 || !owned(i) {
			fail("Trash directory is not private")
		}
	}
	bin, e := os.OpenRoot(base)
	must(e)
	defer bin.Close()
	dst, e := bin.Open("files")
	must(e)
	defer dst.Close()
	src, _ := s.open(".")
	defer src.Close()
	if mount(src) != mount(dst) {
		fail("Trash unavailable on this volume")
	}
	name := p
	if len(name) > 220 {
		name = rand.Text()
	}
	if _, e := bin.Lstat("files/" + name); !os.IsNotExist(e) {
		name = rand.Text()
	}
	info := "info/" + name + ".trashinfo"
	f, e := bin.OpenFile(info, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	must(e)
	keep := false
	defer func() {
		f.Close()
		if !keep {
			bin.Remove(info)
		}
	}()
	original := (&url.URL{Path: filepath.Join(s.path, p)}).EscapedPath()
	_, e = fmt.Fprintf(f, "[Trash Info]\nPath=%s\nDeletionDate=%s\n", original, time.Now().Format("2006-01-02T15:04:05"))
	must(e)
	must(f.Sync())
	must(f.Close())
	s.checkParent()
	if !s.matches(p) {
		fail("Version conflict")
	}
	must(unix.Renameat2(int(src.Fd()), p, int(dst.Fd()), name, unix.RENAME_NOREPLACE))
	keep = true
	check := scope{bin, base, s.dev, s.q}
	if !check.matches("files/" + name) {
		if unix.Renameat2(int(dst.Fd()), name, int(src.Fd()), p, unix.RENAME_NOREPLACE) != nil {
			fail("Conflict. Check system Trash.")
		}
		keep = false
		fail("Version conflict")
	}
	return object{"trashed": true}
}
