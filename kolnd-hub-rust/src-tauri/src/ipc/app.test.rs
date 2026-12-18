//! Testes co-localizados do IPC de apps gerenciados (Absolem).

use super::*;
use crate::absolem::AbsolemError;
use crate::ipc::IpcErrorCode;
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

#[test]
fn validate_absolem_launch_aceita_objeto_estrito_e_normaliza_app_id() {
    let parsed = validate_absolem_launch(&json!({
        "appId": " ABSoLeM ",
        "command": " Absolem.exe ",
        "cwd": "resources/programs/Absolem"
    }))
    .expect("launch válido");
    assert_eq!(parsed.app_id, "absolem");
    assert_eq!(parsed.command, " Absolem.exe ");
    assert_eq!(parsed.cwd, "resources/programs/Absolem");

    let minimal = validate_absolem_launch(&json!({
        "appId": "absolem",
        "command": "Absolem.exe"
    }))
    .expect("cwd opcional");
    assert_eq!(minimal.cwd, "");
    let null_cwd = validate_absolem_launch(&json!({
        "appId": "absolem",
        "command": "Absolem.exe",
        "cwd": null
    }))
    .expect("cwd nulo");
    assert_eq!(null_cwd.cwd, "");
}

#[test]
fn validate_absolem_launch_rejeita_outro_app_sem_ecoa_valor() {
    for value in [
        json!({ "appId": "outro-app", "command": "OUTRO.exe" }),
        json!({ "appId": "outro", "command": "x.exe", "cwd": "" }),
        json!({ "appId": "   ", "command": "x.exe" }),
        json!({ "appId": "absolem", "command": "x.exe", "extra": "SEGREDO" }),
        json!({ "appId": "absolem" }),
        json!({ "appId": "absolem", "command": 12 }),
        json!({ "appId": "absolem", "command": "x", "cwd": 5 }),
        json!(null),
        json!("absolem"),
    ] {
        let error = validate_absolem_launch(&value).unwrap_err();
        let message = error.to_string();
        assert!(!message.is_empty());
        assert!(!message.contains("outro-app"));
        assert!(!message.contains("SEGREDO"));
    }

    let too_long_command = validate_absolem_launch(&json!({
        "appId": "absolem",
        "command": "a".repeat(4097)
    }))
    .unwrap_err();
    assert!(!too_long_command.to_string().contains("aaaa"));

    let too_long_cwd = validate_absolem_launch(&json!({
        "appId": "absolem",
        "command": "Absolem.exe",
        "cwd": "c".repeat(1025)
    }))
    .unwrap_err();
    assert!(!too_long_cwd.to_string().contains("cccc"));
}

#[test]
fn validate_managed_app_id_aceita_somente_absolem() {
    assert_eq!(
        validate_managed_app_id(&json!("absolem")).unwrap(),
        "absolem"
    );
    for value in [
        json!("outro-app"),
        json!("Absolem"),
        json!(" absolem "),
        json!(""),
        json!(1),
        json!(null),
        json!({ "appId": "absolem" }),
    ] {
        let error = validate_managed_app_id(&value).unwrap_err();
        let text = error.to_string();
        assert!(!text.contains("outro-app"));
        if let Some(raw) = value.as_str() {
            if !raw.is_empty() {
                assert!(!text.contains(raw), "não deve ecoar {raw}");
            }
        }
    }
}

#[test]
fn map_absolem_error_usa_codigos_e_mensagens_fixas() {
    let cases = [
        (AbsolemError::ExeMissing, IpcErrorCode::InvalidArgument),
        (
            AbsolemError::ElevationCancelled,
            IpcErrorCode::InvalidArgument,
        ),
        (AbsolemError::AlreadyRunning, IpcErrorCode::Busy),
        (AbsolemError::Stopping, IpcErrorCode::Busy),
        (AbsolemError::NotRunning, IpcErrorCode::InvalidArgument),
        (AbsolemError::SpawnFailed, IpcErrorCode::InvalidArgument),
        (AbsolemError::StopFailed, IpcErrorCode::InvalidArgument),
    ];
    for (error, code) in cases {
        let mapped = map_absolem_error("app:launch", &error);
        assert_eq!(mapped.code, code);
        assert_eq!(mapped.message, error.to_string());
        assert!(!mapped.message.contains("C:\\"));
    }
}

#[test]
fn check_app_flow_bloqueia_durante_desinstalacao_destrutiva() {
    let flow = IpcFlowState::new();
    assert!(check_app_flow(&flow, "app:launch").is_ok());
    let guard = flow.try_begin_destructive().expect("lock destrutivo");
    let error = check_app_flow(&flow, "app:launch").unwrap_err();
    assert_eq!(error.code, IpcErrorCode::Locked);
    drop(guard);
    assert!(check_app_flow(&flow, "app:status").is_ok());
}

#[test]
fn run_app_task_executa_fora_da_thread_chamadora() {
    let caller = std::thread::current().id();
    let worker =
        tauri::async_runtime::block_on(run_app_task(|| Ok(std::thread::current().id()))).unwrap();
    assert_ne!(worker, caller);
}

#[test]
fn run_app_task_mantem_o_executor_async_livre_durante_trabalho_bloqueante() {
    tauri::async_runtime::block_on(async {
        let ticks = Arc::new(AtomicUsize::new(0));
        let ticks_task = Arc::clone(&ticks);
        let ticker = tauri::async_runtime::spawn(async move {
            for _ in 0..20 {
                let _ = tauri::async_runtime::spawn_blocking(|| {
                    std::thread::sleep(Duration::from_millis(5))
                })
                .await;
                ticks_task.fetch_add(1, Ordering::SeqCst);
            }
        });
        let _ = run_app_task(|| {
            std::thread::sleep(Duration::from_millis(80));
            Ok(())
        })
        .await;
        assert!(ticks.load(Ordering::SeqCst) > 0);
        let _ = ticker.await;
    });
}

#[test]
fn run_app_task_propaga_erro_estruturado() {
    let error: IpcError = tauri::async_runtime::block_on(run_app_task::<(), _>(|| {
        Err(IpcError::new(IpcErrorCode::NotAllowed, "recusado"))
    }))
    .unwrap_err();
    assert_eq!(error.code, IpcErrorCode::NotAllowed);
    assert_eq!(error.message, "recusado");
    assert!(!TASK_ABORTED_MESSAGE.is_empty());
}

#[test]
fn validate_preview_icon_args_valida_tipos_e_limites() {
    let args = validate_preview_icon_args(&json!(" Absolem.exe "), None).unwrap();
    assert_eq!(args.command, " Absolem.exe ");
    assert_eq!(args.cwd, "");

    let args = validate_preview_icon_args(
        &json!("\"C:\\Program Files\\App\\app.exe\" --x"),
        Some(&json!("  C:\\Apps  ")),
    )
    .unwrap();
    assert_eq!(args.cwd, "C:\\Apps");

    let null_cwd = validate_preview_icon_args(&json!("app.exe"), Some(&json!(null))).unwrap();
    assert_eq!(null_cwd.cwd, "");

    for value in [json!(""), json!("   "), json!(null), json!(42)] {
        let error = validate_preview_icon_args(&value, None).unwrap_err();
        assert!(error.to_string().contains("command"));
    }
    let too_long =
        validate_preview_icon_args(&json!("x".repeat(COMMAND_MAX_LENGTH + 1)), None).unwrap_err();
    assert!(too_long.to_string().contains("4096"));
    let bad_cwd = validate_preview_icon_args(&json!("app.exe"), Some(&json!(5))).unwrap_err();
    assert!(bad_cwd.to_string().contains("cwd"));
    let long_cwd = validate_preview_icon_args(
        &json!("app.exe"),
        Some(&json!("c".repeat(CWD_MAX_LENGTH + 1))),
    )
    .unwrap_err();
    assert!(long_cwd.to_string().contains("cwd"));
}

#[test]
fn resultado_de_preview_icon_e_status_serializam_contrato_do_electron() {
    assert_eq!(
        serde_json::to_value(AppPreviewIconResult::ok(
            "data:image/png;base64,AA".to_owned()
        ))
        .unwrap(),
        json!({ "success": true, "dataUrl": "data:image/png;base64,AA" })
    );
    assert_eq!(
        serde_json::to_value(AppPreviewIconResult::failed(MSG_APP_ICON_UNAVAILABLE)).unwrap(),
        json!({ "success": false, "error": MSG_APP_ICON_UNAVAILABLE })
    );

    let mut state = AbsolemState::stopped();
    state.status = crate::absolem::AppStatus::Running;
    state.started_at = Some("2026-12-18T12:00:00.000Z".to_owned());
    let map = all_managed_statuses(&state);
    assert_eq!(
        serde_json::to_value(&map).unwrap(),
        json!({
            "absolem": {
                "status": "running",
                "startedAt": "2026-12-18T12:00:00.000Z"
            }
        })
    );
}

#[test]
fn app_log_file_name_sanitiza_sem_path_traversal() {
    assert_eq!(app_log_file_name("absolem"), "absolem.log");
    assert_eq!(app_log_file_name("app.1_a-b"), "app.1_a-b.log");
    assert_eq!(
        app_log_file_name("..\\..\\evil/name"),
        ".._.._evil_name.log"
    );
    assert_eq!(app_log_file_name("app id"), "app_id.log");
}

#[test]
fn read_app_log_le_arquivo_e_devolve_vazio_quando_ausente() {
    let dir = std::env::temp_dir().join(format!(
        "kolnd-hub-rust-app-logs-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0)
    ));
    fs::create_dir_all(&dir).unwrap();
    assert_eq!(
        read_app_log_from_dir(&dir, ABSOLEM_APP_ID, APP_LOG_MAX_READ_BYTES).unwrap(),
        ""
    );

    let path = dir.join(app_log_file_name(ABSOLEM_APP_ID));
    fs::write(&path, "linha 1\nlinha 2\n").unwrap();
    assert_eq!(
        read_app_log_from_dir(&dir, ABSOLEM_APP_ID, APP_LOG_MAX_READ_BYTES).unwrap(),
        "linha 1\nlinha 2\n"
    );

    // Lê apenas a cauda quando excede o limite.
    fs::write(&path, "0123456789").unwrap();
    assert_eq!(
        read_app_log_from_dir(&dir, ABSOLEM_APP_ID, 4).unwrap(),
        "6789"
    );
    let _ = fs::remove_dir_all(&dir);
}
