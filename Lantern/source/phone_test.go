//go:build !windows

package main

import (
	"archive/zip"
	"bytes"
	"net/http"
	"net/http/cookiejar"
	"os"
	"path/filepath"
	"testing"
)

// iOS closes the socket of an app that was in the background.
func TestPhoneServerComesBack(t *testing.T) {
	root := os.Getenv("LANTERN_SMALL")
	if root == "" {
		t.Skip("LANTERN_SMALL is not set")
	}
	var p phone
	first, err := p.start(root, filepath.Join(t.TempDir(), "Lantern"))
	if err != nil {
		t.Fatal(err)
	}
	jar, _ := cookiejar.New(nil)
	c := http.Client{Jar: jar}
	open := func(u string) {
		t.Helper()
		r, err := c.Get(u)
		if err != nil {
			t.Fatal(err)
		}
		r.Body.Close()
		if r.StatusCode != 200 {
			t.Fatal(r.Status)
		}
	}
	open(first)
	if u, err := p.wake(); err != nil || u != first {
		t.Fatal(u, err)
	}
	p.ln.Close()
	c.CloseIdleConnections()
	if u, err := p.wake(); err != nil || u != first {
		t.Fatal("the address changed", u, err)
	}
	open("http://" + p.addr + "/api/start")
}

// Every file in the smaller zips must be the same as in the original ones.
func TestSmallZipsMatch(t *testing.T) {
	root, small := os.Getenv("LANTERN_ROOT"), os.Getenv("LANTERN_SMALL")
	if root == "" || small == "" {
		t.Skip("LANTERN_ROOT or LANTERN_SMALL is not set")
	}
	if err := readSmallZips(small); err != nil {
		t.Fatal(err)
	}
	names, _ := filepath.Glob(filepath.Join(root, "*", "*.zip"))
	if len(names) < 20 {
		t.Fatal("zips are missing", len(names))
	}
	for _, n := range names {
		rel, _ := filepath.Rel(root, n)
		t.Run(rel, func(t *testing.T) {
			t.Parallel()
			a, err := zip.OpenReader(n)
			if err != nil {
				t.Fatal(err)
			}
			defer a.Close()
			b, err := zip.OpenReader(filepath.Join(small, rel))
			if err != nil {
				t.Fatal(err)
			}
			defer b.Close()
			got := map[string]*zip.File{}
			for _, f := range b.File {
				got[f.Name] = f
			}
			for _, f := range a.File {
				if f.FileInfo().IsDir() {
					continue
				}
				x, err := readZipFile(f, 1<<30)
				if err != nil {
					t.Fatal(err)
				}
				if got[f.Name] == nil {
					t.Fatal("missing ", f.Name)
				}
				y, err := readZipFile(got[f.Name], 1<<30)
				if err != nil || !bytes.Equal(x, y) {
					t.Fatal(f.Name, err)
				}
			}
		})
	}
}
