//! What the person is looking at: the folder open in the Explorer window they used last, and what is
//! selected in it. So "here" and "this" mean something.

use std::path::PathBuf;

use serde::Serialize;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CLSCTX_ALL, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize, IDispatch};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Shell::{FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, FOLDERID_Music, FOLDERID_Pictures, FOLDERID_Videos, Folder, FolderItem, IShellFolderViewDual, IShellWindows, KF_FLAG_DEFAULT, SHGetKnownFolderPath, ShellWindows};
use windows::Win32::UI::WindowsAndMessaging::{GW_HWNDNEXT, GetTopWindow, GetWindow};
use windows::Win32::UI::Shell::IWebBrowser2;
use windows::core::Interface;

fn known(id: &windows::core::GUID) -> Option<PathBuf> {
    // SAFETY: the returned string is copied and freed.
    unsafe {
        let p = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
        let s = p.to_string().ok();
        windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as *const _));
        s.map(PathBuf::from)
    }
}

/// The real Desktop, wherever it was moved (OneDrive often moves it).
pub fn known_desktop() -> Option<PathBuf> {
    known(&FOLDERID_Desktop)
}

pub fn known_documents() -> Option<PathBuf> {
    known(&FOLDERID_Documents)
}

/// The person's own folders, wherever Windows or OneDrive moved them: Desktop, Documents, Pictures, Music,
/// Videos and Downloads (each once, existing ones only).
pub fn user_folders() -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    for id in [&FOLDERID_Desktop, &FOLDERID_Documents, &FOLDERID_Pictures, &FOLDERID_Music, &FOLDERID_Videos, &FOLDERID_Downloads] {
        if let Some(p) = known(id).filter(|p| p.is_dir()) {
            let low = p.to_string_lossy().to_lowercase();
            // One inside another (Pictures under OneDrive\Documents…) is watched once, through its parent.
            if !out.iter().any(|o| low.starts_with(&format!("{}\\", o.to_string_lossy().to_lowercase())) || o.to_string_lossy().to_lowercase() == low) {
                out.push(p);
            }
        }
    }
    out
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Context {
    /// The folder of the Explorer window used last, if one is open.
    pub folder: Option<String>,
    /// What is selected in it.
    pub selected: Vec<String>,
    pub desktop: Option<String>,
    pub documents: Option<String>,
    pub elevated: bool,
}

/// Windows from the top of the screen down, so the first Explorer met is the one used last.
fn z_order() -> Vec<isize> {
    let mut out = Vec::new();
    // SAFETY: plain window walks; handles are only compared.
    unsafe {
        let mut w = GetTopWindow(None).unwrap_or_default();
        while !w.0.is_null() && out.len() < 4000 {
            out.push(w.0 as isize);
            w = GetWindow(w, GW_HWNDNEXT).unwrap_or_default();
        }
    }
    out
}

fn explorer() -> Option<(String, Vec<String>)> {
    // SAFETY: COM on this thread for the length of the look; every interface is released when dropped.
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let result = (|| {
            let windows: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_ALL).ok()?;
            let order = z_order();
            let mut best: Option<(usize, IWebBrowser2)> = None;
            for i in 0..windows.Count().ok()? {
                let Ok(item) = windows.Item(&VARIANT::from(i)) else { continue };
                let Ok(browser) = item.cast::<IWebBrowser2>() else { continue };
                let Ok(hwnd) = browser.HWND() else { continue };
                let rank = order.iter().position(|w| *w == hwnd.0 as isize).unwrap_or(usize::MAX);
                if best.as_ref().is_none_or(|b| rank < b.0) {
                    best = Some((rank, browser));
                }
            }
            let (_, browser) = best?;
            let doc: IDispatch = browser.Document().ok()?;
            let view: IShellFolderViewDual = doc.cast().ok()?;
            let folder: Folder = view.Folder().ok()?;
            let me: FolderItem = folder.cast::<windows::Win32::UI::Shell::Folder2>().ok()?.Self_().ok()?;
            let path = me.Path().ok()?.to_string();
            let mut selected = Vec::new();
            if let Ok(items) = view.SelectedItems() {
                for i in 0..items.Count().unwrap_or(0).min(50) {
                    if let Ok(it) = items.Item(&VARIANT::from(i)) {
                        if let Ok(p) = it.Path() {
                            selected.push(p.to_string());
                        }
                    }
                }
            }
            let _ = HWND::default();
            Some((path, selected))
        })();
        CoUninitialize();
        result
    }
}

pub fn now() -> Context {
    let (folder, selected) = explorer().map(|(f, s)| (Some(f), s)).unwrap_or_default();
    Context {
        folder: folder.filter(|f| std::path::Path::new(f).is_dir()),
        selected,
        desktop: known_desktop().map(|p| p.to_string_lossy().into_owned()),
        documents: known_documents().map(|p| p.to_string_lossy().into_owned()),
        elevated: crate::system::is_elevated(),
    }
}
