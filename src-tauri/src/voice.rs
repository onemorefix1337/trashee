use crate::storage::app_data_dir;
use crate::tray::MAIN_WINDOW_LABEL;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

pub const VOICE_WINDOW_LABEL: &str = "voice";
const PROGRESS_STEP_BYTES: u64 = 256 * 1024;
const RELEASES: &str = "https://github.com/onemorefix1337/trashee/releases/download";

#[derive(Debug, Clone, Copy)]
struct ModelSpec {
    file: &'static str,
    tag: &'static str,
    sha256: &'static str,
    size: u64,
}

const SPEECH_SPECS: &[ModelSpec] = &[ModelSpec {
    file: "vosk-model-small-ru-0.22.tar.gz",
    tag: "model-vosk-ru-1",
    sha256: "a3f6acdba1d36cdf492c382a34a8b8adddcb61b9da3409e1e60c67fbb901c049",
    size: 46_224_314,
}];

const SPEAKER_SPECS: &[ModelSpec] = &[
    ModelSpec {
        file: "wespeaker_en_voxceleb_resnet34.onnx",
        tag: "model-speaker-1",
        sha256: "5ef208a9da1453335308a6b6f4e6dfbd7e183a38b604de0a57664f45d257fe94",
        size: 26_534_365,
    },
    ModelSpec {
        file: "ort-wasm-simd-threaded-1.30.0.wasm",
        tag: "model-speaker-1",
        sha256: "3398c10d07d229bd91b364548e130e0e51a8e5704b88c7c083ebbeb78842dee2",
        size: 14_239_897,
    },
];

fn specs_for(kind: &str) -> Option<&'static [ModelSpec]> {
    match kind {
        "speech" => Some(SPEECH_SPECS),
        "speaker" => Some(SPEAKER_SPECS),
        _ => None,
    }
}

fn total_size_for(kind: &str) -> u64 {
    specs_for(kind)
        .map(|specs| specs.iter().map(|s| s.size).sum())
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceModelState {
    pub status: String,
    pub received: u64,
    pub total: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceModels {
    pub speech: VoiceModelState,
    pub speaker: VoiceModelState,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceConfig {
    pub mode: String,
    pub sensitivity: f64,
    pub noise_suppression: bool,
    pub check_speaker: bool,
}

impl Default for VoiceConfig {
    fn default() -> Self {
        Self {
            mode: "listen".to_string(),
            sensitivity: 50.0,
            noise_suppression: true,
            check_speaker: false,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceConfigPatch {
    pub mode: Option<String>,
    pub sensitivity: Option<f64>,
    pub noise_suppression: Option<bool>,
    pub check_speaker: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceListenResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub struct VoiceManager {
    models: Mutex<VoiceModels>,
    config: Mutex<VoiceConfig>,
    cancel_speech: Arc<AtomicBool>,
    cancel_speaker: Arc<AtomicBool>,
    downloading_speech: Arc<AtomicBool>,
    downloading_speaker: Arc<AtomicBool>,
    voice_dir: PathBuf,
}

impl VoiceManager {
    pub fn new() -> Self {
        let voice_dir = app_data_dir().join("voice");
        cleanup_partials(&voice_dir.join("speech"));
        cleanup_partials(&voice_dir.join("speaker"));

        let speech = initial_state(&voice_dir, "speech");
        let speaker = initial_state(&voice_dir, "speaker");

        Self {
            models: Mutex::new(VoiceModels { speech, speaker }),
            config: Mutex::new(VoiceConfig::default()),
            cancel_speech: Arc::new(AtomicBool::new(false)),
            cancel_speaker: Arc::new(AtomicBool::new(false)),
            downloading_speech: Arc::new(AtomicBool::new(false)),
            downloading_speaker: Arc::new(AtomicBool::new(false)),
            voice_dir,
        }
    }

    pub fn get_models(&self) -> VoiceModels {
        self.models.lock().unwrap().clone()
    }

    fn emit_models(&self, app: &AppHandle) {
        let snapshot = self.get_models();
        let _ = app.emit_to(MAIN_WINDOW_LABEL, "voice:models", snapshot);
    }

    fn set_kind_state(&self, kind: &str, state: VoiceModelState) {
        let mut models = self.models.lock().unwrap();
        match kind {
            "speech" => models.speech = state,
            "speaker" => models.speaker = state,
            _ => {}
        }
    }

    fn get_kind_state(&self, kind: &str) -> VoiceModelState {
        let models = self.models.lock().unwrap();
        match kind {
            "speech" => models.speech.clone(),
            "speaker" => models.speaker.clone(),
            _ => VoiceModelState {
                status: "error".to_string(),
                received: 0,
                total: 0,
                error: Some("Неизвестная модель".to_string()),
            },
        }
    }

    fn kind_flags(&self, kind: &str) -> Option<(Arc<AtomicBool>, Arc<AtomicBool>)> {
        match kind {
            "speech" => Some((self.cancel_speech.clone(), self.downloading_speech.clone())),
            "speaker" => Some((self.cancel_speaker.clone(), self.downloading_speaker.clone())),
            _ => None,
        }
    }

    pub async fn download(&self, app: &AppHandle, http: &Client, kind: &str) -> VoiceModelState {
        let Some(specs) = specs_for(kind) else {
            return VoiceModelState {
                status: "error".to_string(),
                received: 0,
                total: 0,
                error: Some("Неизвестная модель".to_string()),
            };
        };
        let Some((cancel_flag, active_flag)) = self.kind_flags(kind) else {
            return self.get_kind_state(kind);
        };

        if kind_is_ready(&self.voice_dir, kind) {
            let total = total_size_for(kind);
            let ready = VoiceModelState {
                status: "ready".to_string(),
                received: total,
                total,
                error: None,
            };
            self.set_kind_state(kind, ready.clone());
            self.emit_models(app);
            return ready;
        }

        if active_flag.swap(true, Ordering::SeqCst) {
            return self.get_kind_state(kind);
        }
        struct ActiveReset(Arc<AtomicBool>);
        impl Drop for ActiveReset {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst);
            }
        }
        let _guard = ActiveReset(active_flag);

        cancel_flag.store(false, Ordering::SeqCst);
        let total_all = total_size_for(kind);
        let dir = self.voice_dir.join(kind);
        let _ = fs::create_dir_all(&dir);

        self.set_kind_state(
            kind,
            VoiceModelState {
                status: "downloading".to_string(),
                received: 0,
                total: total_all,
                error: None,
            },
        );
        self.emit_models(app);

        let mut base_received: u64 = 0;

        for spec in specs {
            if cancel_flag.load(Ordering::SeqCst) {
                return self.finish_cancelled(app, kind, total_all);
            }

            let target = dir.join(spec.file);
            if target.is_file()
                && fs::metadata(&target).map(|m| m.len() == spec.size).unwrap_or(false)
            {
                base_received += spec.size;
                continue;
            }

            let part = dir.join(format!("{}.part", spec.file));
            let _ = fs::remove_file(&part);
            let url = format!("{RELEASES}/{}/{}", spec.tag, spec.file);

            let mut resp = match http.get(&url).header("User-Agent", "trashee-voice").send().await {
                Ok(r) if r.status().is_success() => r,
                Ok(r) => {
                    return self.finish_error(
                        app,
                        kind,
                        total_all,
                        format!("Сервер вернул {}", r.status()),
                    );
                }
                Err(e) => {
                    return self.finish_error(app, kind, total_all, format!("Ошибка сети: {e}"));
                }
            };

            let mut out = match fs::File::create(&part) {
                Ok(f) => f,
                Err(e) => {
                    return self.finish_error(
                        app,
                        kind,
                        total_all,
                        format!("Не удалось сохранить файл: {e}"),
                    );
                }
            };

            let mut hasher = Sha256::new();
            let mut file_received: u64 = 0;
            let mut last_emit: u64 = base_received;

            loop {
                if cancel_flag.load(Ordering::SeqCst) {
                    drop(out);
                    let _ = fs::remove_file(&part);
                    return self.finish_cancelled(app, kind, total_all);
                }
                match resp.chunk().await {
                    Ok(Some(chunk)) => {
                        if let Err(e) = out.write_all(&chunk) {
                            drop(out);
                            let _ = fs::remove_file(&part);
                            return self.finish_error(
                                app,
                                kind,
                                total_all,
                                format!("Ошибка записи: {e}"),
                            );
                        }
                        hasher.update(&chunk);
                        file_received += chunk.len() as u64;
                        let combined = base_received + file_received;
                        if combined.saturating_sub(last_emit) >= PROGRESS_STEP_BYTES {
                            last_emit = combined;
                            self.set_kind_state(
                                kind,
                                VoiceModelState {
                                    status: "downloading".to_string(),
                                    received: combined,
                                    total: total_all,
                                    error: None,
                                },
                            );
                            self.emit_models(app);
                        }
                    }
                    Ok(None) => break,
                    Err(e) => {
                        drop(out);
                        let _ = fs::remove_file(&part);
                        return self.finish_error(
                            app,
                            kind,
                            total_all,
                            format!("Ошибка скачивания: {e}"),
                        );
                    }
                }
            }

            if let Err(e) = out.flush() {
                drop(out);
                let _ = fs::remove_file(&part);
                return self.finish_error(app, kind, total_all, format!("Ошибка записи: {e}"));
            }
            drop(out);

            let actual = hex::encode(hasher.finalize());
            if actual != spec.sha256 {
                let _ = fs::remove_file(&part);
                return self.finish_error(
                    app,
                    kind,
                    total_all,
                    "Контрольная сумма модели не совпала".to_string(),
                );
            }

            if fs::rename(&part, &target).is_err() {
                if let Err(e) = fs::copy(&part, &target).map(|_| {
                    let _ = fs::remove_file(&part);
                }) {
                    let _ = fs::remove_file(&part);
                    return self.finish_error(
                        app,
                        kind,
                        total_all,
                        format!("Не удалось переместить модель: {e}"),
                    );
                }
            }

            base_received += file_received;
        }

        let ready = VoiceModelState {
            status: "ready".to_string(),
            received: total_all,
            total: total_all,
            error: None,
        };
        self.set_kind_state(kind, ready.clone());
        self.emit_models(app);
        ready
    }

    fn finish_cancelled(&self, app: &AppHandle, kind: &str, total: u64) -> VoiceModelState {
        let missing = VoiceModelState {
            status: "missing".to_string(),
            received: 0,
            total,
            error: None,
        };
        self.set_kind_state(kind, missing.clone());
        self.emit_models(app);
        missing
    }

    fn finish_error(
        &self,
        app: &AppHandle,
        kind: &str,
        total: u64,
        message: String,
    ) -> VoiceModelState {
        let err = VoiceModelState {
            status: "error".to_string(),
            received: 0,
            total,
            error: Some(message),
        };
        self.set_kind_state(kind, err.clone());
        self.emit_models(app);
        err
    }

    pub fn cancel_download(&self, app: &AppHandle, kind: &str) {
        if let Some((cancel_flag, _)) = self.kind_flags(kind) {
            cancel_flag.store(true, Ordering::SeqCst);
        }
        let total = total_size_for(kind);
        self.set_kind_state(
            kind,
            VoiceModelState {
                status: "missing".to_string(),
                received: 0,
                total,
                error: None,
            },
        );
        self.emit_models(app);
    }

    pub fn remove_model(&self, app: &AppHandle, kind: &str) -> VoiceModels {
        if let Some((cancel_flag, _)) = self.kind_flags(kind) {
            cancel_flag.store(true, Ordering::SeqCst);
        }
        if kind == "speech" || kind == "speaker" {
            let _ = fs::remove_dir_all(self.voice_dir.join(kind));
            self.set_kind_state(
                kind,
                VoiceModelState {
                    status: "missing".to_string(),
                    received: 0,
                    total: total_size_for(kind),
                    error: None,
                },
            );
            self.emit_models(app);
        }
        self.get_models()
    }

    pub fn set_config(&self, app: &AppHandle, patch: VoiceConfigPatch) {
        let updated = {
            let mut cfg = self.config.lock().unwrap();
            if let Some(m) = patch.mode {
                cfg.mode = m;
            }
            if let Some(s) = patch.sensitivity {
                cfg.sensitivity = s;
            }
            if let Some(n) = patch.noise_suppression {
                cfg.noise_suppression = n;
            }
            if let Some(c) = patch.check_speaker {
                cfg.check_speaker = c;
            }
            cfg.clone()
        };
        let _ = app.emit_to(VOICE_WINDOW_LABEL, "voice:config", updated);
    }

    pub fn get_config(&self) -> VoiceConfig {
        self.config.lock().unwrap().clone()
    }

    pub fn replace_config(&self, cfg: VoiceConfig) {
        *self.config.lock().unwrap() = cfg;
    }

    pub fn read_model_bytes(&self, kind: &str, index: usize) -> Result<Vec<u8>, String> {
        let specs = specs_for(kind).ok_or_else(|| "Неизвестная модель".to_string())?;
        let spec = specs
            .get(index)
            .ok_or_else(|| "Файл модели не найден".to_string())?;
        let path = self.voice_dir.join(kind).join(spec.file);
        fs::read(&path).map_err(|e| format!("Модель не найдена: {e}"))
    }

    pub fn profile_path(&self) -> PathBuf {
        self.voice_dir.join("profile.json")
    }

    pub fn read_profile(&self) -> Option<Value> {
        let raw = fs::read_to_string(self.profile_path()).ok()?;
        serde_json::from_str(&raw).ok()
    }

    pub fn save_profile(&self, profile: Value) -> Option<Value> {
        let _ = fs::create_dir_all(&self.voice_dir);
        if let Ok(json) = serde_json::to_string(&profile) {
            if fs::write(self.profile_path(), json).is_ok() {
                return Some(profile);
            }
        }
        None
    }

    pub fn delete_profile(&self) {
        let _ = fs::remove_file(self.profile_path());
    }

    pub fn stop(&self, app: &AppHandle) {
        if let Some(win) = app.get_webview_window(VOICE_WINDOW_LABEL) {
            let _ = win.destroy();
        }
    }
}

pub fn ensure_voice_window(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(VOICE_WINDOW_LABEL) {
        let _ = win;
        return Ok(());
    }

    let builder = WebviewWindowBuilder::new(
        app,
        VOICE_WINDOW_LABEL,
        WebviewUrl::App("voice.html".into()),
    )
    .title("trashee voice")
    .visible(false)
    .skip_taskbar(true)
    .decorations(false)
    .resizable(false)
    .inner_size(160.0, 120.0)
    .browser_accelerator_keys(false)
    .zoom_hotkeys_enabled(false)
    .disable_drag_drop_handler();

    #[cfg(target_os = "macos")]
    let builder = builder.allow_link_preview(false);

    builder
        .build()
        .map(|win| crate::tray::harden_webview(&win))
        .map_err(|e| format!("Не удалось запустить окно микрофона: {e}"))
}

fn kind_is_ready(voice_dir: &Path, kind: &str) -> bool {
    let Some(specs) = specs_for(kind) else {
        return false;
    };
    let dir = voice_dir.join(kind);
    specs
        .iter()
        .all(|s| dir.join(s.file).is_file() && fs::metadata(dir.join(s.file)).map(|m| m.len() > 0).unwrap_or(false))
}

fn initial_state(voice_dir: &Path, kind: &str) -> VoiceModelState {
    let total = total_size_for(kind);
    if kind_is_ready(voice_dir, kind) {
        VoiceModelState {
            status: "ready".to_string(),
            received: total,
            total,
            error: None,
        }
    } else {
        VoiceModelState {
            status: "missing".to_string(),
            received: 0,
            total,
            error: None,
        }
    }
}

fn cleanup_partials(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("part") {
            let _ = fs::remove_file(path);
        }
    }
}
