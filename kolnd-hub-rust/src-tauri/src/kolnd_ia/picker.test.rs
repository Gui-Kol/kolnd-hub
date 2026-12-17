//! Testes co-localizados dos helpers do seletor nativo de pasta.

use super::*;
use std::path::PathBuf;

#[test]
fn utf16_units_to_path_aceita_unicode_espacos_e_rejeita_invalido() {
    assert_eq!(utf16_units_to_path(&[]), None);
    let units: Vec<u16> = "C:\\Pasta ção 日本語\\espaco".encode_utf16().collect();
    assert_eq!(
        utf16_units_to_path(&units),
        Some(PathBuf::from("C:\\Pasta ção 日本語\\espaco"))
    );
    // Par substituto isolado não é UTF-16 válido.
    assert_eq!(utf16_units_to_path(&[0xD800]), None);
}

#[test]
fn erros_do_seletor_tem_mensagens_fixas() {
    assert!(!PickFolderError::Unsupported.to_string().is_empty());
    assert!(!PickFolderError::Failed.to_string().is_empty());
    assert_ne!(
        PickFolderError::Unsupported.to_string(),
        PickFolderError::Failed.to_string()
    );
}

#[cfg(not(windows))]
#[test]
fn pick_folder_fora_do_windows_devolve_unsupported() {
    assert_eq!(
        pick_folder("titulo", None),
        Err(PickFolderError::Unsupported)
    );
}
