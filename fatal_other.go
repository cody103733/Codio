//go:build !windows

package main

import "log"

func fatal(msg string) { log.Fatal(msg) }
