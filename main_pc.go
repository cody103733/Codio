//go:build !ios

package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// Lantern on a computer: a program with a window of its own. On an iPhone, Swift starts the same server (phone_ios.go).

func main() {
	exe, _ := os.Executable()
	root := env("LANTERN_ROOT", filepath.Dir(exe))
	conf, err := os.UserConfigDir()
	if err != nil {
		conf = root
	}
	dir := env("LANTERN_HOME", filepath.Join(conf, "Lantern"))
	if err := os.MkdirAll(filepath.Join(dir, "library"), 0o700); err != nil {
		fatal("Lantern could not create its folder: " + err.Error())
	}
	if f, err := os.Create(filepath.Join(dir, "log.txt")); err == nil {
		log.SetOutput(io.MultiWriter(f, os.Stderr))
	}
	inst := filepath.Join(dir, "running.txt")
	if b, err := os.ReadFile(inst); err == nil && alive(string(b)) {
		openWindow(string(b), dir)
		return
	}
	d, same := folder{root, dir}, os.Getenv("LANTERN_SAME")
	d.known()
	if d.settle(func() bool {
		b, err := os.ReadFile(inst)
		if err != nil || !alive(string(b)) {
			return false
		}
		if same == "" {
			openWindow(string(b), dir)
		}
		return true
	}) {
		return
	}
	stop := fatal
	if os.Getenv("LANTERN_TRIAL") != "" { // the version before this one is watching, and comes back
		stop = func(msg string) { log.Print(msg); os.Exit(1) }
	}
	os.Unsetenv("LANTERN_SAME")
	os.Unsetenv("LANTERN_TRIAL")
	a, err := newApp(root, dir)
	if err != nil {
		stop(err.Error())
	}
	// After "Restart now" the window is still there. It finds the new version at the same address.
	at, token, _ := strings.Cut(same, "/")
	ln, err := listenAt(at)
	if err != nil {
		if ln, err = net.Listen("tcp", "127.0.0.1:"+env("LANTERN_PORT", "0")); err != nil {
			stop("Lantern could not start: " + err.Error())
		}
		same = ""
	} else {
		a.token = token
	}
	a.host = ln.Addr().String()
	url := "http://" + a.host + "/?t=" + a.token
	os.WriteFile(inst, []byte(url), 0o600)
	srv := &http.Server{ReadHeaderTimeout: 10 * time.Second}
	again := make(chan bool, 1)
	d.keepUpToDate(a, func() {
		time.Sleep(300 * time.Millisecond) // the page gets its answer first
		again <- true
		ctx, done := context.WithTimeout(context.Background(), time.Second)
		defer done()
		srv.Shutdown(ctx)
		srv.Close()
	})
	srv.Handler = a.handler()
	if os.Getenv("LANTERN_NO_WINDOW") == "" {
		if same == "" {
			openWindow(url, dir)
		}
		go a.quitWhenClosed(srv)
	} else {
		fmt.Println(url)
	}
	if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
		log.Print(err)
	}
	os.Remove(inst)
	select {
	case <-again:
		a.close()
		os.Setenv("LANTERN_SAME", a.host+"/"+a.token)
		if err := d.launch(nil); err != nil {
			log.Print("restart: ", err)
		}
	default:
	}
}

// listenAt takes an address that the program before this one is just giving up.
func listenAt(at string) (ln net.Listener, err error) {
	if !strings.HasPrefix(at, "127.0.0.1:") {
		return nil, errors.New("no address")
	}
	for i := 0; i < 25; i++ {
		if ln, err = net.Listen("tcp", at); err == nil {
			return ln, nil
		}
		time.Sleep(200 * time.Millisecond)
	}
	return nil, err
}

// openWindow shows the program in an app window of Edge or Chrome, or else in
// the default browser.
func openWindow(url, dir string) {
	var names []string
	if runtime.GOOS == "windows" {
		for _, r := range []string{os.Getenv("ProgramFiles(x86)"), os.Getenv("ProgramFiles"), os.Getenv("LocalAppData")} {
			if r != "" {
				names = append(names, r+`\Microsoft\Edge\Application\msedge.exe`, r+`\Google\Chrome\Application\chrome.exe`)
			}
		}
	}
	for _, n := range names {
		if _, err := os.Stat(n); err != nil {
			continue
		}
		c := exec.Command(n, "--app="+url, "--user-data-dir="+filepath.Join(dir, "window"), "--no-first-run", "--no-default-browser-check", "--window-size=1440,920")
		if c.Start() == nil {
			go c.Wait()
			return
		}
	}
	switch runtime.GOOS {
	case "windows":
		exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	case "darwin":
		exec.Command("open", url).Start()
	default:
		exec.Command("xdg-open", url).Start()
	}
}

// quitWhenClosed ends the program shortly after its last window closes.
func (a *app) quitWhenClosed(srv *http.Server) {
	idle := 0
	for range time.Tick(time.Second) {
		if a.windows.Load() > 0 {
			idle = 0
			continue
		}
		idle++
		if a.seen.Load() && idle > 12 || idle > 180 {
			ctx, stop := context.WithTimeout(context.Background(), 3*time.Second)
			srv.Shutdown(ctx)
			stop()
			return
		}
	}
}
