use crate::types::PresenceInfo;
use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
use std::sync::mpsc::{self, Sender};

const CLIENT_ID: &str = "1494997149994160259";

enum DiscordCmd {
    SetEnabled(bool),
    Update(Option<PresenceInfo>),
}

/// Non-blocking Discord Rich Presence manager.
/// All named-pipe I/O runs on a single dedicated worker thread so the UI thread
/// can never stall or deadlock when Discord is busy, restarting, or closing.
pub struct DiscordManager {
    tx: Sender<DiscordCmd>,
}

impl DiscordManager {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel::<DiscordCmd>();
        std::thread::Builder::new()
            .name("trashee-discord-rpc".to_string())
            .spawn(move || {
                let mut enabled = false;
                let mut last_info: Option<PresenceInfo> = None;
                let mut client: Option<DiscordIpcClient> = None;

                while let Ok(cmd) = rx.recv() {
                    // Coalesce queued commands so rapid seeks/toggles never backlog pipe I/O.
                    let mut latest_enabled: Option<bool> = None;
                    let mut latest_info: Option<Option<PresenceInfo>> = None;
                    match cmd {
                        DiscordCmd::SetEnabled(on) => latest_enabled = Some(on),
                        DiscordCmd::Update(info) => latest_info = Some(info),
                    }
                    while let Ok(next) = rx.try_recv() {
                        match next {
                            DiscordCmd::SetEnabled(on) => latest_enabled = Some(on),
                            DiscordCmd::Update(info) => latest_info = Some(info),
                        }
                    }

                    if let Some(info) = latest_info {
                        last_info = info;
                    }
                    if let Some(on) = latest_enabled {
                        enabled = on;
                        if !on {
                            if let Some(mut ipc) = client.take() {
                                let _ = ipc.clear_activity();
                                let _ = ipc.close();
                            }
                            continue;
                        }
                    }

                    if !enabled {
                        continue;
                    }

                    let Some(ref info) = last_info else {
                        if let Some(ref mut ipc) = client {
                            if ipc.clear_activity().is_err() {
                                let _ = ipc.close();
                                client = None;
                            }
                        }
                        continue;
                    };

                    if client.is_none() {
                        if let Ok(mut ipc) = DiscordIpcClient::new(CLIENT_ID) {
                            if ipc.connect().is_ok() {
                                client = Some(ipc);
                            }
                        }
                    }

                    if let Some(ref mut ipc) = client {
                        let details = clamp_rpc_text(&info.title, "trashee");
                        let state = clamp_rpc_text(&info.artist, "Яндекс Музыка");

                        let mut act = activity::Activity::new()
                            .details(&details)
                            .state(&state)
                            .activity_type(activity::ActivityType::Listening);

                        if info.duration_sec > 0.0 {
                            let now = std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|d| d.as_secs() as i64)
                                .unwrap_or(0);
                            let pos = (info.position_sec.max(0.0)).round() as i64;
                            let dur = info.duration_sec.round() as i64;
                            let start = now - pos;
                            let end = start + dur.max(1);
                            act = act.timestamps(activity::Timestamps::new().start(start).end(end));
                        }

                        let cover_opt = info
                            .cover_url
                            .as_deref()
                            .filter(|u| u.starts_with("https://") && u.len() <= 256);
                        if let Some(cover) = cover_opt {
                            act = act.assets(activity::Assets::new().large_image(cover));
                        }

                        if ipc.set_activity(act).is_err() {
                            let _ = ipc.close();
                            client = None;
                            // Retry once with a fresh connection in case Discord restarted.
                            if let Ok(mut fresh) = DiscordIpcClient::new(CLIENT_ID) {
                                if fresh.connect().is_ok() {
                                    let mut retry_act = activity::Activity::new()
                                        .details(&details)
                                        .state(&state)
                                        .activity_type(activity::ActivityType::Listening);
                                    if info.duration_sec > 0.0 {
                                        let now = std::time::SystemTime::now()
                                            .duration_since(std::time::UNIX_EPOCH)
                                            .map(|d| d.as_secs() as i64)
                                            .unwrap_or(0);
                                        let pos = (info.position_sec.max(0.0)).round() as i64;
                                        let dur = info.duration_sec.round() as i64;
                                        let start = now - pos;
                                        let end = start + dur.max(1);
                                        retry_act = retry_act.timestamps(
                                            activity::Timestamps::new().start(start).end(end),
                                        );
                                    }
                                    if let Some(cover) = cover_opt {
                                        retry_act = retry_act
                                            .assets(activity::Assets::new().large_image(cover));
                                    }
                                    if fresh.set_activity(retry_act).is_ok() {
                                        client = Some(fresh);
                                    } else {
                                        let _ = fresh.close();
                                    }
                                }
                            }
                        }
                    }
                }
            })
            .ok();

        Self { tx }
    }

    pub fn check_available() -> bool {
        #[cfg(windows)]
        {
            (0..=9).any(|i| {
                std::path::Path::new(&format!(r"\\?\pipe\discord-ipc-{i}")).exists()
            })
        }
        #[cfg(not(windows))]
        {
            for var in ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"] {
                if let Ok(dir) = std::env::var(var) {
                    let base = std::path::Path::new(&dir);
                    if (0..=9).any(|i| base.join(format!("discord-ipc-{i}")).exists())
                        || (0..=9).any(|i| {
                            base.join(format!("app/com.discordapp.Discord/discord-ipc-{i}"))
                                .exists()
                        })
                    {
                        return true;
                    }
                }
            }
            (0..=9).any(|i| std::path::Path::new(&format!("/tmp/discord-ipc-{i}")).exists())
        }
    }

    pub fn set_enabled(&self, on: bool) {
        let _ = self.tx.send(DiscordCmd::SetEnabled(on));
    }

    pub fn update(&self, info: Option<PresenceInfo>) {
        let _ = self.tx.send(DiscordCmd::Update(info));
    }
}

fn clamp_rpc_text(raw: &str, fallback: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() < 2 {
        return fallback.to_string();
    }
    trimmed.chars().take(120).collect()
}
