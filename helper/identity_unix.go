//go:build !windows

package main

import (
	"fmt"
	"os"
	"runtime"
	"syscall"
)

func identity(f *os.File, i os.FileInfo) (string, string, uint64) {
	s := i.Sys().(*syscall.Stat_t)
	dev := fmt.Sprint(s.Dev)
	if runtime.GOOS == "linux" {
		dev += fmt.Sprintf(":%d", mount(f))
	}
	return dev, fmt.Sprint(s.Ino), uint64(s.Nlink)
}
func owned(i os.FileInfo) bool { return i.Sys().(*syscall.Stat_t).Uid == uint32(os.Getuid()) }
