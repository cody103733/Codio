//go:build !windows

package main

import (
	"archive/zip"
	"bytes"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/klauspost/compress/zstd"
)

var smallZips sync.Once

// readSmallZips lets archive/zip read the files that tools/shrink.py makes for the app.
func readSmallZips(root string) (err error) {
	smallZips.Do(func() {
		names, _ := filepath.Glob(filepath.Join(root, "dict", "*.zd"))
		var dicts [][]byte
		for _, n := range names {
			b, e := os.ReadFile(n)
			if e != nil {
				err = e
				return
			}
			dicts = append(dicts, b)
		}
		var d *zstd.Decoder
		if d, err = zstd.NewReader(nil, zstd.WithDecoderDicts(dicts...), zstd.WithDecoderConcurrency(2), zstd.WithDecoderLowmem(true)); err != nil {
			return
		}
		zip.RegisterDecompressor(zstd.ZipMethodWinZip, func(r io.Reader) io.ReadCloser {
			b, err := io.ReadAll(r)
			if err == nil {
				b, err = d.DecodeAll(b, nil)
			}
			if err != nil {
				return io.NopCloser(broken{err})
			}
			return io.NopCloser(bytes.NewReader(b))
		})
	})
	return err
}

type broken struct{ err error }

func (b broken) Read([]byte) (int, error) { return 0, b.err }

// phone runs Lantern inside the iPhone and iPad app. The app shows the same
// window from the same local server. iOS may close the server's socket while the
// app is in the background, so wake opens it again.
type phone struct {
	mu   sync.Mutex
	a    *app
	page atomic.Value // the http.Handler of a
	o    overlay
	addr string
	ln   net.Listener
}

// start returns the address to open. root holds data and library, dir the reader's own files.
func (p *phone) start(root, dir string) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.a == nil {
		if err := readSmallZips(root); err != nil {
			return "", err
		}
		if err := os.MkdirAll(filepath.Join(dir, "library"), 0o700); err != nil {
			return "", err
		}
		p.o = overlay{root, dir, readInstalled(filepath.Join(root, "version.json"))}
		a, err := p.o.openNewest()
		if err != nil {
			return "", err
		}
		p.use(a)
		if a.up != nil {
			go p.look()
		}
	}
	if err := p.listen(); err != nil {
		return "", err
	}
	return p.url(), nil
}

// use shows an app. A new version keeps the address and the key, so the page only has to load again.
func (p *phone) use(a *app) {
	if p.a != nil {
		a.token, a.host = p.a.token, p.a.host
	}
	if a.up != nil {
		a.up.apply = p.renew
	}
	p.a = a
	p.page.Store(a.handler())
}

// renew opens the version that waits, in the app that is running.
func (p *phone) renew() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	a, err := p.o.openNewest()
	if err != nil {
		return err
	}
	old := p.a
	if a.up == nil || a.up.have == old.up.have {
		a.close()
		return errors.New("The new version could not be opened")
	}
	p.use(a)
	time.AfterFunc(time.Minute, old.close) // the old page may still be asking for something
	return nil
}

func (p *phone) now() *app { p.mu.Lock(); defer p.mu.Unlock(); return p.a }

// look searches for new versions while the app is in front. iOS stops it at other times.
func (p *phone) look() {
	for time.Sleep(4 * time.Second); ; time.Sleep(10 * time.Minute) {
		p.now().up.again()
	}
}

func (p *phone) url() string { return "http://" + p.addr + "/?t=" + p.a.token }

func (p *phone) listen() error {
	at := p.addr
	if at == "" {
		at = "127.0.0.1:0"
	}
	ln, err := net.Listen("tcp", at)
	if err != nil {
		if ln, err = net.Listen("tcp", "127.0.0.1:0"); err != nil {
			return err
		}
	}
	p.ln, p.addr = ln, ln.Addr().String()
	if p.a.host != p.addr {
		p.a.host = p.addr
	}
	page := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { p.page.Load().(http.Handler).ServeHTTP(w, r) })
	srv := &http.Server{Handler: page, ReadHeaderTimeout: 10 * time.Second}
	go func() { log.Print("server: ", srv.Serve(ln)) }()
	return nil
}

// wake makes sure the server answers. The address changes only if another
// program took the port, and then the window has to be loaded again.
func (p *phone) wake() (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.a == nil {
		return "", http.ErrServerClosed
	}
	if !alive(p.url()) {
		p.ln.Close()
		if err := p.listen(); err != nil {
			return "", err
		}
	}
	p.a.up.again()
	return p.url(), nil
}
