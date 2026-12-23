package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPauses(t *testing.T) {
	b, err := os.ReadFile("test/psalm23.mp3")
	if err != nil {
		t.Fatal(err)
	}
	p := findPauses(b)
	if p.Length < 40.5 || p.Length > 41 {
		t.Errorf("length %v", p.Length)
	}
	for _, v := range []float64{5.3, 10.7, 16.8, 25.7, 33.5} { // where verses begin
		ok := false
		for _, q := range p.Quiet {
			ok = ok || q[0] < v && q[1] > v-.6 && q[1]-q[0] > .15
		}
		if !ok {
			t.Errorf("no pause before %v in %v", v, p.Quiet)
		}
	}
	if q := findPauses([]byte("not a recording")); len(q.Quiet) != 0 {
		t.Error("pauses in a text")
	}
	for n := range 400 { // a file cut short anywhere must not stop the program
		findPauses(b[n : n+3000])
	}
}

func TestReading(t *testing.T) {
	sound, _ := os.ReadFile("test/psalm23.mp3")
	asked := 0
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked++
		if r.URL.Path == "/" {
			io.WriteString(w, `<a href="BSB_19_Psa_023.mp3">`)
			return
		}
		w.Write(sound[:50000])
		w.(http.Flusher).Flush()
		time.Sleep(50 * time.Millisecond)
		w.Write(sound[50000:])
	}))
	t.Setenv("LANTERN_LISTEN_BASE", site.URL+"/")
	dir := t.TempDir()
	a := &app{listen: newListen(dir)}
	for range 2 {
		c, err := a.reading(context.Background(), "BSB", 19, 23)
		if err != nil {
			t.Fatal(err)
		}
		if b, err := c.all(); err != nil || len(b) != len(sound) {
			t.Fatal(len(b), err)
		}
	}
	if asked != 2 {
		t.Errorf("asked the site %d times", asked)
	}
	if _, err := a.reading(context.Background(), "BSB", 19, 25); err == nil {
		t.Error("a chapter that is not there")
	}
	kept := filepath.Join(dir, "listen", "BSB_19_Psa_023.mp3")
	for i := 0; i < 50; i++ {
		if _, err := os.Stat(kept); err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	site.Close()
	c, err := (&app{listen: newListen(dir)}).reading(context.Background(), "BSB", 19, 23)
	if err != nil {
		t.Fatal("not kept for listening offline:", err)
	}
	if b, _ := c.all(); len(b) != len(sound) {
		t.Error("kept only in part")
	}
}
