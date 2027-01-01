use crate::decrypt::decrypt_encraw;
use crate::dsp::{DspProcessor, DspSettings, PreparedDsp};
use crate::fallback::FallbackManager;
use crate::storage::{
    app_data_dir, cache_dir, codec_to_ext, evict_stream_cache, find_cached_track,
    find_fallback_cached, STREAM_CACHE_LIMIT,
};
use crate::types::{AudioPlayerState, Quality};
use crate::yandex::YandexMusicClient;
use rodio::source::{SeekError, Source};
use rodio::{Decoder, OutputStream, OutputStreamHandle, Sink};
use rustfft::{num_complex::Complex, FftPlanner};
use std::f32::consts::PI;
use std::fs::{self, File};
use std::io::BufReader;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock, RwLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const EQ_BANDS: [f32; 10] = [
    31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0,
];
const SPEC_BARS: usize = 72;
const FFT_SIZE: usize = 1024;

#[derive(Clone, Copy)]
struct BiquadCoeffs {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
}

impl BiquadCoeffs {
    fn bypass() -> Self {
        Self {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
        }
    }

    fn compute(band: usize, freq: f32, sample_rate: f32, gain_db: f32) -> Self {
        if gain_db.abs() < 0.05 || freq >= sample_rate * 0.49 {
            return Self::bypass();
        }
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * freq / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let q = 1.0_f32;

        let (b0, b1, b2, a0, a1, a2) = if band == 0 {
            // lowshelf
            let alpha = sin_w0 / 2.0 * ((a + 1.0 / a) * (1.0 / 0.707 - 1.0) + 2.0).sqrt();
            let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
            (
                a * ((a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha),
                2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0),
                a * ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha),
                (a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha,
                -2.0 * ((a - 1.0) + (a + 1.0) * cos_w0),
                (a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha,
            )
        } else if band == EQ_BANDS.len() - 1 {
            // highshelf
            let alpha = sin_w0 / 2.0 * ((a + 1.0 / a) * (1.0 / 0.707 - 1.0) + 2.0).sqrt();
            let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
            (
                a * ((a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha),
                -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0),
                a * ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha),
                (a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha,
                2.0 * ((a - 1.0) - (a + 1.0) * cos_w0),
                (a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha,
            )
        } else {
            // peaking
            let alpha = sin_w0 / (2.0 * q);
            (
                1.0 + alpha * a,
                -2.0 * cos_w0,
                1.0 - alpha * a,
                1.0 + alpha / a,
                -2.0 * cos_w0,
                1.0 - alpha / a,
            )
        };

        Self {
            b0: b0 / a0,
            b1: b1 / a0,
            b2: b2 / a0,
            a1: a1 / a0,
            a2: a2 / a0,
        }
    }
}

#[derive(Clone, Copy, Default)]
struct BiquadState {
    z1: f32,
    z2: f32,
}

impl BiquadState {
    #[inline]
    fn process(&mut self, x: f32, c: &BiquadCoeffs) -> f32 {
        let y = c.b0 * x + self.z1;
        self.z1 = c.b1 * x - c.a1 * y + self.z2;
        self.z2 = c.b2 * x - c.a2 * y;
        y
    }
}

struct SharedEq {
    gains: [f32; 10],
    generation: u64,
}

struct SpectrumBuffer {
    ring: [f32; FFT_SIZE],
    pos: usize,
    sample_rate: u32,
}

struct SharedDsp {
    settings: DspSettings,
    generation: u64,
}

fn dsp_settings_path() -> PathBuf {
    app_data_dir().join("dsp.json")
}

fn cache_limit_path() -> PathBuf {
    app_data_dir().join("cache-limit")
}

fn load_dsp_settings() -> DspSettings {
    fs::read_to_string(dsp_settings_path())
        .ok()
        .and_then(|s| serde_json::from_str::<DspSettings>(&s).ok())
        .map(DspSettings::clamped)
        .unwrap_or_default()
}

static CACHE_LIMIT_BYTES: AtomicU64 = AtomicU64::new(0);

fn load_cache_limit_bytes() -> u64 {
    fs::read_to_string(cache_limit_path())
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|mb| mb.clamp(128, 16_384) * 1024 * 1024)
        .unwrap_or(STREAM_CACHE_LIMIT)
}

fn cached_limit_bytes() -> u64 {
    let cur = CACHE_LIMIT_BYTES.load(Ordering::Relaxed);
    if cur != 0 {
        return cur;
    }
    let loaded = load_cache_limit_bytes();
    CACHE_LIMIT_BYTES.store(loaded, Ordering::Relaxed);
    loaded
}

fn proxy_http_client() -> &'static reqwest::Client {
    static PROXY_HTTP: OnceLock<reqwest::Client> = OnceLock::new();
    PROXY_HTTP.get_or_init(crate::yandex::build_system_proxy_http_client)
}

struct EqSpectrumSource<S> {
    inner: S,
    channels: usize,
    sample_rate: u32,
    ch_idx: usize,
    eq_shared: Arc<RwLock<SharedEq>>,
    dsp_shared: Arc<RwLock<SharedDsp>>,
    dsp: DspProcessor,
    dsp_prepared: PreparedDsp,
    local_eq_gen: u64,
    local_dsp_gen: u64,
    coeffs: [BiquadCoeffs; 10],
    states: Vec<[BiquadState; 10]>,
    vis_active: Arc<AtomicBool>,
    spectrum: Arc<Mutex<SpectrumBuffer>>,
    frame_buf: [f32; 2],
    pending_r: Option<f32>,
    mono_acc: f32,
    chunk: [f32; 256],
    chunk_len: usize,
    eq_countdown: u16,
    frames_emitted: u64,
}

impl<S> EqSpectrumSource<S>
where
    S: Source<Item = f32>,
{
    fn new(
        inner: S,
        eq_shared: Arc<RwLock<SharedEq>>,
        dsp_shared: Arc<RwLock<SharedDsp>>,
        vis_active: Arc<AtomicBool>,
        spectrum: Arc<Mutex<SpectrumBuffer>>,
    ) -> Self {
        let channels = inner.channels().max(1) as usize;
        let sample_rate = inner.sample_rate().max(8000);
        if let Ok(mut spec) = spectrum.lock() {
            spec.sample_rate = sample_rate;
        }
        let mut s = Self {
            inner,
            channels,
            sample_rate,
            ch_idx: 0,
            eq_shared,
            dsp_shared,
            dsp: DspProcessor::new(sample_rate),
            dsp_prepared: PreparedDsp::default(),
            local_eq_gen: u64::MAX,
            local_dsp_gen: u64::MAX,
            coeffs: [BiquadCoeffs::bypass(); 10],
            states: vec![[BiquadState::default(); 10]; channels],
            vis_active,
            spectrum,
            frame_buf: [0.0; 2],
            pending_r: None,
            mono_acc: 0.0,
            chunk: [0.0; 256],
            chunk_len: 0,
            eq_countdown: 0,
            frames_emitted: 0,
        };
        s.refresh_params();
        s
    }

    fn refresh_params(&mut self) {
        if let Ok(shared) = self.eq_shared.try_read() {
            if shared.generation != self.local_eq_gen {
                self.local_eq_gen = shared.generation;
                for i in 0..10 {
                    self.coeffs[i] = BiquadCoeffs::compute(
                        i,
                        EQ_BANDS[i],
                        self.sample_rate as f32,
                        shared.gains[i],
                    );
                }
            }
        }
        if let Ok(shared) = self.dsp_shared.try_read() {
            if shared.generation != self.local_dsp_gen {
                self.local_dsp_gen = shared.generation;
                self.dsp_prepared =
                    PreparedDsp::from_settings(&shared.settings, self.sample_rate as f32);
            }
        }
    }

    #[inline]
    fn crossfade_gain(&self) -> f32 {
        // Minimal 5 ms anti-click fade-in; full equal-power dual-deck crossfade
        // runs on the two Sink decks in the audio thread so tails are never clipped.
        let fade_frames = (0.005 * self.sample_rate as f32).max(1.0);
        if self.frames_emitted as f32 >= fade_frames {
            return 1.0;
        }
        ((self.frames_emitted as f32 / fade_frames).clamp(0.0, 1.0) * std::f32::consts::FRAC_PI_2)
            .sin()
    }

    #[inline]
    fn push_vis(&mut self, mono: f32) {
        if self.vis_active.load(Ordering::Relaxed) {
            self.chunk[self.chunk_len] = mono;
            self.chunk_len += 1;
            if self.chunk_len >= self.chunk.len() {
                if let Ok(mut spec) = self.spectrum.try_lock() {
                    let mut p = spec.pos;
                    for &s in &self.chunk[..self.chunk_len] {
                        spec.ring[p] = s;
                        p = (p + 1) % FFT_SIZE;
                    }
                    spec.pos = p;
                }
                self.chunk_len = 0;
            }
        } else {
            self.chunk_len = 0;
        }
    }

    #[inline]
    fn apply_eq(&mut self, ch: usize, mut sample: f32) -> f32 {
        let ch_states = &mut self.states[ch];
        for i in 0..10 {
            if (self.coeffs[i].b0 - 1.0).abs() > 1e-6 || self.coeffs[i].b1 != 0.0 {
                sample = ch_states[i].process(sample, &self.coeffs[i]);
            }
        }
        sample
    }
}

impl<S> Iterator for EqSpectrumSource<S>
where
    S: Source<Item = f32>,
{
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        if let Some(r_out) = self.pending_r.take() {
            return Some(r_out);
        }

        if self.eq_countdown == 0 {
            self.refresh_params();
            self.eq_countdown = 128;
        } else {
            self.eq_countdown -= 1;
        }

        if self.channels == 2 {
            let l_raw = self.inner.next()?;
            let r_raw = self.inner.next().unwrap_or(l_raw);
            let l_eq = self.apply_eq(0, l_raw);
            let r_eq = self.apply_eq(1, r_raw);
            let (mut l_out, mut r_out) =
                self.dsp
                    .process_stereo_prepared(l_eq, r_eq, &self.dsp_prepared);
            let cf = self.crossfade_gain();
            l_out = (l_out * cf).clamp(-1.0, 1.0);
            r_out = (r_out * cf).clamp(-1.0, 1.0);
            self.frames_emitted = self.frames_emitted.saturating_add(1);
            self.push_vis(0.5 * (l_out + r_out));
            self.pending_r = Some(r_out);
            self.frame_buf = [l_out, r_out];
            return Some(l_out);
        }

        let sample = self.inner.next()?;
        let eq = self.apply_eq(self.ch_idx, sample);
        let (proc_out, _) = self
            .dsp
            .process_stereo_prepared(eq, eq, &self.dsp_prepared);
        let out = (proc_out * self.crossfade_gain()).clamp(-1.0, 1.0);

        self.mono_acc += out;
        if self.ch_idx + 1 >= self.channels {
            let mono = self.mono_acc / self.channels as f32;
            self.mono_acc = 0.0;
            self.frames_emitted = self.frames_emitted.saturating_add(1);
            self.push_vis(mono);
        }

        self.ch_idx = (self.ch_idx + 1) % self.channels;
        Some(out)
    }
}

impl<S> Source for EqSpectrumSource<S>
where
    S: Source<Item = f32>,
{
    fn current_frame_len(&self) -> Option<usize> {
        self.inner.current_frame_len()
    }
    fn channels(&self) -> u16 {
        self.inner.channels()
    }
    fn sample_rate(&self) -> u32 {
        self.inner.sample_rate()
    }
    fn total_duration(&self) -> Option<Duration> {
        self.inner.total_duration()
    }
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        for ch in &mut self.states {
            *ch = [BiquadState::default(); 10];
        }
        self.dsp.reset();
        self.pending_r = None;
        self.frames_emitted = (pos.as_secs_f64() * self.sample_rate as f64).round() as u64;
        self.inner.try_seek(pos)
    }
}

enum AudioCmd {
    PlayFile {
        path: PathBuf,
        track_id: String,
        duration_sec: f64,
        is_bypassed: bool,
        crossfade_from_active: bool,
    },
    Pause,
    Resume,
    Stop,
    CancelForNext,
    Seek(f64),
    SetVolume(f32),
    SetFadeGain(f32),
    SetSpeed(f32),
    PlayPreview {
        path: PathBuf,
        start_sec: f64,
        max_sec: f64,
    },
    StopPreview,
}

pub struct NativeAudioEngine {
    cmd_tx: mpsc::Sender<AudioCmd>,
    state: Arc<RwLock<AudioPlayerState>>,
    eq_shared: Arc<RwLock<SharedEq>>,
    dsp_shared: Arc<RwLock<SharedDsp>>,
    vis_active: Arc<AtomicBool>,
    vis_targets: Arc<RwLock<Vec<String>>>,
    quality: Arc<RwLock<Quality>>,
    load_gen: Arc<AtomicU64>,
    fade_gen: Arc<AtomicU64>,
    preview_gen: Arc<AtomicU64>,
    allow_early_crossfade: Arc<AtomicBool>,
    ended_callback: Arc<RwLock<Option<Box<dyn Fn(bool) + Send + Sync>>>>,
}

impl NativeAudioEngine {
    pub fn new(app: AppHandle) -> Self {
        let state = Arc::new(RwLock::new(AudioPlayerState {
            playing: false,
            loading: false,
            position: 0.0,
            duration: 0.0,
            volume: 0.8,
            speed: 1.0,
            track_id: None,
            error: None,
            is_bypassed: false,
            ended_seq: 0,
        }));
        let eq_shared = Arc::new(RwLock::new(SharedEq {
            gains: [0.0; 10],
            generation: 0,
        }));
        let dsp_shared = Arc::new(RwLock::new(SharedDsp {
            settings: load_dsp_settings(),
            generation: 0,
        }));
        let vis_active = Arc::new(AtomicBool::new(false));
        let vis_targets = Arc::new(RwLock::new(Vec::<String>::new()));
        let spectrum = Arc::new(Mutex::new(SpectrumBuffer {
            ring: [0.0; FFT_SIZE],
            pos: 0,
            sample_rate: 44100,
        }));
        let quality = Arc::new(RwLock::new(Quality::Hq));
        let load_gen = Arc::new(AtomicU64::new(0));
        let fade_gen = Arc::new(AtomicU64::new(0));
        let preview_gen = Arc::new(AtomicU64::new(0));
        let allow_early_crossfade = Arc::new(AtomicBool::new(false));
        let ended_callback: Arc<RwLock<Option<Box<dyn Fn(bool) + Send + Sync>>>> =
            Arc::new(RwLock::new(None));

        let (cmd_tx, cmd_rx) = mpsc::channel::<AudioCmd>();

        // Dedicated native audio thread (owns non-Send OutputStream + dual Sink decks)
        let t_state = Arc::clone(&state);
        let t_eq = Arc::clone(&eq_shared);
        let t_dsp = Arc::clone(&dsp_shared);
        let t_vis = Arc::clone(&vis_active);
        let t_vis_targets = Arc::clone(&vis_targets);
        let t_spec = Arc::clone(&spectrum);
        let t_allow_cf = Arc::clone(&allow_early_crossfade);
        let t_ended_cb = Arc::clone(&ended_callback);
        let t_app = app.clone();

        std::thread::spawn(move || {
            let mut stream_pair: Option<(OutputStream, OutputStreamHandle)> = None;
            let mut sink: Option<Sink> = None;
            let mut outgoing_sink: Option<(Sink, std::time::Instant, f32)> = None;
            let mut incoming_fade: Option<(std::time::Instant, f32)> = None;
            let mut preview_sink: Option<(Sink, std::time::Instant, f64)> = None;
            let mut has_active_track = false;
            let mut fade_gain: f32 = 1.0;
            let mut last_tick = std::time::Instant::now();
            let mut last_pos_emit = std::time::Instant::now();
            let mut last_vis = std::time::Instant::now();
            let mut planner = FftPlanner::<f32>::new();
            let fft = planner.plan_fft_forward(FFT_SIZE);
            let hann: Vec<f32> = (0..FFT_SIZE)
                .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / (FFT_SIZE - 1) as f32).cos()))
                .collect();
            let mut fft_buf = vec![Complex::new(0.0_f32, 0.0); FFT_SIZE];
            let mut smoothed = [0.0_f32; SPEC_BARS];

            fn create_sink(
                stream_pair: &mut Option<(OutputStream, OutputStreamHandle)>,
                vol: f32,
                spd: f32,
            ) -> Option<Sink> {
                if stream_pair.is_none() {
                    if let Ok(pair) = OutputStream::try_default() {
                        *stream_pair = Some(pair);
                    }
                }
                if let Some((_, ref handle)) = *stream_pair {
                    if let Ok(s) = Sink::try_new(handle) {
                        s.set_volume(vol);
                        s.set_speed(spd);
                        return Some(s);
                    }
                }
                None
            }

            fn current_in_gain(incoming_fade: &Option<(std::time::Instant, f32)>) -> f32 {
                match incoming_fade {
                    Some((started, dur)) => {
                        let t = (started.elapsed().as_secs_f32() / dur.max(0.05)).clamp(0.0, 1.0);
                        (t * std::f32::consts::FRAC_PI_2).sin()
                    }
                    None => 1.0,
                }
            }

            loop {
                let short_fade = incoming_fade.map(|(_, d)| d <= 0.1).unwrap_or(false);
                let fading = outgoing_sink.is_some() || incoming_fade.is_some() || preview_sink.is_some();
                let wait_dur = if short_fade {
                    Duration::from_millis(5)
                } else if fading {
                    Duration::from_millis(20)
                } else if t_vis.load(Ordering::Relaxed) && has_active_track {
                    Duration::from_millis(32)
                } else if has_active_track {
                    Duration::from_millis(200)
                } else {
                    Duration::from_millis(400)
                };

                match cmd_rx.recv_timeout(wait_dur) {
                    Ok(cmd) => match cmd {
                        AudioCmd::PlayFile {
                            path,
                            track_id,
                            duration_sec,
                            is_bypassed,
                            crossfade_from_active,
                        } => {
                            let (vol, spd) = {
                                let st = t_state.read().unwrap();
                                (st.volume, st.speed)
                            };
                            let cf_sec = t_dsp
                                .read()
                                .map(|d| d.settings.crossfade_sec)
                                .unwrap_or(0.0);
                            let do_crossfade =
                                crossfade_from_active && cf_sec > 0.2 && sink.is_some();
                            if !do_crossfade {
                                if let Some((old, _, _)) = outgoing_sink.take() {
                                    old.stop();
                                }
                                if let Some(s) = sink.take() {
                                    s.stop();
                                }
                                incoming_fade = None;
                                has_active_track = false;
                            }
                            match File::open(&path) {
                                Ok(file) => match Decoder::new(BufReader::new(file)) {
                                    Ok(dec) => {
                                        let actual_dur = dec
                                            .total_duration()
                                            .map(|d| d.as_secs_f64())
                                            .filter(|&d| d > 0.0)
                                            .unwrap_or(duration_sec);
                                        let wrapped = EqSpectrumSource::new(
                                            dec.convert_samples::<f32>(),
                                            Arc::clone(&t_eq),
                                            Arc::clone(&t_dsp),
                                            Arc::clone(&t_vis),
                                            Arc::clone(&t_spec),
                                        );
                                        let init_vol = if do_crossfade { 0.0 } else { vol * fade_gain };
                                        if let Some(new_sink) = create_sink(&mut stream_pair, init_vol, spd) {
                                            if do_crossfade {
                                                if let Some((prev_out, _, _)) = outgoing_sink.take() {
                                                    prev_out.stop();
                                                }
                                                if let Some(prev_active) = sink.take() {
                                                    outgoing_sink = Some((
                                                        prev_active,
                                                        std::time::Instant::now(),
                                                        cf_sec,
                                                    ));
                                                }
                                                incoming_fade =
                                                    Some((std::time::Instant::now(), cf_sec));
                                            }
                                            new_sink.append(wrapped);
                                            new_sink.play();
                                            sink = Some(new_sink);
                                            has_active_track = true;
                                            let snapshot = {
                                                let mut st = t_state.write().unwrap();
                                                st.track_id = Some(track_id);
                                                st.playing = true;
                                                st.loading = false;
                                                st.position = 0.0;
                                                st.duration = actual_dur;
                                                st.error = None;
                                                st.is_bypassed = is_bypassed;
                                                st.clone()
                                            };
                                            let _ = t_app.emit("player:state", snapshot);
                                        }
                                    }
                                    Err(e) => {
                                        if let Some((old, _, _)) = outgoing_sink.take() {
                                            old.stop();
                                        }
                                        if let Some(s) = sink.take() {
                                            s.stop();
                                        }
                                        incoming_fade = None;
                                        has_active_track = false;
                                        let snapshot = {
                                            let mut st = t_state.write().unwrap();
                                            st.playing = false;
                                            st.loading = false;
                                            st.error = Some(format!("Ошибка декодирования: {e}"));
                                            st.clone()
                                        };
                                        let _ = t_app.emit("player:state", snapshot);
                                    }
                                },
                                Err(e) => {
                                    if let Some((old, _, _)) = outgoing_sink.take() {
                                        old.stop();
                                    }
                                    if let Some(s) = sink.take() {
                                        s.stop();
                                    }
                                    incoming_fade = None;
                                    has_active_track = false;
                                    let snapshot = {
                                        let mut st = t_state.write().unwrap();
                                        st.playing = false;
                                        st.loading = false;
                                        st.error = Some(format!("Файл не найден: {e}"));
                                        st.clone()
                                    };
                                    let _ = t_app.emit("player:state", snapshot);
                                }
                            }
                        }
                        AudioCmd::Pause => {
                            if let Some((old, _, _)) = outgoing_sink.take() {
                                old.stop();
                            }
                            incoming_fade = None;
                            if let Some(ref s) = sink {
                                let vol = t_state.read().unwrap().volume;
                                let target_vol = vol * fade_gain;
                                if !s.is_paused() && target_vol > 0.005 {
                                    // Soft 40ms micro-fade out to avoid pause click.
                                    let steps: u32 = 8;
                                    for i in 1..=steps {
                                        let t = i as f32 / steps as f32;
                                        let g = (t * std::f32::consts::FRAC_PI_2).cos();
                                        s.set_volume(target_vol * g);
                                        std::thread::sleep(Duration::from_millis(5));
                                    }
                                }
                                s.pause();
                                s.set_volume(target_vol);
                            }
                            let snapshot = {
                                let mut st = t_state.write().unwrap();
                                st.playing = false;
                                st.clone()
                            };
                            let _ = t_app.emit("player:state", snapshot);
                        }
                        AudioCmd::Resume => {
                            if let Some(ref s) = sink {
                                // Soft 40ms micro-fade in via the existing incoming_fade ramp.
                                s.set_volume(0.0);
                                incoming_fade = Some((std::time::Instant::now(), 0.04));
                                s.play();
                                let snapshot = {
                                    let mut st = t_state.write().unwrap();
                                    st.playing = true;
                                    st.clone()
                                };
                                let _ = t_app.emit("player:state", snapshot);
                            }
                        }
                        AudioCmd::Stop => {
                            if let Some((old, _, _)) = outgoing_sink.take() {
                                old.stop();
                            }
                            incoming_fade = None;
                            if let Some(s) = sink.take() {
                                s.stop();
                            }
                            has_active_track = false;
                            let snapshot = {
                                let mut st = t_state.write().unwrap();
                                st.playing = false;
                                st.loading = false;
                                st.position = 0.0;
                                st.clone()
                            };
                            let _ = t_app.emit("player:state", snapshot);
                        }
                        AudioCmd::CancelForNext => {
                            if let Some((old, _, _)) = outgoing_sink.take() {
                                old.stop();
                            }
                            incoming_fade = None;
                            if let Some(s) = sink.take() {
                                s.stop();
                            }
                            has_active_track = false;
                        }
                        AudioCmd::Seek(sec) => {
                            if let Some((old, _, _)) = outgoing_sink.take() {
                                old.stop();
                            }
                            incoming_fade = None;
                            if let Some(ref s) = sink {
                                let vol = t_state.read().unwrap().volume;
                                s.set_volume(vol * fade_gain);
                                let target = Duration::from_secs_f64(sec.max(0.0));
                                if s.try_seek(target).is_ok() {
                                    let snapshot = {
                                        let mut st = t_state.write().unwrap();
                                        st.position = sec.max(0.0);
                                        st.clone()
                                    };
                                    let _ = t_app.emit("player:state", snapshot);
                                }
                            }
                        }
                        AudioCmd::SetVolume(vol) => {
                            let clamped = vol.clamp(0.0, 1.0);
                            if let Some(ref s) = sink {
                                s.set_volume(clamped * fade_gain * current_in_gain(&incoming_fade));
                            }
                            if let Some((ref old, started, dur)) = outgoing_sink {
                                let t = (started.elapsed().as_secs_f32() / dur.max(0.05)).clamp(0.0, 1.0);
                                let out_gain = (t * std::f32::consts::FRAC_PI_2).cos();
                                old.set_volume(clamped * fade_gain * out_gain);
                            }
                            let snapshot = {
                                let mut st = t_state.write().unwrap();
                                st.volume = clamped;
                                st.clone()
                            };
                            let _ = t_app.emit("player:state", snapshot);
                        }
                        AudioCmd::SetFadeGain(gain) => {
                            fade_gain = gain.clamp(0.0, 1.0);
                            let vol = t_state.read().unwrap().volume;
                            if let Some(ref s) = sink {
                                s.set_volume(vol * fade_gain * current_in_gain(&incoming_fade));
                            }
                            if let Some((ref old, started, dur)) = outgoing_sink {
                                let t = (started.elapsed().as_secs_f32() / dur.max(0.05)).clamp(0.0, 1.0);
                                let out_gain = (t * std::f32::consts::FRAC_PI_2).cos();
                                old.set_volume(vol * fade_gain * out_gain);
                            }
                        }
                        AudioCmd::SetSpeed(spd) => {
                            let clamped = spd.clamp(0.25, 3.0);
                            if let Some(ref s) = sink {
                                s.set_speed(clamped);
                            }
                            let snapshot = {
                                let mut st = t_state.write().unwrap();
                                st.speed = clamped;
                                st.clone()
                            };
                            let _ = t_app.emit("player:state", snapshot);
                        }
                        AudioCmd::PlayPreview {
                            path,
                            start_sec,
                            max_sec,
                        } => {
                            if let Some((old, _, _)) = preview_sink.take() {
                                old.stop();
                            }
                            let vol = t_state.read().unwrap().volume;
                            if let Ok(file) = File::open(&path) {
                                if let Ok(dec) = Decoder::new(BufReader::new(file)) {
                                    let dur = dec
                                        .total_duration()
                                        .map(|d| d.as_secs_f64())
                                        .unwrap_or(0.0);
                                    let skip_s = if dur > start_sec + 4.0 {
                                        start_sec
                                    } else {
                                        0.0
                                    };
                                    let snippet = dec
                                        .convert_samples::<f32>()
                                        .skip_duration(Duration::from_secs_f64(skip_s))
                                        .take_duration(Duration::from_secs_f64(max_sec.max(2.0)));
                                    if let Some(ps) = create_sink(&mut stream_pair, 0.0, 1.0) {
                                        ps.append(snippet);
                                        ps.play();
                                        preview_sink =
                                            Some((ps, std::time::Instant::now(), max_sec.max(2.0)));
                                        if let Some(ref s) = sink {
                                            s.set_volume(
                                                vol * fade_gain * current_in_gain(&incoming_fade) * 0.22,
                                            );
                                        }
                                    }
                                }
                            }
                        }
                        AudioCmd::StopPreview => {
                            if let Some((old, _, _)) = preview_sink.take() {
                                old.stop();
                            }
                            let vol = t_state.read().unwrap().volume;
                            if let Some(ref s) = sink {
                                s.set_volume(vol * fade_gain * current_in_gain(&incoming_fade));
                            }
                        }
                    },
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                }

                // Drive short hover preview envelope and restore main volume when done
                if preview_sink.is_some() {
                    let vol = t_state.read().unwrap().volume;
                    let mut stop_preview = false;
                    if let Some((ref ps, started, max_sec)) = preview_sink {
                        let elapsed = started.elapsed().as_secs_f64();
                        if ps.empty() || elapsed >= max_sec {
                            stop_preview = true;
                        } else {
                            let fade_in = (elapsed / 0.35).clamp(0.0, 1.0) as f32;
                            let fade_out = ((max_sec - elapsed) / 0.8).clamp(0.0, 1.0) as f32;
                            ps.set_volume((vol.max(0.35) * 0.72) * fade_in.min(fade_out));
                            if let Some(ref s) = sink {
                                s.set_volume(
                                    vol * fade_gain * current_in_gain(&incoming_fade) * 0.22,
                                );
                            }
                        }
                    }
                    if stop_preview {
                        if let Some((old, _, _)) = preview_sink.take() {
                            old.stop();
                        }
                        if let Some(ref s) = sink {
                            s.set_volume(vol * fade_gain * current_in_gain(&incoming_fade));
                        }
                    }
                }

                // Drive dual-deck equal-power crossfade ramps
                if outgoing_sink.is_some() || incoming_fade.is_some() {
                    let vol = t_state.read().unwrap().volume;
                    if let Some((started, dur)) = incoming_fade {
                        let t = (started.elapsed().as_secs_f32() / dur.max(0.05)).clamp(0.0, 1.0);
                        let g = (t * std::f32::consts::FRAC_PI_2).sin();
                        if let Some(ref s) = sink {
                            s.set_volume(vol * fade_gain * g);
                        }
                        if t >= 1.0 {
                            incoming_fade = None;
                        }
                    }
                    let mut drop_out = false;
                    if let Some((ref old, started, dur)) = outgoing_sink {
                        let t = (started.elapsed().as_secs_f32() / dur.max(0.05)).clamp(0.0, 1.0);
                        let g = (t * std::f32::consts::FRAC_PI_2).cos();
                        old.set_volume(vol * fade_gain * g);
                        if t >= 1.0 || old.empty() {
                            drop_out = true;
                        }
                    }
                    if drop_out {
                        if let Some((old, _, _)) = outgoing_sink.take() {
                            old.stop();
                        }
                    }
                }

                // Periodic position & low-latency gapless/crossfade completion check
                let poll_interval = {
                    let st = t_state.read().ok();
                    let rem = st
                        .as_ref()
                        .map(|s| s.duration - s.position)
                        .unwrap_or(99.0);
                    if rem <= 1.5 {
                        Duration::from_millis(40)
                    } else {
                        Duration::from_millis(250)
                    }
                };
                if has_active_track && last_tick.elapsed() >= poll_interval {
                    last_tick = std::time::Instant::now();
                    if let Some(ref s) = sink {
                        let crossfade_sec = t_dsp
                            .read()
                            .map(|d| d.settings.crossfade_sec)
                            .unwrap_or(0.0);
                        let (dur, cur_pos) = {
                            let st = t_state.read().unwrap();
                            (st.duration, s.get_pos().as_secs_f64())
                        };
                        let can_cf = t_allow_cf.load(Ordering::Relaxed);
                        let early_trigger = can_cf
                            && crossfade_sec > 0.2
                            && !s.is_paused()
                            && dur > (crossfade_sec as f64 + 2.0)
                            && cur_pos >= dur - (crossfade_sec as f64);
                        if s.empty() || early_trigger {
                            has_active_track = false;
                            let snapshot = {
                                let mut st = t_state.write().unwrap();
                                if early_trigger {
                                    st.position = cur_pos;
                                } else {
                                    st.playing = false;
                                    st.position = st.duration;
                                }
                                st.ended_seq += 1;
                                st.clone()
                            };
                            let _ = t_app.emit("player:state", snapshot);
                            if let Ok(cb) = t_ended_cb.read() {
                                if let Some(ref f) = *cb {
                                    f(early_trigger);
                                }
                            }
                        } else if !s.is_paused() {
                            let pos = cur_pos;
                            {
                                let mut st = t_state.write().unwrap();
                                st.position = pos;
                            }
                            if last_pos_emit.elapsed() >= Duration::from_millis(250) {
                                last_pos_emit = std::time::Instant::now();
                                let _ = t_app.emit("player:position", pos);
                            }
                        }
                    }
                }

                // Compute 72-bar spectrum ONLY when UI visualizer is open & visible (40ms = 25Hz targeted emit)
                if t_vis.load(Ordering::Relaxed)
                    && has_active_track
                    && last_vis.elapsed() >= Duration::from_millis(40)
                {
                    last_vis = std::time::Instant::now();
                    let is_playing = t_state.read().map(|s| s.playing).unwrap_or(false);
                    if is_playing {
                        if let Ok(spec) = t_spec.try_lock() {
                            let start = spec.pos;
                            for i in 0..FFT_SIZE {
                                let v = spec.ring[(start + i) % FFT_SIZE] * hann[i];
                                fft_buf[i] = Complex::new(v, 0.0);
                            }
                        }
                        fft.process(&mut fft_buf);
                        let mut bars = [0u8; SPEC_BARS];
                        let first_bin = 2.0_f32;
                        let last_bin = 300.0_f32;
                        for (i, bar) in bars.iter_mut().enumerate() {
                            let lo = (first_bin * (last_bin / first_bin).powf(i as f32 / SPEC_BARS as f32)).round() as usize;
                            let hi = ((first_bin * (last_bin / first_bin).powf((i + 1) as f32 / SPEC_BARS as f32)).round() as usize)
                                .max(lo + 1)
                                .min(FFT_SIZE / 2);
                            let mut sum = 0.0_f32;
                            for bin in lo..hi {
                                let mag = fft_buf[bin].norm() / (FFT_SIZE as f32 * 0.25);
                                sum += mag;
                            }
                            let avg = sum / (hi - lo) as f32;
                            let db_norm = ((20.0 * (avg + 1e-6).log10() + 70.0) / 55.0).clamp(0.0, 1.0);
                            let boosted = (db_norm * (1.0 + (i as f32 / SPEC_BARS as f32) * 0.9)).min(1.0).powf(1.25);
                            smoothed[i] = boosted.max(smoothed[i] * 0.85);
                            *bar = (smoothed[i] * 255.0).round() as u8;
                        }
                        if let Ok(targets) = t_vis_targets.read() {
                            for target in targets.iter() {
                                let _ = t_app.emit_to(target.as_str(), "player:spectrum", &bars[..]);
                            }
                        }
                    }
                }
            }
        });

        Self {
            cmd_tx,
            state,
            eq_shared,
            dsp_shared,
            vis_active,
            vis_targets,
            quality,
            load_gen,
            fade_gen,
            preview_gen,
            allow_early_crossfade,
            ended_callback,
        }
    }

    pub fn stop_preview(&self) {
        self.preview_gen.fetch_add(1, Ordering::SeqCst);
        let _ = self.cmd_tx.send(AudioCmd::StopPreview);
    }

    pub async fn start_preview(
        &self,
        client: Option<&YandexMusicClient>,
        track_id: &str,
        duration_ms: u64,
    ) -> Result<(), String> {
        let gen = self.preview_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let cached = ["nq", "hq", "lossless"]
            .into_iter()
            .find_map(|q| find_cached_track(track_id, q).map(|(p, _, _)| p));
        let path = match cached {
            Some(p) => p,
            None => Self::download_yandex_track(client, track_id, Quality::Nq).await?,
        };
        if self.preview_gen.load(Ordering::SeqCst) != gen {
            return Ok(());
        }
        let dur_sec = duration_ms as f64 / 1000.0;
        let start_sec = (dur_sec * 0.25).min(30.0);
        let _ = self.cmd_tx.send(AudioCmd::PlayPreview {
            path,
            start_sec,
            max_sec: 12.0,
        });
        Ok(())
    }

    pub fn set_can_crossfade(&self, allow: bool) {
        self.allow_early_crossfade.store(allow, Ordering::Relaxed);
    }

    pub fn set_ended_callback<F>(&self, cb: F)
    where
        F: Fn(bool) + Send + Sync + 'static,
    {
        if let Ok(mut g) = self.ended_callback.write() {
            *g = Some(Box::new(cb));
        }
    }

    pub fn get_state(&self) -> AudioPlayerState {
        self.state.read().unwrap().clone()
    }

    pub fn set_quality(&self, q: Quality) {
        if let Ok(mut g) = self.quality.write() {
            *g = q;
        }
    }

    pub fn get_quality(&self) -> Quality {
        self.quality.read().map(|g| *g).unwrap_or(Quality::Hq)
    }

    pub fn set_visualizer_targets(&self, targets: Vec<String>) {
        let any = !targets.is_empty();
        if let Ok(mut g) = self.vis_targets.write() {
            *g = targets;
        }
        self.vis_active.store(any, Ordering::Relaxed);
    }

    pub fn set_visualizer_active(&self, active: bool) {
        self.vis_active.store(active, Ordering::Relaxed);
    }

    pub fn set_eq(&self, gains: &[f32]) {
        if let Ok(mut g) = self.eq_shared.write() {
            for (i, val) in gains.iter().take(10).enumerate() {
                g.gains[i] = val.clamp(-12.0, 12.0);
            }
            g.generation += 1;
        }
    }

    pub fn get_dsp(&self) -> DspSettings {
        self.dsp_shared
            .read()
            .map(|g| g.settings.clone())
            .unwrap_or_default()
    }

    pub fn set_dsp(&self, settings: DspSettings) -> DspSettings {
        let clean = settings.clamped();
        if let Ok(mut g) = self.dsp_shared.write() {
            g.settings = clean.clone();
            g.generation += 1;
        }
        if let Ok(json) = serde_json::to_string_pretty(&clean) {
            let _ = fs::write(dsp_settings_path(), json);
        }
        clean
    }

    pub fn get_cache_limit_mb(&self) -> u64 {
        cached_limit_bytes() / (1024 * 1024)
    }

    pub fn set_cache_limit_mb(&self, mb: u64) -> u64 {
        let clamped = mb.clamp(128, 16_384);
        let bytes = clamped * 1024 * 1024;
        CACHE_LIMIT_BYTES.store(bytes, Ordering::Relaxed);
        let _ = fs::write(cache_limit_path(), clamped.to_string());
        std::thread::spawn(move || evict_stream_cache(bytes));
        clamped
    }

    pub fn pause(&self) {
        let _ = self.cmd_tx.send(AudioCmd::Pause);
    }

    pub fn resume(&self) {
        let _ = self.cmd_tx.send(AudioCmd::Resume);
    }

    pub fn stop(&self) {
        self.load_gen.fetch_add(1, Ordering::SeqCst);
        let _ = self.cmd_tx.send(AudioCmd::Stop);
    }

    pub fn seek(&self, seconds: f64) {
        let _ = self.cmd_tx.send(AudioCmd::Seek(seconds));
    }

    pub fn set_volume(&self, vol: f32) {
        let _ = self.cmd_tx.send(AudioCmd::SetVolume(vol));
    }

    pub fn set_fade_gain(&self, gain: f32) {
        self.fade_gen.fetch_add(1, Ordering::SeqCst);
        let _ = self.cmd_tx.send(AudioCmd::SetFadeGain(gain.clamp(0.0, 1.0)));
    }

    pub fn fade_out_blocking(&self, duration_ms: u64) {
        let (playing, vol) = {
            let st = self.state.read().unwrap();
            (st.playing, st.volume)
        };
        if !playing || vol <= 0.001 || duration_ms == 0 {
            return;
        }
        let _gen = self.fade_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let steps: u32 = 32;
        let step_dur = Duration::from_millis((duration_ms / steps as u64).max(10));
        for i in 1..=steps {
            let t = i as f32 / steps as f32;
            let gain = 0.5 * (1.0 + (PI * t).cos());
            let _ = self.cmd_tx.send(AudioCmd::SetFadeGain(gain));
            std::thread::sleep(step_dur);
        }
        let _ = self.cmd_tx.send(AudioCmd::Pause);
        std::thread::sleep(Duration::from_millis(25));
    }

    pub fn start_fade_in(&self, duration_ms: u64) {
        let gen = self.fade_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let fade_gen = Arc::clone(&self.fade_gen);
        let tx = self.cmd_tx.clone();
        let _ = tx.send(AudioCmd::SetFadeGain(0.0));
        if duration_ms == 0 {
            let _ = tx.send(AudioCmd::SetFadeGain(1.0));
            return;
        }
        std::thread::spawn(move || {
            let steps: u32 = 40;
            let step_dur = Duration::from_millis((duration_ms / steps as u64).max(12));
            for i in 1..=steps {
                if fade_gen.load(Ordering::SeqCst) != gen {
                    return;
                }
                let t = i as f32 / steps as f32;
                let gain = 0.5 * (1.0 - (PI * t).cos());
                let _ = tx.send(AudioCmd::SetFadeGain(gain));
                std::thread::sleep(step_dur);
            }
            if fade_gen.load(Ordering::SeqCst) == gen {
                let _ = tx.send(AudioCmd::SetFadeGain(1.0));
            }
        });
    }

    pub fn set_speed(&self, spd: f32) {
        let _ = self.cmd_tx.send(AudioCmd::SetSpeed(spd));
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn play_track(
        &self,
        app: &AppHandle,
        client: Option<&YandexMusicClient>,
        fallback: &FallbackManager,
        track_id: String,
        artist: String,
        title: String,
        duration_ms: u64,
        available: bool,
        crossfade_overlap: bool,
    ) -> Result<(), String> {
        let gen = self.load_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let cf_sec = self
            .dsp_shared
            .read()
            .map(|d| d.settings.crossfade_sec)
            .unwrap_or(0.0);
        let overlap = crossfade_overlap && cf_sec > 0.2;
        if !overlap {
            // Stop the currently playing track immediately so audio matches the new title/cover.
            let _ = self.cmd_tx.send(AudioCmd::CancelForNext);
        }
        let q = self.get_quality();
        if !overlap {
            let snapshot = {
                let mut st = self.state.write().unwrap();
                st.track_id = Some(track_id.clone());
                st.loading = true;
                st.playing = false;
                st.position = 0.0;
                st.duration = duration_ms as f64 / 1000.0;
                st.error = None;
                st.is_bypassed = !available || fallback.is_uncensored(&track_id);
                st.clone()
            };
            let _ = app.emit("player:state", snapshot);
        }

        let explicit_wanted = !available
            || fallback.is_uncensored(&track_id)
            || (fallback.get_always_prefer() && fallback.is_likely_censored(&artist, &title));

        let resolved: Result<(PathBuf, bool), String> = if !explicit_wanted {
            if let Some((path, _ext, _place)) = find_cached_track(&track_id, q.as_str()) {
                Ok((path, false))
            } else {
                match Self::download_yandex_track(client, &track_id, q).await {
                    Ok(path) => Ok((path, false)),
                    Err(err) => {
                        // Try RKN/censorship fallback
                        if !artist.is_empty() && !title.is_empty() {
                            if let Ok(path) = Self::download_fallback_track(
                                app,
                                fallback,
                                &track_id,
                                &artist,
                                &title,
                                Some(duration_ms),
                                false,
                            )
                            .await
                            {
                                Ok((path, true))
                            } else {
                                Err(err)
                            }
                        } else {
                            Err(err)
                        }
                    }
                }
            }
        } else if let Some((path, _)) = find_fallback_cached(&track_id) {
            Ok((path, true))
        } else {
            match Self::download_fallback_track(
                app,
                fallback,
                &track_id,
                &artist,
                &title,
                Some(duration_ms),
                true,
            )
            .await
            {
                Ok(path) => Ok((path, true)),
                Err(_) => Self::download_yandex_track(client, &track_id, q)
                    .await
                    .map(|p| (p, false)),
            }
        };

        if self.load_gen.load(Ordering::SeqCst) != gen {
            return Ok(());
        }
        Self::emit_fallback_status(app, &track_id, "done");

        match resolved {
            Ok((path, bypassed)) => {
                let _ = self.cmd_tx.send(AudioCmd::PlayFile {
                    path,
                    track_id,
                    duration_sec: duration_ms as f64 / 1000.0,
                    is_bypassed: bypassed || !available,
                    crossfade_from_active: overlap,
                });
                Ok(())
            }
            Err(err) => {
                let snapshot = {
                    let mut st = self.state.write().unwrap();
                    st.loading = false;
                    st.playing = false;
                    st.error = Some(err.clone());
                    st.clone()
                };
                let _ = app.emit("player:state", snapshot);
                Err(err)
            }
        }
    }

    pub async fn prefetch_track(
        &self,
        client: Option<&YandexMusicClient>,
        track_id: &str,
    ) -> Result<PathBuf, String> {
        let q = self.get_quality();
        if let Some((path, _, _)) = find_cached_track(track_id, q.as_str()) {
            return Ok(path);
        }
        Self::download_yandex_track(client, track_id, q).await
    }

    async fn download_yandex_track(
        client: Option<&YandexMusicClient>,
        track_id: &str,
        quality: Quality,
    ) -> Result<PathBuf, String> {
        let client = client.ok_or_else(|| "Не выполнен вход".to_string())?;
        let dir = cache_dir("stream");
        let proxy_http = proxy_http_client();
        let clients = [&client.http, proxy_http];
        let mut last_err = "Ошибка загрузки трека".to_string();

        for transport in ["raw", "encraw"] {
            let info = match client.file_info(track_id, quality, transport).await {
                Ok(info) => info,
                Err(e) => {
                    last_err = e.message;
                    continue;
                }
            };
            let urls = if info.urls.is_empty() {
                std::slice::from_ref(&info.url)
            } else {
                info.urls.as_slice()
            };
            for http in clients {
                for url in urls {
                    let res = match http.get(url).send().await {
                        Ok(r) => r,
                        Err(e) => {
                            last_err = format!("Ошибка загрузки трека: {e}");
                            continue;
                        }
                    };
                    if !res.status().is_success() {
                        last_err = format!("Сервер трека вернул {}", res.status());
                        continue;
                    }
                    let raw_bytes = match res.bytes().await {
                        Ok(b) => b,
                        Err(e) => {
                            last_err = format!("Ошибка чтения потока: {e}");
                            continue;
                        }
                    };
                    let decrypted = if info.transport == "encraw" {
                        if let Some(ref key) = info.key {
                            let mut buf = raw_bytes.to_vec();
                            decrypt_encraw(key, &mut buf)?;
                            Some(buf)
                        } else {
                            None
                        }
                    } else {
                        None
                    };
                    let ext = codec_to_ext(&info.codec);
                    let target = dir.join(format!("{track_id}-{}.{ext}", quality.as_str()));
                    let tmp = dir.join(format!("{track_id}-{}.{ext}.part", quality.as_str()));
                    let tmp_c = tmp.clone();
                    let target_c = target.clone();
                    tokio::task::spawn_blocking(move || -> Result<(), String> {
                        let data: &[u8] = decrypted.as_deref().unwrap_or(raw_bytes.as_ref());
                        fs::write(&tmp_c, data).map_err(|e| format!("Ошибка записи кэша: {e}"))?;
                        fs::rename(&tmp_c, &target_c)
                            .map_err(|e| format!("Ошибка сохранения кэша: {e}"))?;
                        Ok(())
                    })
                    .await
                    .map_err(|e| format!("Ошибка задачи записи кэша: {e}"))??;
                    tokio::task::spawn_blocking(|| evict_stream_cache(cached_limit_bytes()));
                    return Ok(target);
                }
            }
        }

        Err(last_err)
    }

    fn emit_fallback_status(app: &AppHandle, track_id: &str, phase: &str) {
        let _ = app.emit(
            "player:fallback-status",
            serde_json::json!({
                "trackId": track_id,
                "phase": phase,
            }),
        );
    }

    async fn download_fallback_track(
        app: &AppHandle,
        fallback: &FallbackManager,
        track_id: &str,
        artist: &str,
        title: &str,
        duration_ms: Option<u64>,
        force: bool,
    ) -> Result<PathBuf, String> {
        if let Some((path, _)) = find_fallback_cached(track_id) {
            return Ok(path);
        }
        Self::emit_fallback_status(app, track_id, "searching");
        let stream = match fallback
            .resolve_fallback(track_id, artist, title, duration_ms, force)
            .await
        {
            Some(s) => s,
            None => {
                Self::emit_fallback_status(app, track_id, "done");
                return Err("Fallback не найден".to_string());
            }
        };
        Self::emit_fallback_status(app, track_id, "downloading");

        let dir = cache_dir("fallback");
        let ext = codec_to_ext(&stream.codec);
        let target = dir.join(format!("{track_id}.{ext}"));
        let tmp = dir.join(format!("{track_id}.tmp"));

        const UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
        let mut last_res = None;
        for client in [fallback.http(), fallback.proxy_http()] {
            let mut req = client
                .get(&stream.url)
                .header("User-Agent", UA)
                .timeout(Duration::from_secs(6));
            if stream.url.contains("hitmotop") {
                req = req.header("Referer", "https://rus.hitmotop.com/");
            }
            if let Ok(r) = req.send().await {
                if r.status().is_success() {
                    last_res = Some(r);
                    break;
                }
            }
        }
        let Some(res) = last_res else {
            fallback.invalidate(track_id);
            Self::emit_fallback_status(app, track_id, "done");
            return Err("Fallback fetch failed".to_string());
        };
        let bytes = match res.bytes().await {
            Ok(b) => b,
            Err(e) => {
                Self::emit_fallback_status(app, track_id, "done");
                return Err(format!("Fallback body error: {e}"));
            }
        };
        if bytes.len() < 10_000 {
            fallback.invalidate(track_id);
            Self::emit_fallback_status(app, track_id, "done");
            return Err(format!("Fallback file too small: {}", bytes.len()));
        }
        let target_c = target.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            fs::write(&tmp, &bytes).map_err(|e| format!("Write error: {e}"))?;
            fs::rename(&tmp, &target_c).map_err(|e| format!("Rename error: {e}"))?;
            Ok(())
        })
        .await
        .map_err(|e| format!("Write task error: {e}"))??;
        Self::emit_fallback_status(app, track_id, "done");
        Ok(target)
    }
}
