use crate::storage::{app_data_dir, downloads_dir};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

const REPO: &str = "onemorefix1337/trashee";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub notes: String,
    pub published_at: String,
    pub page_url: String,
    pub size: u64,
    pub can_install: bool,
    pub restart: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateState {
    pub status: String,
    pub prompt: bool,
    pub info: Option<UpdateInfo>,
    pub received: u64,
    pub total: u64,
    pub file: Option<String>,
    pub error: Option<String>,
    pub auto: bool,
    pub checked_at: Option<u64>,
}

impl Default for UpdateState {
    fn default() -> Self {
        Self {
            status: "idle".to_string(),
            prompt: false,
            info: None,
            received: 0,
            total: 0,
            file: None,
            error: None,
            auto: true,
            checked_at: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct UpdatePrefs {
    auto: Option<bool>,
    skipped: Option<String>,
}

pub struct UpdateManager {
    state: Mutex<UpdateState>,
    download_url: Mutex<Option<String>>,
    asset_name: Mutex<Option<String>>,
    cancelled: Arc<AtomicBool>,
    prefs_path: PathBuf,
}

impl UpdateManager {
    pub fn new() -> Self {
        let prefs_path = app_data_dir().join("updater.json");
        let prefs: UpdatePrefs = fs::read_to_string(&prefs_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let mut st = UpdateState::default();
        if let Some(a) = prefs.auto {
            st.auto = a;
        }
        Self {
            state: Mutex::new(st),
            download_url: Mutex::new(None),
            asset_name: Mutex::new(None),
            cancelled: Arc::new(AtomicBool::new(false)),
            prefs_path,
        }
    }

    pub fn get(&self) -> UpdateState {
        self.state.lock().unwrap().clone()
    }

    fn emit(&self, app: &AppHandle) {
        let st = self.get();
        let _ = app.emit("update:state", st);
    }

    fn read_prefs(&self) -> UpdatePrefs {
        fs::read_to_string(&self.prefs_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    fn write_prefs(&self, prefs: &UpdatePrefs) {
        if let Ok(json) = serde_json::to_string(prefs) {
            let _ = fs::write(&self.prefs_path, json);
        }
    }

    pub fn set_auto(&self, app: &AppHandle, auto: bool) {
        let mut prefs = self.read_prefs();
        prefs.auto = Some(auto);
        self.write_prefs(&prefs);
        self.state.lock().unwrap().auto = auto;
        self.emit(app);
    }

    pub fn show(&self, app: &AppHandle) {
        self.state.lock().unwrap().prompt = true;
        self.emit(app);
    }

    pub fn dismiss(&self, app: &AppHandle) {
        self.state.lock().unwrap().prompt = false;
        self.emit(app);
    }

    pub fn skip(&self, app: &AppHandle) {
        let ver = self
            .state
            .lock()
            .unwrap()
            .info
            .as_ref()
            .map(|i| i.version.clone());
        if let Some(v) = ver {
            let mut prefs = self.read_prefs();
            prefs.skipped = Some(v);
            self.write_prefs(&prefs);
        }
        let mut st = self.state.lock().unwrap();
        st.prompt = false;
        st.status = "none".to_string();
        drop(st);
        self.emit(app);
    }

    pub fn cancel(&self, app: &AppHandle) {
        self.cancelled.store(true, Ordering::SeqCst);
        let mut st = self.state.lock().unwrap();
        if st.status == "downloading" {
            st.status = if st.info.is_some() {
                "available".to_string()
            } else {
                "idle".to_string()
            };
            st.received = 0;
        }
        drop(st);
        self.emit(app);
    }

    pub fn open_page(&self) {
        if let Some(url) = self
            .state
            .lock()
            .unwrap()
            .info
            .as_ref()
            .map(|i| i.page_url.clone())
        {
            let _ = open::that(url);
        }
    }

    pub fn reveal(&self) {
        if let Some(file) = self.state.lock().unwrap().file.clone() {
            let p = PathBuf::from(&file);
            if let Some(parent) = p.parent() {
                let _ = open::that(parent);
            }
        }
    }

    pub fn open_file(&self) {
        if let Some(file) = self.state.lock().unwrap().file.clone() {
            let _ = open::that(file);
        }
    }

    pub async fn check(&self, app: &AppHandle, http: &Client, manual: bool) {
        {
            let mut st = self.state.lock().unwrap();
            if st.status == "checking" || st.status == "downloading" {
                return;
            }
            st.status = "checking".to_string();
            st.error = None;
            if manual {
                st.prompt = true;
            }
        }
        self.emit(app);

        let url = format!("https://api.github.com/repos/{REPO}/releases/latest");
        let resp = http
            .get(&url)
            .header("User-Agent", "trashee-updater")
            .header("Accept", "application/vnd.github+json")
            .send()
            .await;

        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        let json: Value = match resp {
            Ok(r) if r.status().is_success() => match r.json().await {
                Ok(v) => v,
                Err(e) => {
                    let mut st = self.state.lock().unwrap();
                    st.status = "error".to_string();
                    st.error = Some(format!("Ошибка ответа GitHub: {e}"));
                    st.checked_at = Some(now_ms);
                    drop(st);
                    self.emit(app);
                    return;
                }
            },
            Ok(r) => {
                let mut st = self.state.lock().unwrap();
                st.status = "error".to_string();
                st.error = Some(format!("GitHub вернул {}", r.status()));
                st.checked_at = Some(now_ms);
                drop(st);
                self.emit(app);
                return;
            }
            Err(e) => {
                let mut st = self.state.lock().unwrap();
                st.status = "error".to_string();
                st.error = Some(format!("Нет связи с GitHub: {e}"));
                st.checked_at = Some(now_ms);
                drop(st);
                self.emit(app);
                return;
            }
        };

        let tag = json
            .get("tag_name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim_start_matches('v')
            .to_string();
        let current = env!("CARGO_PKG_VERSION");

        if !is_newer(&tag, current) {
            let mut st = self.state.lock().unwrap();
            st.status = "none".to_string();
            st.info = None;
            st.checked_at = Some(now_ms);
            drop(st);
            self.emit(app);
            return;
        }

        let prefs = self.read_prefs();
        if !manual && prefs.skipped.as_deref() == Some(tag.as_str()) {
            let mut st = self.state.lock().unwrap();
            st.status = "none".to_string();
            st.checked_at = Some(now_ms);
            drop(st);
            self.emit(app);
            return;
        }

        let (asset_name, asset_url, asset_size) = pick_rust_asset(&json);
        let page_url = json
            .get("html_url")
            .and_then(|v| v.as_str())
            .unwrap_or("https://github.com/onemorefix1337/trashee/releases")
            .to_string();
        let notes = json
            .get("body")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let published_at = json
            .get("published_at")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        *self.download_url.lock().unwrap() = asset_url.clone();
        *self.asset_name.lock().unwrap() = asset_name;

        let mut st = self.state.lock().unwrap();
        st.status = "available".to_string();
        st.prompt = true;
        st.checked_at = Some(now_ms);
        st.info = Some(UpdateInfo {
            version: tag,
            notes,
            published_at,
            page_url,
            size: asset_size,
            can_install: asset_url.is_some(),
            restart: false,
        });
        drop(st);
        self.emit(app);
    }

    pub async fn install(&self, app: &AppHandle, http: &Client) {
        let (Some(url), Some(name)) = (
            self.download_url.lock().unwrap().clone(),
            self.asset_name.lock().unwrap().clone(),
        ) else {
            self.open_page();
            return;
        };

        self.cancelled.store(false, Ordering::SeqCst);
        {
            let mut st = self.state.lock().unwrap();
            st.status = "downloading".to_string();
            st.received = 0;
            st.error = None;
        }
        self.emit(app);

        let dl_dir = downloads_dir();
        let _ = fs::create_dir_all(&dl_dir);
        let target = dl_dir.join(&name);

        let resp = match http.get(&url).header("User-Agent", "trashee-updater").send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                let mut st = self.state.lock().unwrap();
                st.status = "error".to_string();
                st.error = Some(format!("Ошибка загрузки ({})", r.status()));
                drop(st);
                self.emit(app);
                return;
            }
            Err(e) => {
                let mut st = self.state.lock().unwrap();
                st.status = "error".to_string();
                st.error = Some(format!("Ошибка сети: {e}"));
                drop(st);
                self.emit(app);
                return;
            }
        };

        let total = resp.content_length().unwrap_or(0);
        if total > 0 {
            self.state.lock().unwrap().total = total;
        }

        let bytes = match resp.bytes().await {
            Ok(b) => b,
            Err(e) => {
                let mut st = self.state.lock().unwrap();
                st.status = "error".to_string();
                st.error = Some(format!("Ошибка скачивания: {e}"));
                drop(st);
                self.emit(app);
                return;
            }
        };

        if self.cancelled.load(Ordering::SeqCst) {
            return;
        }

        if let Err(e) = fs::write(&target, &bytes) {
            let mut st = self.state.lock().unwrap();
            st.status = "error".to_string();
            st.error = Some(format!("Не удалось сохранить файл: {e}"));
            drop(st);
            self.emit(app);
            return;
        }

        let path_str = target.to_string_lossy().to_string();
        {
            let mut st = self.state.lock().unwrap();
            st.status = "ready".to_string();
            st.received = bytes.len() as u64;
            st.total = bytes.len() as u64;
            st.file = Some(path_str.clone());
        }
        self.emit(app);
        apply_silent_update(app, &path_str);
    }
}

fn apply_silent_update(app: &AppHandle, path_str: &str) {
    #[cfg(target_os = "windows")]
    {
        if std::process::Command::new(path_str).arg("/S").spawn().is_ok() {
            app.exit(0);
            return;
        }
        let _ = open::that(path_str);
    }

    #[cfg(target_os = "macos")]
    {
        let dmg = path_str.to_string();
        let app_handle = app.clone();
        std::thread::spawn(move || {
            let mount_dir = std::env::temp_dir().join("trashee_update_mnt");
            let _ = fs::create_dir_all(&mount_dir);
            let mounted = std::process::Command::new("hdiutil")
                .args(["attach", &dmg, "-nobrowse", "-quiet", "-mountpoint"])
                .arg(&mount_dir)
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            if mounted {
                let src_app = mount_dir.join("trashee.app");
                let dst_app = std::path::PathBuf::from("/Applications/trashee.app");
                if src_app.exists() {
                    let _ = fs::remove_dir_all(&dst_app);
                    let copied = std::process::Command::new("ditto")
                        .arg(&src_app)
                        .arg(&dst_app)
                        .status()
                        .map(|s| s.success())
                        .unwrap_or(false);
                    if copied {
                        let _ = std::process::Command::new("xattr")
                            .args(["-cr", "/Applications/trashee.app"])
                            .status();
                        let _ = std::process::Command::new("hdiutil")
                            .args(["detach", "-quiet"])
                            .arg(&mount_dir)
                            .status();
                        let _ = std::process::Command::new("open")
                            .args(["-n", "/Applications/trashee.app"])
                            .spawn();
                        app_handle.exit(0);
                        return;
                    }
                }
                let _ = std::process::Command::new("hdiutil")
                    .args(["detach", "-quiet"])
                    .arg(&mount_dir)
                    .status();
            }
            let _ = open::that(&dmg);
        });
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = app;
        let _ = open::that(path_str);
    }
}

fn parse_ver(s: &str) -> Option<(u64, u64, u64)> {
    let mut parts = s.trim_start_matches('v').split(['.', '-']);
    let maj = parts.next()?.parse().ok()?;
    let min = parts.next()?.parse().ok()?;
    let pat = parts.next()?.parse().ok()?;
    Some((maj, min, pat))
}

fn is_newer(candidate: &str, current: &str) -> bool {
    match (parse_ver(candidate), parse_ver(current)) {
        (Some(c), Some(cur)) => c > cur,
        _ => false,
    }
}

fn pick_rust_asset(release: &Value) -> (Option<String>, Option<String>, u64) {
    let Some(assets) = release.get("assets").and_then(|v| v.as_array()) else {
        return (None, None, 0);
    };
    let needle = if cfg!(target_os = "windows") {
        "-setup.exe"
    } else if cfg!(target_os = "macos") {
        ".dmg"
    } else {
        ".AppImage"
    };
    for a in assets {
        let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
        if name.ends_with(needle) && (name.contains("rust") || name.contains("trashee_")) {
            let url = a
                .get("browser_download_url")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let size = a.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
            return (Some(name.to_string()), url, size);
        }
    }
    (None, None, 0)
}
