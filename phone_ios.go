//go:build ios

package main

import "C"

import "time"

func main() {} // a library still needs one

var onPhone phone

// LanternStart starts the local server and returns its address, or "!" and what went wrong.
//
//export LanternStart
func LanternStart(root, dir *C.char, utcOffset C.int) *C.char {
	time.Local = time.FixedZone("", int(utcOffset)) // Go cannot read the time zone on iOS
	return answer(onPhone.start(C.GoString(root), C.GoString(dir)))
}

// LanternWake is called when the app comes back to the front.
//
//export LanternWake
func LanternWake() *C.char { return answer(onPhone.wake()) }

func answer(url string, err error) *C.char {
	if err != nil {
		return C.CString("!" + err.Error())
	}
	return C.CString(url)
}
