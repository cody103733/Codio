package main

import (
	"net/http"
	"net/http/cookiejar"
	"os"
	"path/filepath"
	"testing"
)

// iOS closes the socket of an app that was in the background.
func TestPhoneServerComesBack(t *testing.T) {
	root := os.Getenv("LANTERN_ROOT")
	if root == "" {
		t.Skip("LANTERN_ROOT is not set")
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
