//! Per-export identity derivation.
//!
//! `HMAC-SHA256(salt, "waxseal/v1" ‖ 0 ‖ entity ‖ 0 ‖ timestamp_ms)` gives 32 bytes:
//!
//! | bytes  | use                                                                         |
//! |--------|-----------------------------------------------------------------------------|
//! | 0..8   | `payload`: 64-bit invisible ID. Its top 40 bits *are* the visible `short_id`, |
//! |        | so an extracted payload names the export even without the ledger; the low  |
//! |        | 24 bits are a check value only the salt holder can reproduce.               |
//! | 8..16  | `seed`: drives every random choice of the watermark geometry.              |
//!
//! The salt is a local secret (≥16 random bytes), so recipients cannot predict or forge
//! the identifiers of other exports.

use sha2::{Digest, Sha256};

/// Crockford base32: no I, L, O, U, so IDs read back unambiguously from a printout.
const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
pub const MIN_SALT_LEN: usize = 16;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    pub short_id: String,
    pub seed: u64,
    pub payload: u64,
}

fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        k[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k[i];
        opad[i] ^= k[i];
    }
    let inner = Sha256::new().chain_update(ipad).chain_update(msg).finalize();
    Sha256::new().chain_update(opad).chain_update(inner).finalize().into()
}

/// Collapses runs of whitespace so "ACME  Bank " and "ACME Bank" derive the same ID.
fn normalize_entity(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Formats the top 40 bits of a payload as `XXXX-XXXX`.
pub fn short_id_from_payload(payload: u64) -> String {
    let v = payload >> 24;
    let mut s = String::with_capacity(9);
    for i in 0..8 {
        if i == 4 {
            s.push('-');
        }
        let shift = 35 - 5 * i;
        s.push(CROCKFORD[((v >> shift) & 31) as usize] as char);
    }
    s
}

pub fn derive(entity: &str, timestamp_ms: u64, salt: &[u8]) -> Result<Identity, &'static str> {
    if salt.len() < MIN_SALT_LEN {
        return Err("salt must be at least 16 bytes");
    }
    let entity = normalize_entity(entity);
    if entity.is_empty() {
        return Err("entity must not be empty");
    }
    let mut msg = Vec::with_capacity(entity.len() + 32);
    msg.extend_from_slice(b"waxseal/v1\0");
    msg.extend_from_slice(entity.as_bytes());
    msg.push(0);
    msg.extend_from_slice(&timestamp_ms.to_be_bytes());

    let h = hmac_sha256(salt, &msg);
    let payload = u64::from_be_bytes(h[0..8].try_into().unwrap());
    let seed = u64::from_le_bytes(h[8..16].try_into().unwrap());
    Ok(Identity { short_id: short_id_from_payload(payload), seed, payload })
}

/// Secret stego layout key of a vault: `HMAC-SHA256(salt, "waxseal/layout/v1")`, first 8
/// bytes. Separate label from `derive`, so it reveals nothing about any export's payload.
pub fn layout_key(salt: &[u8]) -> Result<u64, &'static str> {
    if salt.len() < MIN_SALT_LEN {
        return Err("salt must be at least 16 bytes");
    }
    Ok(u64::from_be_bytes(hmac_sha256(salt, b"waxseal/layout/v1")[0..8].try_into().unwrap()))
}

pub fn to_hex(v: u64) -> String {
    format!("{v:016x}")
}

pub fn parse_hex(s: &str) -> Result<u64, &'static str> {
    let s = s.trim().trim_start_matches("0x");
    if s.is_empty() || s.len() > 16 {
        return Err("expected 1-16 hex digits");
    }
    u64::from_str_radix(s, 16).map_err(|_| "invalid hex")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_matches_rfc4231_case_2() {
        let mac = hmac_sha256(b"Jefe", b"what do ya want for nothing?");
        let hex: String = mac.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    }

    #[test]
    fn derive_is_deterministic_and_salt_dependent() {
        let salt = [7u8; 32];
        let a = derive("ACME  Bank ", 1_765_000_000_000, &salt).unwrap();
        let b = derive("ACME Bank", 1_765_000_000_000, &salt).unwrap();
        assert_eq!(a, b);
        let c = derive("ACME Bank", 1_765_000_000_000, &[8u8; 32]).unwrap();
        assert_ne!(a.seed, c.seed);
        let d = derive("ACME Bank", 1_765_000_000_001, &salt).unwrap();
        assert_ne!(a.short_id, d.short_id);
        assert_eq!(a.short_id.len(), 9);
        assert_eq!(short_id_from_payload(a.payload), a.short_id);
    }

    #[test]
    fn layout_key_is_per_salt() {
        assert_ne!(layout_key(&[7u8; 32]).unwrap(), layout_key(&[8u8; 32]).unwrap());
        assert_eq!(layout_key(&[7u8; 32]).unwrap(), layout_key(&[7u8; 32]).unwrap());
    }

    #[test]
    fn rejects_short_salt() {
        assert!(derive("x", 0, &[0u8; 8]).is_err());
        assert!(layout_key(&[0u8; 8]).is_err());
    }

    #[test]
    fn hex_roundtrip() {
        assert_eq!(parse_hex(&to_hex(0xdead_beef_0123_4567)).unwrap(), 0xdead_beef_0123_4567);
    }
}
