use super::*;
use std::sync::mpsc;

fn mode(width: u32, height: u32, refresh_hz: u32) -> DisplayMode {
    DisplayMode {
        width,
        height,
        refresh_hz,
    }
}

#[test]
fn valida_id_gdi_e_limites_de_modo() {
    assert!(is_valid_display_id("\\\\.\\DISPLAY1"));
    assert!(is_valid_display_id("\\\\.\\DISPLAY17"));
    assert!(is_valid_display_id("\\\\.\\DISPLAY999"));
    assert!(!is_valid_display_id("\\\\.\\DISPLAY"));
    assert!(!is_valid_display_id("\\\\.\\DISPLAY1000"));
    assert!(!is_valid_display_id("\\\\.\\DISPLAY1; calc"));
    assert!(!is_valid_display_id("DISPLAY1"));
    assert!(!is_valid_display_id(""));

    assert!(validate_mode_values(1920, 1080, 60));
    assert!(validate_mode_values(320, 200, 20));
    assert!(validate_mode_values(16_384, 16_384, 1_000));
    assert!(!validate_mode_values(319, 1080, 60));
    assert!(!validate_mode_values(1920, 199, 60));
    assert!(!validate_mode_values(1920, 1080, 19));
    assert!(!validate_mode_values(1920, 1080, 1_001));
}

#[test]
fn build_resolutions_agrupa_ordena_e_marca_recomendado() {
    let modes = vec![
        mode(1920, 1080, 60),
        mode(1920, 1080, 144),
        mode(2560, 1440, 165),
        mode(2560, 1440, 144),
        mode(800, 600, 60),
        mode(0, 0, 60),
        mode(1920, 1080, 10),
        mode(1920, 1080, 144),
    ];
    let resolutions = build_resolutions(&modes, Some((1920, 1080)));
    assert_eq!(resolutions.len(), 3);
    assert_eq!(resolutions[0].width, 2560);
    assert_eq!(resolutions[0].height, 1440);
    assert_eq!(resolutions[0].refresh_rates, vec![165, 144]);
    assert!(!resolutions[0].recommended);
    assert_eq!(resolutions[1].width, 1920);
    assert_eq!(resolutions[1].refresh_rates, vec![144, 60]);
    assert!(resolutions[1].recommended);
    assert_eq!(resolutions[2].width, 800);
    assert!(!resolutions[2].recommended);

    let fallback = build_resolutions(&modes, Some((1024, 768)));
    assert!(fallback[0].recommended);
    let none = build_resolutions(&modes, None);
    assert!(none[0].recommended);
    assert!(build_resolutions(&[], None).is_empty());
}

#[test]
fn pick_refresh_rate_preserva_quando_existe() {
    let resolution = DisplayResolution {
        width: 1920,
        height: 1080,
        recommended: true,
        refresh_rates: vec![165, 120, 60],
    };
    assert_eq!(pick_refresh_rate(&resolution, 120), 120);
    assert_eq!(pick_refresh_rate(&resolution, 75), 165);
    let empty = DisplayResolution {
        width: 1920,
        height: 1080,
        recommended: false,
        refresh_rates: Vec::new(),
    };
    assert_eq!(pick_refresh_rate(&empty, 60), 0);
}

#[test]
fn escala_traduz_indices_relativos_como_windows() {
    let info = build_scale_info(-1, 1, 4).unwrap();
    assert_eq!(info.recommended, 125);
    assert_eq!(info.current, 150);
    assert_eq!(info.options, vec![100, 125, 150, 175, 200, 225]);
    assert_eq!(scale_percent_to_rel(125, 125, -1, 4), Some(0));
    assert_eq!(scale_percent_to_rel(100, 125, -1, 4), Some(-1));
    assert_eq!(scale_percent_to_rel(225, 125, -1, 4), Some(4));
    assert_eq!(scale_percent_to_rel(250, 125, -1, 4), None);
    assert_eq!(scale_percent_to_rel(110, 125, -1, 4), None);
    assert_eq!(scale_percent_to_rel(125, 123, -1, 4), None);

    assert_eq!(build_scale_info(0, 0, 0).unwrap().options, vec![100]);
    assert!(build_scale_info(0, 0, -1).is_none());
    assert!(build_scale_info(0, 0, 20).is_none());
    assert!(build_scale_info(-12, 0, 1).is_none());
    let clamped = build_scale_info(-1, 10, 2).unwrap();
    assert_eq!(clamped.current, 175);
    let clamped_low = build_scale_info(-1, -10, 2).unwrap();
    assert_eq!(clamped_low.current, 100);
}

#[test]
fn mensagens_de_erro_cobrem_codigos_conhecidos() {
    assert_eq!(resolution_error_message(0), "Resolução alterada.");
    assert!(resolution_error_message(1).contains("reiniciar"));
    assert!(resolution_error_message(-1).contains("Windows não permitiu"));
    assert!(resolution_error_message(-2).contains("não é compatível"));
    assert!(resolution_error_message(-3).contains("salvar"));
    assert!(resolution_error_message(-5).contains("inválida"));
    assert!(resolution_error_message(-100).contains("não está disponível"));
    assert!(resolution_error_message(-99).contains("Não foi possível"));

    assert_eq!(scale_error_message(0), "Escala alterada.");
    assert!(scale_error_message(1).contains("sair e entrar"));
    assert!(scale_error_message(-1).contains("Windows não permitiu"));
    assert!(scale_error_message(-2).contains("não é compatível"));
    assert!(scale_error_message(-3).contains("salvar"));
    assert!(scale_error_message(-5).contains("inválida"));
    assert!(scale_error_message(-100).contains("não é suportada"));
    assert!(scale_error_message(5).contains("negou permissão"));
    assert!(scale_error_message(87).contains("não é válida"));
    assert!(scale_error_message(1168).contains("Não foi possível"));
}

#[test]
fn estado_agenda_confirma_e_reverte_com_apply_injetavel() {
    let state = DisplayChangeState::new();
    assert_eq!(state.pending_id(), None);
    assert!(!state.confirm());
    assert!(state.revert_pending().is_none());

    let first = state.schedule(PendingDisplayAction::Mode {
        device: "\\\\.\\DISPLAY1".to_owned(),
        width: 1920,
        height: 1080,
        refresh_hz: 60,
    });
    assert_eq!(first.id, 1);
    assert_eq!(first.timeout_ms, DISPLAY_CONFIRM_TIMEOUT_MS);
    assert!(first.deadline >= current_epoch_ms());
    assert_eq!(state.pending_id(), Some(1));

    let second = state.schedule(PendingDisplayAction::Scale {
        device: "\\\\.\\DISPLAY1".to_owned(),
        scale_rel: 1,
    });
    assert_eq!(second.id, 2);
    assert_eq!(state.pending_id(), Some(2));

    let reverted = state.revert_if_pending_with(1, |_| Ok(()));
    assert!(reverted.is_none());
    assert_eq!(state.pending_id(), Some(2));

    let mut applied: Option<PendingDisplayAction> = None;
    let reverted = state.revert_if_pending_with(2, |action| {
        applied = Some(action.clone());
        Err("falhou".to_owned())
    });
    assert_eq!(reverted, Some(Err("falhou".to_owned())));
    assert_eq!(
        applied,
        Some(PendingDisplayAction::Scale {
            device: "\\\\.\\DISPLAY1".to_owned(),
            scale_rel: 1,
        })
    );
    assert_eq!(state.pending_id(), None);

    state.schedule(PendingDisplayAction::Scale {
        device: "\\\\.\\DISPLAY1".to_owned(),
        scale_rel: 0,
    });
    assert!(state.confirm());
    assert_eq!(state.pending_id(), None);
    assert!(state.revert_pending_with(|_| Ok(())).is_none());

    state.schedule(PendingDisplayAction::Scale {
        device: "\\\\.\\DISPLAY1".to_owned(),
        scale_rel: 0,
    });
    assert_eq!(state.revert_pending_with(|_| Ok(())), Some(Ok(())));
}

#[test]
fn watchdog_reverte_apenas_se_ainda_for_o_pendente() {
    let state = Arc::new(DisplayChangeState::new());
    let ticket = state.schedule(PendingDisplayAction::Mode {
        device: "\\\\.\\DISPLAY1".to_owned(),
        width: 1280,
        height: 720,
        refresh_hz: 60,
    });
    let (tx, rx) = mpsc::channel();
    spawn_revert_watchdog_with(
        Arc::clone(&state),
        ticket.id,
        5,
        |_| Ok(()),
        move |ok, error| {
            let _ = tx.send((ok, error));
        },
    );
    let (ok, error) = rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert!(ok);
    assert!(error.is_none());
    assert_eq!(state.pending_id(), None);

    // Confirmado antes do timeout: watchdog não chama o callback.
    let ticket = state.schedule(PendingDisplayAction::Scale {
        device: "\\\\.\\DISPLAY1".to_owned(),
        scale_rel: 0,
    });
    assert!(state.confirm());
    let (tx, rx) = mpsc::channel::<()>();
    spawn_revert_watchdog_with(
        Arc::clone(&state),
        ticket.id,
        5,
        |_| Ok(()),
        move |_, _| {
            let _ = tx.send(());
        },
    );
    assert!(rx.recv_timeout(Duration::from_millis(80)).is_err());

    // Falha do revert chega no callback.
    let ticket = state.schedule(PendingDisplayAction::Scale {
        device: "\\\\.\\DISPLAY1".to_owned(),
        scale_rel: 1,
    });
    let (tx, rx) = mpsc::channel();
    spawn_revert_watchdog_with(
        Arc::clone(&state),
        ticket.id,
        5,
        |_| Err("erro".to_owned()),
        move |ok, error| {
            let _ = tx.send((ok, error));
        },
    );
    let (ok, error) = rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert!(!ok);
    assert_eq!(error.as_deref(), Some("erro"));
}

#[cfg(windows)]
#[test]
fn layouts_ffi_conferem_com_estruturas_do_windows() {
    // Tamanhos verificados contra Marshal.SizeOf do .NET/C# (Win32 x64).
    assert_eq!(
        win32::layout_sizes(),
        vec![220, 840, 20, 48, 72, 64, 20, 84, 420, 32, 24, 80]
    );
}

#[cfg(windows)]
#[test]
fn query_displays_devolve_apenas_ids_validos() {
    for display in query_displays() {
        assert!(
            is_valid_display_id(&display.id),
            "id inválido: {}",
            display.id
        );
        assert!(!display.name.is_empty());
        assert!(display.width.is_some());
        assert!(display.height.is_some());
        if let Some(scale) = &display.scale {
            assert!(scale.options.contains(&scale.current));
            assert!(scale.options.contains(&scale.recommended));
        }
    }
}
