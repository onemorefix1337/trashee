mod audio;
mod decrypt;
mod discord;
mod dsp;
mod fallback;
mod hud;
mod lyrics;
mod media_controls;
mod mini;
mod offline;
mod queue;
mod scrobble;
mod stats;
mod storage;
mod sync;
mod tray;
mod vibrancy;
mod types;
mod update;
mod update_overlay;
mod voice;
mod whisper;
mod yandex;

use audio::NativeAudioEngine;
use discord::DiscordManager;
use dsp::DspSettings;
use fallback::FallbackManager;
use media_controls::OsMediaControls;
use mini::{MiniConfig, MiniManager, MiniTrack};
use offline::OfflineLibrary;
use scrobble::{ScrobbleConfig, ScrobbleManager};
use stats::{ResumeState, StatsManager, StatsSummary};
use update::{UpdateManager, UpdateState};
use voice::{
    VoiceConfig, VoiceConfigPatch, VoiceListenResult, VoiceManager, VoiceModelState, VoiceModels,
};
use whisper::{WhisperManager, WhisperStatus};
use queue::{QueueSnapshot, ShufflePass, WaveState};
use reqwest::Client;
use souvlaki::MediaControlEvent;
use std::collections::HashSet;
use std::fs;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use storage::{
    clear_cache_place, clear_token, dir_size_and_count, downloads_dir, read_token, safe_file_name,
    save_token,
};
use sync::{PairingResult, SyncManager, SyncStatus};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tokio::sync::{oneshot, RwLock};
use types::{
    Account, AppInfo, AudioPlayerState, CacheInfo, Collection, CollectionRef, Lyrics,
    LyricsQuery, OfflineState, Pin, PlaylistInfo, PresenceInfo, Quality, Restore, SearchResults,
    Track, WaveBatch,
};
use yandex::{
    build_system_proxy_http_client, build_yandex_http_client, extract_oauth_error,
    extract_oauth_token, oauth_authorize_url, YandexMusicClient,
};

const OAUTH_WINDOW_LABEL: &str = "oauth-login";
const OAUTH_FRAGMENT_SCRIPT: &str = r#"(function(){
  var sent = false;
  function check(){
    if (sent) return;
    try {
      var h = window.location.hash || '';
      var s = window.location.search || '';
      var src = h + '&' + s;
      var mTok = src.match(/(?:^|[#&?])access_token=([^&]+)/);
      if (mTok && mTok[1]) {
        sent = true;
        window.location.replace('https://trashee-oauth.invalid/?token=' + encodeURIComponent(decodeURIComponent(mTok[1])));
        return;
      }
      var mErr = h.match(/(?:^|[#&])error=([^&]+)/);
      if (mErr && mErr[1]) {
        sent = true;
        window.location.replace('https://trashee-oauth.invalid/?' + h.replace(/^#/, ''));
      }
    } catch (_) {}
  }
  check();
  window.addEventListener('hashchange', check);
  setInterval(check, 100);
})();"#;

fn close_oauth_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(OAUTH_WINDOW_LABEL) {
        let _ = win.close();
    }
}

#[derive(Clone, Copy)]
struct WindowRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

pub struct AppState {
    http: Client,
    ext_http: Client,
    api: RwLock<Option<YandexMusicClient>>,
    login_cancelled: AtomicBool,
    login_tx: std::sync::Mutex<Option<oneshot::Sender<Result<String, String>>>>,
    close_to_tray: AtomicBool,
    pub(crate) quitting: AtomicBool,
    audio: NativeAudioEngine,
    fallback: Arc<FallbackManager>,
    offline: Arc<OfflineLibrary>,
    discord: DiscordManager,
    media: OsMediaControls,
    mini: MiniManager,
    updater: UpdateManager,
    voice: VoiceManager,
    whisper: WhisperManager,
    sync: SyncManager,
    stats: StatsManager,
    scrobble: ScrobbleManager,
    snapshot: RwLock<QueueSnapshot>,
    shuffle_pass: std::sync::Mutex<Option<ShufflePass>>,
    hud_hotkey: std::sync::Mutex<String>,
    vis_windows: std::sync::Mutex<std::collections::HashSet<String>>,
    window_maximized: AtomicBool,
    window_restore_rect: std::sync::Mutex<Option<WindowRect>>,
    window_anim_gen: AtomicU64,
}

#[derive(Clone, serde::Serialize)]
struct LikeSyncEvent {
    id: String,
    liked: bool,
}

impl AppState {
    fn set_window_visualizer(&self, label: &str, active: bool) {
        let targets: Vec<String> = {
            let mut set = self.vis_windows.lock().unwrap();
            if active {
                set.insert(label.to_string());
            } else {
                set.remove(label);
            }
            set.iter().cloned().collect()
        };
        self.audio.set_visualizer_targets(targets);
    }
    fn resolve_login(&self, res: Result<String, String>) {
        if let Some(tx) = self.login_tx.lock().unwrap().take() {
            let _ = tx.send(res);
        }
    }

    async fn require_api(&self) -> Result<YandexMusicClient, String> {
        self.api
            .read()
            .await
            .clone()
            .ok_or_else(|| "Не выполнен вход".to_string())
    }

    async fn sign_in(&self, token: String) -> Result<Account, String> {
        let client = YandexMusicClient::new(token, self.http.clone());
        let acc = client.account().await.map_err(|e| e.message)?;
        *self.api.write().await = Some(client);
        self.snapshot.write().await.account = Some(acc.clone());
        Ok(acc)
    }

    async fn refresh_crossfade_flag(&self) {
        let (len, cur, repeat, shuffle, has_wave) = {
            let snap = self.snapshot.read().await;
            (
                snap.queue.len(),
                snap.index,
                snap.repeat.clone(),
                snap.shuffle,
                snap.wave.is_some(),
            )
        };
        let can = if len == 0 || cur < 0 {
            false
        } else if has_wave || repeat == "all" || repeat == "one" {
            true
        } else if shuffle && len > 1 {
            let pass_guard = self.shuffle_pass.lock().unwrap();
            match pass_guard.as_ref() {
                Some(pass) => pass.cursor + 1 < pass.order.len(),
                None => true,
            }
        } else {
            (cur as usize) + 1 < len
        };
        self.audio.set_can_crossfade(can);
    }

    async fn play_at_index(&self, app: &AppHandle, target_idx: usize, crossfade_overlap: bool) {
        let track = {
            let mut snap = self.snapshot.write().await;
            if target_idx >= snap.queue.len() {
                return;
            }
            snap.index = target_idx as isize;
            snap.queue[target_idx].clone()
        };
        self.refresh_crossfade_flag().await;
        let _ = app.emit("player:index", target_idx);
        let artist = track
            .artists
            .iter()
            .map(|a| a.name.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        let cover_url = track
            .cover_uri
            .as_ref()
            .map(|u| format!("https://{}", u.replace("%%", "400x400")));
        let dur_sec = track.duration_ms as f64 / 1000.0;
        self.media.set_metadata(
            &track.title,
            &artist,
            track.albums.first().map(|a| a.title.as_str()),
            cover_url.as_deref(),
            dur_sec,
        );
        self.media.set_playback(true, 0.0);

        let api = self.api.read().await.clone();
        let _ = self
            .audio
            .play_track(
                app,
                api.as_ref(),
                &self.fallback,
                track.id.clone(),
                artist,
                track.title.clone(),
                track.duration_ms,
                track.available,
                crossfade_overlap,
            )
            .await;

        // Prefetch next track & refill wave in background if needed
        self.maybe_refill_wave(app).await;
    }

    async fn maybe_refill_wave(&self, app: &AppHandle) {
        let (need_refill, wave_info, last_track_id, existing_ids) = {
            let snap = self.snapshot.read().await;
            let cur = usize::try_from(snap.index).ok();
            let near_end = cur
                .map(|i| snap.queue.len().saturating_sub(i) <= 2)
                .unwrap_or(false);
            let tid = cur
                .and_then(|i| snap.queue.get(i))
                .map(|t| t.id.clone());
            let ids: HashSet<String> = snap.queue.iter().map(|t| t.id.clone()).collect();
            (near_end && snap.wave.is_some(), snap.wave.clone(), tid, ids)
        };

        if !need_refill {
            return;
        }
        let (Some(wave), Some(tid), Some(api)) = (wave_info, last_track_id, self.api.read().await.clone()) else {
            return;
        };
        if let Ok(batch) = api.wave_next(&wave.session_id, &tid).await {
            let fresh: Vec<Track> = batch
                .tracks
                .into_iter()
                .filter(|t| t.available && !existing_ids.contains(&t.id))
                .collect();
            let mut snap = self.snapshot.write().await;
            if snap.wave.as_ref().map(|w| &w.session_id) == Some(&wave.session_id) {
                snap.queue.extend(fresh);
                snap.wave = Some(WaveState {
                    session_id: wave.session_id,
                    batch_id: batch.batch_id,
                });
                let _ = app.emit("player:snapshot", snap.clone());
            }
        }
    }

    async fn advance_next(&self, app: &AppHandle, manual: bool, crossfade_overlap: bool) {
        let (len, cur, repeat, shuffle, has_wave) = {
            let snap = self.snapshot.read().await;
            (
                snap.queue.len(),
                snap.index,
                snap.repeat.clone(),
                snap.shuffle,
                snap.wave.is_some(),
            )
        };
        if len == 0 || cur < 0 {
            return;
        }
        let cur_u = cur as usize;
        let overlap = !manual && crossfade_overlap;
        if !manual && repeat == "one" {
            self.play_at_index(app, cur_u, overlap).await;
            return;
        }

        if shuffle && !has_wave && len > 1 {
            let next_idx = {
                let mut pass_guard = self.shuffle_pass.lock().unwrap();
                let pass = pass_guard.get_or_insert_with(|| ShufflePass::start(len, cur_u));
                pass.forward(len, repeat != "off")
            };
            if let Some(t) = next_idx {
                self.play_at_index(app, t, overlap).await;
            } else {
                self.audio.pause();
                self.audio.seek(0.0);
                self.media.set_playback(false, 0.0);
            }
            return;
        }

        let mut target = cur_u + 1;
        if target >= len {
            if has_wave {
                self.maybe_refill_wave(app).await;
                let new_len = self.snapshot.read().await.queue.len();
                if target >= new_len {
                    return;
                }
            } else if repeat == "off" {
                self.audio.pause();
                self.audio.seek(0.0);
                self.media.set_playback(false, 0.0);
                return;
            } else {
                target = 0;
            }
        }
        self.play_at_index(app, target, overlap).await;
    }

    async fn advance_prev(&self, app: &AppHandle) {
        let pos = self.audio.get_state().position;
        if pos > 3.0 {
            self.audio.seek(0.0);
            return;
        }
        let (len, cur, shuffle, has_wave) = {
            let snap = self.snapshot.read().await;
            (
                snap.queue.len(),
                snap.index,
                snap.shuffle,
                snap.wave.is_some(),
            )
        };
        if len == 0 || cur <= 0 {
            self.audio.seek(0.0);
            return;
        }
        if shuffle && !has_wave && len > 1 {
            let prev = self
                .shuffle_pass
                .lock()
                .unwrap()
                .as_mut()
                .and_then(|p| p.back());
            if let Some(t) = prev {
                self.play_at_index(app, t, false).await;
            } else {
                self.audio.seek(0.0);
            }
            return;
        }
        self.play_at_index(app, (cur as usize).saturating_sub(1), false)
            .await;
    }
}

#[tauri::command]
fn get_platform() -> &'static str {
    if cfg!(target_os = "windows") {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    }
}

#[tauri::command]
async fn auth_restore(state: State<'_, AppState>) -> Result<Restore, String> {
    if let Some(acc) = state.snapshot.read().await.account.clone() {
        if state.api.read().await.is_some() {
            return Ok(Restore::Ok {
                account: acc,
                offline: None,
            });
        }
    }
    let Some(token) = read_token() else {
        return Ok(Restore::Login);
    };
    for attempt in 0..3 {
        match state.sign_in(token.clone()).await {
            Ok(account) => {
                return Ok(Restore::Ok {
                    account,
                    offline: None,
                })
            }
            Err(_) if attempt < 2 => {
                tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
            }
            Err(err) => {
                if err.contains("401") || err.contains("недействителен") {
                    clear_token();
                    return Ok(Restore::Login);
                }
                if !state.offline.list().is_empty() {
                    return Ok(Restore::Ok {
                        account: Account {
                            uid: 0,
                            login: "Офлайн".to_string(),
                            has_plus: false,
                        },
                        offline: Some(true),
                    });
                }
                return Ok(Restore::Offline);
            }
        }
    }
    Ok(Restore::Offline)
}

#[tauri::command]
async fn auth_login(app: AppHandle, state: State<'_, AppState>) -> Result<Account, String> {
    state.login_cancelled.store(false, Ordering::SeqCst);
    state.resolve_login(Err("Вход перезапущен".to_string()));
    close_oauth_window(&app);

    let (tx, mut rx) = oneshot::channel::<Result<String, String>>();
    *state.login_tx.lock().unwrap() = Some(tx);

    let url_parsed: tauri::Url = oauth_authorize_url()
        .parse()
        .map_err(|e| format!("Invalid OAuth URL: {e}"))?;
    let app_nav = app.clone();
    let builder = WebviewWindowBuilder::new(
        &app,
        OAUTH_WINDOW_LABEL,
        WebviewUrl::External(url_parsed),
    )
    .title("Вход в Яндекс")
    .inner_size(480.0, 680.0)
    .min_inner_size(400.0, 520.0)
    .center()
    .incognito(true)
    .enable_clipboard_access()
    .focused(true)
    .initialization_script(OAUTH_FRAGMENT_SCRIPT)
    .on_navigation(move |url| {
        let raw = url.as_str();
        if let Some(tok) = extract_oauth_token(raw) {
            app_nav.state::<AppState>().resolve_login(Ok(tok));
            return false;
        }
        if let Some(err) = extract_oauth_error(raw) {
            app_nav.state::<AppState>().resolve_login(Err(err));
            return false;
        }
        url.host_str() != Some("trashee-oauth.invalid")
    });

    if let Err(e) = builder.build() {
        *state.login_tx.lock().unwrap() = None;
        return Err(format!("Не удалось открыть окно входа: {e}"));
    }

    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(600);
    let token_res = loop {
        tokio::select! {
            res = &mut rx => {
                break res.unwrap_or_else(|_| Err("Вход отменён".to_string()));
            }
            _ = tokio::time::sleep(std::time::Duration::from_millis(200)) => {
                if state.login_cancelled.load(Ordering::SeqCst) {
                    break Err("Вход отменён".to_string());
                }
                if tokio::time::Instant::now() >= deadline {
                    break Err("Время ожидания входа истекло".to_string());
                }
                if let Some(win) = app.get_webview_window(OAUTH_WINDOW_LABEL) {
                    if let Ok(cur_url) = win.url() {
                        let raw = cur_url.as_str();
                        if let Some(tok) = extract_oauth_token(raw) {
                            break Ok(tok);
                        }
                        if let Some(err) = extract_oauth_error(raw) {
                            break Err(err);
                        }
                    }
                } else {
                    break Err("Окно входа закрыто".to_string());
                }
            }
        }
    };

    *state.login_tx.lock().unwrap() = None;
    close_oauth_window(&app);

    let tok = token_res?;
    let _ = save_token(&tok);
    state.sign_in(tok).await
}

#[tauri::command]
async fn auth_submit_token(
    app: AppHandle,
    state: State<'_, AppState>,
    token_or_url: String,
) -> Result<Account, String> {
    let tok = extract_oauth_token(&token_or_url)
        .ok_or_else(|| "Не удалось распознать токен или ссылку после входа".to_string())?;
    let acc = state.sign_in(tok.clone()).await?;
    let _ = save_token(&tok);
    close_oauth_window(&app);
    state.resolve_login(Ok(tok));
    Ok(acc)
}

#[tauri::command]
fn auth_oauth_url() -> String {
    oauth_authorize_url()
}

#[tauri::command]
fn auth_cancel(app: AppHandle, state: State<'_, AppState>) {
    state.login_cancelled.store(true, Ordering::SeqCst);
    state.resolve_login(Err("Вход отменён".to_string()));
    close_oauth_window(&app);
}

#[tauri::command]
async fn auth_logout(state: State<'_, AppState>) -> Result<(), String> {
    *state.api.write().await = None;
    state.snapshot.write().await.account = None;
    clear_token();
    Ok(())
}

#[tauri::command]
async fn app_copy(text: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        if let Ok(mut cb) = arboard::Clipboard::new() {
            let _ = cb.set_text(text);
        }
    })
    .await;
}

#[tauri::command]
async fn app_open_external(url: String) {
    if url.starts_with("https://") || url.starts_with("http://") || url.starts_with("spotify:") {
        let _ = tauri::async_runtime::spawn_blocking(move || {
            let _ = open::that(url);
        })
        .await;
    }
}

#[tauri::command]
async fn ym_search(state: State<'_, AppState>, text: String) -> Result<Vec<Track>, String> {
    state
        .require_api()
        .await?
        .search(&text)
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn ym_search_all(state: State<'_, AppState>, text: String) -> Result<SearchResults, String> {
    state
        .require_api()
        .await?
        .search_all(&text)
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn ym_liked(state: State<'_, AppState>) -> Result<Vec<Track>, String> {
    let client = state.require_api().await?;
    match client.liked_tracks(None).await {
        Ok(tracks) => Ok(tracks),
        Err(e) => {
            if !e.is_auth_failure() {
                if let Some(saved) = state.offline.get("liked") {
                    return Ok(saved.tracks);
                }
            }
            Err(e.message)
        }
    }
}

#[tauri::command]
async fn ym_liked_ids(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    state
        .require_api()
        .await?
        .liked_ids()
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn ym_set_like(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    liked: bool,
) -> Result<(), String> {
    state
        .require_api()
        .await?
        .set_like(&id, liked)
        .await
        .map_err(|e| e.message)?;
    let _ = app.emit("player:like", LikeSyncEvent { id, liked });
    Ok(())
}

#[tauri::command]
async fn ym_set_dislike(
    state: State<'_, AppState>,
    id: String,
    disliked: bool,
) -> Result<(), String> {
    state
        .require_api()
        .await?
        .set_dislike(&id, disliked)
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn ym_lyrics(state: State<'_, AppState>, query: LyricsQuery) -> Result<Lyrics, String> {
    if let Some(saved) = state.offline.lyrics_of(&query.id) {
        if saved.source.is_some() {
            return Ok(saved);
        }
    }
    let client = state.require_api().await?;
    lyrics::resolve_lyrics(&client, &state.ext_http, &query).await
}

#[tauri::command]
fn whisper_status(state: State<'_, AppState>) -> WhisperStatus {
    state.whisper.status()
}

#[tauri::command]
async fn whisper_download_model(
    app: AppHandle,
    state: State<'_, AppState>,
    tier: String,
) -> Result<WhisperStatus, String> {
    Ok(state.whisper.download_model(&app, &state.ext_http, &tier).await)
}

#[tauri::command]
fn whisper_cancel_download(app: AppHandle, state: State<'_, AppState>, tier: String) {
    state.whisper.cancel_download(&app, &tier);
}

#[tauri::command]
fn whisper_remove_model(
    app: AppHandle,
    state: State<'_, AppState>,
    tier: String,
) -> WhisperStatus {
    state.whisper.remove_model(&app, &tier)
}

#[tauri::command]
async fn whisper_transcribe(
    app: AppHandle,
    state: State<'_, AppState>,
    track_id: String,
    tier: String,
    language: String,
    duration_sec: f64,
    force: bool,
) -> Result<Lyrics, String> {
    state
        .whisper
        .transcribe_track(&app, &track_id, &tier, &language, duration_sec, force)
        .await
}

#[tauri::command]
fn whisper_cancel(app: AppHandle, state: State<'_, AppState>) {
    state.whisper.cancel_transcription(&app);
}

#[tauri::command]
fn whisper_clear_cache(track_id: Option<String>) {
    whisper::clear_cached_lyrics(track_id.as_deref());
}

#[tauri::command]
async fn ym_similar(state: State<'_, AppState>, id: String) -> Result<Vec<Track>, String> {
    state
        .require_api()
        .await?
        .similar(&id)
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn ym_tracks(state: State<'_, AppState>, ids: Vec<String>) -> Result<Vec<Track>, String> {
    if ids.len() > 50 {
        return Err("Неверный список треков".to_string());
    }
    state
        .require_api()
        .await?
        .tracks(&ids)
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn ym_pins(state: State<'_, AppState>) -> Result<Vec<Pin>, String> {
    state
        .require_api()
        .await?
        .pins()
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn ym_playlists(state: State<'_, AppState>) -> Result<Vec<PlaylistInfo>, String> {
    state
        .require_api()
        .await?
        .playlists()
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn ym_create_playlist(
    state: State<'_, AppState>,
    title: String,
) -> Result<PlaylistInfo, String> {
    let trimmed: String = title.trim().chars().take(100).collect();
    if trimmed.is_empty() {
        return Err("У плейлиста должно быть название".to_string());
    }
    state
        .require_api()
        .await?
        .create_playlist(&trimmed)
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn ym_add_to_playlist(
    state: State<'_, AppState>,
    kind: i64,
    track_id: String,
    album_id: Option<i64>,
) -> Result<&'static str, String> {
    state
        .require_api()
        .await?
        .add_to_playlist(kind, &track_id, album_id)
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn ym_collection(
    state: State<'_, AppState>,
    col_ref: CollectionRef,
) -> Result<Collection, String> {
    let client = state.require_api().await?;
    match client.collection(&col_ref).await {
        Ok(col) => Ok(col),
        Err(e) => {
            if !e.is_auth_failure() {
                if let Some(saved) = state.offline.get(&col_ref.key()) {
                    if let Some(c) = saved.collection {
                        return Ok(c);
                    }
                }
            }
            Err(e.message)
        }
    }
}

#[tauri::command]
async fn ym_set_pin(
    state: State<'_, AppState>,
    col_ref: CollectionRef,
    pinned: bool,
) -> Result<(), String> {
    state
        .require_api()
        .await?
        .set_pin(&col_ref, pinned)
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn ym_wave_start(
    state: State<'_, AppState>,
    seed: Option<String>,
) -> Result<WaveBatch, String> {
    state
        .require_api()
        .await?
        .wave_start(seed.as_deref())
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn ym_wave_next(
    state: State<'_, AppState>,
    session_id: String,
    last_track_id: String,
) -> Result<WaveBatch, String> {
    state
        .require_api()
        .await?
        .wave_next(&session_id, &last_track_id)
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn ym_wave_feedback(
    state: State<'_, AppState>,
    session_id: String,
    batch_id: String,
    event_type: String,
    track_id: Option<String>,
    played_seconds: Option<f64>,
) -> Result<(), String> {
    if let Ok(client) = state.require_api().await {
        let _ = client
            .wave_feedback(
                &session_id,
                &batch_id,
                &event_type,
                track_id.as_deref(),
                played_seconds,
            )
            .await;
    }
    Ok(())
}

/* ---------- Native Audio Player & Queue Commands ---------- */

#[tauri::command]
async fn player_sync_queue(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, AppState>,
    queue: Vec<Track>,
    index: isize,
    shuffle: bool,
    repeat: String,
    wave: Option<WaveState>,
) -> Result<(), String> {
    let snapshot = {
        let mut snap = state.snapshot.write().await;
        let queue_changed = snap.queue.len() != queue.len()
            || snap
                .queue
                .first()
                .map(|t| &t.id)
                != queue.first().map(|t| &t.id);
        snap.queue = queue;
        snap.index = index;
        snap.shuffle = shuffle;
        snap.repeat = repeat;
        snap.wave = wave;
        if queue_changed {
            *state.shuffle_pass.lock().unwrap() = None;
        }
        snap.clone()
    };
    state.refresh_crossfade_flag().await;
    let sender = window.label();
    for label in app.webview_windows().keys() {
        if label != sender {
            let _ = app.emit_to(label, "player:snapshot", &snapshot);
        }
    }
    Ok(())
}

#[tauri::command]
async fn player_get_snapshot(state: State<'_, AppState>) -> Result<QueueSnapshot, String> {
    Ok(state.snapshot.read().await.clone())
}

#[tauri::command]
fn player_get_state(state: State<'_, AppState>) -> AudioPlayerState {
    state.audio.get_state()
}

#[tauri::command]
async fn player_play_index(
    app: AppHandle,
    state: State<'_, AppState>,
    index: usize,
) -> Result<(), String> {
    state.play_at_index(&app, index, false).await;
    Ok(())
}

#[tauri::command]
fn player_pause(state: State<'_, AppState>) {
    state.audio.pause();
    let pos = state.audio.get_state().position;
    state.media.set_playback(false, pos);
}

#[tauri::command]
fn player_resume(state: State<'_, AppState>) {
    state.audio.resume();
    let pos = state.audio.get_state().position;
    state.media.set_playback(true, pos);
}

#[tauri::command]
fn player_stop(state: State<'_, AppState>) {
    state.audio.stop();
    state.media.set_playback(false, 0.0);
}

#[tauri::command]
async fn player_next(
    app: AppHandle,
    state: State<'_, AppState>,
    manual: bool,
) -> Result<(), String> {
    state.advance_next(&app, manual, false).await;
    Ok(())
}

#[tauri::command]
async fn player_prev(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.advance_prev(&app).await;
    Ok(())
}

#[tauri::command]
fn player_seek(state: State<'_, AppState>, seconds: f64) {
    state.audio.seek(seconds);
    let playing = state.audio.get_state().playing;
    state.media.set_playback(playing, seconds);
}

#[tauri::command]
fn player_set_volume(state: State<'_, AppState>, volume: f32) {
    state.audio.set_volume(volume);
}

#[tauri::command]
fn player_set_speed(state: State<'_, AppState>, speed: f32) {
    state.audio.set_speed(speed);
}

#[tauri::command]
async fn preview_start(
    state: State<'_, AppState>,
    track_id: String,
    duration_ms: u64,
) -> Result<(), String> {
    let api = state.api.read().await.clone();
    state
        .audio
        .start_preview(api.as_ref(), &track_id, duration_ms)
        .await
}

#[tauri::command]
fn preview_stop(state: State<'_, AppState>) {
    state.audio.stop_preview();
}

#[tauri::command]
fn player_get_dsp(state: State<'_, AppState>) -> DspSettings {
    state.audio.get_dsp()
}

#[tauri::command]
fn player_set_dsp(state: State<'_, AppState>, settings: DspSettings) -> DspSettings {
    state.audio.set_dsp(settings)
}

#[tauri::command]
fn cache_get_limit(state: State<'_, AppState>) -> u64 {
    state.audio.get_cache_limit_mb()
}

#[tauri::command]
fn cache_set_limit(state: State<'_, AppState>, mb: u64) -> u64 {
    state.audio.set_cache_limit_mb(mb)
}

#[tauri::command]
async fn ym_chart(state: State<'_, AppState>) -> Result<Vec<Track>, String> {
    YandexMusicClient::fetch_public_chart(&state.http)
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn ym_wave_start_tuned(
    state: State<'_, AppState>,
    seed: Option<String>,
    mood_energy: Option<String>,
    diversity: Option<String>,
    language: Option<String>,
) -> Result<WaveBatch, String> {
    state
        .require_api()
        .await?
        .wave_start_tuned(
            seed.as_deref(),
            mood_energy.as_deref(),
            diversity.as_deref(),
            language.as_deref(),
        )
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
fn stats_record(
    state: State<'_, AppState>,
    track: Track,
    played_sec: f64,
    skipped: bool,
    hour: u8,
) {
    state.stats.record(track, played_sec, skipped, hour);
}

#[tauri::command]
fn stats_summary(state: State<'_, AppState>, days: Option<u32>) -> StatsSummary {
    state.stats.summary(days)
}

#[tauri::command]
fn stats_clear(state: State<'_, AppState>) {
    state.stats.clear();
}

#[tauri::command]
fn resume_save(state: State<'_, AppState>, resume: ResumeState) {
    state.stats.save_resume(resume);
}

#[tauri::command]
fn resume_load(state: State<'_, AppState>) -> Option<ResumeState> {
    state.stats.load_resume()
}

#[tauri::command]
fn scrobble_get_config(state: State<'_, AppState>) -> ScrobbleConfig {
    state.scrobble.get_config()
}

#[tauri::command]
fn scrobble_set_config(state: State<'_, AppState>, config: ScrobbleConfig) {
    state.scrobble.set_config(config);
}

#[tauri::command]
async fn scrobble_submit(
    state: State<'_, AppState>,
    artist: String,
    track: String,
    release: Option<String>,
) -> Result<bool, String> {
    Ok(state.scrobble.submit(artist, track, release).await)
}

#[tauri::command]
fn backup_export(state: State<'_, AppState>, app_settings: serde_json::Value) -> serde_json::Value {
    serde_json::json!({
        "version": 1,
        "exportedAt": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
        "settings": app_settings,
        "dsp": state.audio.get_dsp(),
        "hudHotkey": state.hud_hotkey.lock().unwrap().clone(),
        "cacheLimitMb": state.audio.get_cache_limit_mb(),
        "history": state.stats.export_events(),
    })
}

#[tauri::command]
fn backup_import(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    if let Some(dsp_val) = payload.get("dsp") {
        if let Ok(dsp) = serde_json::from_value::<DspSettings>(dsp_val.clone()) {
            state.audio.set_dsp(dsp);
        }
    }
    if let Some(mb) = payload.get("cacheLimitMb").and_then(|v| v.as_u64()) {
        state.audio.set_cache_limit_mb(mb);
    }
    if let Some(hk) = payload.get("hudHotkey").and_then(|v| v.as_str()) {
        let _ = hud_set_hotkey(app, state.clone(), hk.to_string());
    }
    if let Some(hist) = payload.get("history") {
        if let Ok(events) = serde_json::from_value(hist.clone()) {
            state.stats.import_events(events);
        }
    }
    Ok(payload
        .get("settings")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({})))
}

#[tauri::command]
fn sync_room_publish(state: State<'_, AppState>, room_state: serde_json::Value) -> usize {
    state.sync.publish_room(room_state)
}

#[tauri::command]
fn player_set_eq(state: State<'_, AppState>, gains: Vec<f32>) {
    state.audio.set_eq(&gains);
}

#[tauri::command]
fn player_set_visualizer_active(window: tauri::Window, state: State<'_, AppState>, active: bool) {
    state.set_window_visualizer(window.label(), active);
}

/* ---------- Settings, Cache, Fallback, Integrations ---------- */

#[tauri::command]
fn settings_set_quality(state: State<'_, AppState>, quality: Quality) {
    state.audio.set_quality(quality);
}

#[tauri::command]
fn settings_set_close_to_tray(state: State<'_, AppState>, value: bool) {
    state.close_to_tray.store(value, Ordering::SeqCst);
}

#[tauri::command]
async fn uncensored_mark(
    state: State<'_, AppState>,
    track_id: String,
    artist: String,
    title: String,
) -> Result<bool, String> {
    Ok(state
        .fallback
        .mark_as_uncensored(&track_id, &artist, &title)
        .await)
}

#[tauri::command]
fn uncensored_is(state: State<'_, AppState>, track_id: String) -> bool {
    state.fallback.is_uncensored(&track_id)
}

#[tauri::command]
fn uncensored_set_prefer(state: State<'_, AppState>, enabled: bool) {
    state.fallback.set_always_prefer(enabled);
}

#[tauri::command]
fn uncensored_get_prefer(state: State<'_, AppState>) -> bool {
    state.fallback.get_always_prefer()
}

#[tauri::command]
async fn cache_prefetch(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let api = state.api.read().await.clone();
    let _ = state.audio.prefetch_track(api.as_ref(), &id).await;
    Ok(())
}

#[tauri::command]
async fn cache_info(state: State<'_, AppState>) -> Result<CacheInfo, String> {
    let collections = state.offline.list();
    let (stream, offline, offline_tracks) = tauri::async_runtime::spawn_blocking(|| {
        let (stream, _) = dir_size_and_count("stream");
        let (offline, offline_tracks) = dir_size_and_count("offline");
        (stream, offline, offline_tracks)
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(CacheInfo {
        stream,
        offline,
        offline_tracks,
        collections,
    })
}

#[tauri::command]
async fn cache_clear_stream() {
    let _ = tauri::async_runtime::spawn_blocking(|| {
        clear_cache_place("stream");
    })
    .await;
}

#[tauri::command]
fn offline_state(state: State<'_, AppState>) -> OfflineState {
    state.offline.state()
}

#[tauri::command]
fn offline_remove(state: State<'_, AppState>, key: String) {
    state.offline.remove(&key);
}

#[tauri::command]
fn offline_remove_all(state: State<'_, AppState>) {
    state.offline.remove_all();
}

#[tauri::command]
async fn offline_save(
    app: AppHandle,
    state: State<'_, AppState>,
    target: serde_json::Value,
) -> Result<(), String> {
    let client = state.require_api().await?;
    let col = if target.as_str() == Some("liked") {
        let tracks = client.liked_tracks(None).await.map_err(|e| e.message)?;
        let cover_uri = tracks.first().and_then(|t| t.cover_uri.clone());
        Collection {
            collection_ref: CollectionRef::Playlist {
                uid: None,
                kind: None,
                uuid: Some("liked".to_string()),
                login: None,
            },
            title: "Мне нравится".to_string(),
            subtitle: "Любимые треки".to_string(),
            cover_uri,
            track_count: tracks.len(),
            tracks,
            artists: Vec::new(),
            albums: Vec::new(),
        }
    } else {
        let col_ref: CollectionRef =
            serde_json::from_value(target).map_err(|e| format!("Invalid collection ref: {e}"))?;
        client.collection(&col_ref).await.map_err(|e| e.message)?
    };
    state
        .offline
        .save_collection(&app, Some(&client), &state.audio, &state.http, col)
        .await;
    Ok(())
}

#[tauri::command]
fn offline_cancel(state: State<'_, AppState>, key: String) {
    state.offline.cancel_save(&key);
}

#[tauri::command]
async fn track_download(
    state: State<'_, AppState>,
    id: String,
    title: String,
    artists: Vec<String>,
) -> Result<String, String> {
    let api = state.api.read().await.clone();
    let cached = state.audio.prefetch_track(api.as_ref(), &id).await?;
    let ext = cached
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("mp3")
        .to_string();
    let base_name = if artists.is_empty() {
        title
    } else {
        format!("{} - {}", artists.join(", "), title)
    };
    let safe = safe_file_name(&base_name, 120);
    let target = tokio::task::spawn_blocking(move || -> Result<std::path::PathBuf, String> {
        let dl_dir = downloads_dir();
        fs::create_dir_all(&dl_dir).map_err(|e| format!("Failed to create downloads dir: {e}"))?;
        let mut target = dl_dir.join(format!("{safe}.{ext}"));
        let mut n = 2;
        while target.exists() {
            target = dl_dir.join(format!("{safe} ({n}).{ext}"));
            n += 1;
        }
        fs::copy(&cached, &target).map_err(|e| format!("Copy failed: {e}"))?;
        Ok(target)
    })
    .await
    .map_err(|e| format!("Copy task failed: {e}"))??;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
async fn app_reveal(path: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let p = std::path::PathBuf::from(&path);
        if let Some(parent) = p.parent() {
            if parent == downloads_dir() {
                let _ = open::that(parent);
            }
        }
    })
    .await;
}

#[tauri::command]
async fn discord_available() -> bool {
    tauri::async_runtime::spawn_blocking(discord::DiscordManager::check_available)
        .await
        .unwrap_or(false)
}

#[tauri::command]
fn discord_enable(state: State<'_, AppState>, on: bool) {
    state.discord.set_enabled(on);
}

#[tauri::command]
fn discord_presence(state: State<'_, AppState>, info: Option<PresenceInfo>) {
    state.discord.update(info);
}

#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        commit: "tauri-rust".to_string(),
        built_at: String::new(),
        electron: "Tauri 2".to_string(),
        chrome: "WebView".to_string(),
        node: "Rust".to_string(),
        platform: get_platform().to_string(),
        arch: std::env::consts::ARCH.to_string(),
        packaged: !cfg!(debug_assertions),
    }
}

#[tauri::command]
async fn sync_enable(
    app: AppHandle,
    state: State<'_, AppState>,
    on: bool,
) -> Result<SyncStatus, String> {
    Ok(state.sync.set_enabled(&app, on).await)
}

#[tauri::command]
fn sync_status(state: State<'_, AppState>) -> SyncStatus {
    state.sync.status()
}

#[tauri::command]
fn sync_pair(state: State<'_, AppState>) -> Option<PairingResult> {
    state.sync.start_pair()
}

#[tauri::command]
fn sync_cancel_pair(state: State<'_, AppState>) {
    state.sync.cancel_pair();
}

#[tauri::command]
fn sync_forget(app: AppHandle, state: State<'_, AppState>, device_id: String) {
    state.sync.forget(&app, &device_id);
}

#[tauri::command]
fn sync_publish(state: State<'_, AppState>, now_playing: Option<serde_json::Value>) {
    state.sync.publish_host(now_playing);
}

#[tauri::command]
fn sync_command(
    state: State<'_, AppState>,
    to: String,
    command: serde_json::Value,
) -> bool {
    state.sync.send_command(&to, command)
}

#[tauri::command]
fn sync_handoff(
    state: State<'_, AppState>,
    to: String,
    handoff: serde_json::Value,
) -> bool {
    state.sync.send_handoff(&to, handoff)
}

#[tauri::command]
fn sync_pull_from(state: State<'_, AppState>, from: String) -> bool {
    state.sync.send_pull(&from)
}

#[tauri::command]
fn mini_state(app: AppHandle, state: State<'_, AppState>, track: Option<MiniTrack>) {
    state.mini.set_track(&app, track);
}

#[tauri::command]
async fn mini_toggle(app: AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        h.state::<AppState>().mini.toggle(&h);
    });
}

#[tauri::command]
fn mini_config(state: State<'_, AppState>) -> MiniConfig {
    state.mini.config()
}

#[tauri::command]
fn mini_notch_geom(state: State<'_, AppState>) -> mini::NotchGeometry {
    state.mini.notch_geom()
}

#[tauri::command]
fn mini_last_track(state: State<'_, AppState>) -> Option<MiniTrack> {
    state.mini.last_track()
}

#[tauri::command]
async fn mini_set_look(app: AppHandle, patch: serde_json::Value) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        h.state::<AppState>().mini.set_look(&h, patch);
    });
}

#[tauri::command]
async fn mini_set_anchor(app: AppHandle, anchor: String) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        h.state::<AppState>().mini.set_anchor(&h, anchor);
    });
}

#[tauri::command]
async fn mini_command(
    app: AppHandle,
    state: State<'_, AppState>,
    command: String,
) -> Result<(), String> {
    if command == "open" {
        let h = app.clone();
        let _ = app.run_on_main_thread(move || {
            tray::show_or_recreate_main_window(&h);
        });
        return Ok(());
    }
    if app.get_webview_window(tray::MAIN_WINDOW_LABEL).is_some() {
        let _ = app.emit_to(tray::MAIN_WINDOW_LABEL, "mini:command", command);
        return Ok(());
    }
    match command.as_str() {
        "toggle" => {
            let cur = state.audio.get_state();
            if cur.playing {
                state.audio.pause();
                state.media.set_playback(false, cur.position);
            } else {
                state.audio.resume();
                state.media.set_playback(true, cur.position);
            }
        }
        "next" => state.advance_next(&app, true, false).await,
        "prev" => state.advance_prev(&app).await,
        _ => {}
    }
    Ok(())
}

#[tauri::command]
fn update_get(state: State<'_, AppState>) -> UpdateState {
    state.updater.get()
}

#[tauri::command]
async fn update_check(
    app: AppHandle,
    state: State<'_, AppState>,
    manual: bool,
) -> Result<(), String> {
    state.updater.check(&app, &state.http, manual).await;
    Ok(())
}

#[tauri::command]
async fn update_install(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.updater.install(&app, &state.http).await;
    Ok(())
}

#[tauri::command]
fn update_cancel(app: AppHandle, state: State<'_, AppState>) {
    state.updater.cancel(&app);
}

#[tauri::command]
fn update_show(app: AppHandle, state: State<'_, AppState>) {
    state.updater.show(&app);
}

#[tauri::command]
fn update_later(app: AppHandle, state: State<'_, AppState>) {
    state.updater.later(&app);
}

#[tauri::command]
fn update_skip(app: AppHandle, state: State<'_, AppState>) {
    state.updater.skip(&app);
}

#[tauri::command]
fn update_dismiss(app: AppHandle, state: State<'_, AppState>) {
    state.updater.dismiss(&app);
}

#[tauri::command]
fn update_set_auto(app: AppHandle, state: State<'_, AppState>, auto: bool) {
    state.updater.set_auto(&app, auto);
}

#[tauri::command]
fn update_open_page(state: State<'_, AppState>) {
    state.updater.open_page();
}

#[tauri::command]
fn update_reveal(state: State<'_, AppState>) {
    state.updater.reveal();
}

#[tauri::command]
fn update_open_file(state: State<'_, AppState>) {
    state.updater.open_file();
}

#[tauri::command]
fn update_quit(app: AppHandle, state: State<'_, AppState>) {
    state.quitting.store(true, Ordering::SeqCst);
    state.voice.stop(&app);
    app.exit(0);
}

#[tauri::command]
fn voice_models_get(state: State<'_, AppState>) -> VoiceModels {
    state.voice.get_models()
}

#[tauri::command]
async fn voice_download(
    app: AppHandle,
    state: State<'_, AppState>,
    kind: String,
) -> Result<VoiceModelState, String> {
    Ok(state.voice.download(&app, &state.http, &kind).await)
}

#[tauri::command]
fn voice_cancel_download(app: AppHandle, state: State<'_, AppState>, kind: String) {
    state.voice.cancel_download(&app, &kind);
}

#[tauri::command]
fn voice_remove_model(app: AppHandle, state: State<'_, AppState>, kind: String) -> VoiceModels {
    state.voice.remove_model(&app, &kind)
}

#[tauri::command]
async fn voice_listen(
    app: AppHandle,
    state: State<'_, AppState>,
    on: bool,
    config: Option<VoiceConfig>,
) -> Result<VoiceListenResult, String> {
    if !on {
        let h = app.clone();
        let _ = app.run_on_main_thread(move || {
            h.state::<AppState>().voice.stop(&h);
        });
        return Ok(VoiceListenResult {
            ok: true,
            error: None,
        });
    }

    if let Some(cfg) = config {
        state.voice.replace_config(cfg);
    }

    if app.get_webview_window(voice::VOICE_WINDOW_LABEL).is_some() {
        let cfg = state.voice.get_config();
        let _ = app.emit_to(voice::VOICE_WINDOW_LABEL, "voice:config", cfg);
        let _ = app.emit_to(
            tray::MAIN_WINDOW_LABEL,
            "voice:event",
            serde_json::json!({ "kind": "listening" }),
        );
        return Ok(VoiceListenResult {
            ok: true,
            error: None,
        });
    }

    let (tx, rx) = oneshot::channel::<Result<(), String>>();
    let h = app.clone();
    if let Err(e) = app.run_on_main_thread(move || {
        let _ = tx.send(voice::ensure_voice_window(&h));
    }) {
        return Ok(VoiceListenResult {
            ok: false,
            error: Some(format!("Не удалось открыть окно микрофона: {e}")),
        });
    }

    match rx.await {
        Ok(Ok(())) => Ok(VoiceListenResult {
            ok: true,
            error: None,
        }),
        Ok(Err(err)) => Ok(VoiceListenResult {
            ok: false,
            error: Some(err),
        }),
        Err(_) => Ok(VoiceListenResult {
            ok: false,
            error: Some("Окно микрофона не ответило".to_string()),
        }),
    }
}

#[tauri::command]
fn voice_config_set(app: AppHandle, state: State<'_, AppState>, config: VoiceConfigPatch) {
    state.voice.set_config(&app, config);
}

#[tauri::command]
fn voice_config_get(state: State<'_, AppState>) -> VoiceConfig {
    state.voice.get_config()
}

#[tauri::command]
fn voice_model_bytes(state: State<'_, AppState>) -> Result<tauri::ipc::Response, String> {
    let bytes = state.voice.read_model_bytes("speech", 0)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn voice_speaker_model_bytes(state: State<'_, AppState>) -> Result<tauri::ipc::Response, String> {
    let bytes = state.voice.read_model_bytes("speaker", 0)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn voice_speaker_runtime_bytes(state: State<'_, AppState>) -> Result<tauri::ipc::Response, String> {
    let bytes = state.voice.read_model_bytes("speaker", 1)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn voice_report(app: AppHandle, event: serde_json::Value) {
    let _ = app.emit_to(tray::MAIN_WINDOW_LABEL, "voice:event", event);
}

#[tauri::command]
fn voice_profile_get(state: State<'_, AppState>) -> Option<serde_json::Value> {
    state.voice.read_profile()
}

#[tauri::command]
fn voice_profile_save(
    state: State<'_, AppState>,
    profile: serde_json::Value,
) -> Option<serde_json::Value> {
    state.voice.save_profile(profile)
}

#[tauri::command]
fn voice_profile_delete(state: State<'_, AppState>) {
    state.voice.delete_profile();
}

#[tauri::command]
fn window_minimize(app: AppHandle) {
    if let Some(win) = app.get_webview_window(tray::MAIN_WINDOW_LABEL) {
        let _ = win.minimize();
    }
}

fn animate_window_rect(
    app: AppHandle,
    win: tauri::WebviewWindow,
    from: WindowRect,
    to: WindowRect,
    gen: u64,
    duration_ms: u64,
) {
    #[cfg(target_os = "windows")]
    {
        let _ = (from, gen, duration_ms);
        let x = to.x.round() as i32;
        let y = to.y.round() as i32;
        let w = to.w.round().max(1.0) as u32;
        let h = to.h.round().max(1.0) as u32;
        let _ = app.run_on_main_thread(move || {
            let _ = win.set_position(tauri::Position::Physical(tauri::PhysicalPosition { x, y }));
            let _ = win.set_size(tauri::Size::Physical(tauri::PhysicalSize {
                width: w,
                height: h,
            }));
        });
        return;
    }
    #[cfg(not(target_os = "windows"))]
    std::thread::spawn(move || {
        let steps = 28u32;
        let step_dur = std::time::Duration::from_millis(duration_ms / steps as u64);
        let started = std::time::Instant::now();
        let total = duration_ms as f64;
        loop {
            let still_current = app
                .try_state::<AppState>()
                .map(|s| s.window_anim_gen.load(Ordering::SeqCst) == gen)
                .unwrap_or(false);
            if !still_current {
                return;
            }
            let raw_t = (started.elapsed().as_secs_f64() * 1000.0 / total).clamp(0.0, 1.0);
            let eased = 1.0 - (1.0 - raw_t).powi(3);
            let x = (from.x + (to.x - from.x) * eased).round() as i32;
            let y = (from.y + (to.y - from.y) * eased).round() as i32;
            let w = (from.w + (to.w - from.w) * eased).round().max(1.0) as u32;
            let h = (from.h + (to.h - from.h) * eased).round().max(1.0) as u32;
            let w_clone = win.clone();
            let _ = app.run_on_main_thread(move || {
                let _ = w_clone.set_position(tauri::Position::Physical(tauri::PhysicalPosition {
                    x,
                    y,
                }));
                let _ = w_clone.set_size(tauri::Size::Physical(tauri::PhysicalSize {
                    width: w,
                    height: h,
                }));
            });
            if raw_t >= 1.0 {
                break;
            }
            std::thread::sleep(step_dur);
        }
    });
}

#[tauri::command]
fn window_toggle_maximize(app: AppHandle, state: State<'_, AppState>) -> bool {
    let Some(win) = app.get_webview_window(tray::MAIN_WINDOW_LABEL) else {
        return false;
    };
    let (Ok(cur_pos), Ok(cur_size)) = (win.outer_position(), win.outer_size()) else {
        return false;
    };
    let from = WindowRect {
        x: cur_pos.x as f64,
        y: cur_pos.y as f64,
        w: cur_size.width as f64,
        h: cur_size.height as f64,
    };
    let is_max = state.window_maximized.load(Ordering::SeqCst);
    let gen = state.window_anim_gen.fetch_add(1, Ordering::SeqCst) + 1;

    if is_max {
        let to = state
            .window_restore_rect
            .lock()
            .unwrap()
            .take()
            .unwrap_or(WindowRect {
                x: from.x + 80.0,
                y: from.y + 60.0,
                w: (from.w - 160.0).max(960.0),
                h: (from.h - 120.0).max(640.0),
            });
        state.window_maximized.store(false, Ordering::SeqCst);
        animate_window_rect(app, win, from, to, gen, 260);
        false
    } else {
        let Some(monitor) = win
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| win.primary_monitor().ok().flatten())
        else {
            let _ = win.maximize();
            state.window_maximized.store(true, Ordering::SeqCst);
            return true;
        };
        let work = monitor.work_area();
        let to = WindowRect {
            x: work.position.x as f64,
            y: work.position.y as f64,
            w: work.size.width as f64,
            h: work.size.height as f64,
        };
        *state.window_restore_rect.lock().unwrap() = Some(from);
        state.window_maximized.store(true, Ordering::SeqCst);
        animate_window_rect(app, win, from, to, gen, 280);
        true
    }
}

#[tauri::command]
fn window_is_maximized(state: State<'_, AppState>) -> bool {
    state.window_maximized.load(Ordering::SeqCst)
}

#[tauri::command]
fn window_close(app: AppHandle, state: State<'_, AppState>) {
    if state.close_to_tray.load(Ordering::SeqCst) && !state.quitting.load(Ordering::SeqCst) {
        state.audio.set_visualizer_active(false);
        state.voice.stop(&app);
        if let Some(win) = app.get_webview_window(tray::MAIN_WINDOW_LABEL) {
            let _ = win.destroy();
        }
    } else {
        state.quitting.store(true, Ordering::SeqCst);
        state.voice.stop(&app);
        app.exit(0);
    }
}

#[tauri::command]
async fn hud_toggle(app: AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        hud::toggle_hud(&h);
    });
}

#[tauri::command]
async fn hud_show(app: AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        hud::show_hud(&h);
    });
}

#[tauri::command]
async fn hud_hide(app: AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        hud::hide_hud(&h);
    });
}

#[tauri::command]
fn hud_ready(app: AppHandle) {
    hud::mark_hud_ready(&app);
}

#[tauri::command]
async fn hud_open_from_main(app: AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        hud::switch_from_main(&h);
    });
}

#[tauri::command]
async fn hud_open_main(app: AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        hud::open_main_from_hud(&h);
    });
}

#[tauri::command]
fn hud_get_hotkey(state: State<'_, AppState>) -> String {
    state.hud_hotkey.lock().unwrap().clone()
}

#[cfg(target_os = "macos")]
fn autostart_plist_path() -> Option<std::path::PathBuf> {
    directories::BaseDirs::new().map(|b| {
        b.home_dir()
            .join("Library/LaunchAgents/app.trashee.plist")
    })
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn autostart_desktop_path() -> Option<std::path::PathBuf> {
    directories::BaseDirs::new().map(|b| b.config_dir().join("autostart/trashee.desktop"))
}

const STARTUP_SOUND_MP3: &[u8] =
    include_bytes!("../../src/renderer/src/assets/sounds/startup.mp3");

#[tauri::command]
fn is_autostart_launch() -> bool {
    std::env::args().any(|a| a == "--autostart")
}

#[tauri::command]
fn ui_play_startup(volume: f32) {
    let vol = volume.clamp(0.05, 1.0);
    std::thread::spawn(move || {
        let Ok((_stream, handle)) = rodio::OutputStream::try_default() else {
            return;
        };
        let cursor = std::io::Cursor::new(STARTUP_SOUND_MP3);
        let Ok(decoder) = rodio::Decoder::new(cursor) else {
            return;
        };
        let Ok(sink) = rodio::Sink::try_new(&handle) else {
            return;
        };
        sink.set_volume(vol);
        sink.append(decoder);
        sink.sleep_until_end();
    });
}

#[tauri::command]
async fn update_start_seamless(app: AppHandle, version: String, accent: Option<[u8; 3]>) {
    let h = app.clone();
    let rgb = accent.unwrap_or([255, 132, 112]);
    let _ = app.run_on_main_thread(move || {
        update_overlay::set_pending_update_info(&version, rgb);
        update_overlay::launch_update_overlay(&h, "real", &version, rgb);
    });
}

#[tauri::command]
fn update_overlay_ready() -> Option<update_overlay::UpdateOverlayPayload> {
    update_overlay::get_pending_payload()
}

#[tauri::command]
async fn update_overlay_begin_dissolve(app: AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        update_overlay::begin_main_dissolve(&h);
    });
}

#[tauri::command]
async fn update_overlay_hide_main(app: AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        update_overlay::hide_main_for_update(&h);
    });
}

#[tauri::command]
async fn update_overlay_show_main(app: AppHandle, version: String) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        update_overlay::show_main_after_update(&h, &version);
    });
}

#[tauri::command]
async fn update_overlay_close(app: AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        update_overlay::close_update_overlay(&h);
    });
}

#[tauri::command]
fn update_consume_just_updated(app: AppHandle) -> Option<update_overlay::JustUpdatedMarker> {
    let marker = update_overlay::consume_just_updated()?;
    if marker.resume_playback {
        app.state::<AppState>().audio.set_fade_gain(0.0);
    }
    let h = app.clone();
    let v_clone = marker.version.clone();
    let accent = marker.accent;
    let _ = app.run_on_main_thread(move || {
        update_overlay::launch_update_overlay(&h, "relaunch", &v_clone, accent);
    });
    Some(marker)
}

#[tauri::command]
fn audio_fade_in(state: State<'_, AppState>, ms: Option<u64>) {
    state.audio.start_fade_in(ms.unwrap_or(1000));
}

#[tauri::command]
fn hud_set_view(view: String) {
    hud::set_last_view(&view);
}

#[tauri::command]
async fn transition_to_fullscreen(
    app: AppHandle,
    accent: Option<[u8; 3]>,
    target: Option<String>,
) {
    let h = app.clone();
    let rgb = accent.unwrap_or([255, 132, 112]);
    let _ = app.run_on_main_thread(move || {
        let view = if let Some(t) = target {
            hud::set_last_view(&t);
            hud::last_view()
        } else {
            hud::last_view()
        };
        let mode = if view == "ambient" { "to-fullscreen" } else { "to-hud" };
        update_overlay::launch_update_overlay(&h, mode, view, rgb);
    });
}

#[tauri::command]
async fn transition_to_window(
    app: AppHandle,
    accent: Option<[u8; 3]>,
    source: Option<String>,
) {
    let h = app.clone();
    let rgb = accent.unwrap_or([255, 132, 112]);
    let _ = app.run_on_main_thread(move || {
        let view = if let Some(s) = source {
            hud::set_last_view(&s);
            hud::last_view()
        } else {
            hud::last_view()
        };
        let mode = if view == "ambient" { "to-window" } else { "from-hud" };
        update_overlay::launch_update_overlay(&h, mode, view, rgb);
    });
}

#[tauri::command]
async fn transition_swap_to_hud(app: AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        update_overlay::swap_to_fullscreen_hud(&h);
    });
}

#[tauri::command]
async fn transition_begin_hud_exit(app: AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        update_overlay::begin_hud_exit(&h);
    });
}

#[tauri::command]
async fn transition_swap_to_main(app: AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        update_overlay::swap_to_main_window(&h);
    });
}

#[tauri::command]
fn autostart_get() -> bool {
    #[cfg(target_os = "macos")]
    {
        return autostart_plist_path().map(|p| p.is_file()).unwrap_or(false);
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        return std::process::Command::new("reg")
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "trashee",
            ])
            .creation_flags(0x0800_0000)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        autostart_desktop_path().map(|p| p.is_file()).unwrap_or(false)
    }
}

#[tauri::command]
fn autostart_set(enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let path = autostart_plist_path()
            .ok_or_else(|| "Не найден каталог LaunchAgents".to_string())?;
        if !enabled {
            if path.exists() {
                fs::remove_file(&path).map_err(|e| format!("Не удалось удалить автозапуск: {e}"))?;
            }
            return Ok(());
        }
        let exe = std::env::current_exe()
            .map_err(|e| format!("Не определён путь приложения: {e}"))?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Ошибка каталога: {e}"))?;
        }
        let exe_escaped = exe
            .to_string_lossy()
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        let plist = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
             <!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
             <plist version=\"1.0\">\n\
             <dict>\n\
               <key>Label</key>\n\
               <string>app.trashee</string>\n\
               <key>ProgramArguments</key>\n\
               <array>\n\
                 <string>{exe_escaped}</string>\n\
                 <string>--autostart</string>\n\
               </array>\n\
               <key>RunAtLoad</key>\n\
               <true/>\n\
             </dict>\n\
             </plist>\n"
        );
        fs::write(&path, plist).map_err(|e| format!("Не удалось записать автозапуск: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        if !enabled {
            let _ = std::process::Command::new("reg")
                .args([
                    "delete",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "trashee",
                    "/f",
                ])
                .creation_flags(0x0800_0000)
                .status();
            return Ok(());
        }
        let exe = std::env::current_exe()
            .map_err(|e| format!("Не определён путь приложения: {e}"))?;
        let val = format!("\"{}\"", exe.to_string_lossy());
        let ok = std::process::Command::new("reg")
            .args([
                "add",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "trashee",
                "/t",
                "REG_SZ",
                "/d",
                &val,
                "/f",
            ])
            .creation_flags(0x0800_0000)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        return if ok {
            Ok(())
        } else {
            Err("Не удалось записать автозапуск в реестр".to_string())
        };
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let path = autostart_desktop_path()
            .ok_or_else(|| "Не найден каталог автозапуска".to_string())?;
        if !enabled {
            if path.exists() {
                fs::remove_file(&path).map_err(|e| format!("Не удалось удалить автозапуск: {e}"))?;
            }
            return Ok(());
        }
        let exec_target = std::env::var_os("APPIMAGE")
            .map(std::path::PathBuf::from)
            .or_else(|| std::env::current_exe().ok())
            .ok_or_else(|| "Не определён путь приложения".to_string())?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Ошибка каталога: {e}"))?;
        }
        let entry = format!(
            "[Desktop Entry]\nType=Application\nName=trashee\nExec=\"{}\"\nTerminal=false\nX-GNOME-Autostart-enabled=true\n",
            exec_target.to_string_lossy()
        );
        fs::write(&path, entry).map_err(|e| format!("Не удалось сохранить .desktop: {e}"))?;
        Ok(())
    }
}

#[tauri::command]
fn hud_set_hotkey(app: AppHandle, state: State<'_, AppState>, hotkey: String) -> Result<String, String> {
    let clean = hotkey.trim().to_string();
    if clean.is_empty() {
        return Err("Пустая комбинация клавиш".to_string());
    }
    let old = state.hud_hotkey.lock().unwrap().clone();
    if old == clean {
        return Ok(clean);
    }
    let gs = app.global_shortcut();
    let _ = gs.unregister(old.as_str());
    if let Err(e) = gs.register(clean.as_str()) {
        let _ = gs.register(old.as_str());
        return Err(format!("Не удалось назначить клавишу {clean}: {e}"));
    }
    *state.hud_hotkey.lock().unwrap() = clean.clone();
    hud::save_hotkey(&clean);
    Ok(clean)
}

pub fn run() {
    let http = build_yandex_http_client();
    let ext_http = build_system_proxy_http_client();
    let offline = Arc::new(OfflineLibrary::new());
    let fallback = Arc::new(FallbackManager::new(http.clone()));

    let builder = tauri::Builder::default();
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        let h = app.clone();
        let _ = app.run_on_main_thread(move || {
            tray::show_or_recreate_main_window(&h);
        });
    }));

    let app = builder
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        let h = app.clone();
                        let _ = app.run_on_main_thread(move || {
                            hud::toggle_hud(&h);
                        });
                    }
                })
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol("trashee-media", {
            let http = http.clone();
            let offline = Arc::clone(&offline);
            move |_ctx, request, responder| {
                let uri = request.uri().clone();
                let path = uri.path().trim_start_matches('/').to_string();
                let query = uri.query().unwrap_or("").to_string();
                let host = uri.host().unwrap_or("");
                let is_cover = host == "cover" || path.starts_with("cover/");
                let decoded_path = urlencoding::decode(if path.starts_with("cover/") {
                    &path["cover/".len()..]
                } else {
                    &path
                })
                .map(|s| s.into_owned())
                .unwrap_or(path);

                let size = query
                    .split('&')
                    .find_map(|kv| kv.strip_prefix("size="))
                    .unwrap_or("400x400")
                    .to_string();

                let http = http.clone();
                let offline = Arc::clone(&offline);

                tauri::async_runtime::spawn(async move {
                    if !is_cover && !decoded_path.contains("%%") {
                        let resp = tauri::http::Response::builder()
                            .status(404)
                            .body(Vec::new())
                            .unwrap();
                        responder.respond(resp);
                        return;
                    }
                    if let Some((local_path, mime)) = offline.cover_of(&decoded_path, &size) {
                        if let Ok(Ok(bytes)) =
                            tokio::task::spawn_blocking(move || fs::read(local_path)).await
                        {
                            let resp = tauri::http::Response::builder()
                                .status(200)
                                .header("Content-Type", mime)
                                .header("Access-Control-Allow-Origin", "*")
                                .header("Cache-Control", "max-age=86400")
                                .body(bytes)
                                .unwrap();
                            responder.respond(resp);
                            return;
                        }
                    }

                    let remote_url = format!("https://{}", decoded_path.replace("%%", &size));
                    match http.get(&remote_url).send().await {
                        Ok(res) if res.status().is_success() => {
                            let ctype = res
                                .headers()
                                .get(reqwest::header::CONTENT_TYPE)
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("image/jpeg")
                                .to_string();
                            let bytes = res.bytes().await.map(|b| b.to_vec()).unwrap_or_default();
                            let resp = tauri::http::Response::builder()
                                .status(200)
                                .header("Content-Type", ctype)
                                .header("Access-Control-Allow-Origin", "*")
                                .header("Cache-Control", "max-age=86400")
                                .body(bytes)
                                .unwrap();
                            responder.respond(resp);
                        }
                        _ => {
                            let resp = tauri::http::Response::builder()
                                .status(404)
                                .body(Vec::new())
                                .unwrap();
                            responder.respond(resp);
                        }
                    }
                });
            }
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            let audio = NativeAudioEngine::new(handle.clone());

            let media_handle = handle.clone();
            let media = OsMediaControls::new(move |ev| {
                let h = media_handle.clone();
                tauri::async_runtime::spawn(async move {
                    let st = h.state::<AppState>();
                    match ev {
                        MediaControlEvent::Play => {
                            st.audio.resume();
                            st.media.set_playback(true, st.audio.get_state().position);
                        }
                        MediaControlEvent::Pause => {
                            st.audio.pause();
                            st.media.set_playback(false, st.audio.get_state().position);
                        }
                        MediaControlEvent::Toggle => {
                            let a = st.audio.get_state();
                            if a.playing {
                                st.audio.pause();
                                st.media.set_playback(false, a.position);
                            } else {
                                st.audio.resume();
                                st.media.set_playback(true, a.position);
                            }
                        }
                        MediaControlEvent::Next => st.advance_next(&h, true, false).await,
                        MediaControlEvent::Previous => st.advance_prev(&h).await,
                        _ => {}
                    }
                });
            });

            // Auto-advance queue natively in Rust when a track ends (even with WebView closed!)
            let end_handle = handle.clone();
            audio.set_ended_callback(move |early_trigger| {
                let h = end_handle.clone();
                tauri::async_runtime::spawn(async move {
                    let st = h.state::<AppState>();
                    st.advance_next(&h, false, early_trigger).await;
                });
            });

            let active_hotkey = hud::register_initial_hotkey(&handle);
            let scrobble_http = http.clone();
            let state = AppState {
                http,
                ext_http,
                api: RwLock::new(None),
                login_cancelled: AtomicBool::new(false),
                login_tx: std::sync::Mutex::new(None),
                close_to_tray: AtomicBool::new(!cfg!(target_os = "linux")),
                quitting: AtomicBool::new(false),
                audio,
                fallback,
                offline,
                discord: DiscordManager::new(),
                media,
                mini: MiniManager::new(),
                updater: UpdateManager::new(),
                voice: VoiceManager::new(),
                whisper: WhisperManager::new(),
                sync: SyncManager::new(),
                stats: StatsManager::new(),
                scrobble: ScrobbleManager::new(scrobble_http),
                snapshot: RwLock::new(QueueSnapshot::default()),
                shuffle_pass: std::sync::Mutex::new(None),
                hud_hotkey: std::sync::Mutex::new(active_hotkey),
                vis_windows: std::sync::Mutex::new(std::collections::HashSet::new()),
                window_maximized: AtomicBool::new(false),
                window_restore_rect: std::sync::Mutex::new(None),
                window_anim_gen: AtomicU64::new(0),
            };
            app.manage(state);

            // Tray icon & actions
            tray::setup_tray(&handle, |app, action| match action {
                "open" => tray::show_or_recreate_main_window(app),
                "hud" => {
                    let h = app.clone();
                    let _ = app.run_on_main_thread(move || hud::toggle_hud(&h));
                }
                "toggle" => {
                    let st = app.state::<AppState>();
                    let cur = st.audio.get_state();
                    if cur.playing {
                        st.audio.pause();
                        st.media.set_playback(false, cur.position);
                    } else {
                        st.audio.resume();
                        st.media.set_playback(true, cur.position);
                    }
                }
                "next" => {
                    let h = app.clone();
                    tauri::async_runtime::spawn(async move {
                        h.state::<AppState>().advance_next(&h, true, false).await;
                    });
                }
                "prev" => {
                    let h = app.clone();
                    tauri::async_runtime::spawn(async move {
                        h.state::<AppState>().advance_prev(&h).await;
                    });
                }
                "quit" => {
                    let st = app.state::<AppState>();
                    st.quitting.store(true, Ordering::SeqCst);
                    st.voice.stop(app);
                    st.whisper.cancel_transcription(app);
                    st.sync.stop_servers(app);
                    app.exit(0);
                }
                _ => {}
            })?;

            // Show initial window. On Windows, creating a WebviewWindow synchronously inside setup()
            // can deadlock WebView2 controller initialization ("Not Responding"); spawn it off setup().
            #[cfg(target_os = "windows")]
            {
                let h = handle.clone();
                std::thread::spawn(move || {
                    tray::show_or_recreate_main_window(&h);
                });
            }
            #[cfg(not(target_os = "windows"))]
            tray::show_or_recreate_main_window(&handle);

            // Auto-check and silently apply updates shortly after startup and periodically thereafter
            let upd_handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(4)).await;
                let mut ticker = tokio::time::interval(std::time::Duration::from_secs(2 * 60 * 60));
                loop {
                    ticker.tick().await;
                    let st = upd_handle.state::<AppState>();
                    if st.updater.get().auto {
                        st.updater.check(&upd_handle, &st.http, false).await;
                    }
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                window
                    .app_handle()
                    .state::<AppState>()
                    .set_window_visualizer(window.label(), false);
            }
            if window.label() == OAUTH_WINDOW_LABEL {
                if let WindowEvent::Destroyed = event {
                    window
                        .app_handle()
                        .state::<AppState>()
                        .resolve_login(Err("Окно входа закрыто".to_string()));
                }
            } else if window.label() == mini::MINI_WINDOW_LABEL {
                if let WindowEvent::Resized(_) = event {
                    if let Some(w) = window.app_handle().get_webview_window(mini::MINI_WINDOW_LABEL) {
                        if w.is_maximized().unwrap_or(false) {
                            let _ = w.unmaximize();
                        }
                    }
                }
                if let WindowEvent::Destroyed = event {
                    window.app_handle().state::<AppState>().mini.on_closed(window.app_handle());
                }
            } else if window.label() == tray::MAIN_WINDOW_LABEL {
                if let WindowEvent::Destroyed = event {
                    let h = window.app_handle();
                    h.state::<AppState>().voice.stop(h);
                }
                if let WindowEvent::CloseRequested { .. } = event {
                    let st = window.app_handle().state::<AppState>();
                    if st.close_to_tray.load(Ordering::SeqCst)
                        && !st.quitting.load(Ordering::SeqCst)
                    {
                        // Let the window close & unload WebView2 completely (~0 MB UI RAM!),
                        // while ExitRequested below keeps the Rust audio engine alive in tray!
                        st.set_window_visualizer(window.label(), false);
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_platform,
            vibrancy::set_sidebar_vibrancy,
            auth_restore,
            auth_login,
            auth_submit_token,
            auth_oauth_url,
            auth_cancel,
            auth_logout,
            app_copy,
            app_open_external,
            ym_search,
            ym_search_all,
            ym_liked,
            ym_liked_ids,
            ym_set_like,
            ym_set_dislike,
            ym_lyrics,
            ym_similar,
            ym_tracks,
            ym_pins,
            ym_playlists,
            ym_create_playlist,
            ym_add_to_playlist,
            ym_collection,
            ym_set_pin,
            ym_wave_start,
            ym_wave_next,
            ym_wave_feedback,
            player_sync_queue,
            player_get_snapshot,
            player_get_state,
            player_play_index,
            player_pause,
            player_resume,
            player_stop,
            player_next,
            player_prev,
            player_seek,
            player_set_volume,
            player_set_speed,
            preview_start,
            preview_stop,
            player_set_eq,
            player_set_visualizer_active,
            settings_set_quality,
            settings_set_close_to_tray,
            uncensored_mark,
            uncensored_is,
            uncensored_set_prefer,
            uncensored_get_prefer,
            cache_prefetch,
            cache_info,
            cache_clear_stream,
            offline_state,
            offline_save,
            offline_cancel,
            offline_remove,
            offline_remove_all,
            mini_state,
            mini_toggle,
            mini_config,
            mini_notch_geom,
            mini_last_track,
            mini_set_look,
            mini_set_anchor,
            mini_command,
            update_get,
            update_check,
            update_install,
            update_cancel,
            update_show,
            update_later,
            update_skip,
            update_dismiss,
            update_set_auto,
            update_open_page,
            update_reveal,
            update_open_file,
            update_quit,
            voice_models_get,
            voice_download,
            voice_cancel_download,
            voice_remove_model,
            voice_listen,
            voice_config_set,
            voice_config_get,
            voice_model_bytes,
            voice_speaker_model_bytes,
            voice_speaker_runtime_bytes,
            voice_report,
            voice_profile_get,
            voice_profile_save,
            voice_profile_delete,
            whisper_status,
            whisper_download_model,
            whisper_cancel_download,
            whisper_remove_model,
            whisper_transcribe,
            whisper_cancel,
            whisper_clear_cache,
            track_download,
            app_reveal,
            discord_available,
            discord_enable,
            discord_presence,
            app_info,
            sync_enable,
            sync_status,
            sync_pair,
            sync_cancel_pair,
            sync_forget,
            sync_publish,
            sync_command,
            sync_handoff,
            sync_pull_from,
            sync_room_publish,
            player_get_dsp,
            player_set_dsp,
            cache_get_limit,
            cache_set_limit,
            ym_chart,
            ym_wave_start_tuned,
            stats_record,
            stats_summary,
            stats_clear,
            resume_save,
            resume_load,
            scrobble_get_config,
            scrobble_set_config,
            scrobble_submit,
            backup_export,
            backup_import,
            hud_toggle,
            hud_show,
            hud_hide,
            hud_ready,
            hud_open_from_main,
            hud_open_main,
            hud_get_hotkey,
            hud_set_hotkey,
            autostart_get,
            autostart_set,
            is_autostart_launch,
            ui_play_startup,
            update_start_seamless,
            update_overlay_ready,
            update_overlay_begin_dissolve,
            update_overlay_hide_main,
            update_overlay_show_main,
            update_overlay_close,
            update_consume_just_updated,
            audio_fade_in,
            hud_set_view,
            transition_to_fullscreen,
            transition_to_window,
            transition_swap_to_hud,
            transition_begin_hud_exit,
            transition_swap_to_main,
            window_minimize,
            window_toggle_maximize,
            window_is_maximized,
            window_close,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { api, .. } = event {
            let st = app_handle.state::<AppState>();
            if st.close_to_tray.load(Ordering::SeqCst) && !st.quitting.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
    });
}
