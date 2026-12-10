use crate::types::{LyricLine, Lyrics, LyricsQuery, LyricsSource};
use crate::yandex::YandexMusicClient;
use regex::Regex;
use reqwest::Client;
use serde::Deserialize;
use std::sync::OnceLock;

const LRCLIB_BASE: &str = "https://lrclib.net/api";
const OVH_BASE: &str = "https://api.lyrics.ovh/v1";

fn yandex_source() -> LyricsSource {
    LyricsSource {
        name: "Яндекс Музыка".to_string(),
        url: None,
    }
}

fn lrclib_source() -> LyricsSource {
    LyricsSource {
        name: "LRCLIB".to_string(),
        url: Some("https://lrclib.net".to_string()),
    }
}

fn ovh_source() -> LyricsSource {
    LyricsSource {
        name: "lyrics.ovh".to_string(),
        url: Some("https://lyrics.ovh".to_string()),
    }
}

pub fn parse_lrc(source: &str) -> Vec<LyricLine> {
    static RE_TS: OnceLock<Regex> = OnceLock::new();
    static RE_OFF: OnceLock<Regex> = OnceLock::new();
    let ts_re = RE_TS.get_or_init(|| Regex::new(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]").unwrap());
    let off_re = RE_OFF.get_or_init(|| Regex::new(r"(?i)^\[offset:\s*([+-]?\d+)\s*\]").unwrap());

    let mut lines = Vec::new();
    let mut offset_ms: f64 = 0.0;

    for raw in source.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(cap) = off_re.captures(line) {
            offset_ms = cap[1].parse::<f64>().unwrap_or(0.0);
            continue;
        }
        let stamps: Vec<f64> = ts_re
            .captures_iter(line)
            .map(|c| {
                let m: f64 = c[1].parse().unwrap_or(0.0);
                let s: f64 = c[2].parse().unwrap_or(0.0);
                let frac: f64 = c
                    .get(3)
                    .map(|f| format!("0.{}", f.as_str()).parse().unwrap_or(0.0))
                    .unwrap_or(0.0);
                m * 60.0 + s + frac
            })
            .collect();
        if stamps.is_empty() {
            continue;
        }
        let text = ts_re.replace_all(line, "").trim().to_string();
        for t in stamps {
            lines.push((t, text.clone()));
        }
    }

    let mut parsed: Vec<LyricLine> = lines
        .into_iter()
        .map(|(t, text)| LyricLine {
            time: (t - offset_ms / 1000.0).max(0.0),
            text,
        })
        .collect();
    parsed.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal));
    parsed
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrclibCandidate {
    track_name: Option<String>,
    artist_name: Option<String>,
    duration: Option<f64>,
    instrumental: Option<bool>,
    plain_lyrics: Option<String>,
    synced_lyrics: Option<String>,
}

fn normalize_title(title: &str) -> String {
    static RE_PARENS: OnceLock<Regex> = OnceLock::new();
    static RE_TAGS: OnceLock<Regex> = OnceLock::new();
    static RE_FEAT: OnceLock<Regex> = OnceLock::new();
    static RE_NON_ALNUM: OnceLock<Regex> = OnceLock::new();

    let parens = RE_PARENS.get_or_init(|| Regex::new(r"[(\[\{][^)\]\}]*[)\]\}]").unwrap());
    let tags = RE_TAGS.get_or_init(|| {
        Regex::new(r"(?i)\s[-–—]\s(?:.*\b)?(?:remaster(?:ed)?|live|version|mix|edit|radio|deluxe|bonus)\b.*$").unwrap()
    });
    let feat = RE_FEAT.get_or_init(|| Regex::new(r"(?i)\b(?:feat|ft|featuring)\b\.?.*$").unwrap());
    let non_alnum = RE_NON_ALNUM.get_or_init(|| Regex::new(r"[^\p{L}\p{N}]+").unwrap());

    let s = title.to_lowercase().replace('ё', "е");
    let s = parens.replace_all(&s, " ");
    let s = tags.replace_all(&s, " ");
    let s = feat.replace_all(&s, " ");
    non_alnum.replace_all(&s, " ").trim().to_string()
}

fn same_artist(candidate: &str, wanted: &[String]) -> bool {
    let have = normalize_title(&candidate.replace(['&', ',', ';'], " "));
    if have.is_empty() {
        return false;
    }
    wanted.iter().any(|w| {
        let want = normalize_title(&w.replace(['&', ',', ';'], " "));
        !want.is_empty() && (have.contains(&want) || want.contains(&have))
    })
}

fn candidate_to_lyrics(c: &LrclibCandidate) -> Option<Lyrics> {
    if c.instrumental == Some(true) {
        return Some(Lyrics {
            synced: None,
            text: None,
            source: Some(lrclib_source()),
            instrumental: Some(true),
        });
    }
    if let Some(synced) = &c.synced_lyrics {
        let lines = parse_lrc(synced);
        if !lines.is_empty() {
            return Some(Lyrics {
                synced: Some(lines),
                text: None,
                source: Some(lrclib_source()),
                instrumental: None,
            });
        }
    }
    let text = c.plain_lyrics.as_deref()?.trim();
    if text.is_empty() {
        None
    } else {
        Some(Lyrics {
            synced: None,
            text: Some(text.to_string()),
            source: Some(lrclib_source()),
            instrumental: None,
        })
    }
}

pub async fn resolve_lyrics(
    client: &YandexMusicClient,
    http: &Client,
    query: &LyricsQuery,
) -> Result<Lyrics, String> {
    // 1. Try Yandex first
    let mut yandex_err: Option<String> = None;
    let mut best: Option<Lyrics> = None;

    match client.lyrics_download_url(&query.id, "LRC").await {
        Ok(Some(lrc)) => {
            let lines = parse_lrc(&lrc);
            if !lines.is_empty() {
                return Ok(Lyrics {
                    synced: Some(lines),
                    text: None,
                    source: Some(yandex_source()),
                    instrumental: None,
                });
            }
        }
        Ok(None) => {}
        Err(e) => yandex_err = Some(e.message),
    }

    if yandex_err.is_none() {
        if let Ok(Some(txt)) = client.lyrics_download_url(&query.id, "TEXT").await {
            let t = txt.trim();
            if !t.is_empty() {
                best = Some(Lyrics {
                    synced: None,
                    text: Some(t.to_string()),
                    source: Some(yandex_source()),
                    instrumental: None,
                });
            }
        }
    }

    // 2. Try LRCLIB
    let artist = query.artists.first().map(|s| s.as_str()).unwrap_or("");
    let ua = format!(
        "trashee/{} (https://github.com/onemorefix1337/trashee)",
        env!("CARGO_PKG_VERSION")
    );
    let mut get_url = format!(
        "{LRCLIB_BASE}/get?track_name={}&artist_name={}&duration={}",
        urlencoding::encode(&query.title),
        urlencoding::encode(artist),
        query.duration_sec.round() as i64
    );
    if let Some(alb) = &query.album {
        if !alb.is_empty() {
            get_url.push_str(&format!("&album_name={}", urlencoding::encode(alb)));
        }
    }
    if let Ok(res) = http
        .get(&get_url)
        .header("User-Agent", &ua)
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .await
    {
        if res.status().is_success() {
            if let Ok(c) = res.json::<LrclibCandidate>().await {
                if let Some(l) = candidate_to_lyrics(&c) {
                    if l.synced.is_some() {
                        return Ok(l);
                    }
                    if best.is_none() {
                        best = Some(l);
                    }
                }
            }
        }
    }

    let search_url = format!(
        "{LRCLIB_BASE}/search?track_name={}&artist_name={}",
        urlencoding::encode(&query.title),
        urlencoding::encode(artist)
    );
    if let Ok(res) = http
        .get(&search_url)
        .header("User-Agent", &ua)
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .await
    {
        if res.status().is_success() {
            if let Ok(list) = res.json::<Vec<LrclibCandidate>>().await {
                let wanted_title = normalize_title(&query.title);
                let mut candidates: Vec<&LrclibCandidate> = list
                    .iter()
                    .filter(|c| {
                        let t = c.track_name.as_deref().map(normalize_title).unwrap_or_default();
                        let a = c.artist_name.as_deref().unwrap_or("");
                        if t != wanted_title || !same_artist(a, &query.artists) {
                            return false;
                        }
                        if let Some(d) = c.duration {
                            if query.duration_sec > 0.0 {
                                return (d - query.duration_sec).abs() <= 4.0;
                            }
                        }
                        true
                    })
                    .collect();
                candidates.sort_by(|a, b| {
                    let score = |c: &LrclibCandidate| -> f64 {
                        let gap = c
                            .duration
                            .map(|d| (d - query.duration_sec).abs())
                            .unwrap_or(4.0);
                        let base = if c.synced_lyrics.is_some() {
                            0.0
                        } else if c.plain_lyrics.is_some() {
                            100.0
                        } else {
                            200.0
                        };
                        base + gap
                    };
                    score(a)
                        .partial_cmp(&score(b))
                        .unwrap_or(std::cmp::Ordering::Equal)
                });
                if let Some(picked) = candidates.first() {
                    if let Some(l) = candidate_to_lyrics(picked) {
                        if l.synced.is_some() {
                            return Ok(l);
                        }
                        if best.is_none() {
                            best = Some(l);
                        }
                    }
                }
            }
        }
    }

    // 3. Try lyrics.ovh if we still have no text
    if best.is_none() && !artist.is_empty() && !query.title.is_empty() {
        let ovh_url = format!(
            "{OVH_BASE}/{}/{}",
            urlencoding::encode(artist),
            urlencoding::encode(&query.title)
        );
        if let Ok(res) = http
            .get(&ovh_url)
            .header("User-Agent", &ua)
            .timeout(std::time::Duration::from_secs(6))
            .send()
            .await
        {
            if res.status().is_success() {
                if let Ok(json) = res.json::<serde_json::Value>().await {
                    if let Some(raw_text) = json.get("lyrics").and_then(|v| v.as_str()) {
                        let cleaned = raw_text.replace("\r\n", "\n");
                        let trimmed = cleaned.trim();
                        if !trimmed.is_empty() {
                            best = Some(Lyrics {
                                synced: None,
                                text: Some(trimmed.to_string()),
                                source: Some(ovh_source()),
                                instrumental: None,
                            });
                        }
                    }
                }
            }
        }
    }

    if let Some(b) = best {
        return Ok(b);
    }
    if let Some(err) = yandex_err {
        return Err(err);
    }
    Ok(Lyrics {
        synced: None,
        text: None,
        source: None,
        instrumental: None,
    })
}
