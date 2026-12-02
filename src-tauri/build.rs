fn main() {
    // On Windows the app manifest (Common Controls v6, needed by the dialog plugin) is
    // embedded by the linker below instead of by tauri-build. tauri-build links it into
    // binaries only, so the `cargo test` executable would start without it and abort with
    // STATUS_ENTRYPOINT_NOT_FOUND (0xc0000139). Same approach as Tauri's examples/api.
    let windows = tauri_build::WindowsAttributes::new_without_app_manifest();
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("failed to run tauri-build");
    embed_windows_manifest();
}

/// Embed `windows-app-manifest.xml` into every linked target (app and tests) on MSVC.
fn embed_windows_manifest() {
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    if target_os != "windows" || target_env != "msvc" {
        return;
    }
    let manifest = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap())
        .join("windows-app-manifest.xml");
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    // Turn linker warnings into errors, so a manifest problem fails the build.
    println!("cargo:rustc-link-arg=/WX");
}
