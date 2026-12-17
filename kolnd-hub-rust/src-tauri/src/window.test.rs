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
fn alternar_maximizacao_inverte_o_estado_atual() {
    assert!(next_maximized_state(false));
    assert!(!next_maximized_state(true));
}

#[test]
fn rotulo_do_controle_de_maximizar_restaurar_segue_pt_br() {
    assert_eq!(maximize_control_label(false), "Maximizar");
    assert_eq!(maximize_control_label(true), "Restaurar");
}

#[test]
fn erro_de_controle_de_janela_e_estruturado_e_sem_panico() {
    let unavailable = window_unavailable();
    assert_eq!(unavailable.code, IpcErrorCode::InvalidArgument);
    assert!(unavailable.message.contains("Janela principal"));
    let action = window_action_error("Não foi possível minimizar a janela.");
    assert_eq!(action.code, IpcErrorCode::InvalidArgument);
    assert_eq!(action.message, "Não foi possível minimizar a janela.");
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

#[test]
fn config_habilita_global_tauri_e_capability_minima_de_eventos_na_janela_main() {
    let config: Value = serde_json::from_str(include_str!("../../tauri.conf.json"))
        .expect("tauri.conf.json válido");

    assert_eq!(config["app"]["withGlobalTauri"].as_bool(), Some(true));

    let capabilities = config["app"]["security"]["capabilities"]
        .as_array()
        .expect("capabilities deve ser uma lista");
    assert_eq!(capabilities.len(), 2, "capabilities inline: main e hud");
    let capability = capabilities
        .iter()
        .find(|item| item["identifier"].as_str() == Some("main-window-events"))
        .expect("capability main-window-events");
    let windows: Vec<&str> = capability["windows"]
        .as_array()
        .expect("windows da capability")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(windows, vec![MAIN_WINDOW_LABEL]);

    let permissions: Vec<&str> = capability["permissions"]
        .as_array()
        .expect("permissions da capability")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(permissions.contains(&"core:event:allow-listen"));
    assert!(permissions.contains(&"core:event:allow-unlisten"));
    // Não abrir permissões amplas (janela/app/etc.) sem necessidade.
    assert!(!permissions.contains(&"core:default"));
    assert!(!permissions.iter().any(|p| p.starts_with("core:window")));

    let hud_capability = capabilities
        .iter()
        .find(|item| item["identifier"].as_str() == Some("hud-window-events"))
        .expect("capability hud-window-events");
    let hud_windows: Vec<&str> = hud_capability["windows"]
        .as_array()
        .expect("windows da capability do HUD")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(hud_windows, vec!["hud"]);
    let hud_permissions: Vec<&str> = hud_capability["permissions"]
        .as_array()
        .expect("permissions da capability do HUD")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(
        hud_permissions,
        vec!["core:event:allow-listen", "core:event:allow-unlisten"]
    );
}

#[test]
fn janela_principal_e_resolvida_por_get_window_mesmo_com_webviews_filhos() {
    // No Tauri 2, `get_webview_window("main")` devolve None quando a janela
    // tem WebViews filhos com outro label (os guests do Chat). A janela
    // principal precisa ser resolvida por `get_window`; guarda estática
    // contra a regressão em todos os pontos que operam a janela principal.
    let sources = [
        ("window.rs", include_str!("window.rs")),
        ("big_picture.rs", include_str!("big_picture.rs")),
        ("ipc/uninstall.rs", include_str!("ipc/uninstall.rs")),
    ];
    for (name, source) in sources {
        assert!(
            !source.contains("get_webview_window(MAIN_WINDOW_LABEL)")
                && !source.contains("get_webview_window(crate::window::MAIN_WINDOW_LABEL)"),
            "{name} não deve usar get_webview_window para a janela principal"
        );
    }
    assert!(include_str!("window.rs").contains("app.get_window(MAIN_WINDOW_LABEL)"));
    assert!(include_str!("big_picture.rs").contains("main_window(app)"));
    assert!(include_str!("ipc/uninstall.rs").contains("crate::window::main_window("));
}
