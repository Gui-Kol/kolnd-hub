//! Testes co-localizados da lógica pura do Kolnd-IA (Task 23).

use super::*;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

fn unique_temp_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "kolnd-ia-test-{}-{}-{}",
        std::process::id(),
        tag,
        nanos
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário de teste");
    dir
}

#[test]
fn decoder_utf8_preserva_caracteres_multibyte_partidos() {
    let original = "Olá — ação 🚀 fim";
    let bytes = original.as_bytes();
    let mut decoder = Utf8StreamDecoder::new();
    let mut out = String::new();
    for &byte in bytes {
        out.push_str(&decoder.push(&[byte]));
    }
    out.push_str(&decoder.finish());
    assert_eq!(out, original);
    assert_eq!(decoder.pending_len(), 0);
}

#[test]
fn decoder_utf8_substitui_bytes_invalidos_e_descarta_incompletos_no_fim() {
    let mut decoder = Utf8StreamDecoder::new();
    let mut chunk = b"ok ".to_vec();
    chunk.push(0xFF);
    chunk.extend_from_slice("ação".as_bytes());
    assert_eq!(decoder.push(&chunk), "ok \u{FFFD}ação");

    // Prefixo de um caractere UTF-8 de 2 bytes sem o segundo byte.
    assert_eq!(decoder.push(&[0xC3]), "");
    assert_eq!(decoder.pending_len(), 1);
    assert_eq!(decoder.finish(), "\u{FFFD}");
    assert_eq!(decoder.pending_len(), 0);
    assert_eq!(decoder.finish(), "");
}

#[test]
fn ring_buffer_descarta_o_mais_antigo_e_snapshot_em_ordem() {
    let mut ring = RingBuffer::new(3);
    for value in 1..=5 {
        ring.push(value);
    }
    assert_eq!(ring.capacity(), 3);
    assert_eq!(ring.len(), 3);
    assert_eq!(ring.snapshot(), vec![3, 4, 5]);
    assert_eq!(ring.iter().copied().collect::<Vec<_>>(), vec![3, 4, 5]);
    ring.clear();
    assert!(ring.is_empty());
}

#[test]
fn byte_ring_mantem_apenas_a_saida_recente() {
    let mut ring = ByteRing::new(4);
    ring.push_bytes(b"abcdef");
    assert_eq!(ring.len(), 4);
    assert_eq!(ring.to_lossy_string(), "cdef");
    ring.clear();
    assert!(ring.is_empty());
    assert_eq!(ring.to_lossy_string(), "");
}

#[test]
fn descoberta_da_opencode_respeita_ordem_dos_diretorios() {
    let root = unique_temp_dir("opencode");
    let first = root.join("primeiro");
    let second = root.join("segundo");
    fs::create_dir_all(&first).unwrap();
    fs::create_dir_all(&second).unwrap();

    assert_eq!(
        find_opencode_in_dirs(vec![first.clone(), second.clone()]),
        None
    );

    fs::write(second.join("opencode.cmd"), b"@echo off").unwrap();
    assert_eq!(
        find_opencode_in_dirs(vec![first.clone(), second.clone()]),
        Some(second.join("opencode.cmd"))
    );

    fs::write(first.join("opencode.exe"), b"fake").unwrap();
    assert_eq!(
        find_opencode_in_dirs(vec![first.clone(), second.clone()]),
        Some(first.join("opencode.exe"))
    );

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn descoberta_prefere_opencode_cmd_na_mesma_pasta() {
    let root = unique_temp_dir("opencode-pref");
    let dir = root.join("bin");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("opencode.exe"), b"fake").unwrap();
    fs::write(dir.join("opencode.cmd"), b"@echo off").unwrap();
    assert_eq!(
        find_opencode_in_dirs(vec![dir.clone()]),
        Some(dir.join("opencode.cmd"))
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn descoberta_usa_fallback_exe_quando_nao_ha_opencode_cmd() {
    let root = unique_temp_dir("opencode-exe");
    let dir = root.join("bin");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("opencode.exe"), b"fake").unwrap();
    assert_eq!(
        find_opencode_in_dirs(vec![dir.clone()]),
        Some(dir.join("opencode.exe"))
    );
    assert_eq!(
        opencode_command_for_path(&dir.join("opencode.exe")),
        "opencode.exe"
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn opencode_command_for_path_usa_nome_do_arquivo_encontrado() {
    let cmd = Path::new("tools").join("opencode.cmd");
    assert_eq!(opencode_command_for_path(&cmd), "opencode.cmd");
    let exe = Path::new("tools").join("opencode.exe");
    assert_eq!(opencode_command_for_path(&exe), "opencode.exe");
    assert_eq!(opencode_command_for_path(Path::new(".")), OPENCODE_COMMAND);
    assert_eq!(opencode_command_for_path(Path::new("")), OPENCODE_COMMAND);
}

#[test]
fn comando_padrao_e_opencode_cmd() {
    assert_eq!(OPENCODE_COMMAND, "opencode.cmd");
    assert_eq!(OPENCODE_EXECUTABLE_NAMES[0], "opencode.cmd");
    assert!(MSG_OPENCODE_MISSING.contains("opencode.cmd"));
    assert_eq!(
        startup_script_for(Some(OPENCODE_COMMAND), None, false),
        Some("opencode.cmd".to_owned())
    );
}

#[test]
fn script_inicial_abre_a_opencode_disponivel() {
    assert_eq!(startup_script_for(None, None, false), None);
    assert_eq!(
        startup_script_for(Some("opencode.cmd"), None, false),
        Some("opencode.cmd".to_owned())
    );
    assert_eq!(
        startup_script_for(Some("opencode.exe"), None, false),
        Some("opencode.exe".to_owned())
    );
}

#[test]
fn script_inicial_usa_standalone_com_api_configurada() {
    // Com API configurada, a OpenCode roda em servidor privado (--standalone).
    assert_eq!(
        startup_script_for(Some("opencode.cmd"), None, true),
        Some("opencode.cmd --standalone".to_owned())
    );
    assert_eq!(
        startup_script_for(Some("opencode.cmd"), Some("Write-Output ok"), true),
        Some("Write-Output ok\r\nopencode.cmd --standalone".to_owned())
    );
}

#[test]
fn comando_de_inicio_e_executado_antes_da_opencode() {
    assert_eq!(
        startup_script_for(Some("opencode.cmd"), Some("Write-Output ok"), false),
        Some("Write-Output ok\r\nopencode.cmd".to_owned())
    );
    assert_eq!(
        startup_script_for(None, Some("Write-Output ok"), false),
        Some("Write-Output ok".to_owned())
    );
    assert_eq!(
        startup_script_for(Some("opencode.cmd"), Some("   "), false),
        Some("opencode.cmd".to_owned())
    );
    assert_eq!(startup_script_for(None, Some("  "), false), None);
    assert_eq!(startup_script_for(Some("   "), None, false), None);
}

#[test]
fn script_inicial_ignora_startup_com_caracteres_de_controle() {
    // Defesa em profundidade: código com controle/quebra de linha é ignorado.
    assert_eq!(
        startup_script_for(None, Some("linha1\nlinha2"), false),
        None
    );
    assert_eq!(startup_script_for(None, Some("a\rb"), false), None);
    assert_eq!(startup_script_for(None, Some("a\tb"), false), None);
    assert_eq!(
        startup_script_for(Some("opencode.cmd"), Some("a\rb"), false),
        Some("opencode.cmd".to_owned())
    );
}

#[test]
fn ambiente_personalizado_substitui_herdado_sem_duplicar() {
    let base = vec![
        (OsString::from("PATH"), OsString::from("x")),
        (
            OsString::from("OPENCODE_CONFIG_CONTENT"),
            OsString::from("antigo"),
        ),
    ];
    let block =
        build_environment_block(base, &[("OPENCODE_CONFIG_CONTENT", "{\"model\":\"a/b\"}")]);
    let mut entries: Vec<String> = Vec::new();
    let mut current: Vec<u16> = Vec::new();
    for &unit in &block {
        if unit == 0 {
            if current.is_empty() {
                break;
            }
            entries.push(String::from_utf16(&current).unwrap());
            current.clear();
        } else {
            current.push(unit);
        }
    }
    assert!(entries
        .iter()
        .any(|entry| entry == "OPENCODE_CONFIG_CONTENT={\"model\":\"a/b\"}"));
    assert!(!entries
        .iter()
        .any(|entry| entry == "OPENCODE_CONFIG_CONTENT=antigo"));
}

#[test]
fn bloco_de_ambiente_ordena_e_sobrescreve_sem_duplicar() {
    let base = vec![
        (OsString::from("PATH"), OsString::from("antigo")),
        (OsString::from("Zeta"), OsString::from("1")),
        (OsString::from("alpha"), OsString::from("2")),
        (OsString::from("CHAVE=INVALIDA"), OsString::from("x")),
    ];
    let block = build_environment_block(base, &[("path", "novo"), ("TERM", "xterm")]);
    assert_eq!(*block.last().unwrap(), 0);
    assert_eq!(block[block.len() - 2], 0);

    let mut entries: Vec<String> = Vec::new();
    let mut current: Vec<u16> = Vec::new();
    for &unit in &block {
        if unit == 0 {
            if current.is_empty() {
                break;
            }
            entries.push(String::from_utf16(&current).unwrap());
            current.clear();
        } else {
            current.push(unit);
        }
    }
    assert_eq!(
        entries,
        vec!["alpha=2", "path=novo", "TERM=xterm", "Zeta=1"]
    );
}

#[test]
fn payloads_e_status_serializam_em_camel_case() {
    assert_eq!(
        serde_json::to_value(KolndIaDataPayload {
            data: "oi".to_owned()
        })
        .unwrap(),
        serde_json::json!({ "data": "oi" })
    );
    assert_eq!(
        serde_json::to_value(KolndIaStatus::Stopped).unwrap(),
        serde_json::json!("stopped")
    );
    assert_eq!(
        serde_json::to_value(KolndIaStatus::Starting).unwrap(),
        serde_json::json!("starting")
    );
    assert!(KolndIaStatus::Ready.is_live());
    assert!(KolndIaStatus::Error.is_live());
    assert!(!KolndIaStatus::Stopped.is_live());

    let snapshot = KolndIaSnapshot {
        status: KolndIaStatus::Ready,
        cols: 120,
        rows: 30,
        pid: Some(42),
        opencode_available: Some(true),
        message: None,
        logs: vec![KolndIaLogEntry {
            timestamp: "2026-12-16T00:00:00.000Z".to_owned(),
            level: KolndIaLogLevel::Warn,
            message: "aviso".to_owned(),
        }],
        output: "saida".to_owned(),
    };
    let value = serde_json::to_value(&snapshot).unwrap();
    assert_eq!(value["status"], "ready");
    assert_eq!(value["opencodeAvailable"], true);
    assert_eq!(value["logs"][0]["level"], "warn");
    assert_eq!(value["logs"][0]["message"], "aviso");
    assert_eq!(value["output"], "saida");
    assert!(value.get("message").is_none());
}

#[test]
fn erro_serializa_apenas_code_quando_presente() {
    let payload = KolndIaExitPayload { code: Some(0) };
    assert_eq!(
        serde_json::to_value(&payload).unwrap(),
        serde_json::json!({ "code": 0 })
    );
    let payload = KolndIaExitPayload { code: None };
    assert_eq!(
        serde_json::to_value(&payload).unwrap(),
        serde_json::json!({})
    );
}
