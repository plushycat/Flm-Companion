fn main() {
    // Tauri stages the GNU loader beside the executable after processing resources.
    // Let the installer pick it up from a stable path even with a shared Cargo target.
    let gnu = std::env::var("TARGET").as_deref() == Ok("x86_64-pc-windows-gnu");
    let mut config: serde_json::Value = std::env::var("TAURI_CONFIG")
        .map(|v| serde_json::from_str(&v).expect("invalid TAURI_CONFIG"))
        .unwrap_or_default();
    if config["bundle"]["resources"].is_null() {
        config["bundle"]["resources"] = serde_json::json!([]);
        std::env::set_var("TAURI_CONFIG", config.to_string());
    }
    tauri_build::build();
    if gnu {
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        println!("cargo:rustc-link-search=native={}", out.display());
        if std::env::var("PROFILE").as_deref() == Ok("release") {
            let loader = out.ancestors().nth(3).unwrap().join("WebView2Loader.dll");
            std::fs::create_dir_all("gen").unwrap();
            std::fs::copy(loader, "gen/WebView2Loader.dll").expect("stage WebView2 loader");
        }
    }
}
