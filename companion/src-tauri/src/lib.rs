//! DelphEye Companion: the phone half of DelphEye's Wi-Fi tools. It hears the Wi-Fi around (through
//! Android's WifiManager, in `WifiPlugin.kt`), and sends what it hears — with the compass heading and
//! steps the interface measures — to DelphEye on the computer, over the home network only.

use std::time::Duration;

use serde_json::Value;
use tauri::Manager;
#[cfg(target_os = "android")]
use tauri::plugin::PluginHandle;

/// The Android side of the Wi-Fi plugin, kept to call it from commands.
struct Wifi<R: tauri::Runtime> {
    #[cfg(target_os = "android")]
    handle: PluginHandle<R>,
    #[cfg(not(target_os = "android"))]
    _r: std::marker::PhantomData<R>,
}

fn wifi_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("wifi")
        .setup(|app, _api| {
            #[cfg(target_os = "android")]
            let state = Wifi { handle: _api.register_android_plugin("com.delpheye.companion", "WifiPlugin")? };
            #[cfg(not(target_os = "android"))]
            let state = Wifi::<R> { _r: std::marker::PhantomData };
            app.manage(state);
            Ok(())
        })
        .build()
}

/// The latest Wi-Fi scan results and the current connection. Off Android: an empty answer.
#[tauri::command]
async fn wifi_scan(app: tauri::AppHandle) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        let wifi = app.state::<Wifi<tauri::Wry>>();
        return wifi.handle.run_mobile_plugin::<Value>("scan", ()).map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(serde_json::json!({ "results": [], "started": false }))
    }
}

/// Asks Android for a permission when it is needed: "nearby" (newer Android asks before an app reaches
/// devices on the home network) at launch, "location" (required before it shares Wi-Fi scan results) only
/// when measuring starts. Without `what`, both.
#[tauri::command]
async fn wifi_permission(app: tauri::AppHandle, what: Option<String>) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        let wifi = app.state::<Wifi<tauri::Wry>>();
        let ask = |p: &str| wifi.handle.run_mobile_plugin::<Value>("requestPermissions", serde_json::json!({ "permissions": [p] })).map_err(|e| e.to_string());
        return match what.as_deref() {
            // Best effort: phones without the home-network permission simply say no.
            Some("nearby") => Ok(ask("nearby").unwrap_or(Value::Null)),
            Some(_) => ask("location"),
            None => {
                let _ = ask("nearby");
                ask("location")
            }
        };
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, what);
        Ok(serde_json::json!({ "location": "granted", "nearby": "granted" }))
    }
}

/// Computers on the home Wi-Fi with DelphEye's phone door open (their addresses). Off Android: none.
#[tauri::command]
async fn find_pc(app: tauri::AppHandle, port: u16, ports: Option<Vec<u16>>) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        return tauri::async_runtime::spawn_blocking(move || {
            let wifi = app.state::<Wifi<tauri::Wry>>();
            wifi.handle.run_mobile_plugin::<Value>("discover", serde_json::json!({ "port": port, "ports": ports })).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, port, ports);
        Ok(serde_json::json!({ "hosts": [], "found": [], "wifi": false }))
    }
}

/// The background watch over the paired PCs and servers (Android's foreground service): on with the list
/// of nodes, or off. Off Android: nothing to do.
#[tauri::command]
async fn watch(app: tauri::AppHandle, nodes: Value, lang: String, on: bool) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        return tauri::async_runtime::spawn_blocking(move || {
            let wifi = app.state::<Wifi<tauri::Wry>>();
            wifi.handle.run_mobile_plugin::<Value>("watch", serde_json::json!({ "nodes": nodes.to_string(), "lang": lang, "on": on })).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, nodes, lang);
        Ok(serde_json::json!({ "running": on }))
    }
}

#[tauri::command]
async fn watch_state(app: tauri::AppHandle) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        let wifi = app.state::<Wifi<tauri::Wry>>();
        return wifi.handle.run_mobile_plugin::<Value>("watchState", ()).map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(serde_json::json!({ "running": false, "on": false }))
    }
}

/// One request to DelphEye on the computer, only to home-network addresses. On Android it goes through
/// the Wi-Fi plugin, which pins it to the Wi-Fi network; elsewhere (and as a fallback) plain sockets.
#[tauri::command]
async fn call(app: tauri::AppHandle, url: String, body: Option<Value>, timeout: Option<u64>) -> Result<Value, String> {
    let timeout = timeout.unwrap_or(4000).clamp(1000, 120_000);
    // Only addresses on the home network: this is the only place the app sends anything.
    let host = url.trim_start_matches("http://").split(['/', ':']).next().unwrap_or_default().to_string();
    let ip: std::net::Ipv4Addr = host.parse().map_err(|_| "bad-host".to_string())?;
    if !(ip.is_private() || ip.is_link_local()) {
        return Err("not-home-network".into());
    }
    // Off the async workers: an answer may take long (the Eye thinks), and the hub asks several at once.
    #[cfg(target_os = "android")]
    let first = {
        let (a, u, b) = (app.clone(), url.clone(), body.clone());
        let r = tauri::async_runtime::spawn_blocking(move || {
            let wifi = a.state::<Wifi<tauri::Wry>>();
            let args = serde_json::json!({ "url": u, "body": b.as_ref().map(|b| b.to_string()), "timeout": timeout });
            wifi.handle.run_mobile_plugin::<Value>("http", args).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?;
        match r {
            Ok(r) => {
                let status = r["status"].as_u64().unwrap_or(0);
                let v: Value = serde_json::from_str(r["body"].as_str().unwrap_or("")).unwrap_or(Value::Null);
                return if status >= 400 { Err(v["error"].as_str().unwrap_or("failed").to_string()) } else { Ok(v) };
            }
            Err(e) => e,
        }
    };
    #[cfg(not(target_os = "android"))]
    let first = {
        let _ = &app;
        String::new()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_millis(timeout))).http_status_as_error(false).build().into();
        let mut r = match body {
            Some(b) => agent.post(&url).send_json(&b),
            None => agent.get(&url).call(),
        }
        .map_err(|e| if first.is_empty() { format!("unreachable: {e}") } else { format!("unreachable: {first} | {e}") })?;
        let status = r.status().as_u16();
        let v: Value = r.body_mut().read_json().unwrap_or(Value::Null);
        if status >= 400 {
            return Err(v["error"].as_str().unwrap_or("failed").to_string());
        }
        Ok(v)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_barcode_scanner::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(wifi_plugin())
        .invoke_handler(tauri::generate_handler![wifi_scan, wifi_permission, find_pc, watch, watch_state, call])
        .run(tauri::generate_context!())
        .expect("error while running DelphEye Companion");
}
