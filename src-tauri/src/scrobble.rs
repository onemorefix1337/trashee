use crate::storage::app_data_dir;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::RwLock;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ScrobbleConfig {
    pub enabled: bool,
    pub listenbrainz_token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct QueuedScrobble {
    artist: String,
    track: String,
    release: Option<String>,
    listened_at: u64,
}

pub struct ScrobbleManager {
    config: RwLock<ScrobbleConfig>,
    queue: RwLock<Vec<QueuedScrobble>>,
    cfg_path: PathBuf,
    queue_path: PathBuf,
    http: Client,
}

impl ScrobbleManager {
    pub fn new(http: Client) -> Self {
        let dir = app_data_dir();
        let cfg_path = dir.join("scrobble-config.json");
        let queue_path = dir.join("scrobble-queue.json");
        let config: ScrobbleConfig = fs::read_to_string(&cfg_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let queue: Vec<QueuedScrobble> = fs::read_to_string(&queue_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        Self {
            config: RwLock::new(config),
            queue: RwLock::new(queue),
            cfg_path,
            queue_path,
            http,
        }
    }

    pub fn get_config(&self) -> ScrobbleConfig {
        self.config.read().unwrap().clone()
    }

    pub fn set_config(&self, cfg: ScrobbleConfig) {
        let clean = ScrobbleConfig {
            enabled: cfg.enabled,
            listenbrainz_token: cfg.listenbrainz_token.trim().to_string(),
        };
        if let Ok(json) = serde_json::to_string_pretty(&clean) {
            let _ = fs::write(&self.cfg_path, json);
        }
        *self.config.write().unwrap() = clean;
    }

    fn save_queue(&self) {
        if let Ok(json) = serde_json::to_string(&*self.queue.read().unwrap()) {
            let _ = fs::write(&self.queue_path, json);
        }
    }

    pub async fn submit(&self, artist: String, track: String, release: Option<String>) -> bool {
        let cfg = self.get_config();
        if !cfg.enabled || cfg.listenbrainz_token.is_empty() {
            return false;
        }
        let listened_at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let item = QueuedScrobble {
            artist,
            track,
            release,
            listened_at,
        };
        {
            let mut q = self.queue.write().unwrap();
            q.push(item);
            if q.len() > 200 {
                let extra = q.len() - 200;
                q.drain(0..extra);
            }
        }
        self.save_queue();

        let pending = self.queue.read().unwrap().clone();
        let payload_items: Vec<serde_json::Value> = pending
            .iter()
            .map(|s| {
                let mut meta = serde_json::json!({
                    "artist_name": s.artist,
                    "track_name": s.track,
                });
                if let Some(ref rel) = s.release {
                    if !rel.is_empty() {
                        meta["release_name"] = serde_json::Value::String(rel.clone());
                    }
                }
                serde_json::json!({
                    "listened_at": s.listened_at,
                    "track_metadata": meta,
                })
            })
            .collect();
        let body = serde_json::json!({
            "listen_type": if payload_items.len() == 1 { "single" } else { "import" },
            "payload": payload_items,
        });

        let ok = self
            .http
            .post("https://api.listenbrainz.org/1/submit-listens")
            .header("Authorization", format!("Token {}", cfg.listenbrainz_token))
            .timeout(std::time::Duration::from_secs(6))
            .json(&body)
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false);

        if ok {
            self.queue.write().unwrap().clear();
            let _ = fs::remove_file(&self.queue_path);
        }
        ok
    }
}
