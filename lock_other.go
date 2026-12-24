//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// lockFile holds a lock that ends with the program.
func lockFile(path string, wait time.Duration) (free func(), ok bool) {
	os.MkdirAll(filepath.Dir(path), 0o755)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, false
	}
	for end := time.Now().Add(wait); ; time.Sleep(200 * time.Millisecond) {
		if syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) == nil {
			return func() { f.Close() }, true
		}
		if time.Now().After(end) {
			f.Close()
			return nil, false
		}
	}
}
