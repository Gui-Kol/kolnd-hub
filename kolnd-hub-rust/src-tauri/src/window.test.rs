//! Testes co-localizados da janela: ações de fechamento, ciclo de vida,
//! travamento de saída e conferência do `tauri.conf.json`.

use super::*;
use crate::ipc::{IpcErrorCode, IpcFlowState};
use serde_json::Value;

#[test]
fn fechar_janela_no_caminho_normal_esconde_para_a_bandeja() {
    assert_eq!(close_action(false, false), CloseAction::HideToTray);
}

#[test]
fn fechar_janela_durante_desinstalacao_fica_inerte() {
    assert_eq!(close_action(false, true), CloseAction::Inert);
    // Mesmo com saída marcada, o lock destrutivo tem precedência.
    assert_eq!(close_action(true, true), CloseAction::Inert);
}

#[test]
fn fechar_janela_com_saida_explicita_permite_fechar() {
    assert_eq!(close_action(true, false), CloseAction::AllowClose);
}

#[test]
fn lifecycle_marca_saida_e_consome_exibicao_inicial_uma_unica_vez() {
    let lifecycle = WindowLifecycle::new();
    assert!(!lifecycle.is_quitting());
    assert!(lifecycle.initial_show_pending());
    assert!(lifecycle.take_initial_show());
    assert!(!lifecycle.initial_show_pending());
    assert!(!lifecycle.take_initial_show());

    lifecycle.mark_quitting();
    assert!(lifecycle.is_quitting());
}

#[test]
fn lifecycle_permite_cancelar_exibicao_inicial() {
    let lifecycle = WindowLifecycle::new();
    lifecycle.cancel_initial_show();
    assert!(!lifecycle.initial_show_pending());
    assert!(!lifecycle.take_initial_show());
}

#[test]
fn shutdown_bloqueado_durante_desinstalacao_destrutiva() {
    let flow = IpcFlowState::new();
    assert!(ensure_exit_allowed(&flow).is_ok());

    let guard = flow.try_begin_destructive().expect("lock destrutivo");
    let err = ensure_exit_allowed(&flow).expect_err("saída deve ficar inerte");
    assert_eq!(err.code, IpcErrorCode::Locked);

    drop(guard);
    assert!(ensure_exit_allowed(&flow).is_ok());
}

#[test]
fn config_da_janela_principal_confere_com_a_task() {
    let config: Value = serde_json::from_str(include_str!("../../tauri.conf.json"))
        .expect("tauri.conf.json válido");
    let window = &config["app"]["windows"][0];

    assert_eq!(window["label"].as_str(), Some(MAIN_WINDOW_LABEL));
    assert_eq!(window["title"].as_str(), Some(MAIN_WINDOW_TITLE));
    assert_eq!(window["width"].as_u64(), Some(1280));
    assert_eq!(window["height"].as_u64(), Some(800));
    assert_eq!(window["minWidth"].as_u64(), Some(900));
    assert_eq!(window["minHeight"].as_u64(), Some(600));
    assert_eq!(window["resizable"].as_bool(), Some(true));
    // A janela precisa abrir visível já no bootstrap (sem depender de ready-to-show).
    assert_eq!(window["visible"].as_bool(), Some(true));
    assert_eq!(window["decorations"].as_bool(), Some(false));
    // O Tauri cria a janela no setup; `window::init` reutiliza e anexa o ciclo de vida.
    assert_eq!(window["create"].as_bool(), Some(true));
}
