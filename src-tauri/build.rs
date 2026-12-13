fn main() {
    // The feedback webhook stays out of the (public) repository: it comes from the
    // DELPHEYE_FEEDBACK_WEBHOOK variable or from %USERPROFILE%\.delpheye\feedback-webhook.txt
    // on the machine that builds DelphEye. Without either, feedback is switched off.
    println!("cargo:rerun-if-env-changed=DELPHEYE_FEEDBACK_WEBHOOK");
    if std::env::var("DELPHEYE_FEEDBACK_WEBHOOK").is_err() {
        if let Some(home) = std::env::var_os("USERPROFILE") {
            let file = std::path::PathBuf::from(home).join(".delpheye").join("feedback-webhook.txt");
            println!("cargo:rerun-if-changed={}", file.display());
            if let Ok(url) = std::fs::read_to_string(&file) {
                let url = url.trim().trim_end_matches('\\');
                if url.starts_with("https://discord.com/api/webhooks/") {
                    println!("cargo:rustc-env=DELPHEYE_FEEDBACK_WEBHOOK={url}");
                }
            }
        }
    }
    // Windows' common controls v6 (task dialogs): the same thing Tauri's own manifest asks for, given to the
    // linker instead, so the unit tests get it too — they link the Eye's skills, which reach those dialogs, and
    // without it Windows refuses to start the test program.
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'");
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest())).expect("tauri build");
}
