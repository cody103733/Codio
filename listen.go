package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Chapters read aloud. The Berean Bible was recorded by Bob Souer and others and given to the public
// domain. The ESV comes from its publisher through the reader's own key. A chapter is played from here
// while it is still arriving, and the pauses in it tell the page where the verses begin.

const (
	readings    = "https://openbible.com/audio/souer/"
	keepReading = 40       // chapters of the Berean Bible kept for listening offline
	maxReading  = 80 << 20 // bytes
)

type listen struct {
	base, dir string
	client    *http.Client
	mu        sync.Mutex
	names     map[[2]int]string // file names by book and chapter
	clips     map[string]*clip
	order     []string
}

func newListen(dir string) *listen {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.ResponseHeaderTimeout = 25 * time.Second
	return &listen{base: env("LANTERN_LISTEN_BASE", readings), dir: filepath.Join(dir, "listen"), client: &http.Client{Transport: t}, clips: map[string]*clip{}}
}

var readingName = regexp.MustCompile(`BSB_(\d\d)_\w{2,5}_(\d{3})\.mp3`)

// name finds the file for a chapter in the list the site publishes. The list is kept, as it does not change.
func (l *listen) name(ctx context.Context, b, c int) (string, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.names == nil {
		kept := filepath.Join(l.dir, "names.txt")
		page, err := os.ReadFile(kept)
		if err != nil {
			ctx, stop := context.WithTimeout(ctx, 40*time.Second)
			defer stop()
			req, err := http.NewRequestWithContext(ctx, "GET", l.base, nil)
			if err != nil {
				return "", err
			}
			res, err := l.client.Do(req)
			if err != nil {
				return "", errNoReading
			}
			defer res.Body.Close()
			if res.StatusCode != 200 {
				return "", fmt.Errorf("The recordings are not available now (%d)", res.StatusCode)
			}
			if page, err = io.ReadAll(io.LimitReader(res.Body, 4<<20)); err != nil {
				return "", errNoReading
			}
		}
		m := map[[2]int]string{}
		for _, x := range readingName.FindAllStringSubmatch(string(page), -1) {
			b, _ := strconv.Atoi(x[1])
			c, _ := strconv.Atoi(x[2])
			m[[2]int{b, c}] = x[0]
		}
		if len(m) == 0 {
			os.Remove(kept)
			return "", errors.New("The list of recordings could not be read")
		}
		l.names = m
		all := make([]string, 0, len(m))
		for _, n := range m {
			all = append(all, n)
		}
		sort.Strings(all)
		if os.MkdirAll(l.dir, 0o700) == nil {
			os.WriteFile(kept, []byte(strings.Join(all, "\n")), 0o600)
		}
	}
	n := l.names[[2]int{b, c}]
	if n == "" {
		return "", errors.New("There is no recording of this chapter")
	}
	return n, nil
}

var errNoReading = errors.New("Could not reach the recordings. Check your internet connection")

// clip is a recording that may still be arriving. Readers wait for the part they ask for.
type clip struct {
	mu    sync.Mutex
	cond  *sync.Cond
	buf   []byte
	total int
	done  bool
	err   error
	once  sync.Once
	quiet pauses
}

func newClip() *clip { c := &clip{}; c.cond = sync.NewCond(&c.mu); return c }

func (c *clip) end(err error) {
	c.mu.Lock()
	c.done, c.err = true, err
	if err == nil {
		c.total = len(c.buf)
	}
	c.mu.Unlock()
	c.cond.Broadcast()
}

// fill reads the recording from the network.
func (c *clip) fill(res *http.Response) {
	defer res.Body.Close()
	c.mu.Lock()
	c.total = max(0, int(res.ContentLength))
	c.mu.Unlock()
	c.cond.Broadcast()
	b := make([]byte, 64<<10)
	for {
		n, err := res.Body.Read(b)
		c.mu.Lock()
		c.buf = append(c.buf, b[:n]...)
		size, total := len(c.buf), c.total
		c.mu.Unlock()
		c.cond.Broadcast()
		switch {
		case err == io.EOF && (total == 0 || size == total):
			c.end(nil)
			return
		case err != nil:
			c.end(errNoReading)
			return
		case size > maxReading:
			c.end(errors.New("The recording is too large"))
			return
		}
	}
}

// size waits until the length is known.
func (c *clip) size() (int64, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for c.total == 0 && !c.done {
		c.cond.Wait()
	}
	return int64(c.total), c.err
}

// all waits for the whole recording.
func (c *clip) all() ([]byte, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for !c.done {
		c.cond.Wait()
	}
	return c.buf, c.err
}

type clipReader struct {
	c        *clip
	at, size int64
}

func (r *clipReader) Read(p []byte) (int, error) {
	if r.at >= r.size {
		return 0, io.EOF
	}
	r.c.mu.Lock()
	defer r.c.mu.Unlock()
	for int64(len(r.c.buf)) <= r.at && !r.c.done {
		r.c.cond.Wait()
	}
	if int64(len(r.c.buf)) <= r.at {
		return 0, io.ErrUnexpectedEOF
	}
	n := copy(p, r.c.buf[r.at:])
	r.at += int64(n)
	return n, nil
}

func (r *clipReader) Seek(off int64, whence int) (int64, error) {
	switch whence {
	case io.SeekCurrent:
		off += r.at
	case io.SeekEnd:
		off += r.size
	}
	if off < 0 {
		return 0, errors.New("before the start")
	}
	r.at = off
	return off, nil
}

// open starts fetching a chapter, or finds it on this device.
func (a *app) reading(ctx context.Context, version string, b, c int) (*clip, error) {
	l, key := a.listen, fmt.Sprintf("%s.%d.%d", version, b, c)
	l.mu.Lock()
	got := l.clips[key]
	l.mu.Unlock()
	if got != nil {
		return got, nil
	}
	var url, kept string
	if version == "ESV" { // never written to the disk
		var err error
		if url, err = a.esv.audio(ctx, b, c); err != nil {
			return nil, err
		}
	} else {
		name, err := l.name(ctx, b, c)
		if err != nil {
			return nil, err
		}
		url, kept = l.base+name, filepath.Join(l.dir, name)
	}
	cl := newClip()
	if data, err := os.ReadFile(kept); kept != "" && err == nil {
		cl.buf = data
		cl.end(nil)
		now := time.Now()
		os.Chtimes(kept, now, now)
	} else {
		req, err := http.NewRequest("GET", url, nil) // goes on when the page asks for another part
		if err != nil {
			return nil, err
		}
		res, err := l.client.Do(req)
		if err != nil {
			return nil, errNoReading
		}
		if res.StatusCode != 200 {
			res.Body.Close()
			return nil, fmt.Errorf("The recording is not available now (%d)", res.StatusCode)
		}
		go func() {
			cl.fill(res)
			if data, err := cl.all(); err != nil {
				l.forget(key, cl)
			} else if kept != "" {
				l.keep(kept, data)
			}
		}()
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if other := l.clips[key]; other != nil {
		return other, nil
	}
	l.clips[key] = cl
	if l.order = append(l.order, key); len(l.order) > 3 {
		delete(l.clips, l.order[0])
		l.order = l.order[1:]
	}
	return cl, nil
}

func (l *listen) forget(key string, c *clip) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.clips[key] == c {
		delete(l.clips, key)
	}
}

// keep saves a chapter for listening offline and lets go of the ones heard longest ago.
func (l *listen) keep(path string, data []byte) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := os.WriteFile(path+".part", data, 0o600); err == nil {
		err = os.Rename(path+".part", path)
		if err != nil {
			log.Print(err)
		}
	}
	files, _ := filepath.Glob(filepath.Join(l.dir, "BSB_*.mp3"))
	age := func(p string) time.Time {
		if s, err := os.Stat(p); err == nil {
			return s.ModTime()
		}
		return time.Time{}
	}
	sort.Slice(files, func(i, j int) bool { return age(files[i]).After(age(files[j])) })
	for _, f := range files[min(keepReading, len(files)):] {
		os.Remove(f)
	}
}

func (a *app) clip(w http.ResponseWriter, r *http.Request) *clip {
	b, c, ok := a.place(r)
	v := r.PathValue("v")
	if !ok || v != "BSB" && v != "ESV" {
		fail(w, 404, errors.New("There is no such chapter"))
		return nil
	}
	cl, err := a.reading(r.Context(), v, b, c)
	if err != nil {
		fail(w, 502, err)
		return nil
	}
	return cl
}

// serveReading plays a chapter: GET /api/listen/BSB/43/3/sound.mp3
func (a *app) serveReading(w http.ResponseWriter, r *http.Request) {
	cl := a.clip(w, r)
	if cl == nil {
		return
	}
	size, err := cl.size()
	if err != nil {
		fail(w, 502, err)
		return
	}
	if size == 0 {
		data, err := cl.all()
		if err != nil {
			fail(w, 502, err)
			return
		}
		size = int64(len(data))
	}
	w.Header().Set("Content-Type", "audio/mpeg")
	http.ServeContent(w, r, "", time.Time{}, &clipReader{c: cl, size: size})
}

// readingPauses waits for the whole chapter and lists its pauses: GET /api/listen/BSB/43/3/pauses
func (a *app) readingPauses(w http.ResponseWriter, r *http.Request) {
	cl := a.clip(w, r)
	if cl == nil {
		return
	}
	data, err := cl.all()
	if err != nil {
		fail(w, 502, err)
		return
	}
	cl.once.Do(func() { cl.quiet = findPauses(data) })
	send(w, cl.quiet)
}

type pauses struct {
	Length float64      `json:"length"` // seconds
	Quiet  [][2]float64 `json:"quiet"`  // from, to
}

// findPauses reads how loud each small part of an MP3 file is from the numbers that lead it, without
// decoding the sound: every "granule" of 576 samples names the gain it is to be played with.
func findPauses(b []byte) pauses {
	levels, step := loudness(b)
	p := pauses{Length: float64(len(levels)) * step, Quiet: [][2]float64{}}
	if len(levels) < 20 {
		return p
	}
	smooth := make([]float64, len(levels))
	for i := range levels {
		n := 0.0
		for j := max(0, i-1); j <= min(len(levels)-1, i+1); j++ {
			smooth[i] += levels[j]
			n++
		}
		smooth[i] /= n
	}
	sorted := append([]float64(nil), smooth...)
	sort.Float64s(sorted)
	at := func(q float64) float64 { return sorted[int(q*float64(len(sorted)-1))] }
	low, high := at(.02), at(.7)
	limit := low + (high-low)*.42
	from := -1
	for i := 0; i <= len(smooth); i++ {
		if i < len(smooth) && smooth[i] < limit {
			if from < 0 {
				from = i
			}
		} else if from >= 0 {
			if s, e := float64(from)*step, float64(i)*step; e-s >= .07 {
				p.Quiet = append(p.Quiet, [2]float64{round(s), round(e)})
			}
			from = -1
		}
	}
	return p
}

func round(x float64) float64 { return float64(int(x*1000+.5)) / 1000 }

// loudness gives a level for each granule of an MP3 file, and the seconds that one lasts.
func loudness(b []byte) (levels []float64, step float64) {
	i := 0
	if len(b) > 10 && string(b[:3]) == "ID3" {
		i = 10 + int(b[6]&127)<<21 + int(b[7]&127)<<14 + int(b[8]&127)<<7 + int(b[9]&127)
	}
	rates1 := []int{0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320}
	rates2 := []int{0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160}
	first := true
	for i+4 <= len(b) {
		if b[i] != 0xff || b[i+1]&0xe0 != 0xe0 {
			i++
			continue
		}
		version, layer, rate, hz := b[i+1]>>3&3, b[i+1]>>1&3, int(b[i+2]>>4), int(b[i+2]>>2&3)
		if version == 1 || layer != 1 || rate == 0 || rate == 15 || hz == 3 {
			i++
			continue
		}
		sample, kbit, grans, per := []int{44100, 48000, 32000}[hz], rates1[rate], 2, 144
		if version != 3 {
			kbit, grans, per = rates2[rate], 1, 72
			sample /= 2
			if version == 0 {
				sample /= 2
			}
		}
		size := per*kbit*1000/sample + int(b[i+2]>>1&1)
		if i+size > len(b) {
			break
		}
		if n := i + size; n+2 <= len(b) && (b[n] != 0xff || b[n+1]&0xe0 != 0xe0) && n+128 < len(b) {
			i++ // not a real frame: the next one does not follow it
			continue
		}
		frame := b[i : i+size]
		i += size
		if first {
			first = false
			if head := string(frame[:min(len(frame), 60)]); strings.Contains(head, "Xing") || strings.Contains(head, "Info") {
				continue
			}
		}
		step = 576 / float64(sample)
		at, ch := 32, 2
		if frame[1]&1 == 0 {
			at += 16
		}
		if frame[3]>>6 == 3 {
			ch = 1
		}
		part := 59
		if version == 3 {
			at += 9 + 5 + ch*4
			if ch == 2 {
				at -= 2
			}
		} else {
			at += 8 + ch
			part = 63
		}
		bits := func(at, n int) (v int) {
			for ; n > 0; n-- {
				v <<= 1
				if at/8 < len(frame) {
					v |= int(frame[at/8]>>(7-at%8)) & 1
				}
				at++
			}
			return
		}
		for g := 0; g < grans; g++ {
			level := 0.0
			for c := 0; c < ch; c++ {
				if bits(at, 12) > 0 && bits(at+12, 9) > 0 {
					level = max(level, float64(bits(at+21, 8)))
				}
				at += part
			}
			levels = append(levels, level)
		}
	}
	return
}
