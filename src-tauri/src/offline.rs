use crate::audio::NativeAudioEngine;
use crate::lyrics::resolve_lyrics;
use crate::storage::app_data_dir;
use crate::types::{Collection, Lyrics, LyricsQuery, OfflineProgress, OfflineState, SavedInfo, Track};
use crate::yandex::YandexMusicClient;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedCollection {
    pub key: String,
    pub title: String,
    pub subtitle: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_uri: Option<String>,
    pub saved_at: u64,
    pub tracks: Vec<Track>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collection: Option<Collection>,
}

pub struct OfflineLibrary {
    dir: PathBuf,
    saved: RwLock<HashMap<String, SavedCollection>>,
    running: RwLock<HashMap<String, OfflineProgress>>,
    cancels: RwLock<HashMap<String, Arc<AtomicBool>>>,
}

impl OfflineLibrary {
    pub fn new() -> Self {
        let dir = app_data_dir().join("offline-meta");
        let _ = fs::create_dir_all(dir.join("covers"));
        let _ = fs::create_dir_all(dir.join("lyrics"));
        let saved: HashMap<String, SavedCollection> = fs::read_to_string(dir.join("index.json"))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        Self {
            dir,
            saved: RwLock::new(saved),
            running: RwLock::new(HashMap::new()),
            cancels: RwLock::new(HashMap::new()),
        }
    }

    pub fn state(&self) -> OfflineState {
        let mut out: OfflineState = HashMap::new();
        if let Ok(s) = self.saved.read() {
            for (k, v) in s.iter() {
                out.insert(
                    k.clone(),
                    OfflineProgress {
                        status: "saved".to_string(),
                        done: v.tracks.len(),
                        total: v.tracks.len(),
                        failed: 0,
                    },
                );
            }
        }
        if let Ok(r) = self.running.read() {
            for (k, v) in r.iter() {
                out.insert(k.clone(), v.clone());
            }
        }
        out
    }

    pub fn list(&self) -> Vec<SavedInfo> {
        let mut items: Vec<SavedInfo> = self
            .saved
            .read()
            .map(|s| {
                s.values()
                    .map(|c| SavedInfo {
                        key: c.key.clone(),
                        title: c.title.clone(),
                        subtitle: c.subtitle.clone(),
                        track_count: c.tracks.len(),
                        saved_at: c.saved_at,
                    })
                    .collect()
            })
            .unwrap_or_default();
        items.sort_by(|a, b| b.saved_at.cmp(&a.saved_at));
        items
    }

    pub fn get(&self, key: &str) -> Option<SavedCollection> {
        self.saved.read().ok()?.get(key).cloned()
    }

    pub fn cover_of(&self, uri: &str, size: &str) -> Option<(PathBuf, String)> {
        let mut hasher = Sha256::new();
        hasher.update(format!("{uri}:{size}").as_bytes());
        let h = hex::encode(hasher.finalize());
        for (ext, mime) in [
            ("jpg", "image/jpeg"),
            ("png", "image/png"),
            ("webp", "image/webp"),
        ] {
            let p = self.dir.join("covers").join(format!("{h}.{ext}"));
            if p.exists() {
                return Some((p, mime.to_string()));
            }
        }
        None
    }

    pub fn lyrics_of(&self, track_id: &str) -> Option<Lyrics> {
        let p = self.dir.join("lyrics").join(format!("{track_id}.json"));
        fs::read_to_string(p)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
    }

    pub fn remove(&self, key: &str) {
        self.cancel_save(key);
        if let Ok(mut s) = self.saved.write() {
            s.remove(key);
        }
        self.persist();
    }

    pub fn cancel_save(&self, key: &str) {
        if let Ok(c) = self.cancels.read() {
            if let Some(flag) = c.get(key) {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }

    pub async fn save_collection(
        &self,
        app: &AppHandle,
        api: Option<&YandexMusicClient>,
        audio: &NativeAudioEngine,
        http: &Client,
        collection: Collection,
    ) {
        let key = collection.collection_ref.key();
        let cancel = Arc::new(AtomicBool::new(false));
        if let Ok(mut c) = self.cancels.write() {
            if let Some(prev) = c.insert(key.clone(), Arc::clone(&cancel)) {
                prev.store(true, Ordering::SeqCst);
            }
        }

        let total = collection.tracks.len();
        if let Ok(mut r) = self.running.write() {
            r.insert(
                key.clone(),
                OfflineProgress {
                    status: "saving".to_string(),
                    done: 0,
                    total,
                    failed: 0,
                },
            );
        }
        let _ = app.emit("offline:state", self.state());

        let mut done = 0usize;
        let mut failed = 0usize;

        if let Some(uri) = collection.cover_uri.as_deref() {
            self.cache_cover(http, uri).await;
        }

        for track in &collection.tracks {
            if cancel.load(Ordering::SeqCst) {
                break;
            }
            if track.available {
                match audio.prefetch_track(api, &track.id).await {
                    Ok(_) => {}
                    Err(_) => failed += 1,
                }
            }
            if let Some(uri) = track.cover_uri.as_deref() {
                self.cache_cover(http, uri).await;
            }
            if let Some(client) = api {
                let lyr_path = self.dir.join("lyrics").join(format!("{}.json", track.id));
                if !lyr_path.exists() {
                    let q = LyricsQuery {
                        id: track.id.clone(),
                        title: track.title.clone(),
                        artists: track.artists.iter().map(|a| a.name.clone()).collect(),
                        album: track.albums.first().map(|a| a.title.clone()),
                        duration_sec: track.duration_ms as f64 / 1000.0,
                    };
                    if let Ok(lyr) = resolve_lyrics(client, http, &q).await {
                        if let Ok(json) = serde_json::to_string(&lyr) {
                            let _ = fs::write(lyr_path, json);
                        }
                    }
                }
            }
            done += 1;
            if let Ok(mut r) = self.running.write() {
                r.insert(
                    key.clone(),
                    OfflineProgress {
                        status: "saving".to_string(),
                        done,
                        total,
                        failed,
                    },
                );
            }
            let _ = app.emit("offline:state", self.state());
        }

        let was_cancelled = cancel.load(Ordering::SeqCst);
        if let Ok(mut r) = self.running.write() {
            r.remove(&key);
        }
        if let Ok(mut c) = self.cancels.write() {
            c.remove(&key);
        }

        if !was_cancelled {
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let saved = SavedCollection {
                key: key.clone(),
                title: collection.title.clone(),
                subtitle: collection.subtitle.clone(),
                cover_uri: collection.cover_uri.clone(),
                saved_at: now_ms,
                tracks: collection.tracks.clone(),
                collection: Some(collection),
            };
            if let Ok(mut s) = self.saved.write() {
                s.insert(key, saved);
            }
            self.persist();
        }

        let _ = app.emit("offline:state", self.state());
    }

    async fn cache_cover(&self, http: &Client, uri: &str) {
        for size in ["100x100", "200x200", "400x400"] {
            if self.cover_of(uri, size).is_some() {
                continue;
            }
            let url = format!("https://{}", uri.replace("%%", size));
            if let Ok(resp) = http.get(&url).send().await {
                if resp.status().is_success() {
                    let ext = resp
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .map(|ct| {
                            if ct.contains("png") {
                                "png"
                            } else if ct.contains("webp") {
                                "webp"
                            } else {
                                "jpg"
                            }
                        })
                        .unwrap_or("jpg")
                        .to_string();
                    if let Ok(bytes) = resp.bytes().await {
                        let mut hasher = Sha256::new();
                        hasher.update(format!("{uri}:{size}").as_bytes());
                        let h = hex::encode(hasher.finalize());
                        let target = self.dir.join("covers").join(format!("{h}.{ext}"));
                        let _ = fs::write(target, &bytes);
                    }
                }
            }
        }
    }

    pub fn remove_all(&self) {
        if let Ok(mut s) = self.saved.write() {
            s.clear();
        }
        self.persist();
    }

    fn persist(&self) {
        if let Ok(s) = self.saved.read() {
            if let Ok(json) = serde_json::to_string(&*s) {
                let target = self.dir.join("index.json");
                let tmp = self.dir.join("index.json.tmp");
                if fs::write(&tmp, json).is_ok() {
                    let _ = fs::rename(&tmp, &target);
                }
            }
        }
    }
}
