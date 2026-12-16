//! Testes co-localizados do SHA-256 e da verificação de digest em disco.

use super::*;
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn temp_file(label: &str, bytes: &[u8]) -> std::path::PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
    let path = std::env::temp_dir().join(format!(
        "kolnd-updates-hash-{label}-{}-{nanos}-{unique}.bin",
        std::process::id()
    ));
    fs::write(&path, bytes).expect("gravar arquivo temporário");
    path
}

#[test]
fn vetores_conhecidos_fips_180_4() {
    assert_eq!(
        sha256_hex(b""),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(
        sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
        "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
    );
    // 56 bytes: padding ocupa dois blocos (limite de 64 bytes do buffer).
    let line = b"abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu";
    assert_eq!(
        sha256_hex(line),
        "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1"
    );
    let million_a = vec![b'a'; 1_000_000];
    assert_eq!(
        sha256_hex(&million_a),
        "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"
    );
}

#[test]
fn update_incremental_em_varios_tamanhos_bate_com_uma_vez() {
    let data: Vec<u8> = (0..1000u32).map(|value| (value % 251) as u8).collect();
    let expected = sha256_hex(&data);
    for chunk_size in [1usize, 7, 55, 56, 63, 64, 65, 128, 999] {
        let mut hasher = Sha256::new();
        for chunk in data.chunks(chunk_size) {
            hasher.update(chunk);
        }
        assert_eq!(
            hex_lower(&hasher.finalize()),
            expected,
            "chunk {chunk_size}"
        );
    }
}

#[test]
fn normaliza_digest_publicado_aceitando_prefixo_e_maiusculas() {
    let hex = "9298462274f3c53a4b2bd3bc746da8e9eeda2ffe8c237a2e0e44caa0e63bb873";
    assert_eq!(
        normalize_expected_digest(&format!("sha256:{hex}")).as_deref(),
        Some(hex)
    );
    assert_eq!(
        normalize_expected_digest(&format!("  SHA256:{}  ", hex.to_uppercase())).as_deref(),
        Some(hex)
    );
    assert_eq!(normalize_expected_digest(hex).as_deref(), Some(hex));
    assert!(normalize_expected_digest("md5:abc").is_none());
    assert!(normalize_expected_digest("").is_none());
    assert!(normalize_expected_digest(&"g".repeat(64)).is_none());
    assert!(normalize_expected_digest(&"a".repeat(63)).is_none());
}

#[test]
fn verify_file_digest_confere_arquivo_em_disco() {
    let content = vec![7u8; 1024 * 1024];
    let path = temp_file("ok", &content);
    let digest = sha256_hex(&content);
    assert!(verify_file_digest(&path, &digest));
    assert!(verify_file_digest(&path, &format!("sha256:{digest}")));
    assert!(verify_file_digest(
        &path,
        &format!("sha256:{}", digest.to_uppercase())
    ));
    assert!(!verify_file_digest(&path, &"a".repeat(64)));
    assert!(!verify_file_digest(&path, "malformado"));
    let _ = fs::remove_file(&path);
}

#[test]
fn verify_file_digest_falha_sem_lancar_quando_arquivo_nao_existe() {
    let missing = std::env::temp_dir().join("kolnd-updates-hash-nao-existe.bin");
    assert!(!verify_file_digest(&missing, &"a".repeat(64)));
}
