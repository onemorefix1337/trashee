use aes::Aes128;
use ctr::cipher::{KeyIvInit, StreamCipher};

type Aes128Ctr = ctr::Ctr128BE<Aes128>;

/// Decrypts Yandex `encraw` audio bytes using AES-128-CTR with zero-prefixed 64-bit counter.
pub fn decrypt_encraw(key_hex: &str, data: &mut [u8]) -> Result<(), String> {
    let key_bytes = hex::decode(key_hex).map_err(|e| format!("Invalid AES key: {e}"))?;
    if key_bytes.len() != 16 {
        return Err(format!("Expected 16-byte AES key, got {}", key_bytes.len()));
    }
    let key: [u8; 16] = key_bytes.try_into().map_err(|_| "Key conversion failed")?;
    let iv = [0u8; 16];
    let mut cipher = Aes128Ctr::new(&key.into(), &iv.into());
    cipher.apply_keystream(data);
    Ok(())
}
