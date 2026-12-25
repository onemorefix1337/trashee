use crate::storage::app_data_dir;
use crate::types::Track;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::RwLock;

const MAX_EVENTS: usize = 5000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListenEvent {
    pub track: Track,
    pub played_sec: f64,
    pub skipped: bool,
    pub timestamp_ms: u64,
    pub hour: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RankedTrack {
    pub track: Track,
    pub plays: u32,
    pub total_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RankedArtist {
    pub name: String,
    pub plays: u32,
    pub total_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsSummary {
    pub total_plays: u32,
    pub total_sec: f64,
    pub skips: u32,
    pub top_tracks: Vec<RankedTrack>,
    pub top_artists: Vec<RankedArtist>,
    pub recent: Vec<ListenEvent>,
    pub hourly: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeState {
    pub queue: Vec<Track>,
    pub index: isize,
    pub position: f64,
    pub saved_at_ms: u64,
}

pub struct StatsManager {
    events: RwLock<Vec<ListenEvent>>,
    stats_path: PathBuf,
    resume_path: PathBuf,
}

impl StatsManager {
    pub fn new() -> Self {
        let dir = app_data_dir();
        let stats_path = dir.join("history-stats.json");
        let resume_path = dir.join("resume-state.json");
        let events: Vec<ListenEvent> = fs::read_to_string(&stats_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        Self {
            events: RwLock::new(events),
            stats_path,
            resume_path,
        }
    }

    pub fn record(&self, track: Track, played_sec: f64, skipped: bool, hour: u8) {
        if played_sec < 3.0 && !skipped {
            return;
        }
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let ev = ListenEvent {
            track,
            played_sec: played_sec.max(0.0),
            skipped,
            timestamp_ms: now_ms,
            hour: hour % 24,
        };
        let snapshot = {
            let mut g = self.events.write().unwrap();
            // Deduplicate multi-window (main + HUD) or rapid re-records of the same track within 20s.
            if let Some(last) = g.last_mut() {
                if last.track.id == ev.track.id && now_ms.saturating_sub(last.timestamp_ms) < 20_000
                {
                    last.played_sec = last.played_sec.max(ev.played_sec);
                    last.skipped = last.skipped && ev.skipped;
                    last.timestamp_ms = now_ms;
                } else {
                    g.push(ev);
                }
            } else {
                g.push(ev);
            }
            if g.len() > MAX_EVENTS {
                let extra = g.len() - MAX_EVENTS;
                g.drain(0..extra);
            }
            g.clone()
        };
        if let Ok(json) = serde_json::to_string(&snapshot) {
            let _ = fs::write(&self.stats_path, json);
        }
    }

    pub fn summary(&self, days: Option<u32>) -> StatsSummary {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let cutoff = days.map(|d| now_ms.saturating_sub(d as u64 * 86_400_000));

        let events = self.events.read().unwrap();
        let mut total_plays = 0u32;
        let mut total_sec = 0.0f64;
        let mut skips = 0u32;
        let mut hourly = vec![0u32; 24];
        let mut by_track: HashMap<String, RankedTrack> = HashMap::new();
        let mut by_artist: HashMap<String, RankedArtist> = HashMap::new();
        let mut recent = Vec::new();

        for ev in events.iter().rev() {
            if let Some(min_ts) = cutoff {
                if ev.timestamp_ms < min_ts {
                    continue;
                }
            }
            if recent.len() < 40 && ev.played_sec >= 3.0 {
                let dup_prev = recent.last().is_some_and(|prev: &ListenEvent| {
                    prev.track.id == ev.track.id
                        && prev.timestamp_ms.saturating_sub(ev.timestamp_ms) < 20_000
                });
                if !dup_prev {
                    recent.push(ev.clone());
                }
            }
            total_sec += ev.played_sec;
            if ev.skipped {
                skips += 1;
            }
            if ev.played_sec >= 15.0 || !ev.skipped {
                total_plays += 1;
                hourly[(ev.hour as usize) % 24] += 1;
                let entry = by_track.entry(ev.track.id.clone()).or_insert_with(|| RankedTrack {
                    track: ev.track.clone(),
                    plays: 0,
                    total_sec: 0.0,
                });
                entry.plays += 1;
                entry.total_sec += ev.played_sec;

                for artist in &ev.track.artists {
                    let a = by_artist
                        .entry(artist.name.clone())
                        .or_insert_with(|| RankedArtist {
                            name: artist.name.clone(),
                            plays: 0,
                            total_sec: 0.0,
                        });
                    a.plays += 1;
                    a.total_sec += ev.played_sec;
                }
            }
        }

        let mut top_tracks: Vec<RankedTrack> = by_track.into_values().collect();
        top_tracks.sort_by(|a, b| b.plays.cmp(&a.plays).then(b.total_sec.total_cmp(&a.total_sec)));
        top_tracks.truncate(20);

        let mut top_artists: Vec<RankedArtist> = by_artist.into_values().collect();
        top_artists.sort_by(|a, b| b.plays.cmp(&a.plays).then(b.total_sec.total_cmp(&a.total_sec)));
        top_artists.truncate(15);

        StatsSummary {
            total_plays,
            total_sec,
            skips,
            top_tracks,
            top_artists,
            recent,
            hourly,
        }
    }

    pub fn clear(&self) {
        self.events.write().unwrap().clear();
        let _ = fs::remove_file(&self.stats_path);
    }

    pub fn save_resume(&self, state: ResumeState) {
        if let Ok(json) = serde_json::to_string(&state) {
            let _ = fs::write(&self.resume_path, json);
        }
    }

    pub fn load_resume(&self) -> Option<ResumeState> {
        fs::read_to_string(&self.resume_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .filter(|r: &ResumeState| !r.queue.is_empty() && r.index >= 0)
    }

    pub fn export_events(&self) -> Vec<ListenEvent> {
        self.events.read().unwrap().clone()
    }

    pub fn import_events(&self, events: Vec<ListenEvent>) {
        let mut g = self.events.write().unwrap();
        let mut kept = events;
        if kept.len() > MAX_EVENTS {
            let extra = kept.len() - MAX_EVENTS;
            kept.drain(0..extra);
        }
        *g = kept;
        if let Ok(json) = serde_json::to_string(&*g) {
            let _ = fs::write(&self.stats_path, json);
        }
    }
}
