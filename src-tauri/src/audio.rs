use crate::decrypt::decrypt_encraw;
use crate::fallback::FallbackManager;
use crate::storage::{
    cache_dir, codec_to_ext, evict_stream_cache, find_cached_track, find_fallback_cached,
    STREAM_CACHE_LIMIT,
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
use std::sync::{mpsc, Arc, Mutex, RwLock};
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

struct EqSpectrumSource<S> {
    inner: S,
    channels: usize,
    sample_rate: u32,
    ch_idx: usize,
    eq_shared: Arc<RwLock<SharedEq>>,
    local_gen: u64,
    coeffs: [BiquadCoeffs; 10],
    states: Vec<[BiquadState; 10]>,
    vis_active: Arc<AtomicBool>,
    spectrum: Arc<Mutex<SpectrumBuffer>>,
    mono_acc: f32,
    chunk: [f32; 256],
    chunk_len: usize,
    eq_countdown: u16,
}

impl<S> EqSpectrumSource<S>
where
    S: Source<Item = f32>,
{
    fn new(
        inner: S,
        eq_shared: Arc<RwLock<SharedEq>>,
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
            local_gen: u64::MAX,
            coeffs: [BiquadCoeffs::bypass(); 10],
            states: vec![[BiquadState::default(); 10]; channels],
            vis_active,
            spectrum,
            mono_acc: 0.0,
            chunk: [0.0; 256],
            chunk_len: 0,
            eq_countdown: 0,
        };
        s.refresh_coeffs();
        s
    }

    fn refresh_coeffs(&mut self) {
        if let Ok(shared) = self.eq_shared.try_read() {
            if shared.generation != self.local_gen {
                self.local_gen = shared.generation;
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
    }
}

impl<S> Iterator for EqSpectrumSource<S>
where
    S: Source<Item = f32>,
{
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        let sample = self.inner.next()?;
        if self.ch_idx == 0 {
            if self.eq_countdown == 0 {
                self.refresh_coeffs();
                self.eq_countdown = 128;
            } else {
                self.eq_countdown -= 1;
            }
        }

        let mut out = sample;
        let ch_states = &mut self.states[self.ch_idx];
        for i in 0..10 {
            if (self.coeffs[i].b0 - 1.0).abs() > 1e-6 || self.coeffs[i].b1 != 0.0 {
                out = ch_states[i].process(out, &self.coeffs[i]);
            }
        }
        out = out.clamp(-1.0, 1.0);

        if self.vis_active.load(Ordering::Relaxed) {
            self.mono_acc += out;
            if self.ch_idx + 1 >= self.channels {
                let mono = self.mono_acc / self.channels as f32;
                self.mono_acc = 0.0;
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
            }
        } else {
            self.mono_acc = 0.0;
            self.chunk_len = 0;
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
        self.inner.try_seek(pos)
    }
}

enum AudioCmd {
    PlayFile {
        path: PathBuf,
        track_id: String,
        duration_sec: f64,
        is_bypassed: bool,
    },
    Pause,
    Resume,
    Stop,
    Seek(f64),
    SetVolume(f32),
    SetSpeed(f32),
}

pub struct NativeAudioEngine {
    cmd_tx: mpsc::Sender<AudioCmd>,
    state: Arc<RwLock<AudioPlayerState>>,
    eq_shared: Arc<RwLock<SharedEq>>,
    vis_active: Arc<AtomicBool>,
    vis_targets: Arc<RwLock<Vec<String>>>,
    quality: Arc<RwLock<Quality>>,
    load_gen: Arc<AtomicU64>,
    ended_callback: Arc<RwLock<Option<Box<dyn Fn() + Send + Sync>>>>,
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
        let vis_active = Arc::new(AtomicBool::new(false));
        let vis_targets = Arc::new(RwLock::new(Vec::<String>::new()));
        let spectrum = Arc::new(Mutex::new(SpectrumBuffer {
            ring: [0.0; FFT_SIZE],
            pos: 0,
            sample_rate: 44100,
        }));
        let quality = Arc::new(RwLock::new(Quality::Hq));
        let load_gen = Arc::new(AtomicU64::new(0));
        let ended_callback: Arc<RwLock<Option<Box<dyn Fn() + Send + Sync>>>> =
            Arc::new(RwLock::new(None));

        let (cmd_tx, cmd_rx) = mpsc::channel::<AudioCmd>();

        // Dedicated native audio thread (owns non-Send OutputStream + Sink)
        let t_state = Arc::clone(&state);
        let t_eq = Arc::clone(&eq_shared);
        let t_vis = Arc::clone(&vis_active);
        let t_vis_targets = Arc::clone(&vis_targets);
        let t_spec = Arc::clone(&spectrum);
        let t_ended_cb = Arc::clone(&ended_callback);
        let t_app = app.clone();

        std::thread::spawn(move || {
            let mut stream_pair: Option<(OutputStream, OutputStreamHandle)> = None;
            let mut sink: Option<Sink> = None;
            let mut has_active_track = false;
            let mut last_tick = std::time::Instant::now();
            let mut last_vis = std::time::Instant::now();
            let mut planner = FftPlanner::<f32>::new();
            let fft = planner.plan_fft_forward(FFT_SIZE);
            let hann: Vec<f32> = (0..FFT_SIZE)
                .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / (FFT_SIZE - 1) as f32).cos()))
                .collect();
            let mut fft_buf = vec![Complex::new(0.0_f32, 0.0); FFT_SIZE];
            let mut smoothed = [0.0_f32; SPEC_BARS];

            fn ensure_sink<'a>(
                stream_pair: &'a mut Option<(OutputStream, OutputStreamHandle)>,
                sink: &'a mut Option<Sink>,
                vol: f32,
                spd: f32,
            ) -> Option<&'a mut Sink> {
                if stream_pair.is_none() {
                    if let Ok(pair) = OutputStream::try_default() {
                        *stream_pair = Some(pair);
                    }
                }
                if sink.is_none() {
                    if let Some((_, ref handle)) = *stream_pair {
                        if let Ok(s) = Sink::try_new(handle) {
                            s.set_volume(vol);
                            s.set_speed(spd);
                            *sink = Some(s);
                        }
                    }
                }
                sink.as_mut()
            }

            loop {
                let wait_dur = if t_vis.load(Ordering::Relaxed) && has_active_track {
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
                        } => {
                            let (vol, spd) = {
                                let st = t_state.read().unwrap();
                                (st.volume, st.speed)
                            };
                            if let Some(s) = sink.take() {
                                s.stop();
                            }
                            has_active_track = false;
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
                                            Arc::clone(&t_vis),
                                            Arc::clone(&t_spec),
                                        );
                                        if let Some(s) = ensure_sink(&mut stream_pair, &mut sink, vol, spd) {
                                            s.append(wrapped);
                                            s.play();
                                            has_active_track = true;
                                            let mut st = t_state.write().unwrap();
                                            st.track_id = Some(track_id);
                                            st.playing = true;
                                            st.loading = false;
                                            st.position = 0.0;
                                            st.duration = actual_dur;
                                            st.error = None;
                                            st.is_bypassed = is_bypassed;
                                            let _ = t_app.emit("player:state", st.clone());
                                        }
                                    }
                                    Err(e) => {
                                        let mut st = t_state.write().unwrap();
                                        st.playing = false;
                                        st.loading = false;
                                        st.error = Some(format!("Ошибка декодирования: {e}"));
                                        let _ = t_app.emit("player:state", st.clone());
                                    }
                                },
                                Err(e) => {
                                    let mut st = t_state.write().unwrap();
                                    st.playing = false;
                                    st.loading = false;
                                    st.error = Some(format!("Файл не найден: {e}"));
                                    let _ = t_app.emit("player:state", st.clone());
                                }
                            }
                        }
                        AudioCmd::Pause => {
                            if let Some(ref s) = sink {
                                s.pause();
                            }
                            let mut st = t_state.write().unwrap();
                            st.playing = false;
                            let _ = t_app.emit("player:state", st.clone());
                        }
                        AudioCmd::Resume => {
                            if let Some(ref s) = sink {
                                s.play();
                                let mut st = t_state.write().unwrap();
                                st.playing = true;
                                let _ = t_app.emit("player:state", st.clone());
                            }
                        }
                        AudioCmd::Stop => {
                            if let Some(s) = sink.take() {
                                s.stop();
                            }
                            has_active_track = false;
                            let mut st = t_state.write().unwrap();
                            st.playing = false;
                            st.loading = false;
                            st.position = 0.0;
                            let _ = t_app.emit("player:state", st.clone());
                        }
                        AudioCmd::Seek(sec) => {
                            if let Some(ref s) = sink {
                                let target = Duration::from_secs_f64(sec.max(0.0));
                                if s.try_seek(target).is_ok() {
                                    let mut st = t_state.write().unwrap();
                                    st.position = sec.max(0.0);
                                    let _ = t_app.emit("player:state", st.clone());
                                }
                            }
                        }
                        AudioCmd::SetVolume(vol) => {
                            let clamped = vol.clamp(0.0, 1.0);
                            if let Some(ref s) = sink {
                                s.set_volume(clamped);
                            }
                            let mut st = t_state.write().unwrap();
                            st.volume = clamped;
                            let _ = t_app.emit("player:state", st.clone());
                        }
                        AudioCmd::SetSpeed(spd) => {
                            let clamped = spd.clamp(0.25, 3.0);
                            if let Some(ref s) = sink {
                                s.set_speed(clamped);
                            }
                            let mut st = t_state.write().unwrap();
                            st.speed = clamped;
                            let _ = t_app.emit("player:state", st.clone());
                        }
                    },
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                }

                // Periodic position & completion check (~250ms)
                if has_active_track && last_tick.elapsed() >= Duration::from_millis(250) {
                    last_tick = std::time::Instant::now();
                    if let Some(ref s) = sink {
                        if s.empty() {
                            has_active_track = false;
                            {
                                let mut st = t_state.write().unwrap();
                                st.playing = false;
                                st.position = st.duration;
                                st.ended_seq += 1;
                                let _ = t_app.emit("player:state", st.clone());
                            }
                            if let Ok(cb) = t_ended_cb.read() {
                                if let Some(ref f) = *cb {
                                    f();
                                }
                            }
                        } else if !s.is_paused() {
                            let pos = s.get_pos().as_secs_f64();
                            let mut st = t_state.write().unwrap();
                            st.position = pos;
                            let _ = t_app.emit("player:position", pos);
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
                        let mut bars = Vec::with_capacity(SPEC_BARS);
                        let first_bin = 2.0_f32;
                        let last_bin = 300.0_f32;
                        for i in 0..SPEC_BARS {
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
                            bars.push((smoothed[i] * 255.0).round() as u8);
                        }
                        if let Ok(targets) = t_vis_targets.read() {
                            for target in targets.iter() {
                                let _ = t_app.emit_to(target.as_str(), "player:spectrum", &bars);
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
            vis_active,
            vis_targets,
            quality,
            load_gen,
            ended_callback,
        }
    }

    pub fn set_ended_callback<F>(&self, cb: F)
    where
        F: Fn() + Send + Sync + 'static,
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
    ) -> Result<(), String> {
        let gen = self.load_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let q = self.get_quality();
        {
            let mut st = self.state.write().unwrap();
            st.track_id = Some(track_id.clone());
            st.loading = true;
            st.playing = false;
            st.position = 0.0;
            st.duration = duration_ms as f64 / 1000.0;
            st.error = None;
            st.is_bypassed = !available || fallback.is_uncensored(&track_id);
            let _ = app.emit("player:state", st.clone());
        }

        let explicit_wanted = fallback.is_uncensored(&track_id)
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

        match resolved {
            Ok((path, bypassed)) => {
                let _ = self.cmd_tx.send(AudioCmd::PlayFile {
                    path,
                    track_id,
                    duration_sec: duration_ms as f64 / 1000.0,
                    is_bypassed: bypassed || !available,
                });
                Ok(())
            }
            Err(err) => {
                let mut st = self.state.write().unwrap();
                st.loading = false;
                st.playing = false;
                st.error = Some(err.clone());
                let _ = app.emit("player:state", st.clone());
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
        let mut infos = Vec::new();
        if let Ok(raw) = client.file_info(track_id, quality, "raw").await {
            infos.push(raw);
        }
        if infos.is_empty() {
            match client.file_info(track_id, quality, "encraw").await {
                Ok(enc) => infos.push(enc),
                Err(e) => return Err(e.message),
            }
        } else if let Ok(enc) = client.file_info(track_id, quality, "encraw").await {
            infos.push(enc);
        }

        let dir = cache_dir("stream");
        let proxy_http = crate::yandex::build_system_proxy_http_client();
        let clients = [&client.http, &proxy_http];
        let mut last_err = "Ошибка загрузки трека".to_string();

        for http in clients {
            for info in &infos {
                let urls = if info.urls.is_empty() {
                    std::slice::from_ref(&info.url)
                } else {
                    info.urls.as_slice()
                };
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
                    let mut bytes = match res.bytes().await {
                        Ok(b) => b.to_vec(),
                        Err(e) => {
                            last_err = format!("Ошибка чтения потока: {e}");
                            continue;
                        }
                    };
                    if info.transport == "encraw" {
                        if let Some(ref key) = info.key {
                            decrypt_encraw(key, &mut bytes)?;
                        }
                    }
                    let ext = codec_to_ext(&info.codec);
                    let target = dir.join(format!("{track_id}-{}.{ext}", quality.as_str()));
                    let tmp = dir.join(format!("{track_id}-{}.{ext}.part", quality.as_str()));
                    fs::write(&tmp, &bytes).map_err(|e| format!("Ошибка записи кэша: {e}"))?;
                    fs::rename(&tmp, &target).map_err(|e| format!("Ошибка сохранения кэша: {e}"))?;
                    tokio::task::spawn_blocking(|| evict_stream_cache(STREAM_CACHE_LIMIT));
                    return Ok(target);
                }
            }
        }

        Err(last_err)
    }

    async fn download_fallback_track(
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
        let stream = fallback
            .resolve_fallback(track_id, artist, title, duration_ms, force)
            .await
            .ok_or_else(|| "Fallback не найден".to_string())?;

        let dir = cache_dir("fallback");
        let ext = codec_to_ext(&stream.codec);
        let target = dir.join(format!("{track_id}.{ext}"));
        let tmp = dir.join(format!("{track_id}.tmp"));

        const UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
        let direct = crate::yandex::build_yandex_http_client();
        let proxied = crate::yandex::build_system_proxy_http_client();
        let mut last_res = None;
        for client in [&direct, &proxied] {
            let mut req = client.get(&stream.url).header("User-Agent", UA);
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
        let res = last_res.ok_or_else(|| "Fallback fetch failed".to_string())?;
        let bytes = res
            .bytes()
            .await
            .map_err(|e| format!("Fallback body error: {e}"))?;
        if bytes.len() < 10_000 {
            return Err(format!("Fallback file too small: {}", bytes.len()));
        }
        fs::write(&tmp, &bytes).map_err(|e| format!("Write error: {e}"))?;
        fs::rename(&tmp, &target).map_err(|e| format!("Rename error: {e}"))?;
        Ok(target)
    }
}
