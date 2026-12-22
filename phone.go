package main

import (
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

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
