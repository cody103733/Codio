//go:build !windows

package main

import (
	"archive/zip"
	"bytes"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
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
		a, err := newApp(root, dir)
		if err != nil {
			return "", err
		}
		p.a = a
	}
	if err := p.listen(); err != nil {
		return "", err
	}
	return p.url(), nil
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
	srv := &http.Server{Handler: p.a.handler(), ReadHeaderTimeout: 10 * time.Second}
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
	return p.url(), nil
}
