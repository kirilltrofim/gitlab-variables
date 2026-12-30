//! Вшивает в программу файлы из `web/`: новый файл подхватится сам.
use std::{env, fmt::Write, fs, path::Path};

fn main() {
    let web = Path::new(&env::var("CARGO_MANIFEST_DIR").unwrap()).join("../../web");
    println!("cargo::rerun-if-changed={}", web.display());
    let mut names: Vec<String> = fs::read_dir(&web)
        .expect("нет папки web")
        .map(|f| f.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    let mut out = String::from("pub static FILES: &[(&str, &str, &[u8])] = &[\n");
    for name in names {
        let kind = match name.rsplit('.').next() {
            Some("html") => "text/html",
            Some("css") => "text/css",
            Some("js") => "text/javascript",
            _ => continue,
        };
        let file = web.join(&name).canonicalize().unwrap();
        println!("cargo::rerun-if-changed={}", file.display());
        let path = if name == "index.html" { "/".into() } else { format!("/{name}") };
        writeln!(out, "({path:?}, {kind:?}, include_bytes!({:?})),", file.to_str().unwrap()).unwrap();
    }
    out.push_str("];\n");
    fs::write(Path::new(&env::var("OUT_DIR").unwrap()).join("files.rs"), out).unwrap();
}
