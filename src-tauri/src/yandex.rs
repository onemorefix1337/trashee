use crate::types::{
    Account, Album, AlbumInfo, Artist, ArtistInfo, Collection, CollectionRef, DeviceCode, FileInfo,
    Pin, PlaylistInfo, Quality, SearchResults, Track, WaveBatch,
};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use chrono::Utc;
use hmac::{Hmac, Mac};
use rand::Rng;
use reqwest::Client;
use serde_json::Value;
use sha2::Sha256;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tokio::sync::RwLock;

type HmacSha256 = Hmac<Sha256>;

const BASE: &str = "https://api.music.yandex.net";
const OAUTH_BASE: &str = "https://oauth.yandex.ru";
const CLIENT_ID: &str = "23cabbbdc6cd418abb4b39c32c41195d";
const CLIENT_SECRET: &str = "53bc75238f0c4d08a18e51fe9203300";

pub const ANDROID_CLIENT: &str = "YandexMusicAndroid/24023621";
pub const DESKTOP_CLIENT: &str = "YandexMusicDesktopAppWindows/5.95.0";
const DESKTOP_SIGN_KEY: &[u8] = b"kzqU4XhfCaY6B6JTHODeq5";
const ANDROID_SIGN_KEY: &[u8] = b"p93jhgh689SBReK6ghtw62";
const WAVE_SEED: &str = "user:onyourwave";
const TRACKS_PER_REQUEST: usize = 100;

#[derive(Debug, Clone)]
pub struct ApiError {
    pub message: String,
    pub status: Option<u16>,
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl ApiError {
    pub fn is_auth_failure(&self) -> bool {
        matches!(self.status, Some(401 | 403))
    }
}

pub fn build_yandex_http_client() -> Client {
    Client::builder()
        .no_proxy()
        .connect_timeout(std::time::Duration::from_secs(8))
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .unwrap_or_else(|_| Client::new())
}

pub fn build_system_proxy_http_client() -> Client {
    Client::builder()
        .connect_timeout(std::time::Duration::from_secs(8))
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .unwrap_or_else(|_| Client::new())
}

pub fn file_info_sign(
    track_id: &str,
    quality: &str,
    codecs: &[&str],
    transport: &str,
) -> (i64, String) {
    let ts = Utc::now().timestamp();
    let msg = format!("{ts}{track_id}{quality}{}{transport}", codecs.join(""));
    let mut mac = HmacSha256::new_from_slice(DESKTOP_SIGN_KEY).expect("HMAC key");
    mac.update(msg.as_bytes());
    let b64 = BASE64.encode(mac.finalize().into_bytes());
    let sign = b64.trim_end_matches('=').to_string();
    (ts, sign)
}

pub fn lyrics_sign(track_id: &str) -> (i64, String) {
    let ts = Utc::now().timestamp();
    let numeric_id = track_id.split(':').next().unwrap_or(track_id);
    let msg = format!("{numeric_id}{ts}");
    let mut mac = HmacSha256::new_from_slice(ANDROID_SIGN_KEY).expect("HMAC key");
    mac.update(msg.as_bytes());
    let sign = BASE64.encode(mac.finalize().into_bytes());
    (ts, sign)
}

#[allow(dead_code)]
fn random_device_id() -> String {
    const CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    let mut rng = rand::thread_rng();
    (0..10)
        .map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char)
        .collect()
}

pub fn oauth_authorize_url() -> String {
    format!("{OAUTH_BASE}/authorize?response_type=token&client_id={CLIENT_ID}")
}

pub fn extract_oauth_token(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let is_internal_callback = trimmed.contains("trashee-oauth.invalid");
    for part in [
        trimmed.split('#').nth(1),
        trimmed
            .split('?')
            .nth(1)
            .map(|q| q.split('#').next().unwrap_or(q)),
    ]
    .into_iter()
    .flatten()
    {
        for pair in part.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "access_token" || (is_internal_callback && k == "token") {
                    let decoded = urlencoding::decode(v)
                        .ok()
                        .map(|s| s.into_owned())
                        .unwrap_or_else(|| v.to_string());
                    if !decoded.is_empty() {
                        return Some(decoded);
                    }
                }
            }
        }
    }
    if !trimmed.contains("://")
        && !trimmed.contains(char::is_whitespace)
        && trimmed.len() >= 16
    {
        if !trimmed.contains('=') {
            return Some(trimmed.to_string());
        }
        for pair in trimmed.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "access_token" && !v.is_empty() {
                    return urlencoding::decode(v)
                        .ok()
                        .map(|s| s.into_owned())
                        .or_else(|| Some(v.to_string()));
                }
            }
        }
    }
    None
}

pub fn extract_oauth_error(raw: &str) -> Option<String> {
    let is_internal_callback = raw.contains("trashee-oauth.invalid");
    let check_part = if is_internal_callback {
        raw.split('?')
            .nth(1)
            .map(|q| q.split('#').next().unwrap_or(q))
            .or_else(|| raw.split('#').nth(1))
    } else {
        raw.split('#').nth(1)
    }?;
    let mut err_code: Option<String> = None;
    let mut err_desc: Option<String> = None;
    for pair in check_part.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            let val = urlencoding::decode(v)
                .ok()
                .map(|s| s.into_owned())
                .unwrap_or_else(|| v.to_string());
            if k == "error" && !val.is_empty() {
                err_code = Some(val);
            } else if k == "error_description" && !val.is_empty() {
                err_desc = Some(val);
            }
        }
    }
    err_code.map(|code| err_desc.unwrap_or(code))
}

#[allow(dead_code)]
pub async fn request_device_code(client: &Client) -> Result<DeviceCode, String> {
    let params = [
        ("client_id", CLIENT_ID),
        ("device_id", &random_device_id()),
        ("device_name", "trashee"),
    ];
    let res = client
        .post(format!("{OAUTH_BASE}/device/code"))
        .form(&params)
        .send()
        .await
        .map_err(|e| format!("Network error: {e}"))?;
    let status = res.status().as_u16();
    let json: Value = res
        .json()
        .await
        .map_err(|e| format!("Invalid OAuth JSON: {e}"))?;
    if status >= 400 || json.get("device_code").and_then(|v| v.as_str()).is_none() {
        return Err(format!("Не удалось получить код входа ({status})"));
    }
    Ok(DeviceCode {
        device_code: json["device_code"].as_str().unwrap_or("").to_string(),
        user_code: json["user_code"].as_str().unwrap_or("").to_string(),
        verification_url: json["verification_url"].as_str().unwrap_or("").to_string(),
        interval: json["interval"].as_u64().unwrap_or(5).max(1),
        expires_in: json["expires_in"].as_u64().unwrap_or(300),
    })
}

#[allow(dead_code)]
pub enum PollTokenResult {
    Token(String),
    Pending,
}

#[allow(dead_code)]
pub async fn poll_device_token(
    client: &Client,
    device_code: &str,
) -> Result<PollTokenResult, String> {
    let params = [
        ("grant_type", "device_code"),
        ("code", device_code),
        ("client_id", CLIENT_ID),
        ("client_secret", CLIENT_SECRET),
    ];
    let res = client
        .post(format!("{OAUTH_BASE}/token"))
        .form(&params)
        .send()
        .await
        .map_err(|e| format!("Network error: {e}"))?;
    let status = res.status().as_u16();
    let json: Value = res
        .json()
        .await
        .map_err(|e| format!("Invalid token JSON: {e}"))?;
    if status < 400 {
        if let Some(tok) = json.get("access_token").and_then(|v| v.as_str()) {
            return Ok(PollTokenResult::Token(tok.to_string()));
        }
    }
    if let Some(err) = json.get("error").and_then(|v| v.as_str()) {
        if err == "authorization_pending" || err == "slow_down" {
            return Ok(PollTokenResult::Pending);
        }
        let desc = json
            .get("error_description")
            .and_then(|v| v.as_str())
            .unwrap_or(err);
        return Err(desc.to_string());
    }
    Err(format!("Ошибка входа ({status})"))
}

#[derive(Clone)]
pub struct YandexMusicClient {
    pub http: Client,
    token: String,
    uid: Arc<RwLock<Option<i64>>>,
}

impl YandexMusicClient {
    pub fn new(token: String, http: Client) -> Self {
        Self {
            http,
            token,
            uid: Arc::new(RwLock::new(None)),
        }
    }

    async fn request(
        &self,
        method: reqwest::Method,
        path: &str,
        query: &[(&str, String)],
        form: Option<&[(&str, String)]>,
        json_body: Option<&Value>,
        extra_client: Option<&str>,
    ) -> Result<Value, ApiError> {
        let mut req = self
            .http
            .request(method, format!("{BASE}{path}"))
            .header("Authorization", format!("OAuth {}", self.token))
            .header("X-Yandex-Music-Client", extra_client.unwrap_or(ANDROID_CLIENT))
            .header("User-Agent", "Yandex-Music-API")
            .header("Accept-Language", "ru");

        if !query.is_empty() {
            req = req.query(query);
        }
        if let Some(f) = form {
            req = req.form(f);
        } else if let Some(j) = json_body {
            req = req.json(j);
        }

        let res = req.send().await.map_err(|e| ApiError {
            message: format!("Сетевая ошибка: {e}"),
            status: None,
        })?;
        let status = res.status().as_u16();
        let text = res.text().await.unwrap_or_default();
        let parsed: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        if status >= 400 {
            let msg = parsed
                .pointer("/error/message")
                .or_else(|| parsed.pointer("/result/message"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("HTTP {status}"));
            return Err(ApiError {
                message: msg,
                status: Some(status),
            });
        }
        Ok(parsed.get("result").cloned().unwrap_or(parsed))
    }

    pub async fn account(&self) -> Result<Account, ApiError> {
        let result = self
            .request(reqwest::Method::GET, "/account/status", &[], None, None, None)
            .await?;
        let uid = result
            .pointer("/account/uid")
            .and_then(|v| v.as_i64())
            .ok_or_else(|| ApiError {
                message: "Токен недействителен".to_string(),
                status: Some(401),
            })?;
        *self.uid.write().await = Some(uid);
        let login = result
            .pointer("/account/login")
            .or_else(|| result.pointer("/account/displayName"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let has_plus = result
            .pointer("/plus/hasPlus")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        Ok(Account {
            uid,
            login,
            has_plus,
        })
    }

    async fn user_id(&self) -> Result<i64, ApiError> {
        if let Some(uid) = *self.uid.read().await {
            return Ok(uid);
        }
        Ok(self.account().await?.uid)
    }

    pub async fn search(&self, text: &str) -> Result<Vec<Track>, ApiError> {
        let query = [
            ("text", text.to_string()),
            ("nocorrect", "false".to_string()),
            ("type", "track".to_string()),
            ("page", "0".to_string()),
            ("playlist-in-best", "true".to_string()),
        ];
        let result = self
            .request(reqwest::Method::GET, "/search", &query, None, None, None)
            .await?;
        let items = result
            .pointer("/tracks/results")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        Ok(items.iter().map(normalize_track).collect())
    }

    pub async fn search_all(&self, text: &str) -> Result<SearchResults, ApiError> {
        let query = [
            ("text", text.to_string()),
            ("nocorrect", "false".to_string()),
            ("type", "all".to_string()),
            ("page", "0".to_string()),
            ("playlist-in-best", "true".to_string()),
        ];
        let result = self
            .request(reqwest::Method::GET, "/search", &query, None, None, None)
            .await?;
        let artists = result
            .pointer("/artists/results")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(normalize_artist_info)
                    .take(12)
                    .collect()
            })
            .unwrap_or_default();
        let tracks = result
            .pointer("/tracks/results")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().map(normalize_track).collect())
            .unwrap_or_default();
        Ok(SearchResults { artists, tracks })
    }

    pub async fn tracks(&self, ids: &[String]) -> Result<Vec<Track>, ApiError> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut out = Vec::with_capacity(ids.len());
        for chunk in ids.chunks(TRACKS_PER_REQUEST) {
            let joined = chunk.join(",");
            let form = [("track-ids", joined)];
            let result = self
                .request(reqwest::Method::POST, "/tracks", &[], Some(&form), None, None)
                .await?;
            if let Some(arr) = result.as_array() {
                out.extend(arr.iter().map(normalize_track));
            }
        }
        Ok(out)
    }

    pub async fn similar(&self, track_id: &str) -> Result<Vec<Track>, ApiError> {
        let result = self
            .request(
                reqwest::Method::GET,
                &format!("/tracks/{track_id}/similar"),
                &[],
                None,
                None,
                None,
            )
            .await?;
        let arr = result
            .get("similarTracks")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        Ok(arr.iter().map(normalize_track).collect())
    }

    pub async fn liked_tracks(&self, limit: Option<usize>) -> Result<Vec<Track>, ApiError> {
        let uid = self.user_id().await?;
        let result = self
            .request(
                reqwest::Method::GET,
                &format!("/users/{uid}/likes/tracks"),
                &[],
                None,
                None,
                None,
            )
            .await?;
        let mut items = result
            .pointer("/library/tracks")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        items.sort_by(|a, b| {
            let ta = a.get("timestamp").and_then(|v| v.as_str()).unwrap_or("");
            let tb = b.get("timestamp").and_then(|v| v.as_str()).unwrap_or("");
            tb.cmp(ta)
        });
        if let Some(lim) = limit {
            items.truncate(lim);
        }
        let mut order: HashMap<String, usize> = HashMap::new();
        let req_ids: Vec<String> = items
            .iter()
            .enumerate()
            .filter_map(|(i, t)| {
                let id = value_id(t.get("id")?)?;
                order.insert(id.clone(), i);
                if let Some(aid) = t.get("albumId").and_then(value_id) {
                    Some(format!("{id}:{aid}"))
                } else {
                    Some(id)
                }
            })
            .collect();
        let mut loaded = self.tracks(&req_ids).await?;
        loaded.sort_by_key(|t| *order.get(&t.id).unwrap_or(&usize::MAX));
        Ok(loaded)
    }

    pub async fn liked_ids(&self) -> Result<Vec<String>, ApiError> {
        let uid = self.user_id().await?;
        let result = self
            .request(
                reqwest::Method::GET,
                &format!("/users/{uid}/likes/tracks"),
                &[],
                None,
                None,
                None,
            )
            .await?;
        let items = result
            .pointer("/library/tracks")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        Ok(items
            .iter()
            .filter_map(|t| t.get("id").and_then(value_id))
            .collect())
    }

    pub async fn set_like(&self, track_id: &str, liked: bool) -> Result<(), ApiError> {
        let uid = self.user_id().await?;
        let action = if liked { "add-multiple" } else { "remove" };
        let form = [("track-ids", track_id.to_string())];
        self.request(
            reqwest::Method::POST,
            &format!("/users/{uid}/likes/tracks/{action}"),
            &[],
            Some(&form),
            None,
            None,
        )
        .await?;
        Ok(())
    }

    pub async fn set_dislike(&self, track_id: &str, disliked: bool) -> Result<(), ApiError> {
        let uid = self.user_id().await?;
        let action = if disliked { "add-multiple" } else { "remove" };
        let form = [("track-ids", track_id.to_string())];
        self.request(
            reqwest::Method::POST,
            &format!("/users/{uid}/dislikes/tracks/{action}"),
            &[],
            Some(&form),
            None,
            None,
        )
        .await?;
        Ok(())
    }

    pub async fn lyrics_download_url(
        &self,
        track_id: &str,
        format: &str,
    ) -> Result<Option<String>, ApiError> {
        let (ts, sign) = lyrics_sign(track_id);
        let query = [
            ("format", format.to_string()),
            ("timeStamp", ts.to_string()),
            ("sign", sign),
        ];
        match self
            .request(
                reqwest::Method::GET,
                &format!("/tracks/{track_id}/lyrics"),
                &query,
                None,
                None,
                None,
            )
            .await
        {
            Ok(info) => {
                let Some(url) = info.get("downloadUrl").and_then(|v| v.as_str()) else {
                    return Ok(None);
                };
                let res = self
                    .http
                    .get(url)
                    .timeout(std::time::Duration::from_secs(6))
                    .send()
                    .await
                    .ok();
                if let Some(r) = res {
                    if r.status().is_success() {
                        if let Ok(text) = r.text().await {
                            let cleaned = text.trim_start_matches('\u{feff}').to_string();
                            let lower = cleaned.trim_start().to_lowercase();
                            if !cleaned.trim().is_empty()
                                && !lower.starts_with("<!doctype")
                                && !lower.starts_with("<html")
                            {
                                return Ok(Some(cleaned));
                            }
                        }
                    }
                }
                Ok(None)
            }
            Err(e) if matches!(e.status, Some(400..=499)) => Ok(None),
            Err(e) => Err(e),
        }
    }

    pub async fn file_info(
        &self,
        track_id: &str,
        quality: Quality,
        transport: &str,
    ) -> Result<FileInfo, ApiError> {
        let codecs = quality.codecs();
        let (ts, sign) = file_info_sign(track_id, quality.as_str(), codecs, transport);
        let query = [
            ("ts", ts.to_string()),
            ("trackId", track_id.to_string()),
            ("quality", quality.as_str().to_string()),
            ("codecs", codecs.join(",")),
            ("transports", transport.to_string()),
            ("sign", sign),
        ];
        let result = self
            .request(
                reqwest::Method::GET,
                "/get-file-info",
                &query,
                None,
                None,
                Some(DESKTOP_CLIENT),
            )
            .await?;
        let info = result.get("downloadInfo").unwrap_or(&Value::Null);
        let url = info
            .get("url")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                info.get("urls")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.iter().filter_map(|v| v.as_str()).find(|s| !s.is_empty()))
            })
            .ok_or_else(|| ApiError {
                message: "Нет ссылки на файл трека".to_string(),
                status: None,
            })?;
        let mut urls = vec![url.to_string()];
        if let Some(arr) = info.get("urls").and_then(|v| v.as_array()) {
            for candidate in arr.iter().filter_map(|v| v.as_str()) {
                if !candidate.is_empty() && !urls.iter().any(|u| u == candidate) {
                    urls.push(candidate.to_string());
                }
            }
        }
        Ok(FileInfo {
            track_id: info
                .get("trackId")
                .and_then(value_id)
                .unwrap_or_else(|| track_id.to_string()),
            quality: info
                .get("quality")
                .and_then(|v| v.as_str())
                .unwrap_or(quality.as_str())
                .to_string(),
            codec: info
                .get("codec")
                .and_then(|v| v.as_str())
                .unwrap_or("mp3")
                .to_string(),
            bitrate: info.get("bitrate").and_then(|v| v.as_u64()).unwrap_or(192) as u32,
            transport: info
                .get("transport")
                .and_then(|v| v.as_str())
                .unwrap_or(transport)
                .to_string(),
            url: url.to_string(),
            urls,
            key: info
                .get("key")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
        })
    }

    pub async fn pins(&self) -> Result<Vec<Pin>, ApiError> {
        let result = self
            .request(reqwest::Method::GET, "/pins", &[], None, None, None)
            .await?;
        let arr = result
            .get("pins")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        Ok(arr.iter().filter_map(normalize_pin).collect())
    }

    pub async fn playlists(&self) -> Result<Vec<PlaylistInfo>, ApiError> {
        let uid = self.user_id().await?;
        let own = self
            .request(
                reqwest::Method::GET,
                &format!("/users/{uid}/playlists/list"),
                &[],
                None,
                None,
                None,
            )
            .await?;
        let saved = self
            .request(
                reqwest::Method::GET,
                &format!("/users/{uid}/likes/playlists"),
                &[],
                None,
                None,
                None,
            )
            .await
            .unwrap_or(Value::Array(vec![]));

        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for item in own
            .as_array()
            .into_iter()
            .flatten()
            .chain(saved.as_array().into_iter().flatten().map(|l| l.get("playlist").unwrap_or(l)))
        {
            if let Some(info) = normalize_playlist_info(item, uid) {
                if seen.insert(info.key.clone()) {
                    out.push(info);
                }
            }
        }
        Ok(out)
    }

    pub async fn create_playlist(&self, title: &str) -> Result<PlaylistInfo, ApiError> {
        let uid = self.user_id().await?;
        let form = [
            ("title", title.to_string()),
            ("visibility", "private".to_string()),
        ];
        let raw = self
            .request(
                reqwest::Method::POST,
                &format!("/users/{uid}/playlists/create"),
                &[],
                Some(&form),
                None,
                None,
            )
            .await?;
        normalize_playlist_info(&raw, uid).ok_or_else(|| ApiError {
            message: "Яндекс не создал плейлист".to_string(),
            status: None,
        })
    }

    pub async fn add_to_playlist(
        &self,
        kind: i64,
        track_id: &str,
        album_id: Option<i64>,
    ) -> Result<&'static str, ApiError> {
        let uid = self.user_id().await?;
        let clean_track_id = track_id.split(':').next().unwrap_or(track_id);
        for attempt in 0..2 {
            let current = self
                .request(
                    reqwest::Method::GET,
                    &format!("/users/{uid}/playlists/{kind}"),
                    &[],
                    None,
                    None,
                    None,
                )
                .await?;
            let already = current
                .get("tracks")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter().any(|item| {
                        let id = item
                            .get("id")
                            .or_else(|| item.pointer("/track/id"))
                            .and_then(value_id)
                            .unwrap_or_default();
                        id.split(':').next() == Some(clean_track_id)
                    })
                })
                .unwrap_or(false);
            if already {
                return Ok("exists");
            }
            let at = current
                .get("trackCount")
                .and_then(|v| v.as_u64())
                .or_else(|| {
                    current
                        .get("tracks")
                        .and_then(|v| v.as_array())
                        .map(|a| a.len() as u64)
                })
                .unwrap_or(0);
            let revision = current.get("revision").and_then(|v| v.as_i64()).unwrap_or(1);
            let mut entry = serde_json::json!({ "id": clean_track_id });
            if let Some(aid) = album_id {
                entry["albumId"] = serde_json::json!(aid);
            }
            let diff = serde_json::json!([{ "op": "insert", "at": at, "tracks": [entry] }]).to_string();
            let form = [
                ("kind", kind.to_string()),
                ("revision", revision.to_string()),
                ("diff", diff),
            ];
            match self
                .request(
                    reqwest::Method::POST,
                    &format!("/users/{uid}/playlists/{kind}/change"),
                    &[],
                    Some(&form),
                    None,
                    None,
                )
                .await
            {
                Ok(_) => return Ok("added"),
                Err(e)
                    if attempt == 0
                        && (e.status == Some(412) || e.message.to_lowercase().contains("revision")) =>
                {
                    continue;
                }
                Err(e) => return Err(e),
            }
        }
        unreachable!()
    }

    pub async fn collection(&self, col_ref: &CollectionRef) -> Result<Collection, ApiError> {
        match col_ref {
            CollectionRef::Playlist {
                uid,
                kind,
                uuid,
                login,
            } => {
                let owner = uid
                    .map(|u| u.to_string())
                    .or_else(|| login.clone());
                let path = match (owner, kind, uuid) {
                    (Some(o), Some(k), _) => {
                        format!("/users/{}/playlists/{k}", urlencoding::encode(&o))
                    }
                    (_, _, Some(u)) => format!("/playlist/{u}"),
                    _ => {
                        return Err(ApiError {
                            message: "Некорректная ссылка на плейлист".to_string(),
                            status: Some(400),
                        })
                    }
                };
                let raw = self
                    .request(reqwest::Method::GET, &path, &[], None, None, None)
                    .await?;
                let items = raw
                    .get("tracks")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let tracks = self.resolve_track_items(&items).await?;
                Ok(Collection {
                    collection_ref: playlist_ref(&raw).unwrap_or_else(|| col_ref.clone()),
                    title: raw
                        .get("title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Плейлист")
                        .to_string(),
                    subtitle: owner_name(&raw),
                    cover_uri: cover_of(&raw),
                    track_count: raw
                        .get("trackCount")
                        .and_then(|v| v.as_u64())
                        .map(|n| n as usize)
                        .unwrap_or(tracks.len()),
                    tracks,
                    artists: vec![],
                    albums: vec![],
                })
            }
            CollectionRef::Album { id } => {
                let raw = self
                    .request(
                        reqwest::Method::GET,
                        &format!("/albums/{id}/with-tracks"),
                        &[],
                        None,
                        None,
                        None,
                    )
                    .await?;
                let mut tracks = Vec::new();
                if let Some(vols) = raw.get("volumes").and_then(|v| v.as_array()) {
                    for vol in vols {
                        if let Some(arr) = vol.as_array() {
                            tracks.extend(arr.iter().map(normalize_track));
                        }
                    }
                }
                let subtitle = raw
                    .get("artists")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|a| a.get("name").and_then(|n| n.as_str()))
                            .collect::<Vec<_>>()
                            .join(", ")
                    })
                    .unwrap_or_default();
                let artists = raw
                    .get("artists")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|a| {
                                Some(Artist {
                                    id: a.get("id").and_then(|v| v.as_i64())?,
                                    name: a
                                        .get("name")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string(),
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                Ok(Collection {
                    collection_ref: col_ref.clone(),
                    title: raw
                        .get("title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Альбом")
                        .to_string(),
                    subtitle,
                    cover_uri: raw
                        .get("coverUri")
                        .or_else(|| raw.get("ogImage"))
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    track_count: raw
                        .get("trackCount")
                        .and_then(|v| v.as_u64())
                        .map(|n| n as usize)
                        .unwrap_or(tracks.len()),
                    tracks,
                    artists,
                    albums: vec![],
                })
            }
            CollectionRef::Artist { id } => {
                let p_info = format!("/artists/{id}/brief-info");
                let p_tracks = format!("/artists/{id}/tracks");
                let p_albums = format!("/artists/{id}/direct-albums");
                let q_tracks = [
                    ("page", "0".to_string()),
                    ("page-size", "100".to_string()),
                ];
                let q_albums = [
                    ("page", "0".to_string()),
                    ("page-size", "50".to_string()),
                    ("sort-by", "year".to_string()),
                ];
                let (info_res, list_res, rel_res) = tokio::join!(
                    self.request(reqwest::Method::GET, &p_info, &[], None, None, None),
                    self.request(
                        reqwest::Method::GET,
                        &p_tracks,
                        &q_tracks,
                        None,
                        None,
                        None
                    ),
                    self.request(
                        reqwest::Method::GET,
                        &p_albums,
                        &q_albums,
                        None,
                        None,
                        None
                    )
                );
                let info = info_res?;
                let list = list_res?;
                let tracks: Vec<Track> = list
                    .get("tracks")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().map(normalize_track).collect())
                    .unwrap_or_default();
                let mut albums: Vec<AlbumInfo> = rel_res
                    .ok()
                    .and_then(|r| r.get("albums").and_then(|v| v.as_array()).cloned())
                    .unwrap_or_default()
                    .iter()
                    .filter_map(normalize_album_info)
                    .collect();
                albums.sort_by(|a, b| b.year.unwrap_or(0).cmp(&a.year.unwrap_or(0)));
                Ok(Collection {
                    collection_ref: col_ref.clone(),
                    title: info
                        .pointer("/artist/name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Исполнитель")
                        .to_string(),
                    subtitle: "Исполнитель".to_string(),
                    cover_uri: info.get("artist").and_then(cover_of),
                    track_count: tracks.len(),
                    tracks,
                    artists: vec![],
                    albums,
                })
            }
        }
    }

    async fn resolve_track_items(&self, items: &[Value]) -> Result<Vec<Track>, ApiError> {
        let mut resolved: Vec<Option<Track>> = items
            .iter()
            .map(|item| item.get("track").map(normalize_track))
            .collect();
        let mut missing: Vec<(usize, String)> = Vec::new();
        for (idx, item) in items.iter().enumerate() {
            if resolved[idx].is_some() {
                continue;
            }
            if let Some(id) = item.get("id").and_then(value_id) {
                let req_id = if let Some(aid) = item.get("albumId").and_then(value_id) {
                    format!("{id}:{aid}")
                } else {
                    id
                };
                missing.push((idx, req_id));
            }
        }
        for chunk in missing.chunks(TRACKS_PER_REQUEST) {
            let ids: Vec<String> = chunk.iter().map(|(_, id)| id.clone()).collect();
            let loaded: HashMap<String, Track> = self
                .tracks(&ids)
                .await?
                .into_iter()
                .map(|t| (t.id.clone(), t))
                .collect();
            for (idx, req_id) in chunk {
                let base_id = req_id.split(':').next().unwrap_or(req_id);
                resolved[*idx] = loaded.get(base_id).cloned();
            }
        }
        Ok(resolved.into_iter().flatten().collect())
    }

    pub async fn set_pin(&self, col_ref: &CollectionRef, pinned: bool) -> Result<(), ApiError> {
        let method = if pinned {
            reqwest::Method::PUT
        } else {
            reqwest::Method::DELETE
        };
        match col_ref {
            CollectionRef::Playlist {
                uid: Some(u),
                kind: Some(k),
                ..
            } => {
                let body = serde_json::json!({ "uid": u, "kind": k });
                self.request(method, "/pin/playlist", &[], None, Some(&body), None)
                    .await?;
                Ok(())
            }
            CollectionRef::Playlist { .. } => Err(ApiError {
                message: "У этого плейлиста нельзя поменять закрепление".to_string(),
                status: Some(400),
            }),
            CollectionRef::Album { id } => {
                let body = serde_json::json!({ "id": id });
                self.request(method, "/pin/album", &[], None, Some(&body), None)
                    .await?;
                Ok(())
            }
            CollectionRef::Artist { id } => {
                let body = serde_json::json!({ "id": id });
                self.request(method, "/pin/artist", &[], None, Some(&body), None)
                    .await?;
                Ok(())
            }
        }
    }

    pub async fn wave_start(&self, seed: Option<&str>) -> Result<WaveBatch, ApiError> {
        self.wave_start_tuned(seed, None, None, None).await
    }

    pub async fn wave_start_tuned(
        &self,
        seed: Option<&str>,
        mood_energy: Option<&str>,
        diversity: Option<&str>,
        language: Option<&str>,
    ) -> Result<WaveBatch, ApiError> {
        // Apply optional rotor station preferences; ignore errors silently so wave always starts.
        if mood_energy.is_some() || diversity.is_some() || language.is_some() {
            let mut prefs = serde_json::Map::new();
            if let Some(m) = mood_energy.filter(|v| !v.is_empty()) {
                prefs.insert("moodEnergy".to_string(), serde_json::json!(m));
            }
            if let Some(d) = diversity.filter(|v| !v.is_empty()) {
                prefs.insert("diversity".to_string(), serde_json::json!(d));
            }
            if let Some(l) = language.filter(|v| !v.is_empty()) {
                prefs.insert("language".to_string(), serde_json::json!(l));
            }
            if !prefs.is_empty() {
                let settings_body = serde_json::Value::Object(prefs);
                let _ = self
                    .request(
                        reqwest::Method::POST,
                        "/rotor/station/user:onyourwave/settings2",
                        &[],
                        None,
                        Some(&settings_body),
                        None,
                    )
                    .await;
            }
        }
        let s = seed.unwrap_or(WAVE_SEED);
        let body = serde_json::json!({ "seeds": [s], "includeTracksInResponse": true });
        let result = self
            .request(
                reqwest::Method::POST,
                "/rotor/session/new",
                &[],
                None,
                Some(&body),
                None,
            )
            .await?;
        Ok(WaveBatch {
            session_id: result
                .get("radioSessionId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            batch_id: result
                .get("batchId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            tracks: wave_tracks(&result),
        })
    }

    pub async fn fetch_public_chart(http: &Client) -> Result<Vec<Track>, ApiError> {
        let res = http
            .get(format!("{BASE}/landing3/chart"))
            .header("X-Yandex-Music-Client", ANDROID_CLIENT)
            .send()
            .await
            .map_err(|e| ApiError {
                message: format!("Ошибка сети: {e}"),
                status: None,
            })?;
        let status = res.status().as_u16();
        if !res.status().is_success() {
            return Err(ApiError {
                message: format!("HTTP {status}"),
                status: Some(status),
            });
        }
        let raw: Value = res.json().await.map_err(|e| ApiError {
            message: format!("Ошибка разбора: {e}"),
            status: None,
        })?;
        let items = raw
            .pointer("/result/chart/tracks")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        Ok(items
            .into_iter()
            .filter_map(|item| item.get("track").cloned())
            .map(|t| normalize_track(&t))
            .collect())
    }

    pub async fn wave_next(
        &self,
        session_id: &str,
        last_track_id: &str,
    ) -> Result<WaveBatch, ApiError> {
        let body = serde_json::json!({ "queue": [last_track_id] });
        let result = self
            .request(
                reqwest::Method::POST,
                &format!("/rotor/session/{session_id}/tracks"),
                &[],
                None,
                Some(&body),
                None,
            )
            .await?;
        Ok(WaveBatch {
            session_id: session_id.to_string(),
            batch_id: result
                .get("batchId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            tracks: wave_tracks(&result),
        })
    }

    pub async fn wave_feedback(
        &self,
        session_id: &str,
        batch_id: &str,
        event_type: &str,
        track_id: Option<&str>,
        played_seconds: Option<f64>,
    ) -> Result<(), ApiError> {
        let mut ev = serde_json::json!({
            "type": event_type,
            "timestamp": Utc::now().to_rfc3339(),
        });
        if let Some(tid) = track_id {
            ev["trackId"] = serde_json::json!(tid);
        }
        if let Some(secs) = played_seconds {
            ev["totalPlayedSeconds"] = serde_json::json!(secs);
        }
        let body = serde_json::json!({
            "event": ev,
            "batchId": batch_id,
            "from": "radio-mobile-user-onyourwave"
        });
        self.request(
            reqwest::Method::POST,
            &format!("/rotor/session/{session_id}/feedback"),
            &[],
            None,
            Some(&body),
            None,
        )
        .await?;
        Ok(())
    }
}

fn value_id(v: &Value) -> Option<String> {
    if let Some(s) = v.as_str() {
        Some(s.to_string())
    } else if let Some(n) = v.as_i64() {
        Some(n.to_string())
    } else {
        v.as_u64().map(|n| n.to_string())
    }
}

fn wave_tracks(result: &Value) -> Vec<Track> {
    result
        .get("sequence")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter(|item| item.get("type").and_then(|v| v.as_str()) == Some("track"))
                .filter_map(|item| item.get("track").map(normalize_track))
                .collect()
        })
        .unwrap_or_default()
}

pub fn normalize_track(raw: &Value) -> Track {
    let id = raw
        .get("realId")
        .or_else(|| raw.get("id"))
        .and_then(value_id)
        .unwrap_or_default();
    let title = raw
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let version = raw
        .get("version")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let duration_ms = raw.get("durationMs").and_then(|v| v.as_u64()).unwrap_or(0);
    let artists = raw
        .get("artists")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|a| Artist {
                    id: a.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
                    name: a
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                })
                .collect()
        })
        .unwrap_or_default();
    let albums = raw
        .get("albums")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|a| Album {
                    id: a.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
                    title: a
                        .get("title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    year: a.get("year").and_then(|v| v.as_i64()),
                })
                .collect()
        })
        .unwrap_or_default();
    let cover_uri = raw
        .get("coverUri")
        .or_else(|| raw.get("ogImage"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let background_video_uri = raw
        .get("backgroundVideoUri")
        .and_then(|v| v.as_str())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .map(|s| s.to_string());
    let available = raw
        .get("available")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let explicit = raw
        .get("explicit")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
        || raw.get("contentWarning").and_then(|v| v.as_str()) == Some("explicit");

    Track {
        id,
        title,
        version,
        duration_ms,
        artists,
        albums,
        cover_uri,
        background_video_uri,
        available,
        explicit,
    }
}

fn cover_of(raw: &Value) -> Option<String> {
    raw.pointer("/cover/uri")
        .or_else(|| raw.pointer("/cover/itemsUri/0"))
        .or_else(|| raw.get("coverUri"))
        .or_else(|| raw.get("ogImage"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

fn as_i64(v: Option<&Value>) -> Option<i64> {
    let v = v?;
    v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok()))
}

fn playlist_ref(raw: &Value) -> Option<CollectionRef> {
    let uid = as_i64(raw.get("uid").or_else(|| raw.pointer("/owner/uid")));
    let kind = as_i64(raw.get("kind"));
    let uuid = raw
        .get("playlistUuid")
        .or_else(|| raw.get("uuid"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    if uid.is_none() && kind.is_none() && uuid.is_none() {
        return None;
    }
    Some(CollectionRef::Playlist {
        uid: if uid.is_some() && kind.is_some() { uid } else { None },
        kind: if uid.is_some() && kind.is_some() { kind } else { None },
        uuid,
        login: None,
    })
}

fn owner_name(raw: &Value) -> String {
    raw.pointer("/owner/name")
        .or_else(|| raw.pointer("/owner/login"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

fn normalize_playlist_info(raw: &Value, my_uid: i64) -> Option<PlaylistInfo> {
    let col_ref = playlist_ref(raw)?;
    let key = col_ref.key();
    let owner_uid = as_i64(raw.get("uid").or_else(|| raw.pointer("/owner/uid")));
    Some(PlaylistInfo {
        collection_ref: col_ref,
        key,
        title: raw
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("Без названия")
            .to_string(),
        owner: owner_name(raw),
        mine: owner_uid == Some(my_uid),
        cover_uri: cover_of(raw),
        track_count: raw.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(0) as usize,
    })
}

fn normalize_pin(raw: &Value) -> Option<Pin> {
    let data = raw.get("data")?;
    let kind = raw.get("type").and_then(|v| v.as_str())?;
    match kind {
        "playlist_item" => {
            let col_ref = playlist_ref(data)?;
            Some(Pin {
                key: col_ref.key(),
                kind: "playlist".to_string(),
                title: data
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Плейлист")
                    .to_string(),
                subtitle: "Плейлист".to_string(),
                cover_uri: cover_of(data),
                collection_ref: Some(col_ref),
                seed: None,
            })
        }
        "album_item" => {
            let id = as_i64(data.get("id"))?;
            let col_ref = CollectionRef::Album { id };
            Some(Pin {
                key: col_ref.key(),
                kind: "album".to_string(),
                title: data
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Альбом")
                    .to_string(),
                subtitle: "Альбом".to_string(),
                cover_uri: cover_of(data),
                collection_ref: Some(col_ref),
                seed: None,
            })
        }
        "artist_item" => {
            let id = as_i64(data.get("id"))?;
            let col_ref = CollectionRef::Artist { id };
            Some(Pin {
                key: col_ref.key(),
                kind: "artist".to_string(),
                title: data
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Исполнитель")
                    .to_string(),
                subtitle: "Исполнитель".to_string(),
                cover_uri: cover_of(data),
                collection_ref: Some(col_ref),
                seed: None,
            })
        }
        "wave_item" => {
            let seed = data
                .pointer("/seeds/0")
                .or_else(|| data.get("seeds"))
                .or_else(|| data.get("seed"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let title = data
                .get("title")
                .or_else(|| data.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("Моя волна")
                .to_string();
            let key = format!("wave:{}", seed.as_deref().unwrap_or(&title));
            Some(Pin {
                key,
                kind: "wave".to_string(),
                title,
                subtitle: "Моя волна".to_string(),
                cover_uri: cover_of(data),
                collection_ref: None,
                seed,
            })
        }
        _ => None,
    }
}

fn normalize_artist_info(raw: &Value) -> Option<ArtistInfo> {
    let id = as_i64(raw.get("id"))?;
    let name = raw
        .get("name")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())?;
    let track_count = raw
        .pointer("/counts/tracks")
        .and_then(|v| v.as_u64())
        .map(|n| n as usize);
    Some(ArtistInfo {
        id,
        name,
        cover_uri: cover_of(raw),
        track_count,
    })
}

fn normalize_album_info(raw: &Value) -> Option<AlbumInfo> {
    let id = as_i64(raw.get("id"))?;
    let year = as_i64(raw.get("year")).or_else(|| {
        raw.get("releaseDate")
            .and_then(|v| v.as_str())
            .and_then(|s| s.get(..4))
            .and_then(|y| y.parse().ok())
    });
    let kind = raw
        .get("type")
        .and_then(|v| v.as_str())
        .filter(|t| *t != "single-album")
        .map(|s| s.to_string());
    Some(AlbumInfo {
        id,
        title: raw
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("Без названия")
            .to_string(),
        year,
        cover_uri: raw
            .get("coverUri")
            .or_else(|| raw.get("ogImage"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        track_count: raw.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(0) as usize,
        kind,
    })
}

#[cfg(test)]
mod tests {
    use super::{extract_oauth_error, extract_oauth_token};

    #[test]
    fn extracts_token_from_fragment_url() {
        let tok = extract_oauth_token(
            "https://music.yandex.ru/#access_token=y0_AgAAAABtestToken123&token_type=bearer&expires_in=31536000",
        );
        assert_eq!(tok.as_deref(), Some("y0_AgAAAABtestToken123"));
    }

    #[test]
    fn extracts_token_from_internal_callback_and_raw() {
        let tok = extract_oauth_token("https://trashee-oauth.invalid/?token=y0_abc%2Bdef");
        assert_eq!(tok.as_deref(), Some("y0_abc+def"));
        assert_eq!(
            extract_oauth_token("  y0_AgAAAABrawToken9999  ").as_deref(),
            Some("y0_AgAAAABrawToken9999")
        );
        assert_eq!(extract_oauth_token("access_token=y0_shortparam1234&expires_in=1").as_deref(), Some("y0_shortparam1234"));
    }

    #[test]
    fn extracts_oauth_fragment_error() {
        assert_eq!(
            extract_oauth_error("https://music.yandex.ru/#error=access_denied&error_description=User%20denied"),
            Some("User denied".to_string())
        );
        assert_eq!(
            extract_oauth_error("https://passport.yandex.ru/auth?error=something"),
            None
        );
    }
}
