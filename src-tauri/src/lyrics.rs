use crate::types::{LyricLine, Lyrics, LyricsQuery, LyricsSource};
use crate::yandex::YandexMusicClient;
use regex::Regex;
use reqwest::Client;
use serde::Deserialize;
use std::sync::OnceLock;
use std::time::Duration;

const LRCLIB_BASE: &str = "https://lrclib.net/api";
const OVH_BASE: &str = "https://api.lyrics.ovh/v1";
const PROVIDER_TIMEOUT: Duration = Duration::from_secs(4);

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

fn looks_like_html(raw: &str) -> bool {
    let lower = raw.trim_start().to_lowercase();
    lower.starts_with("<!doctype") || lower.starts_with("<html") || lower.starts_with("<?xml")
}

pub fn clean_ovh_lyrics(raw: &str) -> String {
    let normalized = raw.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let mut lines: Vec<&str> = normalized.lines().collect();
    if let Some(first) = lines.first() {
        let lower = first.trim().to_lowercase();
        if lower.starts_with("paroles de la chanson ") {
            lines.remove(0);
            while lines.first().is_some_and(|l| l.trim().is_empty()) {
                lines.remove(0);
            }
        }
    }
    let joined = lines.join("\n");
    static RE_MULTI_BLANK: OnceLock<Regex> = OnceLock::new();
    let re = RE_MULTI_BLANK.get_or_init(|| Regex::new(r"\n{3,}").unwrap());
    re.replace_all(joined.trim(), "\n\n").to_string()
}

pub fn is_meaningful_lrc(lines: &[LyricLine], duration_sec: f64) -> bool {
    let non_empty: Vec<&LyricLine> = lines.iter().filter(|l| !l.text.trim().is_empty()).collect();
    if non_empty.len() >= 2 {
        return true;
    }
    if non_empty.len() == 1 {
        let t = non_empty[0].text.trim();
        return duration_sec <= 45.0 && t.chars().count() >= 10;
    }
    false
}

pub fn parse_lrc(source: &str) -> Vec<LyricLine> {
    static RE_TS: OnceLock<Regex> = OnceLock::new();
    static RE_OFF: OnceLock<Regex> = OnceLock::new();
    let ts_re = RE_TS.get_or_init(|| Regex::new(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]").unwrap());
    let off_re = RE_OFF.get_or_init(|| Regex::new(r"(?i)^\[offset:\s*([+-]?\d+)\s*\]").unwrap());

    let mut lines = Vec::new();
    let mut offset_ms: f64 = 0.0;

    for raw in source.trim_start_matches('\u{feff}').lines() {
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
                    .map(|f| {
                        let mut val = 0.0_f64;
                        let mut div = 1.0_f64;
                        for b in f.as_str().bytes() {
                            if b.is_ascii_digit() {
                                val = val * 10.0 + (b - b'0') as f64;
                                div *= 10.0;
                            }
                        }
                        val / div
                    })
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
            words: None,
        })
        .collect();
    parsed.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal));
    parsed
}

#[cfg(test)]
pub fn format_lrc(lines: &[LyricLine]) -> String {
    let mut out = String::new();
    for line in lines {
        let t = line.time.max(0.0);
        let total_cs = (t * 100.0).round() as u64;
        let mins = total_cs / 6000;
        let secs = (total_cs / 100) % 60;
        let cs = total_cs % 100;
        out.push_str(&format!("[{:02}:{:02}.{:02}] {}\n", mins, secs, cs, line.text.trim()));
    }
    out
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

fn same_artist_normalized(candidate: &str, wanted_normalized: &[String]) -> bool {
    let have = normalize_title(&candidate.replace(['&', ',', ';'], " "));
    if have.is_empty() {
        return false;
    }
    wanted_normalized
        .iter()
        .any(|want| have.contains(want) || want.contains(&have))
}

fn candidate_to_lyrics(c: &LrclibCandidate, duration_sec: f64) -> Option<Lyrics> {
    if c.instrumental == Some(true) {
        return Some(Lyrics {
            synced: None,
            text: None,
            source: Some(lrclib_source()),
            instrumental: Some(true),
        });
    }
    if let Some(synced) = &c.synced_lyrics {
        if !looks_like_html(synced) {
            let lines = parse_lrc(synced);
            if is_meaningful_lrc(&lines, duration_sec) {
                return Some(Lyrics {
                    synced: Some(lines),
                    text: None,
                    source: Some(lrclib_source()),
                    instrumental: None,
                });
            }
        }
    }
    let text = c.plain_lyrics.as_deref()?.trim_start_matches('\u{feff}').trim();
    if text.is_empty() || looks_like_html(text) {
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

fn pick_from_lrclib_list(list: &[LrclibCandidate], query: &LyricsQuery) -> Option<Lyrics> {
    let wanted_title = normalize_title(&query.title);
    let wanted_artists: Vec<String> = query
        .artists
        .iter()
        .map(|w| normalize_title(&w.replace(['&', ',', ';'], " ")))
        .filter(|w| !w.is_empty())
        .collect();
    let mut candidates: Vec<&LrclibCandidate> = list
        .iter()
        .filter(|c| {
            let t = c
                .track_name
                .as_deref()
                .map(normalize_title)
                .unwrap_or_default();
            let a = c.artist_name.as_deref().unwrap_or("");
            let normal_match = !wanted_title.is_empty()
                && t == wanted_title
                && same_artist_normalized(a, &wanted_artists);
            // Some LRCLIB entries swap artist and track name (e.g. "MACAN" / "ASPHALT 8")
            let a_norm = normalize_title(a);
            let swapped_match = !wanted_title.is_empty()
                && !a_norm.is_empty()
                && a_norm == wanted_title
                && same_artist_normalized(c.track_name.as_deref().unwrap_or(""), &wanted_artists);
            if !normal_match && !swapped_match {
                return false;
            }
            if let Some(d) = c.duration {
                if query.duration_sec > 0.0 {
                    return (d - query.duration_sec).abs() <= 8.0;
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
                .unwrap_or(8.0);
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
    candidates
        .first()
        .and_then(|c| candidate_to_lyrics(c, query.duration_sec))
}

async fn fetch_lrclib_search(http: &Client, url: &str, ua: &str, query: &LyricsQuery) -> Option<Lyrics> {
    let res = http
        .get(url)
        .header("User-Agent", ua)
        .header("Accept", "application/json")
        .timeout(PROVIDER_TIMEOUT)
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let list = res.json::<Vec<LrclibCandidate>>().await.ok()?;
    pick_from_lrclib_list(&list, query)
}

async fn fetch_ovh(http: &Client, artist: &str, title: &str, ua: &str) -> Option<Lyrics> {
    if artist.is_empty() || title.is_empty() {
        return None;
    }
    let ovh_url = format!(
        "{OVH_BASE}/{}/{}",
        urlencoding::encode(artist),
        urlencoding::encode(title)
    );
    let res = http
        .get(&ovh_url)
        .header("User-Agent", ua)
        .header("Accept", "application/json")
        .timeout(PROVIDER_TIMEOUT)
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let json = res.json::<serde_json::Value>().await.ok()?;
    let raw_text = json.get("lyrics").and_then(|v| v.as_str())?;
    if looks_like_html(raw_text) {
        return None;
    }
    let cleaned = clean_ovh_lyrics(raw_text);
    if cleaned.is_empty() {
        None
    } else {
        Some(Lyrics {
            synced: None,
            text: Some(cleaned),
            source: Some(ovh_source()),
            instrumental: None,
        })
    }
}

pub async fn resolve_lyrics(
    client: &YandexMusicClient,
    http: &Client,
    query: &LyricsQuery,
) -> Result<Lyrics, String> {
    // 1. Try Yandex first (LRC, then TEXT even if LRC returned a transient error)
    let mut yandex_auth_err: Option<String> = None;
    let mut best: Option<Lyrics> = None;

    match client.lyrics_download_url(&query.id, "LRC").await {
        Ok(Some(lrc)) => {
            if !looks_like_html(&lrc) {
                let lines = parse_lrc(&lrc);
                if is_meaningful_lrc(&lines, query.duration_sec) {
                    return Ok(Lyrics {
                        synced: Some(lines),
                        text: None,
                        source: Some(yandex_source()),
                        instrumental: None,
                    });
                }
            }
        }
        Ok(None) => {}
        Err(e) if e.is_auth_failure() => yandex_auth_err = Some(e.message),
        Err(_) => {}
    }

    if yandex_auth_err.is_none() {
        if let Ok(Some(txt)) = client.lyrics_download_url(&query.id, "TEXT").await {
            if !looks_like_html(&txt) {
                let t = txt.trim_start_matches('\u{feff}').trim();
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
    }

    // 2. Try LRCLIB exact /get first
    let artist = query.artists.first().map(|s| s.as_str()).unwrap_or("");
    let ua = format!(
        "trashee/{} (https://github.com/onemorefix1337/trashee)",
        env!("CARGO_PKG_VERSION")
    );
    if !artist.is_empty() && !query.title.is_empty() {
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
            .header("Accept", "application/json")
            .timeout(PROVIDER_TIMEOUT)
            .send()
            .await
        {
            if res.status().is_success() {
                if let Ok(c) = res.json::<LrclibCandidate>().await {
                    let dur_ok = match (c.duration, query.duration_sec > 0.0) {
                        (Some(d), true) => (d - query.duration_sec).abs() <= 8.0,
                        _ => true,
                    };
                    if dur_ok {
                        if let Some(l) = candidate_to_lyrics(&c, query.duration_sec) {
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
    }

    // 3. Query LRCLIB search endpoints and lyrics.ovh concurrently to avoid stacked timeouts
    let search_url_1 = format!(
        "{LRCLIB_BASE}/search?track_name={}&artist_name={}",
        urlencoding::encode(&query.title),
        urlencoding::encode(artist)
    );
    let search_url_2 = format!(
        "{LRCLIB_BASE}/search?q={}",
        urlencoding::encode(&format!("{artist} {}", query.title).trim())
    );
    let (s1, s2, ovh) = tokio::join!(
        fetch_lrclib_search(http, &search_url_1, &ua, query),
        fetch_lrclib_search(http, &search_url_2, &ua, query),
        fetch_ovh(http, artist, &query.title, &ua),
    );

    for cand in [s1, s2] {
        if let Some(l) = cand {
            if l.synced.is_some() {
                return Ok(l);
            }
            if best.is_none() {
                best = Some(l);
            }
        }
    }

    // 4. Prefer local Whisper synced cache over plain-only text or nothing
    if let Some(cached) = crate::whisper::load_cached_lyrics(&query.id) {
        if cached.synced.as_ref().is_some_and(|s| !s.is_empty()) {
            return Ok(cached);
        }
        if best.is_none() {
            best = Some(cached);
        }
    }

    if best.is_none() {
        best = ovh;
    }

    if let Some(b) = best {
        return Ok(b);
    }
    if let Some(err) = yandex_auth_err {
        return Err(err);
    }
    Ok(Lyrics {
        synced: None,
        text: None,
        source: None,
        instrumental: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_lrc_handles_bom_offset_and_multiple_stamps() {
        let raw = "\u{feff}[offset:+500]\n[00:01.00][00:10.50] Привет мир\n[00:05.25] Вторая строка\n";
        let lines = parse_lrc(raw);
        assert_eq!(lines.len(), 3);
        assert!((lines[0].time - 0.5).abs() < 1e-6);
        assert_eq!(lines[0].text, "Привет мир");
        assert!((lines[1].time - 4.75).abs() < 1e-6);
        assert!((lines[2].time - 10.0).abs() < 1e-6);
    }

    #[test]
    fn clean_ovh_strips_french_preamble() {
        let raw = "Paroles de la chanson Creep par Radiohead\r\n\r\nWhen you were here before\r\n\r\n\r\nCouldn't look you in the eye\r\n";
        let cleaned = clean_ovh_lyrics(raw);
        assert_eq!(cleaned, "When you were here before\n\nCouldn't look you in the eye");
    }

    #[test]
    fn lrc_roundtrip_and_meaningful_check() {
        let lines = vec![
            LyricLine {
                time: 1.25,
                text: "One".into(),
                words: None,
            },
            LyricLine {
                time: 62.5,
                text: "Two".into(),
                words: None,
            },
        ];
        assert!(is_meaningful_lrc(&lines, 180.0));
        assert!(!is_meaningful_lrc(&lines[..1], 180.0));
        let formatted = format_lrc(&lines);
        assert!(formatted.contains("[00:01.25] One"));
        assert!(formatted.contains("[01:02.50] Two"));
        let reparsed = parse_lrc(&formatted);
        assert_eq!(reparsed.len(), 2);
        assert!((reparsed[1].time - 62.5).abs() < 0.02);
    }
}
