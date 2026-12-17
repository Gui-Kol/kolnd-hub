//! Testes co-localizados do gerenciador do terminal Kolnd-IA (Task 23).

use super::*;
use crate::kolnd_ia::bridge::{
    DEFAULT_COLS, DEFAULT_ROWS, MAX_COLS, MIN_ROWS, MSG_NOT_RUNNING, MSG_RESIZE_FAILED,
    MSG_SESSION_ENDED, MSG_START_FAILED, MSG_WRITE_FAILED,
};
use crate::kolnd_ia::history::KolndIaHistory;
use crate::kolnd_ia::pty::PtyError;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

fn unique_temp_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "kolnd-ia-manager-test-{}-{}-{}",
        std::process::id(),
        tag,
        nanos
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário de teste");
    dir
}

#[test]
fn snapshot_inicial_fica_parado_com_dimensoes_padrao() {
    let manager = KolndIaManager::new();
    let snapshot = manager.snapshot();
    assert_eq!(snapshot.status, KolndIaStatus::Stopped);
    assert_eq!(snapshot.cols, DEFAULT_COLS);
    assert_eq!(snapshot.rows, DEFAULT_ROWS);
    assert_eq!(snapshot.pid, None);
    assert_eq!(snapshot.opencode_available, None);
    assert!(snapshot.logs.is_empty());
    assert!(snapshot.output.is_empty());
}

#[test]
fn resize_fora_da_sessao_so_guarda_dimensoes_com_clamp() {
    let manager = KolndIaManager::new();
    assert!(manager.resize(999, 0).is_ok());
    let snapshot = manager.snapshot();
    assert_eq!(snapshot.cols, MAX_COLS);
    assert_eq!(snapshot.rows, MIN_ROWS);
    assert_eq!(snapshot.status, KolndIaStatus::Stopped);
}

#[test]
fn write_sem_sessao_retorna_erro_mas_vazio_e_noop() {
    let manager = KolndIaManager::new();
    assert!(manager.write("").is_ok());
    assert!(matches!(
        manager.write("dir"),
        Err(KolndIaError::NotRunning)
    ));
}

#[test]
fn shutdown_sem_sessao_e_idempotente() {
    let manager = KolndIaManager::new();
    manager.shutdown();
    manager.shutdown();
    assert_eq!(manager.snapshot().status, KolndIaStatus::Stopped);
}

#[test]
fn mensagens_de_erro_sao_fixas_e_nao_ecoao_detalhes() {
    let cases = [
        (KolndIaError::NotRunning, MSG_NOT_RUNNING),
        (KolndIaError::Write, MSG_WRITE_FAILED),
        (KolndIaError::Resize, MSG_RESIZE_FAILED),
        (
            KolndIaError::Spawn(PtyError::PseudoConsole(-1)),
            MSG_START_FAILED,
        ),
    ];
    for (error, expected) in cases {
        assert_eq!(error_message(&error), expected);
        assert!(!error_message(&error).is_empty());
    }
}

#[test]
fn constantes_de_eventos_e_mensagens_estao_estaveis() {
    assert_eq!(EVENT_DATA, "kolnd-ia:data");
    assert_eq!(EVENT_STATUS, "kolnd-ia:status");
    assert_eq!(EVENT_EXIT, "kolnd-ia:exit");
    assert_eq!(EVENT_LOG, "kolnd-ia:log");
    assert_eq!(MSG_SESSION_ENDED, "Sessão encerrada.");
    assert!(!crate::kolnd_ia::bridge::MSG_OPENCODE_MISSING.is_empty());
}

#[test]
fn entrada_digitada_nunca_e_registrada_no_historico() {
    let root = unique_temp_dir("sem-entrada");
    let dir = root.join("logs");
    let history = KolndIaHistory::with_config(Some(dir.clone()), 1_000, 2, 10);
    let manager = KolndIaManager::with_history(history);

    // Sem sessão: write devolve erro e, mesmo assim, nada vai para o histórico.
    assert!(matches!(
        manager.write("SENHA-SUPER-SECRETA"),
        Err(KolndIaError::NotRunning)
    ));
    assert!(manager.write("").is_ok());
    assert!(manager.recent_history().is_empty());
    manager.shutdown();
    assert!(
        !dir.exists(),
        "nenhum arquivo deve ser criado sem registros"
    );

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn gerenciador_comeca_com_ring_de_historico_vazio() {
    let manager = KolndIaManager::with_history(KolndIaHistory::memory());
    assert!(manager.recent_history().is_empty());
    manager.shutdown();
    assert!(manager.recent_history().is_empty());
}
