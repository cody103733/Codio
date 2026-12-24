// mklib converts a folder of SWORD modules into Lantern library packs.
// Usage: mklib KJV_VERSES_JSON SWORD_DIR OUT_DIR id[,id...]
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"

	"lantern/library"
)

func main() {
	var verses [][]int
	b, err := os.ReadFile(os.Args[1])
	if err == nil {
		err = json.Unmarshal(b, &verses)
	}
	if err != nil {
		panic(err)
	}
	f, err := library.DirFiles(os.Args[2])
	if err != nil {
		panic(err)
	}
	keep := "," + os.Args[4] + ","
	for n := range f {
		if strings.HasSuffix(n, ".conf") && !strings.Contains(keep, ","+strings.TrimSuffix(n[strings.LastIndex(n, "/")+1:], ".conf")+",") {
			delete(f, n)
		}
	}
	packs, err := library.ReadSword(f, verses)
	if err != nil {
		fmt.Println("skipped:", err)
	}
	for _, p := range packs {
		if err := p.Write(os.Args[3]); err != nil {
			panic(err)
		}
		fmt.Println(p.ID, "|", p.Name, "|", p.Kind, p.Count, "entries,", len(p.Books), "books |", p.License)
	}
}
