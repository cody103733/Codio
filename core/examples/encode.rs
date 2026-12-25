//! The search model on its own, for comparing it with the original: encode <model.bin> <text>...
use codio_core::titles::{map, set_encoder, encoder};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    assert!(set_encoder(map(&a[1]).unwrap()), "not a model file");
    for t in &a[2..] {
        let at = std::time::Instant::now();
        let v = encoder().unwrap().encode(t);
        eprintln!("{:?} {t}", at.elapsed());
        println!("{}", v.iter().map(f32::to_string).collect::<Vec<_>>().join(" "));
    }
}
