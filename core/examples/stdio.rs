//! One JSON request per line on stdin, one reply per line on stdout: for comparing the core with other code.
use std::io::{BufRead, Write};

fn main() {
    let mut out = std::io::BufWriter::new(std::io::stdout());
    for line in std::io::stdin().lock().lines() {
        writeln!(out, "{}", codio_core::ffi::call(&line.unwrap())).unwrap();
    }
}
