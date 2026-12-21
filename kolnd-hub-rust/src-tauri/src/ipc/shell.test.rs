//! Testes co-localizados dos helpers puros de shell/clipboard.

use super::*;
use crate::ipc::validation::ValidationFailure;
use serde_json::json;
use std::path::Path;

#[test]
fn validate_shell_path_aceita_e_rejeita_sem_ecoar() {
    assert_eq!(
        validate_shell_path(&json!("  C:\\Jogos\\jogo.exe  ")).unwrap(),
        "C:\\Jogos\\jogo.exe"
    );
    assert_eq!(
        validate_shell_path(&json!("%APPDATA%\\kolnd-hub")).unwrap(),
        "%APPDATA%\\kolnd-hub"
    );

    for (value, expected) in [
        (json!(null), ValidationFailure::InvalidType),
        (json!(42), ValidationFailure::InvalidType),
        (json!(""), ValidationFailure::Empty),
        (json!("   "), ValidationFailure::Empty),
        (
            json!("x".repeat(SHELL_PATH_MAX_LENGTH + 1)),
            ValidationFailure::TooLong,
        ),
        (json!("C:\\x\nmalicioso"), ValidationFailure::InvalidFormat),
    ] {
        let error = validate_shell_path(&value).unwrap_err();
        assert_eq!(error.failure, expected, "valor: {value:?}");
        if let Some(raw) = value.as_str() {
            if !raw.is_empty() && raw.len() < 100 {
                assert!(!error.to_string().contains(raw));
            }
        }
    }
    let secret = validate_shell_path(&json!("segredo-caminho\nx")).unwrap_err();
    assert!(!secret.to_string().contains("segredo-caminho"));
}

#[test]
fn resolve_shell_path_expande_env_e_relativo() {
    let base = Path::new("C:\\Hub");
    assert_eq!(
        resolve_shell_path(base, "logs/hoje"),
        std::path::PathBuf::from("C:\\Hub\\logs\\hoje")
    );
    assert_eq!(
        resolve_shell_path(base, "D:\\Jogos\\..\\Jogo"),
        std::path::PathBuf::from("D:\\Jogo")
    );
}

#[test]
fn clipboard_utf16_inclui_terminador_e_suporta_unicode() {
    let units = clipboard_utf16("");
    assert_eq!(units, vec![0]);
    let units = clipboard_utf16("ação");
    assert_eq!(units.last(), Some(&0));
    assert_eq!(
        String::from_utf16(&units[..units.len() - 1]).unwrap(),
        "ação"
    );
    // Nenhum NUL intermediário.
    assert_eq!(
        units[..units.len() - 1].iter().filter(|&&u| u == 0).count(),
        0
    );
}

#[test]
fn clipboard_write_result_serializa_ok() {
    assert_eq!(
        serde_json::to_value(IpcResponse::ok(ClipboardWriteResult { ok: true })).unwrap(),
        json!({ "success": true, "data": { "ok": true } })
    );
    assert_eq!(
        serde_json::to_value(ClipboardWriteResult { ok: false }).unwrap(),
        json!({ "ok": false })
    );
}

#[cfg(not(windows))]
#[test]
fn open_with_shell_fora_do_windows_falha_sem_panico() {
    assert_eq!(open_with_shell("https://exemplo.com"), Err(()));
    assert_eq!(clipboard_write_text("abc"), Err(()));
}
