package main

import (
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// lockFile holds a file that no other program can open meanwhile. Windows lets go of it when the
// program ends, however it ends.
func lockFile(path string, wait time.Duration) (free func(), ok bool) {
	os.MkdirAll(filepath.Dir(path), 0o755)
	p, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, false
	}
	for end := time.Now().Add(wait); ; time.Sleep(200 * time.Millisecond) {
		h, err := syscall.CreateFile(p, syscall.GENERIC_WRITE, 0, nil, syscall.OPEN_ALWAYS, syscall.FILE_ATTRIBUTE_NORMAL, 0)
		if err == nil {
			return func() { syscall.CloseHandle(h) }, true
		}
		if time.Now().After(end) {
			return nil, false
		}
	}
}
