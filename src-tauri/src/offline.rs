use crate::storage::app_data_dir;
use crate::types::{Collection, Lyrics, OfflineProgress, OfflineState, SavedInfo, Track};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::RwLock;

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
        if let Ok(mut s) = self.saved.write() {
            s.remove(key);
        }
        self.persist();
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
