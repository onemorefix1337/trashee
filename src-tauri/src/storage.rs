use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const STREAM_CACHE_LIMIT: u64 = 400 * 1024 * 1024;

pub fn app_data_dir() -> PathBuf {
    if let Some(proj) = directories::ProjectDirs::from("app", "trashee", "trashee") {
        // On Windows ProjectDirs uses Roaming\trashee\trashee; Electron uses Roaming\trashee.
        // Keep Electron's data dir path so existing tokens, cache, and settings carry over!
        let parent = proj.data_dir().parent().unwrap_or_else(|| proj.data_dir());
        let dir = parent.to_path_buf();
        let _ = fs::create_dir_all(&dir);
        return dir;
    }
    let fallback = std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("trashee-data");
    let _ = fs::create_dir_all(&fallback);
    fallback
}

pub fn token_file() -> PathBuf {
    app_data_dir().join("token")
}

pub fn read_token() -> Option<String> {
    let raw = fs::read_to_string(token_file()).ok()?;
    let trimmed = raw.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

pub fn save_token(token: &str) -> Result<(), String> {
    fs::write(token_file(), token).map_err(|e| format!("Failed to save token: {e}"))
}

pub fn clear_token() {
    let _ = fs::remove_file(token_file());
}

pub fn cache_dir(place: &str) -> PathBuf {
    let dir = app_data_dir().join("cache").join(place);
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn downloads_dir() -> PathBuf {
    if let Some(user_dirs) = directories::UserDirs::new() {
        if let Some(dl) = user_dirs.download_dir() {
            return dl.join("trashee");
        }
    }
    app_data_dir().join("downloads")
}

pub fn codec_to_ext(codec: &str) -> &'static str {
    match codec {
        "mp3" => "mp3",
        "aac" | "he-aac" => "aac",
        "flac" => "flac",
        "aac-mp4" | "he-aac-mp4" | "flac-mp4" | "mp4" => "m4a",
        "opus" | "webm" => "webm",
        _ => "mp3",
    }
}

pub fn find_cached_track(track_id: &str, quality: &str) -> Option<(PathBuf, String, String)> {
    // 1. Offline saved tracks match any quality
    let offline = cache_dir("offline");
    if let Ok(entries) = fs::read_dir(&offline) {
        let prefix = format!("{track_id}-");
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with(&prefix) {
                if let Some(ext) = name.rsplit('.').next() {
                    return Some((entry.path(), ext.to_string(), "offline".to_string()));
                }
            }
        }
    }

    // 2. Stream cache matches current quality
    let stream = cache_dir("stream");
    for ext in ["flac", "m4a", "aac", "mp3"] {
        let candidate = stream.join(format!("{track_id}-{quality}.{ext}"));
        if candidate.exists() {
            touch_file(&candidate);
            return Some((candidate, ext.to_string(), "stream".to_string()));
        }
    }
    None
}

pub fn find_fallback_cached(track_id: &str) -> Option<(PathBuf, String)> {
    let dir = cache_dir("fallback");
    for ext in ["mp3", "m4a", "aac", "webm", "opus"] {
        let candidate = dir.join(format!("{track_id}.{ext}"));
        if let Ok(meta) = fs::metadata(&candidate) {
            if meta.len() > 10_000 {
                touch_file(&candidate);
                return Some((candidate, ext.to_string()));
            }
        }
    }
    None
}

fn touch_file(path: &Path) {
    let now = filetime_now();
    if let Ok(f) = fs::OpenOptions::new().write(true).open(path) {
        let _ = f.set_modified(now);
    }
}

fn filetime_now() -> SystemTime {
    SystemTime::now()
}

pub fn evict_stream_cache(limit: u64) {
    let dir = cache_dir("stream");
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, u64, u64)> = Vec::new();
    let mut total = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let size = meta.len();
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        total += size;
        files.push((path, size, mtime));
    }
    if total <= limit {
        return;
    }
    files.sort_by_key(|(_, _, mtime)| *mtime);
    for (path, size, _) in files {
        if total <= limit {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

pub fn dir_size_and_count(place: &str) -> (u64, usize) {
    let dir = cache_dir(place);
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    let mut total = 0u64;
    let mut count = 0usize;
    for entry in entries.flatten() {
        if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                total += meta.len();
                count += 1;
            }
        }
    }
    (total, count)
}

pub fn clear_cache_place(place: &str) {
    let dir = cache_dir(place);
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let _ = fs::remove_file(entry.path());
        }
    }
}

pub fn safe_file_name(name: &str, max: usize) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()
            {
                ' '
            } else {
                c
            }
        })
        .collect();
    let collapsed: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed.trim_matches(|c: char| c == '.' || c.is_whitespace());
    let sliced: String = trimmed.chars().take(max).collect();
    let final_str = sliced.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if final_str.is_empty() {
        "track".to_string()
    } else {
        final_str.to_string()
    }
}
