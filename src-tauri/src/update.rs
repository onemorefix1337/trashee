use crate::storage::{app_data_dir, downloads_dir};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

const REPO: &str = "onemorefix1337/trashee";
const REMIND_LATER_MS: u64 = 24 * 60 * 60 * 1000;
const PROGRESS_STEP_BYTES: u64 = 256 * 1024;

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
    remind_after: Option<u64>,
}

pub struct UpdateManager {
    state: Mutex<UpdateState>,
    download_url: Mutex<Option<String>>,
    asset_name: Mutex<Option<String>>,
    sums_url: Mutex<Option<String>>,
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
            sums_url: Mutex::new(None),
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
        if let Some(parent) = self.prefs_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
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
        let mut st = self.state.lock().unwrap();
        if st.info.is_some() {
            st.prompt = true;
        }
        drop(st);
        self.emit(app);
    }

    pub fn dismiss(&self, app: &AppHandle) {
        self.state.lock().unwrap().prompt = false;
        self.emit(app);
    }

    pub fn later(&self, app: &AppHandle) {
        let mut prefs = self.read_prefs();
        prefs.remind_after = Some(now_ms().saturating_add(REMIND_LATER_MS));
        self.write_prefs(&prefs);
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
        let mut prefs = self.read_prefs();
        prefs.remind_after = Some(now_ms().saturating_add(REMIND_LATER_MS));
        self.write_prefs(&prefs);
        let mut st = self.state.lock().unwrap();
        if st.status == "downloading" {
            st.status = if st.info.is_some() {
                "available".to_string()
            } else {
                "idle".to_string()
            };
            st.received = 0;
            st.prompt = false;
        }
        drop(st);
        self.emit(app);
    }

    pub fn open_page(&self) {
        let url = {
            self.state
                .lock()
                .unwrap()
                .info
                .as_ref()
                .map(|i| i.page_url.clone())
        };
        if let Some(url) = url {
            let _ = open::that(url);
        }
    }

    pub fn reveal(&self) {
        let file = { self.state.lock().unwrap().file.clone() };
        if let Some(file) = file {
            let p = PathBuf::from(&file);
            if let Some(parent) = p.parent() {
                let _ = open::that(parent);
            }
        }
    }

    pub fn open_file(&self) {
        let file = { self.state.lock().unwrap().file.clone() };
        if let Some(file) = file {
            let _ = open::that(file);
        }
    }

    pub async fn check(&self, app: &AppHandle, http: &Client, manual: bool) {
        let prev_status = {
            let mut st = self.state.lock().unwrap();
            if st.status == "checking" || st.status == "downloading" {
                if manual && st.info.is_some() {
                    st.prompt = true;
                    drop(st);
                    self.emit(app);
                }
                return;
            }
            let prev = st.status.clone();
            st.status = "checking".to_string();
            st.error = None;
            if manual {
                st.prompt = true;
            }
            prev
        };
        self.emit(app);

        let url = format!("https://api.github.com/repos/{REPO}/releases/latest");
        let resp = http
            .get(&url)
            .header("User-Agent", "trashee-updater")
            .header("Accept", "application/vnd.github+json")
            .send()
            .await;

        let checked_at = now_ms();

        let json: Value = match resp {
            Ok(r) if r.status().is_success() => match r.json().await {
                Ok(v) => v,
                Err(e) => {
                    self.finish_check_error(
                        app,
                        manual,
                        &prev_status,
                        checked_at,
                        format!("Ошибка ответа GitHub: {e}"),
                    );
                    return;
                }
            },
            Ok(r) => {
                self.finish_check_error(
                    app,
                    manual,
                    &prev_status,
                    checked_at,
                    format!("GitHub вернул {}", r.status()),
                );
                return;
            }
            Err(e) => {
                self.finish_check_error(
                    app,
                    manual,
                    &prev_status,
                    checked_at,
                    format!("Нет связи с GitHub: {e}"),
                );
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
            st.prompt = false;
            st.checked_at = Some(checked_at);
            drop(st);
            self.emit(app);
            return;
        }

        let prefs = self.read_prefs();
        if !manual && prefs.skipped.as_deref() == Some(tag.as_str()) {
            let mut st = self.state.lock().unwrap();
            st.status = "none".to_string();
            st.prompt = false;
            st.checked_at = Some(checked_at);
            drop(st);
            self.emit(app);
            return;
        }

        let (asset_name, asset_url, asset_size) = pick_rust_asset(&json);
        let sums_url = pick_checksums_url(&json);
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
        *self.sums_url.lock().unwrap() = sums_url;

        let snoozed = !manual && checked_at < prefs.remind_after.unwrap_or(0);
        let restart = can_restart();
        let auto_enabled = self.state.lock().unwrap().auto;
        let auto_install =
            !manual && auto_enabled && asset_url.is_some() && restart && !snoozed;

        {
            let mut st = self.state.lock().unwrap();
            st.status = "available".to_string();
            st.prompt = manual;
            st.checked_at = Some(checked_at);
            st.info = Some(UpdateInfo {
                version: tag,
                notes,
                published_at,
                page_url,
                size: asset_size,
                can_install: asset_url.is_some(),
                restart,
            });
        }
        self.emit(app);

        if auto_install {
            self.install_inner(app, http, true).await;
        }
    }

    fn finish_check_error(
        &self,
        app: &AppHandle,
        manual: bool,
        prev_status: &str,
        checked_at: u64,
        message: String,
    ) {
        let mut st = self.state.lock().unwrap();
        if manual {
            st.status = "error".to_string();
            st.error = Some(message);
            st.prompt = true;
        } else {
            st.status = if prev_status == "error" {
                "idle".to_string()
            } else {
                prev_status.to_string()
            };
        }
        st.checked_at = Some(checked_at);
        drop(st);
        self.emit(app);
    }

    pub async fn install(&self, app: &AppHandle, http: &Client) {
        self.install_inner(app, http, false).await;
    }

    async fn install_inner(&self, app: &AppHandle, http: &Client, silent: bool) {
        {
            let mut st = self.state.lock().unwrap();
            if st.status == "downloading" {
                if !silent {
                    st.prompt = true;
                    drop(st);
                    self.emit(app);
                }
                return;
            }
        }

        let (Some(url), Some(name)) = (
            self.download_url.lock().unwrap().clone(),
            self.asset_name.lock().unwrap().clone(),
        ) else {
            if !silent {
                self.open_page();
            }
            return;
        };

        // Ensure seamless update overlay runs for BOTH manual and automatic updates
        // whenever the platform supports in-place restart.
        if can_restart() && !crate::update_overlay::is_real_overlay_active() {
            let ver = self
                .state
                .lock()
                .unwrap()
                .info
                .as_ref()
                .map(|i| i.version.clone())
                .unwrap_or_default();
            let accent = crate::update_overlay::last_accent();
            crate::update_overlay::set_pending_update_info(&ver, accent);
            let h = app.clone();
            let _ = app.run_on_main_thread(move || {
                crate::update_overlay::launch_update_overlay(&h, "real", &ver, accent);
            });
        }

        self.cancelled.store(false, Ordering::SeqCst);
        {
            let mut st = self.state.lock().unwrap();
            st.status = "downloading".to_string();
            st.received = 0;
            st.total = st.info.as_ref().map(|i| i.size).unwrap_or(0);
            st.error = None;
            st.prompt = !silent;
        }
        self.emit(app);

        let dl_dir = if can_restart() {
            let dir = app_data_dir().join("updates");
            if let Ok(entries) = fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let _ = fs::remove_file(entry.path());
                }
            }
            dir
        } else {
            downloads_dir()
        };
        let _ = fs::create_dir_all(&dl_dir);
        let target = dl_dir.join(&name);

        let mut resp = match http.get(&url).header("User-Agent", "trashee-updater").send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                self.fail_install(app, silent, format!("Ошибка загрузки ({})", r.status()));
                return;
            }
            Err(e) => {
                self.fail_install(app, silent, format!("Ошибка сети: {e}"));
                return;
            }
        };

        let total = resp.content_length().unwrap_or(0);
        if total > 0 {
            self.state.lock().unwrap().total = total;
            self.emit(app);
        }

        let mut out_file = match fs::File::create(&target) {
            Ok(f) => BufWriter::new(f),
            Err(e) => {
                self.fail_install(app, silent, format!("Не удалось создать файл: {e}"));
                return;
            }
        };

        let mut hasher = Sha256::new();
        let mut received: u64 = 0;
        let mut last_emit: u64 = 0;

        loop {
            if self.cancelled.load(Ordering::SeqCst) {
                drop(out_file);
                let _ = fs::remove_file(&target);
                return;
            }
            match resp.chunk().await {
                Ok(Some(chunk)) => {
                    if let Err(e) = out_file.write_all(&chunk) {
                        drop(out_file);
                        let _ = fs::remove_file(&target);
                        self.fail_install(app, silent, format!("Не удалось записать файл: {e}"));
                        return;
                    }
                    hasher.update(&chunk);
                    received += chunk.len() as u64;
                    if received.saturating_sub(last_emit) >= PROGRESS_STEP_BYTES {
                        last_emit = received;
                        {
                            let mut st = self.state.lock().unwrap();
                            st.received = received;
                            if total > 0 {
                                st.total = total;
                            }
                        }
                        self.emit(app);
                    }
                }
                Ok(None) => break,
                Err(e) => {
                    drop(out_file);
                    let _ = fs::remove_file(&target);
                    self.fail_install(app, silent, format!("Ошибка скачивания: {e}"));
                    return;
                }
            }
        }

        if let Err(e) = out_file.flush() {
            drop(out_file);
            let _ = fs::remove_file(&target);
            self.fail_install(app, silent, format!("Не удалось сохранить файл: {e}"));
            return;
        }
        drop(out_file);

        if self.cancelled.load(Ordering::SeqCst) {
            let _ = fs::remove_file(&target);
            return;
        }

        let sums_url = self.sums_url.lock().unwrap().clone();
        if let Some(sums_url) = sums_url {
            if let Ok(r) = http.get(&sums_url).header("User-Agent", "trashee-updater").send().await {
                if r.status().is_success() {
                    if let Ok(text) = r.text().await {
                        let sums = parse_checksums(&text);
                        if let Some(expected) = sums.get(&name) {
                            let actual = hex::encode(hasher.finalize());
                            if &actual != expected {
                                let _ = fs::remove_file(&target);
                                self.fail_install(
                                    app,
                                    silent,
                                    "Контрольная сумма не совпала: файл повреждён".to_string(),
                                );
                                return;
                            }
                        }
                    }
                }
            }
        }

        let path_str = target.to_string_lossy().to_string();
        {
            let mut st = self.state.lock().unwrap();
            st.status = "ready".to_string();
            st.received = received;
            st.total = received;
            st.file = Some(path_str.clone());
            if let Some(info) = st.info.as_mut() {
                info.restart = can_restart();
            }
        }
        self.emit(app);

        let app_handle = app.clone();
        let res = tauri::async_runtime::spawn_blocking(move || {
            apply_silent_update(&app_handle, &path_str)
        })
        .await;

        match res {
            Ok(Ok(true)) => {
                // Target replacement helper spawned and initiated clean exit.
            }
            Ok(Ok(false)) => {
                if !silent {
                    self.state.lock().unwrap().prompt = true;
                    self.emit(app);
                }
            }
            Ok(Err(msg)) => {
                self.fail_install(app, silent, msg);
            }
            Err(e) => {
                self.fail_install(app, silent, format!("Ошибка установки: {e}"));
            }
        }
    }

    fn fail_install(&self, app: &AppHandle, silent: bool, message: String) {
        let mut st = self.state.lock().unwrap();
        if silent {
            st.status = if st.info.is_some() {
                "available".to_string()
            } else {
                "idle".to_string()
            };
            st.received = 0;
            st.prompt = false;
        } else {
            st.status = "error".to_string();
            st.error = Some(message);
            st.prompt = true;
        }
        drop(st);
        self.emit(app);
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn can_restart() -> bool {
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
        true
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        std::env::var_os("APPIMAGE").is_some()
    }
}

fn exit_for_update(app: &AppHandle) {
    let state = app.state::<crate::AppState>();
    let audio_st = state.audio.get_state();
    let fallback_version = state
        .updater
        .get()
        .info
        .map(|i| i.version)
        .unwrap_or_default();
    crate::update_overlay::mark_just_updated_for_exit(
        &fallback_version,
        audio_st.playing,
        audio_st.position,
    );
    let fade_app = app.clone();
    let fade_handle = std::thread::spawn(move || {
        fade_app.state::<crate::AppState>().audio.fade_out_blocking(650);
    });
    // Let the seamless particle dissolve/evaporate finish before tearing down the app process.
    crate::update_overlay::wait_for_real_overlay_exit(std::time::Duration::from_millis(3600));
    let _ = fade_handle.join();
    state.quitting.store(true, Ordering::SeqCst);
    app.exit(0);
}

fn apply_silent_update(app: &AppHandle, path_str: &str) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let script_dir = Path::new(path_str)
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(std::env::temp_dir);
        let script_path = script_dir.join(format!("apply_update_{}.ps1", std::process::id()));
        let script = r#"
$ErrorActionPreference = 'SilentlyContinue'
$oldPid = [int]$env:TRASHEE_OLD_PID
$installer = $env:TRASHEE_INSTALLER
$exe = $env:TRASHEE_EXE
if ($oldPid -gt 0) {
  Wait-Process -Id $oldPid -Timeout 15 -ErrorAction SilentlyContinue
}
Start-Sleep -Milliseconds 500
if (Test-Path -LiteralPath $installer) {
  Start-Process -FilePath $installer -ArgumentList '/S' -Wait -PassThru | Out-Null
  Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue
}
$candidates = @(
  $exe,
  (Join-Path $env:LOCALAPPDATA 'trashee\trashee.exe'),
  (Join-Path $env:ProgramFiles 'trashee\trashee.exe')
)
foreach ($c in $candidates) {
  if ($c -and (Test-Path -LiteralPath $c)) {
    Start-Process -FilePath $c
    break
  }
}
Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
"#;
        if fs::write(&script_path, script).is_ok() {
            let exe_path = std::env::current_exe()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();
            let spawned = std::process::Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-WindowStyle",
                    "Hidden",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                ])
                .arg(&script_path)
                .env("TRASHEE_OLD_PID", std::process::id().to_string())
                .env("TRASHEE_INSTALLER", path_str)
                .env("TRASHEE_EXE", exe_path)
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .is_ok();
            if spawned {
                exit_for_update(app);
                return Ok(true);
            }
            let _ = fs::remove_file(&script_path);
        }

        if std::process::Command::new(path_str).arg("/S").spawn().is_ok() {
            exit_for_update(app);
            return Ok(true);
        }
        let _ = open::that(path_str);
        Ok(false)
    }

    #[cfg(target_os = "macos")]
    {
        let dmg = PathBuf::from(path_str);
        let dst_app = macos_target_app();
        let dst_parent = dst_app
            .parent()
            .ok_or_else(|| "Не найден каталог приложения".to_string())?;
        let pid = std::process::id();
        let mount_dir = std::env::temp_dir().join(format!("trashee_update_mnt_{pid}"));

        let _ = std::process::Command::new("hdiutil")
            .args(["detach", "-force", "-quiet"])
            .arg(&mount_dir)
            .status();
        let _ = fs::remove_dir_all(&mount_dir);
        fs::create_dir_all(&mount_dir)
            .map_err(|e| format!("Не удалось создать точку монтирования: {e}"))?;

        let mounted = std::process::Command::new("hdiutil")
            .args(["attach"])
            .arg(&dmg)
            .args(["-nobrowse", "-readonly", "-quiet", "-mountpoint"])
            .arg(&mount_dir)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

        if !mounted {
            let _ = fs::remove_dir_all(&mount_dir);
            return Err("Не удалось открыть образ обновления (.dmg)".to_string());
        }

        let src_app = find_app_in_dir(&mount_dir);
        let Some(src_app) = src_app else {
            let _ = std::process::Command::new("hdiutil")
                .args(["detach", "-force", "-quiet"])
                .arg(&mount_dir)
                .status();
            let _ = fs::remove_dir_all(&mount_dir);
            return Err("Внутри образа не найдено приложение".to_string());
        };

        let staging_app = dst_parent.join(format!(".trashee_update_staging_{pid}.app"));
        let _ = fs::remove_dir_all(&staging_app);

        let copied = std::process::Command::new("ditto")
            .arg(&src_app)
            .arg(&staging_app)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

        let _ = std::process::Command::new("hdiutil")
            .args(["detach", "-force", "-quiet"])
            .arg(&mount_dir)
            .status();
        let _ = fs::remove_dir_all(&mount_dir);

        if !copied
            || !staging_app.join("Contents/Info.plist").exists()
            || !staging_app.join("Contents/MacOS").exists()
        {
            let _ = fs::remove_dir_all(&staging_app);
            return Err(
                "Не удалось распаковать обновление в каталог приложений (проверьте права доступа)"
                    .to_string(),
            );
        }

        let _ = fs::remove_file(&dmg);

        // Wait for the old PID to exit completely before replacing and launching, so single-instance
        // does not collide with the dying process and immediately close the updated app.
        let script = r#"
pid="$1"
dst="$2"
stg="$3"
i=0
while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 150 ]; do
  sleep 0.1
  i=$((i + 1))
done
bk="${dst}.prev"
rm -rf "$bk"
if [ -e "$dst" ]; then
  mv "$dst" "$bk" || rm -rf "$dst"
fi
if mv "$stg" "$dst"; then
  rm -rf "$bk"
else
  [ -e "$bk" ] && [ ! -e "$dst" ] && mv "$bk" "$dst"
  exit 1
fi
xattr -cr "$dst" 2>/dev/null || true
sleep 0.2
open -n "$dst" >/dev/null 2>&1 || open "$dst" >/dev/null 2>&1 || true
"#;
        let spawned = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(script)
            .arg("trashee-updater")
            .arg(pid.to_string())
            .arg(&dst_app)
            .arg(&staging_app)
            .spawn()
            .is_ok();

        if !spawned {
            let _ = fs::remove_dir_all(&staging_app);
            return Err("Не удалось запустить скрипт обновления".to_string());
        }

        exit_for_update(app);
        Ok(true)
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        if let Some(appimage) = std::env::var_os("APPIMAGE") {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if let Ok(meta) = fs::metadata(path_str) {
                    let mut perms = meta.permissions();
                    perms.set_mode(0o755);
                    let _ = fs::set_permissions(path_str, perms);
                }
            }
            let pid = std::process::id();
            let target_appimage = PathBuf::from(appimage);
            let script = r#"
pid="$1"
dst="$2"
src="$3"
i=0
while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 150 ]; do
  sleep 0.1
  i=$((i + 1))
done
if cp -f "$src" "$dst" && chmod +x "$dst"; then
  rm -f "$src"
  nohup "$dst" >/dev/null 2>&1 &
fi
"#;
            let spawned = std::process::Command::new("/bin/sh")
                .arg("-c")
                .arg(script)
                .arg("trashee-updater")
                .arg(pid.to_string())
                .arg(&target_appimage)
                .arg(path_str)
                .spawn()
                .is_ok();
            if spawned {
                exit_for_update(app);
                return Ok(true);
            }
        }
        let _ = open::that(path_str);
        Ok(false)
    }
}

#[cfg(target_os = "macos")]
fn macos_target_app() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        for anc in exe.ancestors() {
            if anc.extension().and_then(|e| e.to_str()) == Some("app") {
                if !anc.to_string_lossy().starts_with("/Volumes/") {
                    return anc.to_path_buf();
                }
            }
        }
    }
    PathBuf::from("/Applications/trashee.app")
}

#[cfg(target_os = "macos")]
fn find_app_in_dir(dir: &Path) -> Option<PathBuf> {
    let preferred = dir.join("trashee.app");
    if preferred.is_dir() {
        return Some(preferred);
    }
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() && p.extension().and_then(|e| e.to_str()) == Some("app") {
            return Some(p);
        }
    }
    None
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

fn parse_checksums(text: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.splitn(2, |c: char| c.is_whitespace());
        let Some(hash) = parts.next() else { continue };
        let Some(rest) = parts.next() else { continue };
        if hash.len() != 64 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
            continue;
        }
        let raw_name = rest.trim().trim_start_matches('*');
        let file_name = raw_name.rsplit(['/', '\\']).next().unwrap_or(raw_name);
        if !file_name.is_empty() {
            map.insert(file_name.to_string(), hash.to_ascii_lowercase());
        }
    }
    map
}

fn pick_checksums_url(release: &Value) -> Option<String> {
    let assets = release.get("assets")?.as_array()?;
    for a in assets {
        let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
        if name.eq_ignore_ascii_case("SHA256SUMS.txt") {
            return a
                .get("browser_download_url")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
        }
    }
    None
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
    let mut best: Option<(i32, String, Option<String>, u64)> = None;
    for a in assets {
        let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
        if !name.ends_with(needle) || (!name.contains("rust") && !name.contains("trashee_")) {
            continue;
        }
        let mut score = 0;
        if cfg!(target_arch = "aarch64") {
            if name.contains("aarch64") || name.contains("arm64") {
                score += 10;
            } else if name.contains("universal") {
                score += 5;
            }
        } else if cfg!(target_arch = "x86_64") {
            if name.contains("x64") || name.contains("x86_64") || name.contains("amd64") {
                score += 10;
            } else if name.contains("universal") {
                score += 5;
            }
        }
        let url = a
            .get("browser_download_url")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let size = a.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
        if best.as_ref().map(|b| score > b.0).unwrap_or(true) {
            best = Some((score, name.to_string(), url, size));
        }
    }
    match best {
        Some((_, name, url, size)) => (Some(name), url, size),
        None => (None, None, 0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn compares_versions() {
        assert!(is_newer("1.3.2", "1.3.1"));
        assert!(is_newer("v1.4.0", "1.3.9"));
        assert!(!is_newer("1.3.1", "1.3.1"));
        assert!(!is_newer("1.3.0", "1.3.1"));
    }

    #[test]
    fn parses_checksums_with_prefix_and_binary_marker() {
        let txt = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef  trashee_1.3.1_aarch64.dmg\n\
                   ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef0123456789 *dist/trashee_1.3.1_x64-setup.exe\n";
        let map = parse_checksums(txt);
        assert_eq!(
            map.get("trashee_1.3.1_aarch64.dmg").map(String::as_str),
            Some("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
        );
        assert_eq!(
            map.get("trashee_1.3.1_x64-setup.exe").map(String::as_str),
            Some("abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789")
        );
    }

    #[test]
    fn picks_matching_platform_asset() {
        let release = json!({
            "assets": [
                {"name": "SHA256SUMS.txt", "size": 120, "browser_download_url": "https://example.com/SHA256SUMS.txt"},
                {"name": "trashee_1.3.1_aarch64.dmg", "size": 50, "browser_download_url": "https://example.com/arm.dmg"},
                {"name": "trashee_1.3.1_x64.dmg", "size": 52, "browser_download_url": "https://example.com/x64.dmg"},
                {"name": "trashee_1.3.1_x64-setup.exe", "size": 40, "browser_download_url": "https://example.com/win.exe"},
                {"name": "trashee_1.3.1_amd64.AppImage", "size": 60, "browser_download_url": "https://example.com/linux.AppImage"}
            ]
        });
        assert_eq!(
            pick_checksums_url(&release).as_deref(),
            Some("https://example.com/SHA256SUMS.txt")
        );
        let (name, url, _) = pick_rust_asset(&release);
        assert!(name.is_some());
        assert!(url.is_some());
    }
}
