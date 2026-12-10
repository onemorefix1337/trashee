use crate::types::{Account, Track};
use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveState {
    pub session_id: String,
    pub batch_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueSnapshot {
    pub queue: Vec<Track>,
    pub index: isize,
    pub shuffle: bool,
    pub repeat: String,
    pub wave: Option<WaveState>,
    pub account: Option<Account>,
}

impl Default for QueueSnapshot {
    fn default() -> Self {
        Self {
            queue: Vec::new(),
            index: -1,
            shuffle: false,
            repeat: "off".to_string(),
            wave: None,
            account: None,
        }
    }
}

pub struct ShufflePass {
    pub order: Vec<usize>,
    pub cursor: usize,
}

impl ShufflePass {
    pub fn start(len: usize, current: usize) -> Self {
        let mut rest: Vec<usize> = (0..len).filter(|&i| i != current).collect();
        rest.shuffle(&mut rand::thread_rng());
        let mut order = Vec::with_capacity(len);
        if current < len {
            order.push(current);
        }
        order.extend(rest);
        Self { order, cursor: 0 }
    }

    pub fn forward(&mut self, len: usize, wrap: bool) -> Option<usize> {
        if self.order.is_empty() || len == 0 {
            return None;
        }
        if self.cursor + 1 < self.order.len() {
            self.cursor += 1;
            return Some(self.order[self.cursor]);
        }
        if wrap {
            let last = self.order[self.cursor];
            *self = Self::start(len, last);
            if self.order.len() > 1 {
                self.cursor = 1;
                return Some(self.order[1]);
            }
            return Some(self.order[0]);
        }
        None
    }

    pub fn back(&mut self) -> Option<usize> {
        if self.cursor > 0 {
            self.cursor -= 1;
            Some(self.order[self.cursor])
        } else {
            None
        }
    }
}
