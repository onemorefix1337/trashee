use crate::storage::{app_data_dir, find_cached_track, find_fallback_cached, safe_file_name};
use crate::types::{LyricLine, LyricWord, Lyrics, LyricsSource};
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

const HF_WHISPER_BASE: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";
const PROGRESS_STEP_BYTES: u64 = 512 * 1024;
const MIN_VALID_MODEL_BYTES: u64 = 10 * 1024 * 1024;

#[derive(Debug, Clone, Copy)]
struct TierSpec {
    id: &'static str,
    label: &'static str,
    model_file: &'static str,
    approx_bytes: u64,
    best_of: u32,
    beam_size: u32,
    max_threads: usize,
}

const TIERS: &[TierSpec] = &[
    TierSpec {
        id: "lite",
        label: "Слабый ПК",
        model_file: "ggml-base-q5_1.bin",
        approx_bytes: 59_707_625,
        best_of: 1,
        beam_size: 1,
        max_threads: 4,
    },
    TierSpec {
        id: "balanced",
        label: "Мощный ПК",
        model_file: "ggml-large-v3-turbo-q5_0.bin",
        approx_bytes: 574_041_195,
        best_of: 3,
        beam_size: 3,
        max_threads: 6,
    },
    TierSpec {
        id: "ultra",
        label: "Очень мощный ПК",
        model_file: "ggml-large-v3-q5_0.bin",
        approx_bytes: 1_081_140_203,
        best_of: 5,
        beam_size: 5,
        max_threads: 8,
    },
];

fn spec_for(tier: &str) -> Option<&'static TierSpec> {
    TIERS.iter().find(|t| t.id == tier)
}

fn tier_source(tier: &str) -> LyricsSource {
    let label = spec_for(tier).map(|s| s.label).unwrap_or("локально");
    LyricsSource {
        name: format!("Whisper · {label}"),
        url: None,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperModelState {
    pub id: String,
    pub label: String,
    pub file: String,
    pub status: String, // "missing" | "downloading" | "ready" | "error"
    pub received: u64,
    pub total: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperStatus {
    pub cli_available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cli_path: Option<String>,
    pub ffmpeg_available: bool,
    pub models: Vec<WhisperModelState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_track_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperProgressEvent {
    pub track_id: String,
    pub tier: String,
    pub status: String, // "starting" | "running" | "done" | "cancelled" | "error"
    pub lines: Vec<LyricLine>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachedTranscript {
    track_id: String,
    tier: String,
    language: String,
    created_at: u64,
    lines: Vec<LyricLine>,
}

fn whisper_root() -> PathBuf {
    let dir = app_data_dir().join("whisper");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn models_dir() -> PathBuf {
    let dir = whisper_root().join("models");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn cache_dir() -> PathBuf {
    let dir = whisper_root().join("cache");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn cache_path_for(track_id: &str) -> PathBuf {
    let key = safe_file_name(track_id, 96);
    cache_dir().join(format!("{key}.json"))
}

pub fn load_cached_lyrics(track_id: &str) -> Option<Lyrics> {
    let path = cache_path_for(track_id);
    let raw = fs::read_to_string(&path).ok()?;
    let parsed = serde_json::from_str::<CachedTranscript>(&raw).ok()?;
    if parsed.lines.is_empty() {
        return None;
    }
    Some(Lyrics {
        synced: Some(parsed.lines),
        text: None,
        source: Some(tier_source(&parsed.tier)),
        instrumental: None,
    })
}

fn save_cached_lyrics(track_id: &str, tier: &str, language: &str, lines: &[LyricLine]) {
    if lines.is_empty() {
        return;
    }
    let created_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let payload = CachedTranscript {
        track_id: track_id.to_string(),
        tier: tier.to_string(),
        language: language.to_string(),
        created_at,
        lines: lines.to_vec(),
    };
    if let Ok(json) = serde_json::to_string(&payload) {
        let _ = fs::write(cache_path_for(track_id), json);
    }
}

pub fn clear_cached_lyrics(track_id: Option<&str>) {
    if let Some(id) = track_id {
        let _ = fs::remove_file(cache_path_for(id));
        return;
    }
    if let Ok(entries) = fs::read_dir(cache_dir()) {
        for entry in entries.flatten() {
            if entry.path().is_file() {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

fn model_path(tier: &TierSpec) -> PathBuf {
    models_dir().join(tier.model_file)
}

fn is_model_ready(tier: &TierSpec) -> Option<u64> {
    let p = model_path(tier);
    let meta = fs::metadata(&p).ok()?;
    if meta.is_file() && meta.len() >= MIN_VALID_MODEL_BYTES {
        Some(meta.len())
    } else {
        None
    }
}

fn find_binary(name: &str) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    };

    // 1. User data dir
    let in_data = whisper_root().join("bin").join(&exe_name);
    if in_data.is_file() {
        return Some(in_data);
    }

    // 2. Alongside current executable or app Resources
    if let Ok(cur) = std::env::current_exe() {
        if let Some(dir) = cur.parent() {
            for rel in [
                dir.join(&exe_name),
                dir.join("bin").join(&exe_name),
                dir.join("../Resources").join(&exe_name),
            ] {
                if rel.is_file() {
                    return Some(rel);
                }
            }
        }
    }

    // 3. Common system / Homebrew paths
    #[cfg(not(windows))]
    for base in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        let p = Path::new(base).join(&exe_name);
        if p.is_file() {
            return Some(p);
        }
    }

    // 4. PATH
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let candidate = dir.join(&exe_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

pub fn find_whisper_cli() -> Option<PathBuf> {
    find_binary("whisper-cli").or_else(|| find_binary("whisper-cpp"))
}

pub fn find_ffmpeg() -> Option<PathBuf> {
    find_binary("ffmpeg")
}

pub fn find_audio_file_for_track(track_id: &str) -> Option<(PathBuf, String)> {
    for q in ["lossless", "hq", "nq"] {
        if let Some((path, ext, _)) = find_cached_track(track_id, q) {
            if path.is_file() {
                return Some((path, ext));
            }
        }
    }
    find_fallback_cached(track_id)
}

pub fn parse_timestamp_line(line: &str) -> Option<LyricLine> {
    static RE_LINE: OnceLock<Regex> = OnceLock::new();
    let re = RE_LINE.get_or_init(|| {
        Regex::new(
            r"^\s*\[(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{1,3})\s*-->\s*(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{1,3})\]\s*(.*)$",
        )
        .unwrap()
    });
    let caps = re.captures(line)?;
    let hours: f64 = caps
        .get(1)
        .and_then(|m| m.as_str().parse::<f64>().ok())
        .unwrap_or(0.0);
    let mins: f64 = caps.get(2)?.as_str().parse().ok()?;
    let secs: f64 = caps.get(3)?.as_str().parse().ok()?;
    let frac_raw = caps.get(4)?.as_str();
    let frac: f64 = format!("0.{frac_raw}").parse().unwrap_or(0.0);
    let text = caps.get(9)?.as_str().trim();
    if text.is_empty() || is_hallucination(text) {
        return None;
    }
    Some(LyricLine {
        time: hours * 3600.0 + mins * 60.0 + secs + frac,
        text: text.to_string(),
        words: None,
    })
}

pub fn is_hallucination(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return true;
    }
    // Pure bracketed annotations like [музыка], (applause), *music*
    if (trimmed.starts_with('[') && trimmed.ends_with(']'))
        || (trimmed.starts_with('(') && trimmed.ends_with(')'))
        || (trimmed.starts_with('*') && trimmed.ends_with('*'))
    {
        return true;
    }
    let has_word_char = trimmed.chars().any(|c| c.is_alphanumeric());
    if !has_word_char {
        return true;
    }
    let lower = trimmed.to_lowercase().replace('ё', "е");
    const BAD_PHRASES: &[&str] = &[
        "субтитры",
        "dimatorzok",
        "dima torzok",
        "редактор субтитров",
        "подписывайтесь на канал",
        "спасибо за просмотр",
        "продолжение следует",
        "amara.org",
        "thanks for watching",
        "thank you for watching",
        "subscribe to",
        "please subscribe",
        "музыкальная заставка",
        "динамичная музыка",
        "спокойная музыка",
        "веселая музыка",
        "грустная музыка",
        "играет музыка",
    ];
    BAD_PHRASES.iter().any(|p| lower.contains(p))
}

pub fn dedup_looping_lines(lines: Vec<LyricLine>) -> Vec<LyricLine> {
    let mut out: Vec<LyricLine> = Vec::with_capacity(lines.len());
    let mut repeat_count = 0usize;
    let mut last_norm = String::new();
    for line in lines {
        let norm = line.text.trim().to_lowercase();
        if norm == last_norm {
            repeat_count += 1;
            if repeat_count >= 3 {
                continue;
            }
        } else {
            last_norm = norm;
            repeat_count = 1;
        }
        out.push(line);
    }
    out
}

#[derive(Deserialize)]
struct WhisperJsonOutput {
    #[serde(default)]
    transcription: Vec<WhisperJsonSegment>,
}

#[derive(Deserialize)]
struct WhisperJsonSegment {
    offsets: Option<WhisperOffsets>,
    text: Option<String>,
    #[serde(default)]
    tokens: Vec<WhisperJsonToken>,
}

#[derive(Deserialize)]
struct WhisperJsonToken {
    text: Option<String>,
    offsets: Option<WhisperOffsets>,
}

#[derive(Deserialize)]
struct WhisperOffsets {
    from: i64,
    #[serde(default)]
    to: i64,
}

fn parse_whisper_words(tokens: &[WhisperJsonToken]) -> Option<Vec<LyricWord>> {
    let mut words: Vec<LyricWord> = Vec::new();
    for tok in tokens {
        let Some(raw) = tok.text.as_deref() else {
            continue;
        };
        if raw.starts_with("[_") || raw.trim().is_empty() {
            continue;
        }
        let from_s = tok.offsets.as_ref().map(|o| o.from.max(0) as f64 / 1000.0).unwrap_or(0.0);
        let to_s = tok
            .offsets
            .as_ref()
            .map(|o| o.to.max(o.from).max(0) as f64 / 1000.0)
            .unwrap_or(from_s + 0.12);
        let starts_new_word = raw.starts_with(' ') || words.is_empty();
        let piece = raw.trim();
        if piece.is_empty() {
            continue;
        }
        if starts_new_word {
            words.push(LyricWord {
                time: from_s,
                end: to_s.max(from_s + 0.06),
                text: piece.to_string(),
            });
        } else if let Some(last) = words.last_mut() {
            last.text.push_str(piece);
            last.end = last.end.max(to_s);
        }
    }
    if words.is_empty() {
        None
    } else {
        Some(words)
    }
}

fn parse_whisper_json(path: &Path) -> Vec<LyricLine> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<WhisperJsonOutput>(&raw) else {
        return Vec::new();
    };
    let mut lines = Vec::new();
    for seg in parsed.transcription {
        let Some(text) = seg.text else { continue };
        let clean = text.trim();
        if is_hallucination(clean) {
            continue;
        }
        let from_ms = seg.offsets.map(|o| o.from).unwrap_or(0).max(0);
        let words = parse_whisper_words(&seg.tokens);
        lines.push(LyricLine {
            time: (from_ms as f64) / 1000.0,
            text: clean.to_string(),
            words,
        });
    }
    dedup_looping_lines(lines)
}

fn initial_model_state(spec: &TierSpec) -> WhisperModelState {
    if let Some(bytes) = is_model_ready(spec) {
        WhisperModelState {
            id: spec.id.to_string(),
            label: spec.label.to_string(),
            file: spec.model_file.to_string(),
            status: "ready".to_string(),
            received: bytes,
            total: bytes,
            error: None,
        }
    } else {
        WhisperModelState {
            id: spec.id.to_string(),
            label: spec.label.to_string(),
            file: spec.model_file.to_string(),
            status: "missing".to_string(),
            received: 0,
            total: spec.approx_bytes,
            error: None,
        }
    }
}

pub struct WhisperManager {
    models: Mutex<Vec<WhisperModelState>>,
    cancel_download: [Arc<AtomicBool>; 3],
    active_download: [Arc<AtomicBool>; 3],
    job_gen: AtomicU64,
    active_track_id: Mutex<Option<String>>,
    active_cancel: Mutex<Option<Arc<AtomicBool>>>,
}

impl WhisperManager {
    pub fn new() -> Self {
        let models = TIERS.iter().map(initial_model_state).collect();
        Self {
            models: Mutex::new(models),
            cancel_download: [
                Arc::new(AtomicBool::new(false)),
                Arc::new(AtomicBool::new(false)),
                Arc::new(AtomicBool::new(false)),
            ],
            active_download: [
                Arc::new(AtomicBool::new(false)),
                Arc::new(AtomicBool::new(false)),
                Arc::new(AtomicBool::new(false)),
            ],
            job_gen: AtomicU64::new(0),
            active_track_id: Mutex::new(None),
            active_cancel: Mutex::new(None),
        }
    }

    fn tier_idx(tier: &str) -> Option<usize> {
        TIERS.iter().position(|t| t.id == tier)
    }

    pub fn status(&self) -> WhisperStatus {
        let cli = find_whisper_cli();
        let ffmpeg = find_ffmpeg();
        let models = self.models.lock().unwrap().clone();
        let active_track_id = self.active_track_id.lock().unwrap().clone();
        WhisperStatus {
            cli_available: cli.is_some(),
            cli_path: cli.map(|p| p.to_string_lossy().to_string()),
            ffmpeg_available: ffmpeg.is_some(),
            models,
            active_track_id,
        }
    }

    fn emit_status(&self, app: &AppHandle) {
        let _ = app.emit("whisper:status", self.status());
    }

    fn set_model_state(&self, idx: usize, state: WhisperModelState) {
        let mut models = self.models.lock().unwrap();
        if let Some(slot) = models.get_mut(idx) {
            *slot = state;
        }
    }

    pub fn cancel_download(&self, app: &AppHandle, tier: &str) {
        if let Some(idx) = Self::tier_idx(tier) {
            self.cancel_download[idx].store(true, Ordering::SeqCst);
            self.emit_status(app);
        }
    }

    pub fn remove_model(&self, app: &AppHandle, tier: &str) -> WhisperStatus {
        if let (Some(idx), Some(spec)) = (Self::tier_idx(tier), spec_for(tier)) {
            self.cancel_download[idx].store(true, Ordering::SeqCst);
            let _ = fs::remove_file(model_path(spec));
            let _ = fs::remove_file(models_dir().join(format!("{}.part", spec.model_file)));
            self.set_model_state(idx, initial_model_state(spec));
            self.emit_status(app);
        }
        self.status()
    }

    pub async fn download_model(
        &self,
        app: &AppHandle,
        _http: &Client,
        tier: &str,
    ) -> WhisperStatus {
        let (Some(idx), Some(spec)) = (Self::tier_idx(tier), spec_for(tier)) else {
            return self.status();
        };

        if let Some(bytes) = is_model_ready(spec) {
            self.set_model_state(
                idx,
                WhisperModelState {
                    id: spec.id.to_string(),
                    label: spec.label.to_string(),
                    file: spec.model_file.to_string(),
                    status: "ready".to_string(),
                    received: bytes,
                    total: bytes,
                    error: None,
                },
            );
            self.emit_status(app);
            return self.status();
        }

        if self.active_download[idx].swap(true, Ordering::SeqCst) {
            return self.status();
        }
        struct ResetFlag(Arc<AtomicBool>);
        impl Drop for ResetFlag {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst);
            }
        }
        let _guard = ResetFlag(self.active_download[idx].clone());
        let cancel_flag = self.cancel_download[idx].clone();
        cancel_flag.store(false, Ordering::SeqCst);

        // Large models (574 MB – 1.1 GB) exceed the default 90s API request timeout.
        // Use a dedicated client with system proxy support and no total body timeout.
        let dl_http = Client::builder()
            .connect_timeout(std::time::Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| Client::new());

        let dir = models_dir();
        let part = dir.join(format!("{}.part", spec.model_file));
        let target = model_path(spec);
        let url = format!("{HF_WHISPER_BASE}/{}", spec.model_file);

        let mut known_total = spec.approx_bytes;
        let max_attempts = 4usize;

        for attempt in 0..max_attempts {
            if cancel_flag.load(Ordering::SeqCst) {
                let _ = fs::remove_file(&part);
                self.set_model_state(idx, initial_model_state(spec));
                self.emit_status(app);
                return self.status();
            }

            let mut existing = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
            self.set_model_state(
                idx,
                WhisperModelState {
                    id: spec.id.to_string(),
                    label: spec.label.to_string(),
                    file: spec.model_file.to_string(),
                    status: "downloading".to_string(),
                    received: existing,
                    total: known_total,
                    error: None,
                },
            );
            self.emit_status(app);

            let mut req = dl_http.get(&url).header(
                "User-Agent",
                format!("trashee/{}", env!("CARGO_PKG_VERSION")),
            );
            if existing > 0 {
                req = req.header("Range", format!("bytes={existing}-"));
            }

            let mut resp = match req.send().await {
                Ok(r) if r.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && existing >= MIN_VALID_MODEL_BYTES => {
                    // Already fully downloaded in .part
                    break;
                }
                Ok(r) if r.status().is_success() || r.status() == reqwest::StatusCode::PARTIAL_CONTENT => r,
                Ok(r) => {
                    let code = r.status().as_u16();
                    if attempt + 1 < max_attempts && code >= 500 {
                        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                        continue;
                    }
                    self.set_model_state(
                        idx,
                        WhisperModelState {
                            id: spec.id.to_string(),
                            label: spec.label.to_string(),
                            file: spec.model_file.to_string(),
                            status: "error".to_string(),
                            received: existing,
                            total: known_total,
                            error: Some(format!("Сервер вернул {code}")),
                        },
                    );
                    self.emit_status(app);
                    return self.status();
                }
                Err(e) => {
                    if attempt + 1 < max_attempts {
                        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                        continue;
                    }
                    self.set_model_state(
                        idx,
                        WhisperModelState {
                            id: spec.id.to_string(),
                            label: spec.label.to_string(),
                            file: spec.model_file.to_string(),
                            status: "error".to_string(),
                            received: existing,
                            total: known_total,
                            error: Some(format!("Не удалось скачать модель: {e}")),
                        },
                    );
                    self.emit_status(app);
                    return self.status();
                }
            };

            let is_partial = resp.status() == reqwest::StatusCode::PARTIAL_CONTENT;
            if is_partial {
                if let Some(cr) = resp
                    .headers()
                    .get("content-range")
                    .and_then(|v| v.to_str().ok())
                {
                    if let Some(total_str) = cr.rsplit('/').next() {
                        if let Ok(parsed_total) = total_str.parse::<u64>() {
                            known_total = parsed_total;
                        }
                    }
                } else if let Some(cl) = resp.content_length() {
                    known_total = existing + cl;
                }
            } else {
                existing = 0;
                if let Some(cl) = resp.content_length() {
                    known_total = cl;
                }
            }

            let mut file = match if is_partial && existing > 0 {
                fs::OpenOptions::new().create(true).append(true).open(&part)
            } else {
                fs::File::create(&part)
            } {
                Ok(f) => f,
                Err(e) => {
                    self.set_model_state(
                        idx,
                        WhisperModelState {
                            id: spec.id.to_string(),
                            label: spec.label.to_string(),
                            file: spec.model_file.to_string(),
                            status: "error".to_string(),
                            received: existing,
                            total: known_total,
                            error: Some(format!("Ошибка записи: {e}")),
                        },
                    );
                    self.emit_status(app);
                    return self.status();
                }
            };

            let mut received: u64 = existing;
            let mut last_emit: u64 = existing;
            let mut stream_err: Option<String> = None;

            loop {
                if cancel_flag.load(Ordering::SeqCst) {
                    drop(file);
                    let _ = fs::remove_file(&part);
                    self.set_model_state(idx, initial_model_state(spec));
                    self.emit_status(app);
                    return self.status();
                }
                let next_chunk = tokio::time::timeout(
                    std::time::Duration::from_secs(45),
                    resp.chunk(),
                )
                .await;
                match next_chunk {
                    Ok(Ok(Some(chunk))) => {
                        if let Err(e) = file.write_all(&chunk) {
                            drop(file);
                            self.set_model_state(
                                idx,
                                WhisperModelState {
                                    id: spec.id.to_string(),
                                    label: spec.label.to_string(),
                                    file: spec.model_file.to_string(),
                                    status: "error".to_string(),
                                    received,
                                    total: known_total,
                                    error: Some(format!("Ошибка диска: {e}")),
                                },
                            );
                            self.emit_status(app);
                            return self.status();
                        }
                        received += chunk.len() as u64;
                        if received - last_emit >= PROGRESS_STEP_BYTES {
                            last_emit = received;
                            self.set_model_state(
                                idx,
                                WhisperModelState {
                                    id: spec.id.to_string(),
                                    label: spec.label.to_string(),
                                    file: spec.model_file.to_string(),
                                    status: "downloading".to_string(),
                                    received,
                                    total: known_total,
                                    error: None,
                                },
                            );
                            self.emit_status(app);
                        }
                    }
                    Ok(Ok(None)) => break,
                    Ok(Err(e)) => {
                        stream_err = Some(format!("Обрыв загрузки: {e}"));
                        break;
                    }
                    Err(_) => {
                        stream_err = Some("Таймаут при скачивании фрагмента модели".to_string());
                        break;
                    }
                }
            }

            let _ = file.flush();
            drop(file);

            if let Some(err_msg) = stream_err {
                if attempt + 1 < max_attempts {
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    continue;
                }
                self.set_model_state(
                    idx,
                    WhisperModelState {
                        id: spec.id.to_string(),
                        label: spec.label.to_string(),
                        file: spec.model_file.to_string(),
                        status: "error".to_string(),
                        received,
                        total: known_total,
                        error: Some(format!("{err_msg} (нажми «Скачать», чтобы докачать)")),
                    },
                );
                self.emit_status(app);
                return self.status();
            }

            if received >= known_total.max(MIN_VALID_MODEL_BYTES) {
                break;
            }
            if attempt + 1 < max_attempts {
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                continue;
            }
            self.set_model_state(
                idx,
                WhisperModelState {
                    id: spec.id.to_string(),
                    label: spec.label.to_string(),
                    file: spec.model_file.to_string(),
                    status: "error".to_string(),
                    received,
                    total: known_total,
                    error: Some("Скачана только часть файла (нажми «Скачать», чтобы докачать)".to_string()),
                },
            );
            self.emit_status(app);
            return self.status();
        }

        let final_bytes = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
        if final_bytes < MIN_VALID_MODEL_BYTES {
            let _ = fs::remove_file(&part);
            self.set_model_state(
                idx,
                WhisperModelState {
                    id: spec.id.to_string(),
                    label: spec.label.to_string(),
                    file: spec.model_file.to_string(),
                    status: "error".to_string(),
                    received: 0,
                    total: known_total,
                    error: Some("Скачан неполный файл модели".to_string()),
                },
            );
            self.emit_status(app);
            return self.status();
        }

        if let Err(e) = fs::rename(&part, &target) {
            self.set_model_state(
                idx,
                WhisperModelState {
                    id: spec.id.to_string(),
                    label: spec.label.to_string(),
                    file: spec.model_file.to_string(),
                    status: "error".to_string(),
                    received: final_bytes,
                    total: final_bytes,
                    error: Some(format!("Не удалось сохранить модель: {e}")),
                },
            );
        } else {
            self.set_model_state(
                idx,
                WhisperModelState {
                    id: spec.id.to_string(),
                    label: spec.label.to_string(),
                    file: spec.model_file.to_string(),
                    status: "ready".to_string(),
                    received: final_bytes,
                    total: final_bytes,
                    error: None,
                },
            );
        }
        self.emit_status(app);
        self.status()
    }

    pub fn cancel_transcription(&self, app: &AppHandle) {
        self.job_gen.fetch_add(1, Ordering::SeqCst);
        if let Some(flag) = self.active_cancel.lock().unwrap().take() {
            flag.store(true, Ordering::SeqCst);
        }
        if let Some(id) = self.active_track_id.lock().unwrap().take() {
            let _ = app.emit(
                "whisper:progress",
                WhisperProgressEvent {
                    track_id: id,
                    tier: String::new(),
                    status: "cancelled".to_string(),
                    lines: Vec::new(),
                    percent: None,
                    error: None,
                },
            );
        }
        self.emit_status(app);
    }

    pub async fn transcribe_track(
        &self,
        app: &AppHandle,
        track_id: &str,
        tier: &str,
        language: &str,
        duration_sec: f64,
        force: bool,
    ) -> Result<Lyrics, String> {
        let spec = spec_for(tier).ok_or_else(|| "Неизвестный режим Whisper".to_string())?;
        let cli_path = find_whisper_cli()
            .ok_or_else(|| "Не найден whisper-cli (на macOS: brew install whisper-cpp)".to_string())?;
        let mpath = model_path(spec);
        if is_model_ready(spec).is_none() {
            return Err(format!("Модель «{}» ещё не скачана", spec.label));
        }

        if !force {
            if let Some(cached) = load_cached_lyrics(track_id) {
                return Ok(cached);
            }
        }

        let (audio_path, ext) = find_audio_file_for_track(track_id).ok_or_else(|| {
            "Аудиофайл трека ещё не в кеше — начните воспроизведение и повторите".to_string()
        })?;

        // Cancel previous job if any
        if let Some(prev) = self.active_cancel.lock().unwrap().take() {
            prev.store(true, Ordering::SeqCst);
        }
        let my_gen = self.job_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let cancel_flag = Arc::new(AtomicBool::new(false));
        *self.active_cancel.lock().unwrap() = Some(cancel_flag.clone());
        *self.active_track_id.lock().unwrap() = Some(track_id.to_string());
        self.emit_status(app);

        let emit_progress = |status: &str, lines: &[LyricLine], percent: Option<u8>, error: Option<String>| {
            let _ = app.emit(
                "whisper:progress",
                WhisperProgressEvent {
                    track_id: track_id.to_string(),
                    tier: spec.id.to_string(),
                    status: status.to_string(),
                    lines: lines.to_vec(),
                    percent,
                    error,
                },
            );
        };

        emit_progress("starting", &[], Some(0), None);

        // Convert formats that whisper-cli doesn't read natively (m4a, aac, webm, opus)
        let tmp_dir = whisper_root().join("tmp");
        let _ = fs::create_dir_all(&tmp_dir);
        let stamp = format!("{}_{}", safe_file_name(track_id, 32), my_gen);
        let mut temp_wav: Option<PathBuf> = None;
        let lower_ext = ext.to_lowercase();
        let input_for_whisper: PathBuf = if matches!(lower_ext.as_str(), "flac" | "mp3" | "ogg" | "wav") {
            audio_path
        } else {
            let ffmpeg = find_ffmpeg().ok_or_else(|| {
                format!("Формат .{lower_ext} требует ffmpeg для декодирования (brew install ffmpeg)")
            })?;
            let wav_path = tmp_dir.join(format!("{stamp}.wav"));
            let status = Command::new(&ffmpeg)
                .args([
                    "-y",
                    "-loglevel",
                    "error",
                    "-i",
                    audio_path.to_string_lossy().as_ref(),
                    "-ar",
                    "16000",
                    "-ac",
                    "1",
                    "-c:a",
                    "pcm_s16le",
                    wav_path.to_string_lossy().as_ref(),
                ])
                .status()
                .await
                .map_err(|e| format!("Ошибка запуска ffmpeg: {e}"))?;
            if !status.success() {
                return Err("Не удалось декодировать трек через ffmpeg".to_string());
            }
            temp_wav = Some(wav_path.clone());
            wav_path
        };

        let out_prefix = tmp_dir.join(format!("{stamp}_out"));
        let json_out = tmp_dir.join(format!("{stamp}_out.json"));
        let lang = match language {
            "ru" | "en" | "auto" => language,
            _ => "auto",
        };
        let cpu_cores = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4);
        let threads = cpu_cores.min(spec.max_threads).max(2);

        let mut cmd = Command::new(&cli_path);
        cmd.arg("-m")
            .arg(&mpath)
            .arg("-f")
            .arg(&input_for_whisper)
            .arg("-l")
            .arg(lang)
            .arg("-t")
            .arg(threads.to_string())
            .arg("-bo")
            .arg(spec.best_of.to_string())
            .arg("-bs")
            .arg(spec.beam_size.to_string())
            .arg("-mc")
            .arg("0")
            .arg("-nth")
            .arg("0.65")
            .arg("-sns")
            .arg("-ojf")
            .arg("-of")
            .arg(&out_prefix)
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                if let Some(w) = temp_wav {
                    let _ = fs::remove_file(w);
                }
                self.finish_job(app, my_gen);
                let msg = format!("Ошибка запуска whisper-cli: {e}");
                emit_progress("error", &[], None, Some(msg.clone()));
                return Err(msg);
            }
        };

        let stdout = child.stdout.take();
        let mut collected: Vec<LyricLine> = Vec::new();
        let mut cancelled = false;

        if let Some(stdout) = stdout {
            let mut reader = BufReader::new(stdout).lines();
            loop {
                tokio::select! {
                    _ = tokio::time::sleep(std::time::Duration::from_millis(120)) => {
                        if cancel_flag.load(Ordering::SeqCst) || self.job_gen.load(Ordering::SeqCst) != my_gen {
                            cancelled = true;
                            let _ = child.kill().await;
                            break;
                        }
                    }
                    line_res = reader.next_line() => {
                        match line_res {
                            Ok(Some(raw)) => {
                                if cancel_flag.load(Ordering::SeqCst) || self.job_gen.load(Ordering::SeqCst) != my_gen {
                                    cancelled = true;
                                    let _ = child.kill().await;
                                    break;
                                }
                                if let Some(parsed) = parse_timestamp_line(&raw) {
                                    collected.push(parsed);
                                    let deduped = dedup_looping_lines(collected.clone());
                                    let pct = if duration_sec > 1.0 {
                                        let last_t = deduped.last().map(|l| l.time).unwrap_or(0.0);
                                        Some(((last_t / duration_sec) * 98.0).clamp(1.0, 98.0) as u8)
                                    } else {
                                        None
                                    };
                                    emit_progress("running", &deduped, pct, None);
                                }
                            }
                            Ok(None) => break,
                            Err(_) => break,
                        }
                    }
                }
            }
        }

        let wait_res = if cancelled {
            None
        } else {
            child.wait().await.ok()
        };

        if cancelled || self.job_gen.load(Ordering::SeqCst) != my_gen {
            if let Some(w) = temp_wav {
                let _ = fs::remove_file(w);
            }
            let _ = fs::remove_file(&json_out);
            self.finish_job(app, my_gen);
            emit_progress("cancelled", &[], None, None);
            return Err("Отменено".to_string());
        }

        let json_lines = parse_whisper_json(&json_out);
        let final_lines = if !json_lines.is_empty() {
            json_lines
        } else {
            dedup_looping_lines(collected)
        };

        if let Some(w) = temp_wav {
            let _ = fs::remove_file(w);
        }
        let _ = fs::remove_file(&json_out);
        self.finish_job(app, my_gen);

        let ok = wait_res.is_some_and(|s| s.success());
        if !ok && final_lines.is_empty() {
            let msg = "Whisper не смог распознать текст трека".to_string();
            emit_progress("error", &[], None, Some(msg.clone()));
            return Err(msg);
        }

        if final_lines.is_empty() {
            emit_progress("done", &[], Some(100), None);
            return Ok(Lyrics {
                synced: None,
                text: None,
                source: Some(tier_source(spec.id)),
                instrumental: Some(true),
            });
        }

        save_cached_lyrics(track_id, spec.id, lang, &final_lines);
        emit_progress("done", &final_lines, Some(100), None);
        Ok(Lyrics {
            synced: Some(final_lines),
            text: None,
            source: Some(tier_source(spec.id)),
            instrumental: None,
        })
    }

    fn finish_job(&self, app: &AppHandle, my_gen: u64) {
        if self.job_gen.load(Ordering::SeqCst) == my_gen {
            *self.active_track_id.lock().unwrap() = None;
            *self.active_cancel.lock().unwrap() = None;
            self.emit_status(app);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_whisper_stdout_timestamp_lines() {
        let line = "[00:01:12.340 --> 00:01:15.800]   Привет, мой мир";
        let parsed = parse_timestamp_line(line).expect("should parse");
        assert!((parsed.time - 72.34).abs() < 1e-3);
        assert_eq!(parsed.text, "Привет, мой мир");
    }

    #[test]
    fn filters_hallucinations_and_tags() {
        assert!(is_hallucination("[музыка]"));
        assert!(is_hallucination("(applause)"));
        assert!(is_hallucination("Субтитры сделал DimaTorzok"));
        assert!(is_hallucination("Thanks for watching!"));
        assert!(is_hallucination("..."));
        assert!(!is_hallucination("Я иду домой по ночной улице"));
    }

    #[test]
    fn deduplicates_runaway_loops_but_keeps_double_chorus() {
        let mk = |t: f64, s: &str| LyricLine {
            time: t,
            text: s.to_string(),
            words: None,
        };
        let input = vec![
            mk(1.0, "Припев"),
            mk(2.0, "Припев"),
            mk(3.0, "Припев"),
            mk(4.0, "Припев"),
            mk(5.0, "Куплет"),
        ];
        let out = dedup_looping_lines(input);
        assert_eq!(out.len(), 3);
        assert_eq!(out[2].text, "Куплет");
    }
}
