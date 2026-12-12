use crate::storage::app_data_dir;
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{OnceLock, RwLock};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FallbackStream {
    pub url: String,
    pub codec: String,
    pub bitrate: u32,
    pub is_uncensored: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredMapping {
    video_id: String,
    url: Option<String>,
    expires_at: Option<u64>,
    artist: String,
    title: String,
    is_uncensored: bool,
}

pub struct FallbackManager {
    mappings: RwLock<HashMap<String, StoredMapping>>,
    always_prefer_uncensored: RwLock<bool>,
    cache_path: PathBuf,
    http: Client,
}

impl FallbackManager {
    pub fn new(http: Client) -> Self {
        let cache_path = app_data_dir().join("uncensored_map.json");
        let mut mappings: HashMap<String, StoredMapping> = fs::read_to_string(&cache_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        mappings.retain(|_, m| {
            m.url
                .as_deref()
                .map(|u| !u.contains("googlevideo.com"))
                .unwrap_or(true)
        });
        Self {
            mappings: RwLock::new(mappings),
            always_prefer_uncensored: RwLock::new(false),
            cache_path,
            http,
        }
    }

    fn save(&self) {
        if let Ok(guard) = self.mappings.read() {
            if let Ok(json) = serde_json::to_string_pretty(&*guard) {
                let _ = fs::write(&self.cache_path, json);
            }
        }
    }

    pub fn set_always_prefer(&self, enabled: bool) {
        if let Ok(mut g) = self.always_prefer_uncensored.write() {
            *g = enabled;
        }
    }

    pub fn get_always_prefer(&self) -> bool {
        self.always_prefer_uncensored
            .read()
            .map(|g| *g)
            .unwrap_or(false)
    }

    pub fn is_uncensored(&self, track_id: &str) -> bool {
        self.mappings
            .read()
            .ok()
            .and_then(|g| g.get(track_id).map(|m| m.is_uncensored))
            .unwrap_or(false)
    }

    pub fn is_likely_censored(&self, artist: &str, title: &str) -> bool {
        if self.get_always_prefer() {
            return true;
        }
        static PATTERNS: OnceLock<Vec<(Regex, Regex)>> = OnceLock::new();
        let list = PATTERNS.get_or_init(|| {
            vec![
                (Regex::new("(?i)хаски").unwrap(), Regex::new("(?i)(панелька|пуля-дура|иуда|черным-черно)").unwrap()),
                (Regex::new("(?i)oxxxymiron|оксимирон").unwrap(), Regex::new("(?i)(последний звонок|город под подошвой|красота и уродство|онтология|мы все умрем)").unwrap()),
                (Regex::new("(?i)лсп").unwrap(), Regex::new("(?i)(монетка|безумие|номера|тело)").unwrap()),
                (Regex::new("(?i)noize mc").unwrap(), Regex::new("(?i)(чайлдфри|все как у людей|кооператив лебединое озеро|выдыхай)").unwrap()),
                (Regex::new("(?i)порнофильмы").unwrap(), Regex::new(".*").unwrap()),
                (Regex::new("(?i)кишлак|апфс").unwrap(), Regex::new(".*").unwrap()),
                (Regex::new("(?i)три дня дождя").unwrap(), Regex::new("(?i)(демоны|где ты|отпусти)").unwrap()),
                (Regex::new("(?i)платина").unwrap(), Regex::new(".*").unwrap()),
                (Regex::new("(?i)моргенштерн|morgenshtern").unwrap(), Regex::new(".*").unwrap()),
                (Regex::new("(?i)face").unwrap(), Regex::new(".*").unwrap()),
            ]
        });
        list.iter()
            .any(|(a, t)| a.is_match(artist) && t.is_match(title))
    }

    pub async fn resolve_fallback(
        &self,
        track_id: &str,
        artist: &str,
        title: &str,
        target_duration_ms: Option<u64>,
        force_uncensored: bool,
    ) -> Option<FallbackStream> {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        if let Ok(guard) = self.mappings.read() {
            if let Some(m) = guard.get(track_id) {
                if let (Some(url), Some(exp)) = (&m.url, m.expires_at) {
                    if exp > now_ms {
                        return Some(FallbackStream {
                            url: url.clone(),
                            codec: "mp3".to_string(),
                            bitrate: 320,
                            is_uncensored: m.is_uncensored,
                        });
                    }
                }
            }
        }

        let url = self
            .search_direct_audio(artist, title, target_duration_ms)
            .await?;
        let uncensored = force_uncensored || self.is_likely_censored(artist, title);
        if let Ok(mut guard) = self.mappings.write() {
            guard.insert(
                track_id.to_string(),
                StoredMapping {
                    video_id: format!("direct_{track_id}"),
                    url: Some(url.clone()),
                    expires_at: Some(now_ms + 24 * 60 * 60 * 1000),
                    artist: artist.to_string(),
                    title: title.to_string(),
                    is_uncensored: uncensored,
                },
            );
        }
        self.save();

        Some(FallbackStream {
            url,
            codec: "mp3".to_string(),
            bitrate: 320,
            is_uncensored: uncensored,
        })
    }

    pub async fn mark_as_uncensored(
        &self,
        track_id: &str,
        artist: &str,
        title: &str,
    ) -> bool {
        if let Ok(mut g) = self.mappings.write() {
            g.remove(track_id);
        }
        self.resolve_fallback(track_id, artist, title, None, true)
            .await
            .is_some()
    }

    async fn search_direct_audio(
        &self,
        artist: &str,
        title: &str,
        target_duration_ms: Option<u64>,
    ) -> Option<String> {
        let raw_q = format!("{artist} {title}");
        let q = urlencoding::encode(&raw_q);
        let search_url = format!("https://rus.hitmotop.com/search?q={q}");
        const UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
        let res = match self
            .http
            .get(&search_url)
            .header("User-Agent", UA)
            .timeout(std::time::Duration::from_secs(6))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r,
            _ => crate::yandex::build_system_proxy_http_client()
                .get(&search_url)
                .header("User-Agent", UA)
                .timeout(std::time::Duration::from_secs(6))
                .send()
                .await
                .ok()?,
        };
        if !res.status().is_success() {
            return None;
        }
        let html = res.text().await.ok()?;
        static RE_META: OnceLock<Regex> = OnceLock::new();
        static RE_DUR: OnceLock<Regex> = OnceLock::new();
        let meta_re = RE_META.get_or_init(|| Regex::new(r#"data-musmeta='([^']+)'"#).unwrap());
        let dur_re = RE_DUR
            .get_or_init(|| Regex::new(r#"<div class="track__fulltime">([0-9:]+)</div>"#).unwrap());

        for item in html.split("<li class=\"tracks__item").skip(1) {
            let Some(meta_cap) = meta_re.captures(item) else {
                continue;
            };
            let Ok(meta) = serde_json::from_str::<serde_json::Value>(&meta_cap[1]) else {
                continue;
            };
            let Some(raw_url) = meta.get("url").and_then(|v| v.as_str()) else {
                continue;
            };
            let cand_artist = meta.get("artist").and_then(|v| v.as_str()).unwrap_or("");
            let cand_title = meta.get("title").and_then(|v| v.as_str()).unwrap_or("");
            if !matches_track(cand_artist, cand_title, artist, title) {
                continue;
            }
            if let (Some(target_ms), Some(dur_cap)) = (target_duration_ms, dur_re.captures(item)) {
                if let Some(dur_ms) = parse_duration_str(&dur_cap[1]) {
                    if dur_ms.abs_diff(target_ms) > 15_000 {
                        continue;
                    }
                }
            }
            let full_url = if raw_url.starts_with('/') {
                format!("https://rus.hitmotop.com{raw_url}")
            } else {
                raw_url.to_string()
            };
            return Some(full_url);
        }
        None
    }
}

fn clean_str(s: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"[^\p{L}\p{N}]+").unwrap());
    re.replace_all(&s.to_lowercase(), " ").trim().to_string()
}

fn matches_track(cand_artist: &str, cand_title: &str, target_artist: &str, target_title: &str) -> bool {
    let c_a = clean_str(cand_artist);
    let c_t = clean_str(cand_title);
    let t_a = clean_str(target_artist);
    let t_t = clean_str(target_title);
    let title_match = !c_t.is_empty() && !t_t.is_empty() && (c_t.contains(&t_t) || t_t.contains(&c_t));
    let artist_match = c_a.is_empty()
        || t_a.is_empty()
        || c_a.contains(&t_a)
        || t_a.contains(&c_a)
        || target_artist
            .split([',', '&'])
            .map(clean_str)
            .any(|part| !part.is_empty() && c_a.contains(&part));
    title_match && artist_match
}

fn parse_duration_str(s: &str) -> Option<u64> {
    let parts: Vec<u64> = s.split(':').filter_map(|p| p.parse().ok()).collect();
    match parts.as_slice() {
        [m, s] => Some((m * 60 + s) * 1000),
        [h, m, s] => Some((h * 3600 + m * 60 + s) * 1000),
        _ => None,
    }
}
