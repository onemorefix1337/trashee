use serde::{Deserialize, Serialize};
use std::f32::consts::PI;

/// Clean-room MIT modular audio DSP settings inspired by classic headphone/rack processors.
/// Every module is bypassed with near-zero CPU cost when disabled.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DspSettings {
    pub enabled: bool,
    pub output_gain_db: f32,
    pub pan: f32,
    pub limiter_enabled: bool,
    pub normalize_enabled: bool,
    #[serde(default)]
    pub normalize_volume: bool,
    pub bass_enabled: bool,
    pub bass_mode: String,
    pub bass_gain_db: f32,
    pub bass_freq_hz: f32,
    pub bass_mono: bool,
    pub clarity_enabled: bool,
    pub clarity_gain_db: f32,
    pub tube_enabled: bool,
    pub tube_drive: f32,
    pub tube_mix: f32,
    pub stereo_width: f32,
    pub crossfeed_enabled: bool,
    pub crossfeed_level: f32,
    pub reverb_enabled: bool,
    pub reverb_room: f32,
    pub reverb_damp: f32,
    pub reverb_mix: f32,
    pub crossfade_sec: f32,
}

impl Default for DspSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            output_gain_db: 0.0,
            pan: 0.0,
            limiter_enabled: true,
            normalize_enabled: false,
            normalize_volume: false,
            bass_enabled: false,
            bass_mode: "natural".to_string(),
            bass_gain_db: 4.0,
            bass_freq_hz: 70.0,
            bass_mono: false,
            clarity_enabled: false,
            clarity_gain_db: 3.0,
            tube_enabled: false,
            tube_drive: 0.35,
            tube_mix: 0.45,
            stereo_width: 1.0,
            crossfeed_enabled: false,
            crossfeed_level: 0.35,
            reverb_enabled: false,
            reverb_room: 0.55,
            reverb_damp: 0.45,
            reverb_mix: 0.22,
            crossfade_sec: 0.0,
        }
    }
}

impl DspSettings {
    pub fn clamped(mut self) -> Self {
        self.output_gain_db = self.output_gain_db.clamp(-12.0, 6.0);
        self.pan = self.pan.clamp(-1.0, 1.0);
        self.bass_gain_db = self.bass_gain_db.clamp(0.0, 12.0);
        self.bass_freq_hz = self.bass_freq_hz.clamp(40.0, 140.0);
        if !matches!(self.bass_mode.as_str(), "natural" | "pure_sub" | "subwoofer") {
            self.bass_mode = "natural".to_string();
        }
        self.clarity_gain_db = self.clarity_gain_db.clamp(0.0, 10.0);
        self.tube_drive = self.tube_drive.clamp(0.0, 1.0);
        self.tube_mix = self.tube_mix.clamp(0.0, 1.0);
        self.stereo_width = self.stereo_width.clamp(0.0, 2.0);
        self.crossfeed_level = self.crossfeed_level.clamp(0.0, 1.0);
        self.reverb_room = self.reverb_room.clamp(0.05, 0.96);
        self.reverb_damp = self.reverb_damp.clamp(0.0, 0.95);
        self.reverb_mix = self.reverb_mix.clamp(0.0, 0.85);
        self.crossfade_sec = self.crossfade_sec.clamp(0.0, 8.0);
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BassMode {
    Natural,
    PureSub,
    Subwoofer,
}

impl BassMode {
    fn from_str(s: &str) -> Self {
        match s {
            "pure_sub" => Self::PureSub,
            "subwoofer" => Self::Subwoofer,
            _ => Self::Natural,
        }
    }
}

/// Precomputed DSP parameters derived from `DspSettings` and sample rate,
/// avoiding per-sample string matching and `powf` calls on the audio thread.
#[derive(Debug, Clone, Copy)]
pub struct PreparedDsp {
    enabled: bool,
    bass_enabled: bool,
    bass_mono: bool,
    bass_mode: BassMode,
    bass_active: bool,
    bass_alpha: f32,
    bass_boost: f32,
    clarity_active: bool,
    clarity_alpha: f32,
    clarity_boost: f32,
    tube_active: bool,
    tube_drive: f32,
    tube_norm: f32,
    tube_mix: f32,
    width_active: bool,
    stereo_width: f32,
    crossfeed_active: bool,
    cf_alpha: f32,
    cf_mix: f32,
    reverb_active: bool,
    reverb_feedback: f32,
    reverb_damp: f32,
    reverb_mix: f32,
    normalize_enabled: bool,
    normalize_volume: bool,
    norm_rms_attack: f32,
    norm_rms_release: f32,
    output_gain_active: bool,
    output_gain: f32,
    pan_active: bool,
    pan_l: f32,
    pan_r: f32,
    limiter_enabled: bool,
}

impl Default for PreparedDsp {
    fn default() -> Self {
        Self::from_settings(&DspSettings::default(), 44_100.0)
    }
}

impl PreparedDsp {
    pub fn from_settings(cfg: &DspSettings, sample_rate: f32) -> Self {
        let sr = sample_rate.max(8000.0);
        let tube_drive = 1.0 + cfg.tube_drive * 3.8;
        let pan_l = (1.0 - cfg.pan).clamp(0.0, 1.0);
        let pan_r = (1.0 + cfg.pan).clamp(0.0, 1.0);
        Self {
            enabled: cfg.enabled,
            bass_enabled: cfg.bass_enabled,
            bass_mono: cfg.bass_mono,
            bass_mode: BassMode::from_str(&cfg.bass_mode),
            bass_active: cfg.bass_enabled && cfg.bass_gain_db > 0.05,
            bass_alpha: (2.0 * PI * cfg.bass_freq_hz / sr).clamp(0.001, 0.45),
            bass_boost: if cfg.bass_enabled && cfg.bass_gain_db > 0.05 {
                10.0_f32.powf(cfg.bass_gain_db / 20.0) - 1.0
            } else {
                0.0
            },
            clarity_active: cfg.clarity_enabled && cfg.clarity_gain_db > 0.05,
            clarity_alpha: (2.0 * PI * 3200.0 / sr).clamp(0.05, 0.85),
            clarity_boost: if cfg.clarity_enabled && cfg.clarity_gain_db > 0.05 {
                (10.0_f32.powf(cfg.clarity_gain_db / 20.0) - 1.0) * 0.55
            } else {
                0.0
            },
            tube_active: cfg.tube_enabled && cfg.tube_mix > 0.01,
            tube_drive,
            tube_norm: tube_drive.tanh().max(0.1),
            tube_mix: cfg.tube_mix,
            width_active: (cfg.stereo_width - 1.0).abs() > 0.01,
            stereo_width: cfg.stereo_width,
            crossfeed_active: cfg.crossfeed_enabled && cfg.crossfeed_level > 0.01,
            cf_alpha: (2.0 * PI * 720.0 / sr).clamp(0.01, 0.35),
            cf_mix: cfg.crossfeed_level * 0.42,
            reverb_active: cfg.reverb_enabled && cfg.reverb_mix > 0.01,
            reverb_feedback: 0.52 + cfg.reverb_room * 0.38,
            reverb_damp: 0.12 + cfg.reverb_damp * 0.58,
            reverb_mix: cfg.reverb_mix,
            normalize_enabled: cfg.normalize_enabled,
            normalize_volume: cfg.normalize_volume,
            norm_rms_attack: (1.0 - (-1.0 / (0.04 * sr)).exp()).clamp(0.0001, 0.05),
            norm_rms_release: (1.0 - (-1.0 / (0.45 * sr)).exp()).clamp(0.00001, 0.01),
            output_gain_active: cfg.output_gain_db.abs() > 0.05,
            output_gain: if cfg.output_gain_db.abs() > 0.05 {
                10.0_f32.powf(cfg.output_gain_db / 20.0)
            } else {
                1.0
            },
            pan_active: cfg.pan.abs() > 0.01,
            pan_l,
            pan_r,
            limiter_enabled: cfg.limiter_enabled,
        }
    }
}

#[derive(Clone, Copy)]
struct OnePoleFilter {
    lp: f32,
}

impl OnePoleFilter {
    fn new() -> Self {
        Self { lp: 0.0 }
    }

    fn process_lp(&mut self, x: f32, alpha: f32) -> f32 {
        self.lp += alpha * (x - self.lp);
        self.lp
    }

    fn reset(&mut self) {
        self.lp = 0.0;
    }
}

#[derive(Clone)]
struct Comb {
    buf: Vec<f32>,
    idx: usize,
    filter_store: f32,
}

impl Comb {
    fn new(len: usize) -> Self {
        Self {
            buf: vec![0.0; len.max(1)],
            idx: 0,
            filter_store: 0.0,
        }
    }

    fn process(&mut self, input: f32, feedback: f32, damp: f32) -> f32 {
        let out = self.buf[self.idx];
        self.filter_store = out * (1.0 - damp) + self.filter_store * damp;
        let next = input + self.filter_store * feedback;
        self.buf[self.idx] = if next.is_finite() { next } else { 0.0 };
        self.idx += 1;
        if self.idx >= self.buf.len() {
            self.idx = 0;
        }
        out
    }

    fn reset(&mut self) {
        self.buf.fill(0.0);
        self.idx = 0;
        self.filter_store = 0.0;
    }
}

#[derive(Clone)]
struct Allpass {
    buf: Vec<f32>,
    idx: usize,
}

impl Allpass {
    fn new(len: usize) -> Self {
        Self {
            buf: vec![0.0; len.max(1)],
            idx: 0,
        }
    }

    fn process(&mut self, input: f32) -> f32 {
        let bufout = self.buf[self.idx];
        let out = -input + bufout;
        let next = input + bufout * 0.5;
        self.buf[self.idx] = if next.is_finite() { next } else { 0.0 };
        self.idx += 1;
        if self.idx >= self.buf.len() {
            self.idx = 0;
        }
        out
    }

    fn reset(&mut self) {
        self.buf.fill(0.0);
        self.idx = 0;
    }
}

/// Real-time stereo DSP processor running inside the audio decoding thread.
pub struct DspProcessor {
    #[allow(dead_code)]
    sample_rate: f32,
    bass_lp_l: OnePoleFilter,
    bass_lp_r: OnePoleFilter,
    clarity_lp_l: OnePoleFilter,
    clarity_lp_r: OnePoleFilter,
    cf_lp_l: OnePoleFilter,
    cf_lp_r: OnePoleFilter,
    norm_env: f32,
    norm_rms_sq: f32,
    combs_l: [Comb; 4],
    combs_r: [Comb; 4],
    allpass_l: [Allpass; 2],
    allpass_r: [Allpass; 2],
}

impl DspProcessor {
    pub fn new(sample_rate: u32) -> Self {
        let sr = (sample_rate.max(8000)) as f32;
        let scale = sr / 44_100.0;
        let sz = |n: usize| ((n as f32 * scale).round() as usize).max(16);
        Self {
            sample_rate: sr,
            bass_lp_l: OnePoleFilter::new(),
            bass_lp_r: OnePoleFilter::new(),
            clarity_lp_l: OnePoleFilter::new(),
            clarity_lp_r: OnePoleFilter::new(),
            cf_lp_l: OnePoleFilter::new(),
            cf_lp_r: OnePoleFilter::new(),
            norm_env: 0.25,
            norm_rms_sq: 0.22 * 0.22,
            combs_l: [
                Comb::new(sz(1116)),
                Comb::new(sz(1188)),
                Comb::new(sz(1277)),
                Comb::new(sz(1356)),
            ],
            combs_r: [
                Comb::new(sz(1139)),
                Comb::new(sz(1211)),
                Comb::new(sz(1300)),
                Comb::new(sz(1379)),
            ],
            allpass_l: [Allpass::new(sz(556)), Allpass::new(sz(441))],
            allpass_r: [Allpass::new(sz(579)), Allpass::new(sz(464))],
        }
    }

    pub fn reset(&mut self) {
        self.bass_lp_l.reset();
        self.bass_lp_r.reset();
        self.clarity_lp_l.reset();
        self.clarity_lp_r.reset();
        self.cf_lp_l.reset();
        self.cf_lp_r.reset();
        self.norm_env = 0.25;
        self.norm_rms_sq = 0.22 * 0.22;
        for c in &mut self.combs_l {
            c.reset();
        }
        for c in &mut self.combs_r {
            c.reset();
        }
        for a in &mut self.allpass_l {
            a.reset();
        }
        for a in &mut self.allpass_r {
            a.reset();
        }
    }

    #[allow(dead_code)]
    #[inline]
    pub fn process_stereo(&mut self, l: f32, r: f32, cfg: &DspSettings) -> (f32, f32) {
        if !cfg.enabled {
            return (l, r);
        }
        let prepared = PreparedDsp::from_settings(cfg, self.sample_rate);
        self.process_stereo_prepared(l, r, &prepared)
    }

    #[inline]
    pub fn process_stereo_prepared(
        &mut self,
        mut l: f32,
        mut r: f32,
        p: &PreparedDsp,
    ) -> (f32, f32) {
        if !p.enabled {
            return (l, r);
        }

        // Bass enhancement & optional mono summing below crossover frequency.
        if p.bass_enabled || p.bass_mono {
            let mut low_l = self.bass_lp_l.process_lp(l, p.bass_alpha);
            let mut low_r = self.bass_lp_r.process_lp(r, p.bass_alpha);
            if p.bass_mono {
                let mid_low = 0.5 * (low_l + low_r);
                l = (l - low_l) + mid_low;
                r = (r - low_r) + mid_low;
                low_l = mid_low;
                low_r = mid_low;
            }
            if p.bass_active {
                let boost = p.bass_boost;
                match p.bass_mode {
                    BassMode::PureSub => {
                        let sub_l = (low_l * 1.45).tanh() * 0.85;
                        let sub_r = (low_r * 1.45).tanh() * 0.85;
                        l += sub_l * boost;
                        r += sub_r * boost;
                    }
                    BassMode::Subwoofer => {
                        let harm_l = low_l + 0.35 * (low_l * 2.1).tanh();
                        let harm_r = low_r + 0.35 * (low_r * 2.1).tanh();
                        l += harm_l * boost * 0.72;
                        r += harm_r * boost * 0.72;
                    }
                    BassMode::Natural => {
                        l += low_l * boost;
                        r += low_r * boost;
                    }
                }
            }
        }

        // High-frequency clarity / harmonic exciter.
        if p.clarity_active {
            let hi_l = l - self.clarity_lp_l.process_lp(l, p.clarity_alpha);
            let hi_r = r - self.clarity_lp_r.process_lp(r, p.clarity_alpha);
            l += (hi_l * 1.35).tanh() * p.clarity_boost;
            r += (hi_r * 1.35).tanh() * p.clarity_boost;
        }

        // Soft tube/tape saturation (warm even-ish harmonics).
        if p.tube_active {
            let drive = p.tube_drive;
            let norm = p.tube_norm;
            let sat_l = ((l * drive + 0.08 * l * l.abs()).tanh()) / norm;
            let sat_r = ((r * drive + 0.08 * r * r.abs()).tanh()) / norm;
            l = l * (1.0 - p.tube_mix) + sat_l * p.tube_mix;
            r = r * (1.0 - p.tube_mix) + sat_r * p.tube_mix;
        }

        // Mid/Side stereo imager.
        if p.width_active {
            let mid = 0.5 * (l + r);
            let side = 0.5 * (l - r) * p.stereo_width;
            l = mid + side;
            r = mid - side;
        }

        // Headphone fatigue-relief crossfeed (low-passed opposite channel blend).
        if p.crossfeed_active {
            let x_l = self.cf_lp_l.process_lp(l, p.cf_alpha);
            let x_r = self.cf_lp_r.process_lp(r, p.cf_alpha);
            let mix = p.cf_mix;
            l = l * (1.0 - mix * 0.45) + x_r * mix;
            r = r * (1.0 - mix * 0.45) + x_l * mix;
        }

        // Stereo Schroeder reverberation.
        if p.reverb_active {
            let feedback = p.reverb_feedback;
            let damp = p.reverb_damp;
            let in_l = l * 0.22;
            let in_r = r * 0.22;
            let mut wet_l = 0.0;
            let mut wet_r = 0.0;
            for i in 0..4 {
                wet_l += self.combs_l[i].process(in_l, feedback, damp);
                wet_r += self.combs_r[i].process(in_r, feedback, damp);
            }
            for i in 0..2 {
                wet_l = self.allpass_l[i].process(wet_l);
                wet_r = self.allpass_r[i].process(wet_r);
            }
            let wet = p.reverb_mix;
            l = l * (1.0 - wet * 0.35) + wet_l * wet * 0.45;
            r = r * (1.0 - wet * 0.35) + wet_r * wet * 0.45;
        }

        // Gentle automatic loudness leveling (soft RMS envelope targeting ~0.22 RMS).
        if p.normalize_volume {
            let sq = 0.5 * (l * l + r * r);
            let coeff = if sq > self.norm_rms_sq {
                p.norm_rms_attack
            } else {
                p.norm_rms_release
            };
            self.norm_rms_sq += coeff * (sq - self.norm_rms_sq);
            let rms = self.norm_rms_sq.sqrt().max(0.04);
            let gain = (0.22 / rms).clamp(0.45, 2.2);
            l *= gain;
            r *= gain;
        } else if p.normalize_enabled {
            let peak = l.abs().max(r.abs());
            let coeff = if peak > self.norm_env { 0.004 } else { 0.00018 };
            self.norm_env += coeff * (peak - self.norm_env);
            let target = 0.28_f32;
            let gain = (target / self.norm_env.max(0.06)).clamp(0.45, 2.1);
            l *= gain;
            r *= gain;
        }

        // Master output gain & stereo balance pan.
        if p.output_gain_active {
            l *= p.output_gain;
            r *= p.output_gain;
        }
        if p.pan_active {
            l *= p.pan_l;
            r *= p.pan_r;
        }

        // Transparent soft limiter to prevent digital clipping.
        if p.limiter_enabled {
            l = soft_limit(l);
            r = soft_limit(r);
        }

        (
            if l.is_finite() { l } else { 0.0 },
            if r.is_finite() { r } else { 0.0 },
        )
    }
}

#[inline]
fn soft_limit(x: f32) -> f32 {
    if x.abs() <= 0.85 {
        x
    } else {
        x.signum() * (0.85 + 0.14 * ((x.abs() - 0.85) / 0.14).tanh())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bypass_is_bit_exact() {
        let mut proc = DspProcessor::new(48_000);
        let cfg = DspSettings {
            enabled: false,
            ..Default::default()
        };
        assert_eq!(proc.process_stereo(0.25, -0.4, &cfg), (0.25, -0.4));
    }

    #[test]
    fn limiter_prevents_clipping() {
        let mut proc = DspProcessor::new(44_100);
        let cfg = DspSettings {
            output_gain_db: 6.0,
            limiter_enabled: true,
            ..Default::default()
        };
        let (l, r) = proc.process_stereo(2.5, -3.0, &cfg);
        assert!(l.abs() < 1.0);
        assert!(r.abs() < 1.0);
    }

    #[test]
    fn full_rack_remains_finite() {
        let mut proc = DspProcessor::new(44_100);
        let cfg = DspSettings {
            enabled: true,
            bass_enabled: true,
            bass_mono: true,
            bass_mode: "subwoofer".to_string(),
            bass_gain_db: 9.0,
            clarity_enabled: true,
            clarity_gain_db: 6.0,
            tube_enabled: true,
            tube_drive: 0.9,
            tube_mix: 0.8,
            stereo_width: 1.5,
            crossfeed_enabled: true,
            reverb_enabled: true,
            reverb_room: 0.85,
            reverb_damp: 0.3,
            reverb_mix: 0.5,
            normalize_enabled: true,
            ..Default::default()
        };
        for i in 0..4000 {
            let s = (i as f32 * 0.05).sin() * 0.7;
            let (l, r) = proc.process_stereo(s, -s * 0.8, &cfg);
            assert!(l.is_finite() && r.is_finite());
        }
    }

    #[test]
    fn pan_isolates_channels() {
        let mut proc = DspProcessor::new(44_100);
        let cfg = DspSettings {
            pan: -1.0,
            ..Default::default()
        };
        let (l, r) = proc.process_stereo(0.4, 0.4, &cfg);
        assert!(l > 0.3);
        assert_eq!(r, 0.0);
    }

    #[test]
    fn normalize_volume_levels_quiet_and_loud() {
        let cfg = DspSettings {
            normalize_volume: true,
            limiter_enabled: true,
            ..Default::default()
        };
        let mut quiet_proc = DspProcessor::new(44_100);
        let mut last_quiet = 0.0_f32;
        for i in 0..40_000 {
            let s = (i as f32 * 0.05).sin() * 0.08;
            let (l, r) = quiet_proc.process_stereo(s, s, &cfg);
            assert!(l.is_finite() && r.is_finite());
            last_quiet = l.abs().max(last_quiet * 0.999);
        }
        assert!(last_quiet > 0.12, "quiet signal should be boosted, got {last_quiet}");

        let mut loud_proc = DspProcessor::new(44_100);
        let mut last_loud = 0.0_f32;
        for i in 0..40_000 {
            let s = (i as f32 * 0.05).sin() * 0.85;
            let (l, r) = loud_proc.process_stereo(s, s, &cfg);
            assert!(l.is_finite() && r.is_finite());
            last_loud = l.abs().max(last_loud * 0.999);
        }
        assert!(last_loud < 0.7, "loud signal should be attenuated, got {last_loud}");
    }
}
