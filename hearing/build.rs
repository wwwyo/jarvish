// With the `apple-speech` feature on a Mac, builds swift/SpeechAnalyzer.swift into a static library and links it,
// and sets `cfg(hearing_speech_analyzer)` for src/speech_analyzer.rs. Anywhere else, or with an SDK older than
// macOS 26 (which has no SpeechAnalyzer), nothing is built and the engine says it is not in this build.
use std::env;
use std::path::PathBuf;
use std::process::Command;

/// The oldest macOS the Swift part is built for. SpeechAnalyzer itself is used only from macOS 26 (checked when it
/// runs); 13 keeps Swift Concurrency in the system's own libraries, so nothing has to ship with the app.
const SWIFT_MACOS: &str = "13.0";
/// The first SDK with SpeechAnalyzer.
const SDK_MAJOR: u32 = 26;

fn main() {
    println!("cargo::rustc-check-cfg=cfg(hearing_speech_analyzer)");
    println!("cargo::rerun-if-changed=build.rs");
    println!("cargo::rerun-if-changed=swift/SpeechAnalyzer.swift");
    if env::var_os("CARGO_FEATURE_APPLE_SPEECH").is_none()
        || env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos")
    {
        return;
    }
    let sdk = xcrun(&["--sdk", "macosx", "--show-sdk-path"]);
    let version = xcrun(&["--sdk", "macosx", "--show-sdk-version"]);
    let major = version
        .split('.')
        .next()
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(0);
    if major < SDK_MAJOR {
        println!(
            "cargo::warning=the macOS SDK is {version}; SpeechAnalyzer needs the macOS {SDK_MAJOR} SDK (Xcode {SDK_MAJOR}), so it is left out of this build"
        );
        return;
    }
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        Ok("x86_64") => "x86_64",
        Ok(other) => panic!("no Swift target for {other}"),
        Err(_) => panic!("no target arch"),
    };
    let out = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let library = out.join("libhearing_speech.a");
    let status = Command::new("xcrun")
        .args(["--sdk", "macosx", "swiftc"])
        .args([
            "-emit-library",
            "-static",
            "-parse-as-library",
            "-swift-version",
            "5",
            "-O",
            "-module-name",
            "HearingSpeech",
            "-target",
        ])
        .arg(format!("{arch}-apple-macosx{SWIFT_MACOS}"))
        .arg("-sdk")
        .arg(&sdk)
        .arg("-o")
        .arg(&library)
        .arg("swift/SpeechAnalyzer.swift")
        .status()
        .expect("cannot run swiftc (install Xcode)");
    assert!(
        status.success(),
        "swiftc failed to build SpeechAnalyzer.swift"
    );

    // The Swift libraries: the system's own (as .tbd files in the SDK) and the toolchain's back-deployment shims
    // that the compiler asks for by name.
    let swiftc = xcrun(&["--sdk", "macosx", "--find", "swiftc"]);
    let toolchain = PathBuf::from(swiftc)
        .parent()
        .and_then(|bin| bin.parent())
        .map(|usr| usr.join("lib/swift/macosx"))
        .expect("the toolchain's folder");
    println!("cargo::rustc-link-search=native={}", out.display());
    println!("cargo::rustc-link-search=native={sdk}/usr/lib/swift");
    println!("cargo::rustc-link-search=native={}", toolchain.display());
    println!("cargo::rustc-link-lib=static=hearing_speech");
    for framework in ["Foundation", "AVFoundation", "Speech"] {
        println!("cargo::rustc-link-lib=framework={framework}");
    }
    // Built for a macOS older than 12, a binary names the system's Swift libraries by @rpath, so it needs this
    // rpath to find them in the system. It holds for this crate's own tests; an app that links this crate adds
    // the same to its own build script (link arguments do not pass on to dependents).
    println!("cargo::rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    println!("cargo::rustc-cfg=hearing_speech_analyzer");
}

fn xcrun(args: &[&str]) -> String {
    let output = Command::new("xcrun")
        .args(args)
        .output()
        .expect("cannot run xcrun (install Xcode)");
    assert!(output.status.success(), "xcrun {args:?} failed");
    String::from_utf8(output.stdout)
        .expect("xcrun's answer")
        .trim()
        .to_string()
}
