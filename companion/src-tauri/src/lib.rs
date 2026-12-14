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

/// Wake-on-LAN: the magic packet for a sleeping or switched-off PC.
#[tauri::command]
async fn wake(app: tauri::AppHandle, mac: String, ip: String) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        let wifi = app.state::<Wifi<tauri::Wry>>();
        return wifi.handle.run_mobile_plugin::<Value>("wake", serde_json::json!({ "mac": mac, "ip": ip })).map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, mac, ip);
        Err("android-only".into())
    }
}

/// "Photo → explain": a photo from the camera or the gallery and the text read on it, on the phone.
#[tauri::command]
async fn photo(app: tauri::AppHandle, source: String) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        let wifi = app.state::<Wifi<tauri::Wry>>();
        return wifi.handle.run_mobile_plugin::<Value>("photo", serde_json::json!({ "source": source })).map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, source);
        Err("android-only".into())
    }
}

/// The person confirms an admin action with a fingerprint, face or PIN (Android's own prompt).
#[tauri::command]
async fn confirm_identity(app: tauri::AppHandle, title: String, subtitle: String) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        let wifi = app.state::<Wifi<tauri::Wry>>();
        return wifi.handle.run_mobile_plugin::<Value>("confirmIdentity", serde_json::json!({ "title": title, "subtitle": subtitle })).map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, title, subtitle);
        Ok(serde_json::json!({ "ok": true }))
    }
}

/// Says the Eye's answer aloud with Android's own voice; returns when it has been said.
#[tauri::command]
async fn speak(app: tauri::AppHandle, text: String, lang: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let wifi = app.state::<Wifi<tauri::Wry>>();
        return wifi.handle.run_mobile_plugin::<Value>("speak", serde_json::json!({ "text": text, "lang": lang })).map(|_| ()).map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, text, lang);
        Err("android-only".into())
    }
}

#[tauri::command]
async fn stop_speaking(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let wifi = app.state::<Wifi<tauri::Wry>>();
        return wifi.handle.run_mobile_plugin::<Value>("stopSpeaking", serde_json::json!({})).map(|_| ()).map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(())
    }
}

/// A spoken question (Android's own speech recognition): its text.
#[tauri::command]
async fn listen(app: tauri::AppHandle, lang: String, prompt: String) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        let wifi = app.state::<Wifi<tauri::Wry>>();
        return wifi.handle.run_mobile_plugin::<Value>("listen", serde_json::json!({ "lang": lang, "prompt": prompt })).map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, lang, prompt);
        Err("android-only".into())
    }
}

/// The wallpaper's colours (Android 12+), for the app to wear when the person wants.
#[tauri::command]
async fn system_colors(app: tauri::AppHandle) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        let wifi = app.state::<Wifi<tauri::Wry>>();
        return wifi.handle.run_mobile_plugin::<Value>("systemColors", serde_json::json!({})).map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(serde_json::json!({}))
    }
}

/// Widgets (2.0): their look, "add to the home screen", and what a widget opened the app for.
#[tauri::command]
async fn widget_style(app: tauri::AppHandle, style: String) -> Result<Value, String> {
    mobile(app, "widgetStyle", serde_json::json!({ "style": style }))
}

#[tauri::command]
async fn pin_widget(app: tauri::AppHandle, kind: String) -> Result<Value, String> {
    mobile(app, "pinWidget", serde_json::json!({ "kind": kind }))
}

#[tauri::command]
async fn launch_action(app: tauri::AppHandle) -> Result<Value, String> {
    mobile(app, "launchAction", serde_json::json!({}))
}

/// One call to the Android side; elsewhere (a desktop preview) nothing happens.
fn mobile(app: tauri::AppHandle, cmd: &str, args: Value) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        let wifi = app.state::<Wifi<tauri::Wry>>();
        return wifi.handle.run_mobile_plugin::<Value>(cmd, args).map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, cmd, args);
        Ok(serde_json::json!({}))
    }
}

/// Opens the app's new version from the home's PC (the browser downloads it; Android asks to install).
#[tauri::command]
async fn open_update(app: tauri::AppHandle, url: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let wifi = app.state::<Wifi<tauri::Wry>>();
        return wifi.handle.run_mobile_plugin::<Value>("openUrl", serde_json::json!({ "url": url })).map(|_| ()).map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, url);
        Err("android-only".into())
    }
}

/// The home-screen widgets: the app hands them the picture it sees while it is open.
#[tauri::command]
async fn widget(app: tauri::AppHandle, picture: Value) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let wifi = app.state::<Wifi<tauri::Wry>>();
        return wifi.handle.run_mobile_plugin::<Value>("widget", serde_json::json!({ "picture": picture.to_string() })).map(|_| ()).map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, picture);
        Ok(())
    }
}

/// One request to DelphEye on the computer, only to home-network addresses. On Android it goes through
/// the Wi-Fi plugin, which pins it to the Wi-Fi network; elsewhere (and as a fallback) plain sockets.
async fn raw(app: &tauri::AppHandle, url: String, body: Option<Value>, timeout: u64) -> Result<Value, String> {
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
            // It reached the PC and the answer did not come in time: sending the same sealed request again
            // would only be refused as "replayed" (and an action would be asked for twice).
            Err(e) if e.contains("[sent]") => return Err("no-answer".into()),
            Err(e) => e,
        }
    };
    #[cfg(not(target_os = "android"))]
    let first = {
        let _ = app;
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

/// How far the PC's clock is from this phone's (ms). The secure link refuses a request more than two minutes
/// off the PC's own time ("stale"): a phone or a PC with a wrong clock lost the link altogether. Learnt from
/// the PC's "/hello" when it says "stale"; the time check itself stays (it is what stops a replayed request).
static SKEW: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0) + SKEW.load(std::sync::atomic::Ordering::Relaxed)
}

/// Asks the device its time and remembers the difference; true when it told it.
async fn learn_clock(app: &tauri::AppHandle, base: &str) -> bool {
    let before = now_ms() - SKEW.load(std::sync::atomic::Ordering::Relaxed);
    let Ok(hello) = raw(app, format!("{base}/hello"), None, 4000).await else { return false };
    let Some(theirs) = hello["now"].as_i64() else { return false };
    let after = now_ms() - SKEW.load(std::sync::atomic::Ordering::Relaxed);
    SKEW.store(theirs - (before + after) / 2, std::sync::atomic::Ordering::Relaxed);
    true
}

/// The keys of this phone and of the PC, for a request over the secure link.
#[derive(serde::Deserialize)]
struct Secure {
    /// The PC's public key (base64), from its QR code or the code pairing.
    pc: String,
    /// This phone's private key (base64).
    me: String,
}

/// "http://host:port/path" → ("http://host:port", "/path").
fn split_url(url: &str) -> (String, String) {
    let rest = url.trim_start_matches("http://");
    match rest.find('/') {
        Some(i) => (format!("http://{}", &rest[..i]), rest[i..].to_string()),
        None => (url.to_string(), "/".into()),
    }
}

/// One request to a PC or server. With `secure` it goes over DelphEye's secure link (Noise IK): sealed to the
/// PC's key, answered only by that PC; without, in the open (Linux servers, and PCs before 0.10).
#[tauri::command]
async fn call(app: tauri::AppHandle, url: String, body: Option<Value>, timeout: Option<u64>, secure: Option<Secure>) -> Result<Value, String> {
    let timeout = timeout.unwrap_or(4000).clamp(1000, 120_000);
    let Some(sec) = secure else { return raw(&app, url, body, timeout).await };
    let me = link::Keys::from_private(&link::unb64(&sec.me)?)?;
    let pc = link::unb64(&sec.pc)?;
    let (base, path) = split_url(&url);
    let body = body.unwrap_or(Value::Null);
    let (wire, pending) = link::request(&me, &pc, &path, &body, now_ms())?;
    let answer = match raw(&app, format!("{base}/v1/link"), Some(wire), timeout).await {
        // The clocks differ: learn by how much, then once more (a new request, so not a replay).
        Err(e) if e == "stale" && learn_clock(&app, &base).await => {
            let (wire, pending) = link::request(&me, &pc, &path, &body, now_ms())?;
            let answer = raw(&app, format!("{base}/v1/link"), Some(wire), timeout).await?;
            let (status, body) = pending.answer(&answer)?;
            return if status >= 400 { Err(body["error"].as_str().unwrap_or("failed").to_string()) } else { Ok(body) };
        }
        other => other?,
    };
    let (status, body) = pending.answer(&answer)?;
    if status >= 400 {
        return Err(body["error"].as_str().unwrap_or("failed").to_string());
    }
    Ok(body)
}

/// A request to a device the phone cannot reach itself, through the home's centre: sealed to the device's
/// own key, carried by the centre (which can neither read nor change it), answered sealed back.
#[tauri::command]
async fn call_relay(app: tauri::AppHandle, centre: String, secure: Secure, to: String, path: String, body: Option<Value>, timeout: Option<u64>) -> Result<Value, String> {
    let timeout = timeout.unwrap_or(6000).clamp(1000, 120_000);
    let me = link::Keys::from_private(&link::unb64(&secure.me)?)?;
    let member = link::unb64(&to)?;
    // The inner request, for the device; the outer one, for the centre, carrying it.
    let (inner, pending) = link::request(&me, &member, &path, &body.unwrap_or(Value::Null), now_ms())?;
    let (outer, outer_pending) = link::request(&me, &link::unb64(&secure.pc)?, "/relay", &serde_json::json!({ "to": to, "wire": inner }), now_ms())?;
    let answer = match raw(&app, format!("{centre}/v1/link"), Some(outer), timeout).await {
        Err(e) if e == "stale" && learn_clock(&app, &centre).await => return Err("stale-retry".into()),
        other => other?,
    };
    let (status, carried) = outer_pending.answer(&answer)?;
    if status >= 400 {
        return Err(carried["error"].as_str().unwrap_or("failed").to_string());
    }
    let (status, body) = pending.answer(&carried["answer"])?;
    if status >= 400 {
        return Err(body["error"].as_str().unwrap_or("failed").to_string());
    }
    Ok(body)
}

/// This phone's key pair for the secure link: a new one, or the public half of the kept private one.
#[tauri::command]
fn link_keys(private: Option<String>) -> Result<Value, String> {
    let k = match private {
        Some(p) => link::Keys::from_private(&link::unb64(&p)?)?,
        None => link::Keys::new(),
    };
    Ok(serde_json::json!({ "private": link::b64(&k.private), "public": link::b64(&k.public), "version": link::VERSION }))
}

/// Pairing with the 6-digit code alone: SPAKE2 brings the PC's key, which only the right code opens.
#[tauri::command]
async fn link_pake(app: tauri::AppHandle, base: String, code: String) -> Result<Value, String> {
    let (client, wire) = link::pake_start(&code);
    let answer = raw(&app, format!("{base}/v1/pake"), Some(wire), 8000).await?;
    let key = client.finish(&answer)?;
    Ok(serde_json::json!({ "key": link::b64(&key), "fingerprint": link::fingerprint(&key) }))
}

/// A key's short form, as the PC shows it.
#[tauri::command]
fn link_fingerprint(key: String) -> Result<String, String> {
    Ok(link::fingerprint(&link::unb64(&key)?))
}

/// The background watch (WatchService.kt) seals and opens its requests here: requests on their way, by id.
#[cfg(target_os = "android")]
mod jni_link {
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicI64, Ordering};

    use jni::JNIEnv;
    use jni::objects::{JClass, JString};
    use jni::sys::jstring;
    use serde_json::{Value, json};

    static PENDING: Mutex<Option<HashMap<i64, link::Pending>>> = Mutex::new(None);
    static NEXT: AtomicI64 = AtomicI64::new(1);

    fn text(env: &mut JNIEnv, s: &JString) -> String {
        env.get_string(s).map(|s| s.into()).unwrap_or_default()
    }

    fn out(env: &mut JNIEnv, v: Value) -> jstring {
        env.new_string(v.to_string()).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut())
    }

    /// `Link.request(pc, me, path, body)` → `{"id":…,"wire":{…}}` or `{"error":…}`.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_com_delpheye_companion_Link_request<'a>(mut env: JNIEnv<'a>, _: JClass<'a>, pc: JString<'a>, me: JString<'a>, path: JString<'a>, body: JString<'a>) -> jstring {
        let (pc, me, path, body) = (text(&mut env, &pc), text(&mut env, &me), text(&mut env, &path), text(&mut env, &body));
        let made = (|| -> Result<Value, String> {
            let keys = link::Keys::from_private(&link::unb64(&me)?)?;
            let body: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
            let (wire, pending) = link::request(&keys, &link::unb64(&pc)?, &path, &body, super::now_ms())?;
            let id = NEXT.fetch_add(1, Ordering::SeqCst);
            let mut p = PENDING.lock().unwrap();
            let map = p.get_or_insert_with(HashMap::new);
            // A request that never got its answer is not kept for long.
            if map.len() > 32 {
                map.clear();
            }
            map.insert(id, pending);
            Ok(json!({ "id": id, "wire": wire }))
        })();
        out(&mut env, made.unwrap_or_else(|e| json!({ "error": e })))
    }

    /// `Link.clock(pcNow)`: the PC's time (from its "/hello"), when it refused a request as "stale".
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_com_delpheye_companion_Link_clock<'a>(_: JNIEnv<'a>, _: JClass<'a>, pc_now: i64) {
        let mine = super::now_ms() - super::SKEW.load(Ordering::Relaxed);
        super::SKEW.store(pc_now - mine, Ordering::Relaxed);
    }

    /// `Link.answer(id, wire)` → the PC's answer body, or `{"error":…}`.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_com_delpheye_companion_Link_answer<'a>(mut env: JNIEnv<'a>, _: JClass<'a>, id: i64, wire: JString<'a>) -> jstring {
        let wire: Value = serde_json::from_str(&text(&mut env, &wire)).unwrap_or(Value::Null);
        let pending = PENDING.lock().unwrap().as_mut().and_then(|m| m.remove(&id));
        let opened = match pending {
            Some(p) => p.answer(&wire).map(|(status, body)| if status >= 400 { json!({ "error": body["error"].as_str().unwrap_or("failed") }) } else { body }),
            None => Err("no-request".into()),
        };
        out(&mut env, opened.unwrap_or_else(|e| json!({ "error": e })))
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_barcode_scanner::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(wifi_plugin())
        .invoke_handler(tauri::generate_handler![wifi_scan, wifi_permission, find_pc, watch, watch_state, call, link_keys, link_pake, link_fingerprint, widget, call_relay, open_update, system_colors, listen, speak, stop_speaking, confirm_identity, photo, wake, widget_style, pin_widget, launch_action])
        .run(tauri::generate_context!())
        .expect("error while running DelphEye Companion");
}
