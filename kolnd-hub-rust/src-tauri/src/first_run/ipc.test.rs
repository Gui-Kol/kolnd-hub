//! Testes co-localizados dos comandos IPC da primeira execução: validação
//! Task 04 dos payloads, mensagens pt-BR sem eco, execução fora da thread e
//! contrato dos canais/eventos.

use super::*;
use crate::ipc::IpcResponse;
use serde_json::json;

// ── Validação de `first_run_start` ────────────────────────────────────────

#[test]
fn start_sem_payload_usa_default_seguro_sem_aprovacao() {
    assert_eq!(
        validate_start_payload(None).unwrap(),
        FirstRunStartArgs {
            allow_python_install: false
        }
    );
    assert_eq!(
        validate_start_payload(Some(&json!(null))).unwrap(),
        FirstRunStartArgs {
            allow_python_install: false
        }
    );
    assert_eq!(
        validate_start_payload(Some(&json!({}))).unwrap(),
        FirstRunStartArgs {
            allow_python_install: false
        }
    );
}

#[test]
fn start_aceita_somente_booleano_estrito_em_objeto_estrito() {
    assert_eq!(
        validate_start_payload(Some(&json!({ "allowPythonInstall": true }))).unwrap(),
        FirstRunStartArgs {
            allow_python_install: true
        }
    );
    assert_eq!(
        validate_start_payload(Some(&json!({ "allowPythonInstall": false }))).unwrap(),
        FirstRunStartArgs {
            allow_python_install: false
        }
    );

    let invalid = [
        json!("texto"),
        json!(true),
        json!(1),
        json!([]),
        json!({ "allowPythonInstall": "true" }),
        json!({ "allowPythonInstall": 1 }),
        json!({ "allowPythonInstall": null }),
        json!({ "extra": true }),
        json!({ "allowPythonInstall": true, "extra": 1 }),
        json!({ "allow_python_install": true }),
        json!({ "allowPythonInstall": "SEGREDO-123" }),
    ];
    for value in invalid {
        let error = validate_start_payload(Some(&value)).unwrap_err();
        let text = error.to_string();
        assert!(!text.is_empty());
        assert!(!text.contains("SEGREDO-123"), "não pode ecoar o valor cru");
        assert!(!text.contains("texto"));
        assert!(!text.contains("extra"));
    }
}

#[test]
fn start_aprovacao_ausente_nunca_autoriza_instalacao() {
    let args = validate_start_payload(Some(&json!({ "allowPythonInstall": false }))).unwrap();
    assert!(!args.allow_python_install);
    let default = validate_start_payload(None).unwrap();
    assert!(!default.allow_python_install);
}

// ── Mapeamento de erro de `markComplete` ──────────────────────────────────

#[test]
fn mark_complete_mapeia_erros_para_mensagens_fixas_pt_br() {
    let unavailable = map_mark_complete_error(&FirstRunError::AppDataUnavailable);
    assert_eq!(unavailable.code, IpcErrorCode::InvalidArgument);
    assert!(unavailable.message.contains("pasta de dados do Hub"));

    let io_error = FirstRunError::Io(std::io::Error::new(
        std::io::ErrorKind::PermissionDenied,
        "C:\\Users\\segredo\\APPDATA",
    ));
    let mapped = map_mark_complete_error(&io_error);
    assert_eq!(mapped.code, IpcErrorCode::InvalidArgument);
    assert!(mapped.message.contains("marcar a primeira execução"));
    assert!(
        !mapped.message.contains("segredo"),
        "mensagem fixa não pode expor caminho do usuário"
    );
}

// ── Execução fora da thread do handler IPC ────────────────────────────────

#[test]
fn run_first_run_blocking_executa_fora_da_thread_chamadora() {
    let caller = std::thread::current().id();
    let worker = tauri::async_runtime::block_on(run_first_run_blocking("first-run:test", || {
        Ok(std::thread::current().id())
    }))
    .unwrap();
    assert_ne!(
        worker, caller,
        "o trabalho da primeira execução não pode rodar na thread do handler IPC"
    );
}

#[test]
fn run_first_run_blocking_propaga_erro_estruturado_da_tarefa() {
    let error =
        tauri::async_runtime::block_on(run_first_run_blocking::<(), _>("first-run:test", || {
            Err(IpcError::busy("ocupado"))
        }))
        .unwrap_err();
    assert_eq!(error.code, IpcErrorCode::Busy);
    assert_eq!(error.message, "ocupado");
}

#[test]
fn run_first_run_blocking_mantem_executor_async_livre() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    tauri::async_runtime::block_on(async {
        let ticks = Arc::new(AtomicUsize::new(0));
        let ticks_task = Arc::clone(&ticks);
        let ticker = tauri::async_runtime::spawn(async move {
            for _ in 0..20 {
                let _ = tauri::async_runtime::spawn_blocking(|| {
                    std::thread::sleep(Duration::from_millis(5));
                })
                .await;
                ticks_task.fetch_add(1, Ordering::SeqCst);
            }
        });
        let _ = run_first_run_blocking("first-run:test", || {
            std::thread::sleep(Duration::from_millis(80));
            Ok(())
        })
        .await;
        assert!(
            ticks.load(Ordering::SeqCst) > 0,
            "o runtime async deve continuar despachando enquanto o fluxo espera"
        );
        let _ = ticker.await;
    });
}

#[test]
fn payload_sem_argumentos_e_aceito_apenas_ausente_ou_nulo() {
    assert!(validate_no_payload(None).is_ok());
    assert!(validate_no_payload(Some(&json!(null))).is_ok());
    for value in [json!({}), json!([]), json!("x"), json!(1), json!(true)] {
        let error = validate_no_payload(Some(&value)).unwrap_err();
        assert_eq!(error.field, "payload");
    }
}

// ── Contrato dos comandos e eventos ──────────────────────────────────────

#[test]
fn comandos_sao_assincronos_usam_flow_state_spawn_blocking_e_response() {
    let source = include_str!("ipc.rs");
    for command in [
        "pub async fn first_run_check",
        "pub async fn first_run_mark_complete",
        "pub async fn first_run_start",
        "pub async fn first_run_cancel",
        "pub async fn first_run_retry_kloud_games",
    ] {
        assert!(source.contains(command), "comando ausente: {command}");
    }
    assert!(source.contains("ensure_unlocked"));
    assert!(source.contains("IpcFlowState"));
    assert!(source.contains("spawn_blocking"));
    assert!(source.contains("IpcResponse::ok"));
    assert!(source.contains("IpcResponse::done"));
    assert!(source.contains("validate_no_payload"));
    assert!(source.contains("validate_start_payload"));
    assert!(
        !source.contains("get_webview_window"),
        "não pode usar get_webview_window (falha com WebViews filhos do Chat)"
    );
}

#[test]
fn resposta_de_erro_serializa_no_padrao_ipc_response() {
    let response: IpcResponse<()> = IpcResponse::fail(IpcError::busy(FLOW_BUSY_MESSAGE));
    let value = serde_json::to_value(&response).expect("json");
    assert_eq!(
        value,
        json!({
            "success": false,
            "error": { "code": "busy", "message": FLOW_BUSY_MESSAGE }
        })
    );

    let ok: IpcResponse<bool> = IpcResponse::ok(true);
    assert_eq!(
        serde_json::to_value(&ok).expect("json"),
        json!({ "success": true, "data": true })
    );

    let done: IpcResponse<()> = IpcResponse::done();
    assert_eq!(
        serde_json::to_value(&done).expect("json"),
        json!({ "success": true })
    );
}

#[test]
fn constantes_de_mensagem_sao_pt_br_e_estaveis() {
    assert_eq!(
        FLOW_BUSY_MESSAGE,
        "A primeira execução já está em andamento."
    );
    assert!(TASK_ABORTED_MESSAGE.contains("interrompida"));
    assert_eq!(
        KLOUD_GAMES_BUSY_MESSAGE,
        "[kloud-games] Aguarde a instalação em andamento…"
    );
    assert!(MISSING_APPDATA_MESSAGE.contains("APPDATA indisponível"));
}
