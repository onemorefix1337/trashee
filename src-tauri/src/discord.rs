use crate::types::PresenceInfo;
use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
use std::sync::{Arc, Mutex};

const CLIENT_ID: &str = "1494997149994160259";

struct DiscordInner {
    enabled: bool,
    last_info: Option<PresenceInfo>,
    client: Option<DiscordIpcClient>,
}

pub struct DiscordManager {
    inner: Arc<Mutex<DiscordInner>>,
}

impl DiscordManager {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(DiscordInner {
                enabled: false,
                last_info: None,
                client: None,
            })),
        }
    }

    pub fn is_available(&self) -> bool {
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
        let pending = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            g.enabled = on;
            if !on {
                if let Some(mut ipc) = g.client.take() {
                    let _ = ipc.clear_activity();
                    let _ = ipc.close();
                }
                None
            } else {
                g.last_info.clone()
            }
        };
        if on {
            if let Some(info) = pending {
                self.update(Some(info));
            }
        }
    }

    pub fn update(&self, info: Option<PresenceInfo>) {
        let should_send = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            g.last_info = info.clone();
            g.enabled
        };
        if !should_send {
            return;
        }

        let inner_arc = Arc::clone(&self.inner);
        std::thread::spawn(move || {
            let Ok(mut g) = inner_arc.lock() else {
                return;
            };
            if !g.enabled {
                return;
            }
            let Some(info) = info else {
                if let Some(ref mut ipc) = g.client {
                    let _ = ipc.clear_activity();
                }
                return;
            };

            if g.client.is_none() {
                if let Ok(mut ipc) = DiscordIpcClient::new(CLIENT_ID) {
                    if ipc.connect().is_ok() {
                        g.client = Some(ipc);
                    }
                }
            }

            if let Some(ref mut ipc) = g.client {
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
                    g.client = None;
                    if let Ok(mut fresh) = DiscordIpcClient::new(CLIENT_ID) {
                        if fresh.connect().is_ok() {
                            let mut retry_act = activity::Activity::new()
                                .details(&details)
                                .state(&state)
                                .activity_type(activity::ActivityType::Listening);
                            if let Some(cover) = cover_opt {
                                retry_act =
                                    retry_act.assets(activity::Assets::new().large_image(cover));
                            }
                            if fresh.set_activity(retry_act).is_ok() {
                                g.client = Some(fresh);
                            } else {
                                let _ = fresh.close();
                            }
                        }
                    }
                }
            }
        });
    }
}

fn clamp_rpc_text(raw: &str, fallback: &str) -> String {
    let trimmed = raw.trim();
    let base = if trimmed.is_empty() { fallback } else { trimmed };
    let mut out: String = base.chars().take(120).collect();
    if out.chars().count() < 2 {
        out.push(' ');
    }
    out
}
