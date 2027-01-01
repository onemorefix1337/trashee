use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artist {
    pub id: i64,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistInfo {
    pub id: i64,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_uri: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track_count: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    pub artists: Vec<ArtistInfo>,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Album {
    pub id: i64,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub year: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub duration_ms: u64,
    pub artists: Vec<Artist>,
    pub albums: Vec<Album>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_uri: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(default)]
    pub background_video_uri: Option<String>,
    pub available: bool,
    pub explicit: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Quality {
    Lossless,
    Hq,
    Nq,
}

impl Default for Quality {
    fn default() -> Self {
        Quality::Hq
    }
}

impl Quality {
    pub fn as_str(&self) -> &'static str {
        match self {
            Quality::Lossless => "lossless",
            Quality::Hq => "hq",
            Quality::Nq => "nq",
        }
    }

    pub fn codecs(&self) -> &'static [&'static str] {
        match self {
            Quality::Lossless => &["flac", "aac", "mp3"],
            Quality::Hq | Quality::Nq => &["aac", "mp3"],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    pub track_id: String,
    pub quality: String,
    pub codec: String,
    pub bitrate: u32,
    pub transport: String,
    pub url: String,
    #[serde(default)]
    pub urls: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveBatch {
    pub session_id: String,
    pub batch_id: String,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub uid: i64,
    pub login: String,
    pub has_plus: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum Restore {
    Ok {
        account: Account,
        #[serde(skip_serializing_if = "Option::is_none")]
        offline: Option<bool>,
    },
    Login,
    Offline,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCode {
    pub device_code: String,
    pub user_code: String,
    pub verification_url: String,
    pub interval: u64,
    pub expires_in: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum CollectionRef {
    Playlist {
        #[serde(skip_serializing_if = "Option::is_none")]
        uid: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        kind: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        uuid: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        login: Option<String>,
    },
    Album {
        id: i64,
    },
    Artist {
        id: i64,
    },
}

impl CollectionRef {
    pub fn key(&self) -> String {
        match self {
            CollectionRef::Playlist {
                uid,
                kind,
                uuid,
                login,
            } => {
                if let (Some(u), Some(k)) = (uid, kind) {
                    format!("playlist:{}:{}", u, k)
                } else if let (Some(l), Some(k)) = (login, kind) {
                    format!("playlist:{}:{}", l, k)
                } else if let Some(uuid) = uuid {
                    format!("playlist:{}", uuid)
                } else {
                    "playlist:unknown".to_string()
                }
            }
            CollectionRef::Album { id } => format!("album:{}", id),
            CollectionRef::Artist { id } => format!("artist:{}", id),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumInfo {
    pub id: i64,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub year: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_uri: Option<String>,
    pub track_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    #[serde(rename = "ref")]
    pub collection_ref: CollectionRef,
    pub title: String,
    pub subtitle: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_uri: Option<String>,
    pub track_count: usize,
    pub tracks: Vec<Track>,
    pub artists: Vec<Artist>,
    pub albums: Vec<AlbumInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistInfo {
    #[serde(rename = "ref")]
    pub collection_ref: CollectionRef,
    pub key: String,
    pub title: String,
    pub owner: String,
    pub mine: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_uri: Option<String>,
    pub track_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    pub key: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub subtitle: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_uri: Option<String>,
    #[serde(rename = "ref", skip_serializing_if = "Option::is_none")]
    pub collection_ref: Option<CollectionRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seed: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricWord {
    pub time: f64,
    pub end: f64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub time: f64,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub words: Option<Vec<LyricWord>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsSource {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lyrics {
    pub synced: Option<Vec<LyricLine>>,
    pub text: Option<String>,
    pub source: Option<LyricsSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instrumental: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsQuery {
    pub id: String,
    pub title: String,
    pub artists: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineProgress {
    pub status: String,
    pub done: usize,
    pub total: usize,
    pub failed: usize,
}

pub type OfflineState = HashMap<String, OfflineProgress>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedInfo {
    pub key: String,
    pub title: String,
    pub subtitle: String,
    pub track_count: usize,
    pub saved_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheInfo {
    pub stream: u64,
    pub offline: u64,
    pub offline_tracks: usize,
    pub collections: Vec<SavedInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceInfo {
    pub title: String,
    pub artist: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_url: Option<String>,
    pub duration_sec: f64,
    pub position_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub commit: String,
    pub built_at: String,
    pub electron: String,
    pub chrome: String,
    pub node: String,
    pub platform: String,
    pub arch: String,
    pub packaged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioPlayerState {
    pub playing: bool,
    pub loading: bool,
    pub position: f64,
    pub duration: f64,
    pub volume: f32,
    pub speed: f32,
    pub track_id: Option<String>,
    pub error: Option<String>,
    pub is_bypassed: bool,
    pub ended_seq: u64,
}
