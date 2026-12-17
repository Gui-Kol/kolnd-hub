//! Testes co-localizados da tela cheia do terminal (estado + ops falsas).

use super::*;
use crate::big_picture::WindowSnapshot;
use std::cell::RefCell;

fn snapshot(width: u32, height: u32, maximized: bool, fullscreen: bool) -> WindowSnapshot {
    WindowSnapshot {
        position_x: 100,
        position_y: 120,
        width,
        height,
        maximized,
        fullscreen,
    }
}

struct FakeOps {
    snapshot: Result<WindowSnapshot, String>,
    enter: Result<(), String>,
    restore: Result<(), String>,
    calls: RefCell<Vec<String>>,
    restored_with: RefCell<Option<WindowSnapshot>>,
}

impl FakeOps {
    fn ok(snapshot: WindowSnapshot) -> Self {
        Self {
            snapshot: Ok(snapshot),
            enter: Ok(()),
            restore: Ok(()),
            calls: RefCell::new(Vec::new()),
            restored_with: RefCell::new(None),
        }
    }

    fn calls(&self) -> Vec<String> {
        self.calls.borrow().clone()
    }
}

impl FullscreenWindowOps for FakeOps {
    fn snapshot(&self) -> Result<WindowSnapshot, String> {
        self.calls.borrow_mut().push("snapshot".to_owned());
        self.snapshot.clone()
    }

    fn enter_fullscreen(&self) -> Result<(), String> {
        self.calls.borrow_mut().push("enter".to_owned());
        self.enter.clone()
    }

    fn restore_window(&self, restore_snapshot: &WindowSnapshot) -> Result<(), String> {
        self.calls.borrow_mut().push("restore".to_owned());
        *self.restored_with.borrow_mut() = Some(*restore_snapshot);
        self.restore.clone()
    }
}

#[test]
fn entrar_salva_snapshot_e_sair_restaura_exatamente_uma_vez() {
    let snap = snapshot(1280, 800, false, false);
    let ops = FakeOps::ok(snap);
    let mut runtime = TerminalFullscreenRuntime::default();

    let status = apply_set_active_with(true, Some(&ops), false, &mut runtime).expect("entrar");
    assert_eq!(status, TerminalFullscreenStatus { active: true });
    assert!(runtime.is_active());
    assert!(runtime.owns_window());
    assert_eq!(runtime.snapshot(), Some(snap));
    assert_eq!(ops.calls(), vec!["snapshot", "enter"]);

    // Idempotente: entra de novo sem tocar na janela.
    let again = apply_set_active_with(true, Some(&ops), false, &mut runtime).expect("idempotente");
    assert!(again.active);
    assert_eq!(ops.calls(), vec!["snapshot", "enter"]);

    let status = apply_set_active_with(false, Some(&ops), false, &mut runtime).expect("sair");
    assert_eq!(status, TerminalFullscreenStatus { active: false });
    assert!(!runtime.is_active());
    assert!(!runtime.owns_window());
    assert_eq!(runtime.snapshot(), None);
    assert_eq!(ops.calls(), vec!["snapshot", "enter", "restore"]);
    assert_eq!(*ops.restored_with.borrow(), Some(snap));

    // Sair de novo é idempotente.
    let again = apply_set_active_with(false, Some(&ops), false, &mut runtime).expect("idempotente");
    assert!(!again.active);
    assert_eq!(ops.calls(), vec!["snapshot", "enter", "restore"]);
}

#[test]
fn snapshot_restaurado_preserva_maximizado_e_tela_cheia() {
    let snap = snapshot(1600, 900, true, true);
    let ops = FakeOps::ok(snap);
    let mut runtime = TerminalFullscreenRuntime::default();
    apply_set_active_with(true, Some(&ops), false, &mut runtime).expect("entrar");
    apply_set_active_with(false, Some(&ops), false, &mut runtime).expect("sair");
    assert_eq!(*ops.restored_with.borrow(), Some(snap));
}

#[test]
fn falha_ao_entrar_faz_rollback_e_nao_fica_ativo() {
    let snap = snapshot(1280, 800, false, false);
    let mut ops = FakeOps::ok(snap);
    ops.enter = Err("set_fullscreen falhou".to_owned());
    let mut runtime = TerminalFullscreenRuntime::default();

    let error =
        apply_set_active_with(true, Some(&ops), false, &mut runtime).expect_err("deve falhar");
    assert_eq!(error, FullscreenError::EnterFailed);
    assert!(!runtime.is_active());
    assert!(!runtime.owns_window());
    assert_eq!(runtime.snapshot(), None);
    assert_eq!(ops.calls(), vec!["snapshot", "enter", "restore"]);
    assert_eq!(*ops.restored_with.borrow(), Some(snap));
    assert_eq!(error.user_message(), ERR_ENTER_FAILED);
}

#[test]
fn falha_no_snapshot_nao_ativa_nem_mexe_na_janela() {
    let mut ops = FakeOps::ok(snapshot(1280, 800, false, false));
    ops.snapshot = Err("sem janela".to_owned());
    let mut runtime = TerminalFullscreenRuntime::default();
    let error =
        apply_set_active_with(true, Some(&ops), false, &mut runtime).expect_err("deve falhar");
    assert_eq!(error, FullscreenError::WindowUnavailable);
    assert!(!runtime.is_active());
    assert_eq!(ops.calls(), vec!["snapshot"]);
}

#[test]
fn falha_ao_restaurar_limpa_estado_e_devolve_erro_amigavel() {
    let mut ops = FakeOps::ok(snapshot(1280, 800, false, false));
    ops.restore = Err("nao restaurou".to_owned());
    let mut runtime = TerminalFullscreenRuntime::default();
    apply_set_active_with(true, Some(&ops), false, &mut runtime).expect("entrar");
    let error =
        apply_set_active_with(false, Some(&ops), false, &mut runtime).expect_err("deve falhar");
    assert_eq!(error, FullscreenError::ExitFailed);
    assert!(!runtime.is_active());
    assert!(!runtime.owns_window());
    assert_eq!(error.user_message(), ERR_EXIT_FAILED);
}

#[test]
fn big_picture_ativo_nao_toca_na_janela_e_nao_restaura_por_cima() {
    let ops = FakeOps::ok(snapshot(1280, 800, false, false));
    let mut runtime = TerminalFullscreenRuntime::default();

    // Entrada com Big Picture ativo: só marca o overlay como ativo.
    let status = apply_set_active_with(true, Some(&ops), true, &mut runtime).expect("entrar");
    assert!(status.active);
    assert!(runtime.is_active());
    assert!(!runtime.owns_window());
    assert_eq!(runtime.snapshot(), None);
    assert!(ops.calls().is_empty());

    // Saída com Big Picture ainda ativo: idem.
    let status = apply_set_active_with(false, Some(&ops), true, &mut runtime).expect("sair");
    assert!(!status.active);
    assert!(ops.calls().is_empty());

    // Entrou com Big Picture ativo e ele saiu antes: continua sem restaurar.
    apply_set_active_with(true, Some(&ops), true, &mut runtime).expect("entrar");
    apply_set_active_with(false, Some(&ops), false, &mut runtime).expect("sair");
    assert!(ops.calls().is_empty());
}

#[test]
fn sem_janela_disponivel_ativa_so_o_overlay_e_sai_limpo() {
    let mut runtime = TerminalFullscreenRuntime::default();
    let status = apply_set_active_with::<FakeOps>(true, None, false, &mut runtime).expect("entrar");
    assert!(status.active);
    assert!(runtime.is_active());
    assert!(!runtime.owns_window());
    let status = apply_set_active_with::<FakeOps>(false, None, false, &mut runtime).expect("sair");
    assert!(!status.active);
    assert_eq!(status, TerminalFullscreenStatus { active: false });
}

#[test]
fn estado_global_e_serializacao_do_status() {
    let state = TerminalFullscreenState::new();
    assert!(!state.is_active());
    let value = serde_json::to_value(TerminalFullscreenStatus { active: true }).unwrap();
    assert_eq!(value, serde_json::json!({ "active": true }));
    assert_eq!(
        serde_json::from_value::<TerminalFullscreenStatus>(value).unwrap(),
        TerminalFullscreenStatus { active: true }
    );
    assert!(!ERR_WINDOW_UNAVAILABLE.is_empty());
    assert_eq!(
        FullscreenError::WindowUnavailable.user_message(),
        ERR_WINDOW_UNAVAILABLE
    );
    let ipc = FullscreenError::EnterFailed.into_ipc_error();
    assert_eq!(ipc.message, ERR_ENTER_FAILED);
}
