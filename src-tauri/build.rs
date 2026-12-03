fn main() {
    // hearing's SpeechAnalyzer part is Swift and links the system's Swift libraries, which a binary built for a
    // macOS older than 12 (Tauri's default minimum) names by @rpath: point that at the system's own.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo::rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    }
    tauri_build::build()
}
