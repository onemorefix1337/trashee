use crate::storage::app_data_dir;
use crate::tray::MAIN_WINDOW_LABEL;
use hmac::{Hmac, Mac};
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::net::{IpAddr, SocketAddr, UdpSocket as StdUdpSocket};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::sync::{mpsc, watch};

type HmacSha256 = Hmac<Sha256>;

const DEFAULT_SYNC_PORT: u16 = 47874;
const DISCOVERY_PORT: u16 = 47875;
const DISCOVER_MESSAGE: &str = "TRASHEE-DISCOVER 1";
const PAIR_TTL_MS: u64 = 120_000;
const AUTH_SKEW_MS: i64 = 15 * 60 * 1000;
const SSE_PING_SECS: u64 = 20;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStatus {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub online: bool,
    pub state: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub enabled: bool,
    pub host_name: String,
    pub addresses: Vec<String>,
    pub devices: Vec<DeviceStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingResult {
    pub code: String,
    pub expires_at: u64,
    pub addresses: Vec<String>,
    pub qr_payload: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairedDevice {
    id: String,
    name: String,
    platform: String,
    token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SyncStore {
    server_id: String,
    devices: Vec<PairedDevice>,
}

struct ActivePair {
    code: String,
    expires_at: u64,
}

struct LiveConn {
    conn_id: u64,
    tx: mpsc::UnboundedSender<String>,
}

struct SyncState {
    enabled: bool,
    port: u16,
    store: SyncStore,
    active_pair: Option<ActivePair>,
    host_state: Option<Value>,
    device_states: HashMap<String, Value>,
    streams: HashMap<String, LiveConn>,
    shutdown: Option<watch::Sender<bool>>,
}

pub struct SyncManager {
    inner: Arc<SyncInner>,
}

struct SyncInner {
    host_name: String,
    store_path: PathBuf,
    conn_seq: AtomicU64,
    state: Mutex<SyncState>,
}

impl SyncManager {
    pub fn new() -> Self {
        let store_path = app_data_dir().join("sync.json");
        let mut store: SyncStore = fs::read_to_string(&store_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        if store.server_id.is_empty() {
            let mut raw = [0u8; 16];
            rand::thread_rng().fill(&mut raw);
            store.server_id = hex::encode(raw);
            save_store(&store_path, &store);
        }

        Self {
            inner: Arc::new(SyncInner {
                host_name: resolve_host_name(),
                store_path,
                conn_seq: AtomicU64::new(1),
                state: Mutex::new(SyncState {
                    enabled: false,
                    port: 0,
                    store,
                    active_pair: None,
                    host_state: None,
                    device_states: HashMap::new(),
                    streams: HashMap::new(),
                    shutdown: None,
                }),
            }),
        }
    }

    pub async fn set_enabled(&self, app: &AppHandle, on: bool) -> SyncStatus {
        if !on {
            self.stop_servers(app);
            return self.status();
        }

        {
            let st = self.inner.state.lock().unwrap();
            if st.enabled {
                let port = st.port;
                let devices = device_list(&st, None);
                drop(st);
                return build_status(&self.inner.host_name, true, port, devices);
            }
        }

        let listener = match TcpListener::bind(("0.0.0.0", DEFAULT_SYNC_PORT)).await {
            Ok(l) => l,
            Err(_) => match TcpListener::bind(("0.0.0.0", 0)).await {
                Ok(l) => l,
                Err(_) => return self.status(),
            },
        };
        let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
        let (shutdown_tx, shutdown_rx) = watch::channel(false);

        {
            let mut st = self.inner.state.lock().unwrap();
            if let Some(old) = st.shutdown.take() {
                let _ = old.send(true);
            }
            st.enabled = true;
            st.port = port;
            st.shutdown = Some(shutdown_tx);
        }

        let inner_http = Arc::clone(&self.inner);
        let app_http = app.clone();
        let mut rx_http = shutdown_rx.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::select! {
                    changed = rx_http.changed() => {
                        if changed.is_err() || *rx_http.borrow() {
                            break;
                        }
                    }
                    accepted = listener.accept() => {
                        let Ok((stream, _)) = accepted else { break };
                        let inner = Arc::clone(&inner_http);
                        let app_h = app_http.clone();
                        let rx_conn = rx_http.clone();
                        tauri::async_runtime::spawn(async move {
                            handle_connection(stream, inner, app_h, rx_conn).await;
                        });
                    }
                }
            }
        });

        let inner_udp = Arc::clone(&self.inner);
        let mut rx_udp = shutdown_rx;
        tauri::async_runtime::spawn(async move {
            let Ok(sock) = UdpSocket::bind(("0.0.0.0", DISCOVERY_PORT)).await else {
                return;
            };
            let mut buf = [0u8; 512];
            loop {
                tokio::select! {
                    changed = rx_udp.changed() => {
                        if changed.is_err() || *rx_udp.borrow() {
                            break;
                        }
                    }
                    recv = sock.recv_from(&mut buf) => {
                        let Ok((n, peer)) = recv else { break };
                        let msg = std::str::from_utf8(&buf[..n]).unwrap_or("").trim();
                        if msg != DISCOVER_MESSAGE {
                            continue;
                        }
                        let (server_id, port_now, enabled) = {
                            let st = inner_udp.state.lock().unwrap();
                            (st.store.server_id.clone(), st.port, st.enabled)
                        };
                        if !enabled || port_now == 0 {
                            continue;
                        }
                        let reply = json!({
                            "app": "trashee",
                            "id": server_id,
                            "name": inner_udp.host_name,
                            "port": port_now,
                        })
                        .to_string();
                        let _ = sock.send_to(reply.as_bytes(), peer).await;
                    }
                }
            }
        });

        self.status()
    }

    pub fn stop_servers(&self, app: &AppHandle) {
        let mut st = self.inner.state.lock().unwrap();
        if let Some(tx) = st.shutdown.take() {
            let _ = tx.send(true);
        }
        st.enabled = false;
        st.port = 0;
        st.active_pair = None;
        st.streams.clear();
        st.device_states.clear();
        let devices = device_list(&st, None);
        drop(st);
        let _ = app.emit_to(MAIN_WINDOW_LABEL, "sync:devices", devices);
    }

    pub fn status(&self) -> SyncStatus {
        let (enabled, port, devices) = {
            let st = self.inner.state.lock().unwrap();
            (st.enabled, st.port, device_list(&st, None))
        };
        build_status(&self.inner.host_name, enabled, port, devices)
    }

    pub fn start_pair(&self) -> Option<PairingResult> {
        let (port, server_id) = {
            let st = self.inner.state.lock().unwrap();
            if !st.enabled || st.port == 0 {
                return None;
            }
            (st.port, st.store.server_id.clone())
        };
        let n: u32 = rand::thread_rng().gen_range(0..1_000_000);
        let code = format!("{n:06}");
        let expires_at = now_ms().saturating_add(PAIR_TTL_MS);
        let addresses = addresses_with_port(port);
        {
            let mut st = self.inner.state.lock().unwrap();
            if !st.enabled || st.port != port {
                return None;
            }
            st.active_pair = Some(ActivePair {
                code: code.clone(),
                expires_at,
            });
        }
        let qr_payload = addresses
            .first()
            .map(|addr| format!("trashee-sync://{addr}?code={code}&id={server_id}"))
            .unwrap_or_default();
        Some(PairingResult {
            code,
            expires_at,
            addresses,
            qr_payload,
        })
    }

    pub fn cancel_pair(&self) {
        self.inner.state.lock().unwrap().active_pair = None;
    }

    pub fn forget(&self, app: &AppHandle, device_id: &str) {
        let (store_snap, devices) = {
            let mut st = self.inner.state.lock().unwrap();
            st.store.devices.retain(|d| d.id != device_id);
            st.device_states.remove(device_id);
            st.streams.remove(device_id);
            broadcast_devices(&st);
            (st.store.clone(), device_list(&st, None))
        };
        save_store(&self.inner.store_path, &store_snap);
        let _ = app.emit_to(MAIN_WINDOW_LABEL, "sync:devices", devices);
    }

    pub fn publish_host(&self, now_playing: Option<Value>) {
        let mut st = self.inner.state.lock().unwrap();
        let formatted = now_playing.map(|mut v| {
            if let Some(obj) = v.as_object_mut() {
                obj.insert("device".to_string(), json!("host"));
                obj.insert("name".to_string(), json!(self.inner.host_name));
            }
            v
        });
        st.host_state = formatted.clone();
        let data = serde_json::to_string(&formatted).unwrap_or_else(|_| "null".to_string());
        let frame = sse_frame("host", &data);
        for conn in st.streams.values() {
            let _ = conn.tx.send(frame.clone());
        }
    }

    pub fn send_command(&self, target: &str, mut command: Value) -> bool {
        let st = self.inner.state.lock().unwrap();
        let Some(conn) = st.streams.get(target) else {
            return false;
        };
        if let Some(obj) = command.as_object_mut() {
            obj.insert(
                "from".to_string(),
                json!({ "id": "host", "name": self.inner.host_name }),
            );
        }
        let frame = sse_frame("command", &command.to_string());
        conn.tx.send(frame).is_ok()
    }

    pub fn send_handoff(&self, target: &str, mut handoff: Value) -> bool {
        let st = self.inner.state.lock().unwrap();
        let Some(conn) = st.streams.get(target) else {
            return false;
        };
        if let Some(obj) = handoff.as_object_mut() {
            obj.insert("from".to_string(), json!("host"));
            obj.insert("fromName".to_string(), json!(self.inner.host_name));
        }
        let frame = sse_frame("handoff", &handoff.to_string());
        conn.tx.send(frame).is_ok()
    }

    pub fn send_pull(&self, target: &str) -> bool {
        let st = self.inner.state.lock().unwrap();
        let Some(conn) = st.streams.get(target) else {
            return false;
        };
        let payload = json!({
            "from": { "id": "host", "name": self.inner.host_name }
        });
        let frame = sse_frame("pull", &payload.to_string());
        conn.tx.send(frame).is_ok()
    }

    pub fn publish_room(&self, room_state: Value) -> usize {
        let st = self.inner.state.lock().unwrap();
        let frame = sse_frame("room", &room_state.to_string());
        let mut sent = 0usize;
        for conn in st.streams.values() {
            if conn.tx.send(frame.clone()).is_ok() {
                sent += 1;
            }
        }
        sent
    }
}

async fn handle_connection(
    stream: TcpStream,
    inner: Arc<SyncInner>,
    app: AppHandle,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let (read_half, mut write_half) = stream.into_split();
    let mut reader = BufReader::new(read_half);

    let mut request_line = String::new();
    if reader.read_line(&mut request_line).await.unwrap_or(0) == 0 {
        return;
    }
    let mut parts = request_line.trim().split_whitespace();
    let method = parts.next().unwrap_or("").to_ascii_uppercase();
    let raw_target = parts.next().unwrap_or("/");
    let path = raw_target.split('?').next().unwrap_or("/");

    let mut headers: HashMap<String, String> = HashMap::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).await.unwrap_or(0) == 0 {
            return;
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_len: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0)
        .min(2 * 1024 * 1024);

    let mut body = vec![0u8; content_len];
    if content_len > 0 && reader.read_exact(&mut body).await.is_err() {
        return;
    }

    if method == "POST" && path == "/pair" {
        let (status, json_body) = handle_pair(&inner, &app, &body);
        let _ = write_http(&mut write_half, status, &json_body).await;
        return;
    }

    let Some(device) = authenticate(&inner, &method, path, &headers, &body) else {
        let _ = write_http(&mut write_half, 401, r#"{"error":"unauthorized"}"#).await;
        return;
    };

    if method == "GET" && path == "/events" {
        let sse_head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\n\r\n";
        if write_half.write_all(sse_head.as_bytes()).await.is_err() {
            return;
        }

        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        let conn_id = inner.conn_seq.fetch_add(1, Ordering::SeqCst);

        let (hello_frame, host_frame, initial_devices_frame, all_devices) = {
            let mut st = inner.state.lock().unwrap();
            st.streams.insert(
                device.id.clone(),
                LiveConn {
                    conn_id,
                    tx: tx.clone(),
                },
            );
            let hello = sse_frame(
                "hello",
                &json!({ "now": now_ms(), "serverName": inner.host_name }).to_string(),
            );
            let host_json =
                serde_json::to_string(&st.host_state).unwrap_or_else(|_| "null".to_string());
            let host_f = sse_frame("host", &host_json);
            let peers = device_list(&st, Some(&device.id));
            let peers_f = sse_frame(
                "devices",
                &serde_json::to_string(&peers).unwrap_or_else(|_| "[]".to_string()),
            );
            broadcast_devices_except(&st, Some(&device.id));
            let all = device_list(&st, None);
            (hello, host_f, peers_f, all)
        };
        let _ = app.emit_to(MAIN_WINDOW_LABEL, "sync:devices", all_devices);

        let initial_bytes = format!("{hello_frame}{host_frame}{initial_devices_frame}");
        if write_half.write_all(initial_bytes.as_bytes()).await.is_err()
            || write_half.flush().await.is_err()
        {
            cleanup_stream(&inner, &app, &device.id, conn_id);
            return;
        }

        let mut ping_interval =
            tokio::time::interval(std::time::Duration::from_secs(SSE_PING_SECS));
        ping_interval.tick().await;

        loop {
            tokio::select! {
                changed = shutdown_rx.changed() => {
                    if changed.is_err() || *shutdown_rx.borrow() {
                        break;
                    }
                }
                msg = rx.recv() => {
                    let Some(frame) = msg else { break };
                    if write_half.write_all(frame.as_bytes()).await.is_err()
                        || write_half.flush().await.is_err()
                    {
                        break;
                    }
                }
                _ = ping_interval.tick() => {
                    if write_half.write_all(b": ping\n\n").await.is_err()
                        || write_half.flush().await.is_err()
                    {
                        break;
                    }
                }
            }
        }

        cleanup_stream(&inner, &app, &device.id, conn_id);
        return;
    }

    if method == "POST" && path == "/state" {
        let Ok(mut val) = serde_json::from_slice::<Value>(&body) else {
            let _ = write_http(&mut write_half, 400, r#"{"error":"bad_json"}"#).await;
            return;
        };
        if let Some(obj) = val.as_object_mut() {
            obj.insert("device".to_string(), json!(device.id));
            obj.insert("name".to_string(), json!(device.name));
        }
        let all_devices = {
            let mut st = inner.state.lock().unwrap();
            let has_track = val.get("track").map(|t| !t.is_null()).unwrap_or(false);
            if has_track {
                st.device_states.insert(device.id.clone(), val);
            } else {
                st.device_states.remove(&device.id);
            }
            broadcast_devices(&st);
            device_list(&st, None)
        };
        let _ = app.emit_to(MAIN_WINDOW_LABEL, "sync:devices", all_devices);
        let _ = write_http(&mut write_half, 200, r#"{"ok":true}"#).await;
        return;
    }

    if method == "POST" && path == "/command" {
        let Ok(val) = serde_json::from_slice::<Value>(&body) else {
            let _ = write_http(&mut write_half, 400, r#"{"error":"bad_json"}"#).await;
            return;
        };
        let target = val.get("target").and_then(|v| v.as_str()).unwrap_or("host");
        let Some(mut cmd) = val.get("command").cloned() else {
            let _ = write_http(&mut write_half, 400, r#"{"error":"missing_command"}"#).await;
            return;
        };
        if target.is_empty() || target == "host" {
            let _ = app.emit_to(MAIN_WINDOW_LABEL, "sync:command", json!({ "command": cmd }));
            let _ = write_http(&mut write_half, 200, r#"{"ok":true}"#).await;
            return;
        }
        if let Some(obj) = cmd.as_object_mut() {
            obj.insert(
                "from".to_string(),
                json!({ "id": device.id, "name": device.name }),
            );
        }
        let delivered = {
            let st = inner.state.lock().unwrap();
            st.streams
                .get(target)
                .map(|c| c.tx.send(sse_frame("command", &cmd.to_string())).is_ok())
                .unwrap_or(false)
        };
        let code = if delivered { 200 } else { 404 };
        let _ = write_http(&mut write_half, code, r#"{"ok":true}"#).await;
        return;
    }

    if method == "POST" && path == "/handoff" {
        let Ok(val) = serde_json::from_slice::<Value>(&body) else {
            let _ = write_http(&mut write_half, 400, r#"{"error":"bad_json"}"#).await;
            return;
        };
        let target = val.get("target").and_then(|v| v.as_str()).unwrap_or("host");
        let Some(mut handoff) = val.get("handoff").cloned() else {
            let _ = write_http(&mut write_half, 400, r#"{"error":"missing_handoff"}"#).await;
            return;
        };
        if target.is_empty() || target == "host" {
            let _ = app.emit_to(
                MAIN_WINDOW_LABEL,
                "sync:handoff",
                json!({
                    "from": { "id": device.id, "name": device.name },
                    "handoff": handoff
                }),
            );
            let _ = write_http(&mut write_half, 200, r#"{"ok":true}"#).await;
            return;
        }
        if let Some(obj) = handoff.as_object_mut() {
            obj.insert("from".to_string(), json!(device.id));
            obj.insert("fromName".to_string(), json!(device.name));
        }
        let delivered = {
            let st = inner.state.lock().unwrap();
            st.streams
                .get(target)
                .map(|c| {
                    c.tx.send(sse_frame("handoff", &handoff.to_string()))
                        .is_ok()
                })
                .unwrap_or(false)
        };
        let code = if delivered { 200 } else { 404 };
        let _ = write_http(&mut write_half, code, r#"{"ok":true}"#).await;
        return;
    }

    if method == "POST" && path == "/pull" {
        let Ok(val) = serde_json::from_slice::<Value>(&body) else {
            let _ = write_http(&mut write_half, 400, r#"{"error":"bad_json"}"#).await;
            return;
        };
        let target = val.get("target").and_then(|v| v.as_str()).unwrap_or("host");
        let from_obj = json!({ "from": { "id": device.id, "name": device.name } });
        if target.is_empty() || target == "host" {
            let _ = app.emit_to(MAIN_WINDOW_LABEL, "sync:pull", from_obj);
            let _ = write_http(&mut write_half, 200, r#"{"ok":true}"#).await;
            return;
        }
        let delivered = {
            let st = inner.state.lock().unwrap();
            st.streams
                .get(target)
                .map(|c| {
                    c.tx.send(sse_frame("pull", &from_obj.to_string()))
                        .is_ok()
                })
                .unwrap_or(false)
        };
        let code = if delivered { 200 } else { 404 };
        let _ = write_http(&mut write_half, code, r#"{"ok":true}"#).await;
        return;
    }

    let _ = write_http(&mut write_half, 404, r#"{"error":"not_found"}"#).await;
}

fn cleanup_stream(inner: &SyncInner, app: &AppHandle, device_id: &str, conn_id: u64) {
    let devices_opt = {
        let mut st = inner.state.lock().unwrap();
        let is_current = st
            .streams
            .get(device_id)
            .map(|c| c.conn_id == conn_id)
            .unwrap_or(false);
        if is_current {
            st.streams.remove(device_id);
            st.device_states.remove(device_id);
            broadcast_devices(&st);
            Some(device_list(&st, None))
        } else {
            None
        }
    };
    if let Some(devices) = devices_opt {
        let _ = app.emit_to(MAIN_WINDOW_LABEL, "sync:devices", devices);
    }
}

fn handle_pair(inner: &SyncInner, app: &AppHandle, body: &[u8]) -> (u16, String) {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct PairReq {
        device_id: String,
        #[serde(default)]
        name: String,
        #[serde(default)]
        platform: String,
        nonce: String,
        proof: String,
    }

    let Ok(req) = serde_json::from_slice::<PairReq>(body) else {
        return (400, r#"{"error":"bad_request"}"#.to_string());
    };
    if req.device_id.is_empty() || req.nonce.is_empty() || req.proof.is_empty() {
        return (400, r#"{"error":"bad_request"}"#.to_string());
    }

    let mut st = inner.state.lock().unwrap();
    let Some(active) = st.active_pair.as_ref() else {
        return (403, r#"{"error":"no_pairing"}"#.to_string());
    };
    if now_ms() > active.expires_at {
        st.active_pair = None;
        return (403, r#"{"error":"expired"}"#.to_string());
    }

    let expected_proof = pair_proof(&active.code, &req.device_id, &req.nonce);
    if !constant_time_eq(expected_proof.as_bytes(), req.proof.to_ascii_lowercase().as_bytes()) {
        return (403, r#"{"error":"invalid_code"}"#.to_string());
    }

    let mut raw_token = [0u8; 32];
    rand::thread_rng().fill(&mut raw_token);
    let token_hex = hex::encode(raw_token);
    let wrapped_hex = wrap_token(&raw_token, &active.code, &req.nonce);

    let (store_snap, server_id, devices) = {
        st.active_pair = None;
        st.store.devices.retain(|d| d.id != req.device_id);
        st.store.devices.push(PairedDevice {
            id: req.device_id,
            name: if req.name.trim().is_empty() {
                "Телефон".to_string()
            } else {
                req.name.trim().to_string()
            },
            platform: if req.platform.trim().is_empty() {
                "android".to_string()
            } else {
                req.platform.trim().to_string()
            },
            token: token_hex,
        });
        let store_snap = st.store.clone();
        let server_id = st.store.server_id.clone();
        broadcast_devices(&st);
        let devices = device_list(&st, None);
        (store_snap, server_id, devices)
    };
    drop(st);
    save_store(&inner.store_path, &store_snap);

    let _ = app.emit_to(MAIN_WINDOW_LABEL, "sync:devices", devices);
    let resp = json!({
        "serverId": server_id,
        "serverName": inner.host_name,
        "token": wrapped_hex,
    })
    .to_string();
    (200, resp)
}

fn authenticate(
    inner: &SyncInner,
    method: &str,
    path: &str,
    headers: &HashMap<String, String>,
    body: &[u8],
) -> Option<PairedDevice> {
    let device_id = headers.get("x-device")?;
    let time_str = headers.get("x-time")?;
    let nonce = headers.get("x-nonce")?;
    let sig = headers.get("x-sig")?;
    let time_ms: i64 = time_str.parse().ok()?;
    let now = now_ms() as i64;
    if (now - time_ms).abs() > AUTH_SKEW_MS {
        return None;
    }

    let device = {
        let st = inner.state.lock().unwrap();
        st.store.devices.iter().find(|d| &d.id == device_id)?.clone()
    };
    let expected = request_signature(&device.token, method, path, time_ms, nonce, body);
    if constant_time_eq(expected.as_bytes(), sig.to_ascii_lowercase().as_bytes()) {
        Some(device)
    } else {
        None
    }
}

async fn write_http(
    stream: &mut tokio::net::tcp::OwnedWriteHalf,
    status: u16,
    body: &str,
) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        _ => "Error",
    };
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    stream.write_all(body.as_bytes()).await?;
    stream.flush().await
}

fn sse_frame(event: &str, data: &str) -> String {
    format!("event: {event}\ndata: {data}\n\n")
}

fn device_list(st: &SyncState, exclude_id: Option<&str>) -> Vec<DeviceStatus> {
    st.store
        .devices
        .iter()
        .filter(|d| Some(d.id.as_str()) != exclude_id)
        .map(|d| DeviceStatus {
            id: d.id.clone(),
            name: d.name.clone(),
            platform: d.platform.clone(),
            online: st.streams.contains_key(&d.id),
            state: st.device_states.get(&d.id).cloned(),
        })
        .collect()
}

fn broadcast_devices(st: &SyncState) {
    broadcast_devices_except(st, None);
}

fn broadcast_devices_except(st: &SyncState, skip_id: Option<&str>) {
    if st.streams.is_empty() {
        return;
    }
    let serialized: Vec<(&str, String)> = st
        .store
        .devices
        .iter()
        .filter_map(|d| {
            let status = DeviceStatus {
                id: d.id.clone(),
                name: d.name.clone(),
                platform: d.platform.clone(),
                online: st.streams.contains_key(&d.id),
                state: st.device_states.get(&d.id).cloned(),
            };
            serde_json::to_string(&status)
                .ok()
                .map(|s| (d.id.as_str(), s))
        })
        .collect();
    for (id, conn) in &st.streams {
        if Some(id.as_str()) == skip_id {
            continue;
        }
        let mut json = String::with_capacity(64);
        json.push('[');
        let mut first = true;
        for (dev_id, entry) in &serialized {
            if *dev_id == id.as_str() {
                continue;
            }
            if !first {
                json.push(',');
            }
            first = false;
            json.push_str(entry);
        }
        json.push(']');
        let frame = sse_frame("devices", &json);
        let _ = conn.tx.send(frame);
    }
}

fn build_status(host_name: &str, enabled: bool, port: u16, devices: Vec<DeviceStatus>) -> SyncStatus {
    SyncStatus {
        enabled,
        host_name: host_name.to_string(),
        addresses: if enabled && port > 0 {
            addresses_with_port(port)
        } else {
            Vec::new()
        },
        devices,
    }
}

fn save_store(path: &PathBuf, store: &SyncStore) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string(store) {
        let _ = fs::write(path, json);
    }
}

fn is_lan_v4(ip: std::net::Ipv4Addr) -> bool {
    let o = ip.octets();
    o[0] == 192 && o[1] == 168
        || o[0] == 10
        || (o[0] == 172 && (16..=31).contains(&o[1]))
}

fn push_unique_ip(out: &mut Vec<std::net::Ipv4Addr>, ip: std::net::Ipv4Addr) {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_link_local() || ip.is_multicast() {
        return;
    }
    if !out.contains(&ip) {
        out.push(ip);
    }
}

const IP_CACHE_TTL: Duration = Duration::from_secs(10);

fn addresses_with_port(port: u16) -> Vec<String> {
    static IP_CACHE: OnceLock<Mutex<Option<(Instant, Vec<std::net::Ipv4Addr>)>>> = OnceLock::new();
    let cache = IP_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((fetched_at, ref ips)) = *guard {
            if fetched_at.elapsed() < IP_CACHE_TTL {
                return ips.iter().map(|ip| format!("{ip}:{port}")).collect();
            }
        }
    }

    let mut ips: Vec<std::net::Ipv4Addr> = Vec::new();

    #[cfg(target_os = "macos")]
    if let Ok(out) = std::process::Command::new("ifconfig").output() {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                let trimmed = line.trim();
                if let Some(rest) = trimmed.strip_prefix("inet ") {
                    if let Some(ip_str) = rest.split_whitespace().next() {
                        if let Ok(ip) = ip_str.parse::<std::net::Ipv4Addr>() {
                            push_unique_ip(&mut ips, ip);
                        }
                    }
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    if let Ok(out) = std::process::Command::new("ip").args(["-4", "addr"]).output() {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                let trimmed = line.trim();
                if let Some(rest) = trimmed.strip_prefix("inet ") {
                    if let Some(cidr) = rest.split_whitespace().next() {
                        if let Some(ip_str) = cidr.split('/').next() {
                            if let Ok(ip) = ip_str.parse::<std::net::Ipv4Addr>() {
                                push_unique_ip(&mut ips, ip);
                            }
                        }
                    }
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        if let Ok(out) = std::process::Command::new("ipconfig")
            .creation_flags(0x0800_0000)
            .output()
        {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout);
                for line in text.lines() {
                    if let Some((_, rhs)) = line.split_once(':') {
                        let candidate = rhs.trim().trim_end_matches("(Preferred)").trim();
                        if let Ok(ip) = candidate.parse::<std::net::Ipv4Addr>() {
                            push_unique_ip(&mut ips, ip);
                        }
                    }
                }
            }
        }
    }

    for probe in ["192.168.1.1:80", "192.168.0.1:80", "10.0.0.1:80", "8.8.8.8:80"] {
        if let Ok(target) = probe.parse::<SocketAddr>() {
            if let Ok(sock) = StdUdpSocket::bind("0.0.0.0:0") {
                if sock.connect(target).is_ok() {
                    if let Ok(local) = sock.local_addr() {
                        if let IpAddr::V4(v4) = local.ip() {
                            push_unique_ip(&mut ips, v4);
                        }
                    }
                }
            }
        }
    }

    ips.sort_by_key(|ip| if is_lan_v4(*ip) { 0 } else { 1 });
    let result = ips.iter().map(|ip| format!("{ip}:{port}")).collect();
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), ips));
    }
    result
}

fn resolve_host_name() -> String {
    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = std::process::Command::new("scutil")
            .args(["--get", "ComputerName"])
            .output()
        {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !s.is_empty() {
                    return s;
                }
            }
        }
    }
    for key in ["COMPUTERNAME", "HOSTNAME"] {
        if let Ok(v) = std::env::var(key) {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    if let Ok(s) = fs::read_to_string("/etc/hostname") {
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    "Компьютер".to_string()
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC accepts any key size");
    mac.update(data);
    let out = mac.finalize().into_bytes();
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&out);
    arr
}

fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hex::encode(hasher.finalize())
}

fn pair_proof(code: &str, device_id: &str, nonce: &str) -> String {
    let msg = format!("pair|{device_id}|{nonce}");
    hex::encode(hmac_sha256(code.as_bytes(), msg.as_bytes()))
}

fn wrap_token(raw_token: &[u8], code: &str, nonce: &str) -> String {
    let key = hmac_sha256(code.as_bytes(), format!("tok|{nonce}").as_bytes());
    let wrapped: Vec<u8> = raw_token
        .iter()
        .enumerate()
        .map(|(i, b)| b ^ key[i % key.len()])
        .collect();
    hex::encode(wrapped)
}

fn request_signature(
    token: &str,
    method: &str,
    path: &str,
    time_ms: i64,
    nonce: &str,
    body: &[u8],
) -> String {
    let canonical = format!("{method}\n{path}\n{time_ms}\n{nonce}\n{}", sha256_hex(body));
    hex::encode(hmac_sha256(token.as_bytes(), canonical.as_bytes()))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wrap_and_unwrap_token_match_android_xor() {
        let code = "123456";
        let nonce = "a1b2c3d4";
        let raw_token = [0x42u8; 32];
        let wrapped_hex = wrap_token(&raw_token, code, nonce);
        let wrapped = hex::decode(&wrapped_hex).unwrap();
        let key = hmac_sha256(code.as_bytes(), format!("tok|{nonce}").as_bytes());
        let unwrapped: Vec<u8> = wrapped
            .iter()
            .enumerate()
            .map(|(i, b)| b ^ key[i % key.len()])
            .collect();
        assert_eq!(unwrapped, raw_token);
    }

    #[test]
    fn pair_proof_and_request_signature_match_canonical_format() {
        let proof = pair_proof("654321", "dev-1", "deadbeef");
        assert_eq!(proof.len(), 64);
        let sig1 = request_signature(&"ab".repeat(32), "POST", "/state", 1700000000000, "n1", br#"{"a":1}"#);
        let sig2 = request_signature(&"ab".repeat(32), "POST", "/state", 1700000000000, "n1", br#"{"a":2}"#);
        assert_eq!(sig1.len(), 64);
        assert_ne!(sig1, sig2);
    }
}
