// Testes do modo Big Picture: validação/normalização de prefs, resolução de
// monitor, id estável, transições enter/exit idempotentes e restauração da
// janela com um fake (sem abrir janela real).

use super::*;
use crate::store_schema::{is_monitor_id, normalize_big_picture_prefs};
use serde_json::json;
use std::cell::RefCell;

fn monitor(id: &str, label: &str, primary: bool, x: i32) -> BigPictureMonitor {
    BigPictureMonitor {
        id: id.to_owned(),
        label: label.to_owned(),
        primary,
        width: 1920,
        height: 1080,
        x,
        y: 0,
        scale_factor: 1.0,
    }
}

fn sample_monitors() -> Vec<BigPictureMonitor> {
    vec![
        monitor("-123", "Monitor 1", false, 1920),
        monitor("-456", "Monitor 2", true, 0),
    ]
}

fn sample_prefs(monitor_id: Option<&str>) -> BigPicturePrefs {
    BigPicturePrefs {
        monitor_id: monitor_id.map(str::to_owned),
        hud_button: Some(11),
        sounds: true,
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Call {
    Snapshot,
    Unmaximize,
    Enter(String),
    Restore(WindowSnapshot),
    Show,
}

struct FakeWindow {
    snapshot_result: Result<WindowSnapshot, String>,
    enter_result: Result<(), String>,
    restore_result: Result<(), String>,
    unmaximize_result: Result<(), String>,
    visible: bool,
    calls: RefCell<Vec<Call>>,
}

impl FakeWindow {
    fn new(snapshot: WindowSnapshot) -> Self {
        Self {
            snapshot_result: Ok(snapshot),
            enter_result: Ok(()),
            restore_result: Ok(()),
            unmaximize_result: Ok(()),
            visible: true,
            calls: RefCell::new(Vec::new()),
        }
    }

    fn take_calls(&self) -> Vec<Call> {
        std::mem::take(&mut *self.calls.borrow_mut())
    }
}

impl BigPictureWindowOps for FakeWindow {
    fn snapshot(&self) -> Result<WindowSnapshot, String> {
        self.calls.borrow_mut().push(Call::Snapshot);
        self.snapshot_result.clone()
    }

    fn unmaximize(&self) -> Result<(), String> {
        self.calls.borrow_mut().push(Call::Unmaximize);
        self.unmaximize_result.clone()
    }

    fn enter_fullscreen_on(&self, monitor: &BigPictureMonitor) -> Result<(), String> {
        self.calls
            .borrow_mut()
            .push(Call::Enter(monitor.id.clone()));
        self.enter_result.clone()
    }

    fn exit_fullscreen_restore(&self, snapshot: &WindowSnapshot) -> Result<(), String> {
        self.calls.borrow_mut().push(Call::Restore(*snapshot));
        self.restore_result.clone()
    }

    fn is_visible(&self) -> bool {
        self.visible
    }

    fn ensure_visible(&self) -> Result<(), String> {
        self.calls.borrow_mut().push(Call::Show);
        Ok(())
    }
}

fn base_snapshot() -> WindowSnapshot {
    WindowSnapshot {
        position_x: 100,
        position_y: 80,
        width: 1280,
        height: 800,
        maximized: false,
        fullscreen: false,
    }
}

// ── Preferências ──────────────────────────────────────────────────────────

#[test]
fn validate_prefs_patch_aceita_campos_validos() {
    let parsed = validate_prefs_patch(&json!({
        "monitorId": "-12345",
        "hudButton": 0,
        "sounds": false
    }))
    .unwrap();
    assert_eq!(parsed.monitor_id, Some(Some("-12345".to_owned())));
    assert_eq!(parsed.hud_button, Some(Some(0)));
    assert_eq!(parsed.sounds, Some(false));

    let max = validate_prefs_patch(&json!({ "hudButton": 15 })).unwrap();
    assert_eq!(max.hud_button, Some(Some(15)));
    assert_eq!(max.monitor_id, None);
    assert_eq!(max.sounds, None);

    let cleared = validate_prefs_patch(&json!({ "monitorId": null, "hudButton": null })).unwrap();
    assert_eq!(cleared.monitor_id, Some(None));
    assert_eq!(cleared.hud_button, Some(None));

    let empty = validate_prefs_patch(&json!({})).unwrap();
    assert_eq!(empty, BigPicturePrefsPatch::default());
}

#[test]
fn validate_prefs_patch_rejeita_tipos_campos_e_faixas_invalidas() {
    assert!(validate_prefs_patch(&json!(null)).is_err());
    assert!(validate_prefs_patch(&json!("x")).is_err());
    assert!(validate_prefs_patch(&json!([])).is_err());
    assert!(validate_prefs_patch(&json!({ "desconhecido": 1 })).is_err());
    assert!(validate_prefs_patch(&json!({ "monitorId": "abc" })).is_err());
    assert!(validate_prefs_patch(&json!({ "monitorId": 12 })).is_err());
    assert!(validate_prefs_patch(&json!({ "monitorId": "123456789012345678901" })).is_err());
    assert!(validate_prefs_patch(&json!({ "hudButton": -1 })).is_err());
    assert!(validate_prefs_patch(&json!({ "hudButton": 16 })).is_err());
    assert!(validate_prefs_patch(&json!({ "hudButton": 1.5 })).is_err());
    assert!(validate_prefs_patch(&json!({ "hudButton": "11" })).is_err());
    assert!(validate_prefs_patch(&json!({ "sounds": "true" })).is_err());
    assert!(validate_prefs_patch(&json!({ "sounds": 1 })).is_err());
}

#[test]
fn apply_prefs_patch_mantem_campos_ausentes_e_aplica_nulos() {
    let current = sample_prefs(Some("-456"));

    let unchanged = apply_prefs_patch(&current, &BigPicturePrefsPatch::default());
    assert_eq!(unchanged, current);

    let only_sounds = apply_prefs_patch(
        &current,
        &BigPicturePrefsPatch {
            sounds: Some(false),
            ..BigPicturePrefsPatch::default()
        },
    );
    assert_eq!(only_sounds.monitor_id.as_deref(), Some("-456"));
    assert_eq!(only_sounds.hud_button, Some(11));
    assert!(!only_sounds.sounds);

    let cleared = apply_prefs_patch(
        &current,
        &BigPicturePrefsPatch {
            monitor_id: Some(None),
            hud_button: Some(Some(3)),
            ..BigPicturePrefsPatch::default()
        },
    );
    assert_eq!(cleared.monitor_id, None);
    assert_eq!(cleared.hud_button, Some(3));
    assert!(cleared.sounds);
}

#[test]
fn prefs_to_value_roundtrip_pelo_normalizador_do_store() {
    let prefs = BigPicturePrefs {
        monitor_id: Some("-99".to_owned()),
        hud_button: None,
        sounds: false,
    };
    let value = prefs_to_value(&prefs);
    assert_eq!(value["monitorId"], json!("-99"));
    assert_eq!(value["hudButton"], json!(null));
    assert_eq!(value["sounds"], json!(false));
    assert_eq!(normalize_big_picture_prefs(&value), prefs);
}

// ── Monitores ─────────────────────────────────────────────────────────────

#[test]
fn resolve_monitor_prefere_id_depois_primario_depois_primeiro() {
    let monitors = sample_monitors();
    assert_eq!(
        resolve_monitor(&monitors, Some("-123")).map(|m| m.id.as_str()),
        Some("-123")
    );
    // Id desconectado cai no primário.
    assert_eq!(
        resolve_monitor(&monitors, Some("-999")).map(|m| m.id.as_str()),
        Some("-456")
    );
    assert_eq!(
        resolve_monitor(&monitors, None).map(|m| m.id.as_str()),
        Some("-456")
    );

    let no_primary = vec![monitor("1", "A", false, 0), monitor("2", "B", false, 10)];
    assert_eq!(
        resolve_monitor(&no_primary, None).map(|m| m.id.as_str()),
        Some("1")
    );
    assert!(resolve_monitor(&[], Some("1")).is_none());
}

#[test]
fn stable_monitor_id_e_deterministico_e_valido_no_store() {
    let first = stable_monitor_id("\\\\.\\DISPLAY1");
    let second = stable_monitor_id("\\\\.\\DISPLAY1");
    let other = stable_monitor_id("\\\\.\\DISPLAY2");
    assert_eq!(first, second);
    assert_ne!(first, other);
    assert!(is_monitor_id(&first));
    assert!(is_monitor_id(&other));
    assert!(first.len() <= 20);
    assert!(stable_monitor_id("").starts_with(|ch: char| ch.is_ascii_digit() || ch == '-'));
}

#[test]
fn finalize_monitors_ordena_rotula_e_gera_ids() {
    let raw = vec![
        RawMonitor {
            device: "\\\\.\\DISPLAY2".to_owned(),
            label: None,
            primary: false,
            x: 1920,
            y: 0,
            width: 1920,
            height: 1080,
            scale_factor: 1.25,
        },
        RawMonitor {
            device: "\\\\.\\DISPLAY1".to_owned(),
            label: Some("  Monitor principal  ".to_owned()),
            primary: true,
            x: 0,
            y: 0,
            width: 2560,
            height: 1440,
            scale_factor: 1.0,
        },
        RawMonitor {
            device: "\\\\.\\DISPLAY0".to_owned(),
            label: Some("   ".to_owned()),
            primary: false,
            x: 0,
            y: -1080,
            width: 1920,
            height: 1080,
            scale_factor: f64::NAN,
        },
    ];
    let finalized = finalize_monitors(raw);
    assert_eq!(finalized.len(), 3);
    // Primário primeiro, depois x e y.
    assert_eq!(finalized[0].label, "Monitor principal");
    assert!(finalized[0].primary);
    assert_eq!(finalized[0].width, 2560);
    // Segundo: x=0, y=-1080 (rótulo vazio cai no fallback com índice).
    assert_eq!(finalized[1].label, "Monitor 2");
    assert_eq!(finalized[1].scale_factor, 1.0);
    assert_eq!(finalized[1].y, -1080);
    // Terceiro: x=1920.
    assert_eq!(finalized[2].label, "Monitor 3");
    assert_eq!(finalized[2].scale_factor, 1.25);
    for item in &finalized {
        assert!(is_monitor_id(&item.id));
    }
    assert_ne!(finalized[0].id, finalized[1].id);
}

// ── Estado/transições ─────────────────────────────────────────────────────

#[test]
fn runtime_begin_enter_e_idempotente_e_preserva_snapshot() {
    let mut runtime = BigPictureRuntime::default();
    assert!(!runtime.is_active());
    assert_eq!(
        runtime.status(),
        BigPictureStatus {
            active: false,
            monitor_id: None,
        }
    );

    let snapshot = base_snapshot();
    assert!(runtime.begin_enter(snapshot, "-1".to_owned(), 1920, 1080));
    assert!(runtime.is_active());
    assert_eq!(runtime.status().monitor_id.as_deref(), Some("-1"));
    assert_eq!(runtime.active_size(), Some((1920, 1080)));

    // Segunda entrada não sobrescreve o snapshot original.
    let other = WindowSnapshot {
        width: 640,
        ..snapshot
    };
    assert!(!runtime.begin_enter(other, "-2".to_owned(), 800, 600));
    assert_eq!(runtime.status().monitor_id.as_deref(), Some("-1"));
    assert_eq!(runtime.active_size(), Some((1920, 1080)));

    let taken = runtime.take_snapshot_on_exit();
    assert_eq!(taken, Some(snapshot));
    assert!(!runtime.is_active());
    assert_eq!(runtime.status().monitor_id, None);
    assert_eq!(runtime.take_snapshot_on_exit(), None);

    assert!(runtime.begin_enter(snapshot, "-1".to_owned(), 1920, 1080));
    assert!(runtime.clear_if_active());
    assert!(!runtime.clear_if_active());
    assert!(!runtime.is_active());
}

#[test]
fn enter_with_usa_monitor_preferido_e_snapshot() {
    let mut runtime = BigPictureRuntime::default();
    let monitors = sample_monitors();
    let window = FakeWindow::new(base_snapshot());
    let result = enter_with(
        &window,
        &monitors,
        &sample_prefs(Some("-123")),
        &mut runtime,
    )
    .unwrap();
    assert!(result.ok);
    assert!(result.active);
    assert_eq!(result.monitor_id.as_deref(), Some("-123"));
    assert_eq!(result.capture_data_url, None);
    assert_eq!(result.capture_width, None);
    assert_eq!(result.capture_height, None);
    assert_eq!(
        window.take_calls(),
        vec![Call::Snapshot, Call::Enter("-123".to_owned())]
    );
    assert!(runtime.is_active());

    // Idempotente: já ativo devolve o mesmo monitor sem tocar na janela.
    let again = enter_with(&window, &monitors, &sample_prefs(None), &mut runtime).unwrap();
    assert!(again.ok);
    assert_eq!(again.monitor_id.as_deref(), Some("-123"));
    assert!(window.take_calls().is_empty());
    assert_eq!(
        runtime.status(),
        BigPictureStatus {
            active: true,
            monitor_id: Some("-123".to_owned()),
        }
    );
}

#[test]
fn enter_with_desmaximiza_quando_janela_estava_maximizada() {
    let mut runtime = BigPictureRuntime::default();
    let monitors = sample_monitors();
    let maximized = WindowSnapshot {
        maximized: true,
        ..base_snapshot()
    };
    let window = FakeWindow::new(maximized);
    let result = enter_with(&window, &monitors, &sample_prefs(None), &mut runtime).unwrap();
    // Sem preferência: cai no primário.
    assert_eq!(result.monitor_id.as_deref(), Some("-456"));
    assert_eq!(
        window.take_calls(),
        vec![
            Call::Snapshot,
            Call::Unmaximize,
            Call::Enter("-456".to_owned())
        ]
    );
}

#[test]
fn enter_with_exibe_janela_oculta_ou_minimizada_antes_de_tela_cheia() {
    let mut runtime = BigPictureRuntime::default();
    let monitors = sample_monitors();
    let mut hidden = FakeWindow::new(base_snapshot());
    hidden.visible = false;
    let result = enter_with(&hidden, &monitors, &sample_prefs(None), &mut runtime).unwrap();
    assert!(result.ok);
    assert_eq!(result.monitor_id.as_deref(), Some("-456"));
    assert_eq!(
        hidden.take_calls(),
        vec![Call::Show, Call::Snapshot, Call::Enter("-456".to_owned())]
    );
    assert!(runtime.is_active());
}

#[test]
fn should_heal_active_state_reentra_sem_tela_cheia() {
    assert!(should_heal_active_state(false));
    assert!(!should_heal_active_state(true));
}

#[test]
fn big_picture_state_hint_acompanha_entrada_e_saida() {
    let state = BigPictureState::new();
    assert!(!state.is_active());
    assert!(!state.is_active_hint());

    assert!(state.begin_enter(base_snapshot(), "-1".to_owned(), 1920, 1080));
    assert!(state.is_active());
    assert!(state.is_active_hint());
    assert!(!state.begin_enter(base_snapshot(), "-2".to_owned(), 800, 600));
    assert!(state.is_active_hint());

    assert_eq!(state.take_snapshot_on_exit(), Some(base_snapshot()));
    assert!(!state.is_active());
    assert!(!state.is_active_hint());

    assert!(state.begin_enter(base_snapshot(), "-1".to_owned(), 1920, 1080));
    assert!(state.clear_if_active());
    assert!(!state.is_active_hint());
    assert!(!state.clear_if_active());
    assert!(!state.status().active);
}

#[test]
fn enter_with_sem_monitores_ou_sem_janela_falha_com_erro_amigavel() {
    let mut runtime = BigPictureRuntime::default();
    let window = FakeWindow::new(base_snapshot());
    assert_eq!(
        enter_with(&window, &[], &sample_prefs(None), &mut runtime),
        Err(BigPictureError::NoMonitor)
    );
    assert!(!runtime.is_active());
    assert_eq!(BigPictureError::NoMonitor.user_message(), ERR_NO_MONITOR);

    let mut broken = FakeWindow::new(base_snapshot());
    broken.snapshot_result = Err("sem janela".to_owned());
    let monitors = sample_monitors();
    assert_eq!(
        enter_with(&broken, &monitors, &sample_prefs(None), &mut runtime),
        Err(BigPictureError::WindowUnavailable)
    );
    assert!(!runtime.is_active());
}

#[test]
fn enter_with_falha_em_tela_cheia_restaura_e_nao_fica_ativo() {
    let mut runtime = BigPictureRuntime::default();
    let monitors = sample_monitors();
    let mut window = FakeWindow::new(base_snapshot());
    window.enter_result = Err("falhou".to_owned());
    let error = enter_with(&window, &monitors, &sample_prefs(None), &mut runtime).unwrap_err();
    assert_eq!(error, BigPictureError::EnterFailed);
    assert_eq!(error.into_ipc_error().message, ERR_ENTER_FAILED);
    assert!(!runtime.is_active());
    assert_eq!(
        window.take_calls(),
        vec![
            Call::Snapshot,
            Call::Enter("-456".to_owned()),
            Call::Restore(base_snapshot())
        ]
    );
}

#[test]
fn exit_with_restaura_uma_vez_e_e_idempotente() {
    let mut runtime = BigPictureRuntime::default();
    let monitors = sample_monitors();
    let window = FakeWindow::new(base_snapshot());
    enter_with(&window, &monitors, &sample_prefs(None), &mut runtime).unwrap();
    let _ = window.take_calls();

    let outcome = exit_with(Some(&window), &mut runtime);
    assert_eq!(
        outcome,
        ExitOutcome {
            was_active: true,
            restore_ok: true
        }
    );
    assert!(!runtime.is_active());
    assert_eq!(window.take_calls(), vec![Call::Restore(base_snapshot())]);

    // Segunda saída não toca na janela.
    let again = exit_with(Some(&window), &mut runtime);
    assert_eq!(
        again,
        ExitOutcome {
            was_active: false,
            restore_ok: true
        }
    );
    assert!(window.take_calls().is_empty());
}

#[test]
fn exit_with_sem_janela_ou_com_falha_de_restauracao() {
    let mut runtime = BigPictureRuntime::default();
    let monitors = sample_monitors();
    let window = FakeWindow::new(base_snapshot());
    enter_with(&window, &monitors, &sample_prefs(None), &mut runtime).unwrap();

    // Sem janela: limpa o estado e não falha.
    let outcome = exit_with::<FakeWindow>(None, &mut runtime);
    assert_eq!(
        outcome,
        ExitOutcome {
            was_active: true,
            restore_ok: true
        }
    );
    assert!(!runtime.is_active());

    // Falha de restauração: estado ainda é limpo e o resultado sinaliza erro.
    enter_with(&window, &monitors, &sample_prefs(None), &mut runtime).unwrap();
    let mut failing = FakeWindow::new(base_snapshot());
    failing.restore_result = Err("falhou".to_owned());
    let outcome = exit_with(Some(&failing), &mut runtime);
    assert_eq!(
        outcome,
        ExitOutcome {
            was_active: true,
            restore_ok: false
        }
    );
    assert!(!runtime.is_active());
    let _ = BigPictureError::ExitFailed;
    assert_eq!(BigPictureError::ExitFailed.user_message(), ERR_EXIT_FAILED);
}

#[test]
fn entering_guard_libera_a_trava_mesmo_em_retorno_antecipado() {
    let state = BigPictureState::new();
    assert!(!state
        .entering
        .swap(true, std::sync::atomic::Ordering::AcqRel));
    {
        let _guard = EnteringGuard(&state.entering);
        assert!(state.entering.load(std::sync::atomic::Ordering::Acquire));
    }
    assert!(!state.entering.load(std::sync::atomic::Ordering::Acquire));
    // Depois de liberado, uma nova entrada não encontra a trava presa.
    assert!(!state
        .entering
        .swap(true, std::sync::atomic::Ordering::AcqRel));
    state
        .entering
        .store(false, std::sync::atomic::Ordering::Release);
}

#[test]
fn plan_restore_respeita_maximizada_e_tela_cheia_anterior() {
    let normal = plan_restore(&base_snapshot());
    assert!(normal.leave_fullscreen);
    assert!(!normal.maximize);
    assert_eq!(normal.position, Some((100, 80)));
    assert_eq!(normal.size, Some((1280, 800)));
    assert!(!normal.restore_fullscreen);

    let maximized = plan_restore(&WindowSnapshot {
        maximized: true,
        ..base_snapshot()
    });
    assert!(maximized.maximize);
    assert_eq!(maximized.position, None);
    assert_eq!(maximized.size, None);

    let fullscreen = plan_restore(&WindowSnapshot {
        fullscreen: true,
        ..base_snapshot()
    });
    assert!(fullscreen.restore_fullscreen);
}
