package main

import (
	"fmt"
	"os"
	"syscall"
)

func identity(f *os.File, i os.FileInfo) (string, string, uint64) {
	var s syscall.ByHandleFileInformation
	must(syscall.GetFileInformationByHandle(syscall.Handle(f.Fd()), &s))
	if s.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		fail("Unsupported link")
	}
	return fmt.Sprint(s.VolumeSerialNumber), fmt.Sprintf("%d-%d", s.FileIndexHigh, s.FileIndexLow), uint64(s.NumberOfLinks)
}
