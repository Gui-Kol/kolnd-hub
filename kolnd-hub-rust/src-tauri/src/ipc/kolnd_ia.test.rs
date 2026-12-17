//! Testes co-localizados da validação IPC do terminal Kolnd-IA (Task 23).

use super::*;
use crate::ipc::IpcResponse;
use crate::kolnd_ia::bridge::{KolndIaLogEntry, KolndIaLogLevel, KolndIaSnapshot, KolndIaStatus};
use serde_json::json;

#[test]
fn start_aceita_ausente_nulo_e_objeto_estrito_com_limites() {
    assert_eq!(
        handle_start_args(None).unwrap(),
        (DEFAULT_COLS, DEFAULT_ROWS)
    );
    assert_eq!(
        handle_start_args(Some(&json!(null))).unwrap(),
        (DEFAULT_COLS, DEFAULT_ROWS)
    );
    assert_eq!(
        handle_start_args(Some(&json!({}))).unwrap(),
        (DEFAULT_COLS, DEFAULT_ROWS)
    );
    assert_eq!(
        handle_start_args(Some(&json!({ "cols": 80, "rows": 24 }))).unwrap(),
        (80, 24)
    );
    assert_eq!(
        handle_start_args(Some(&json!({ "cols": MIN_COLS, "rows": MAX_ROWS }))).unwrap(),
        (MIN_COLS, MAX_ROWS)
    );
    assert_eq!(
        handle_start_args(Some(&json!({ "cols": MAX_COLS, "rows": MIN_ROWS }))).unwrap(),
        (MAX_COLS, MIN_ROWS)
    );
    assert_eq!(
        handle_start_args(Some(&json!({ "cols": null, "rows": null }))).unwrap(),
        (DEFAULT_COLS, DEFAULT_ROWS)
    );
}

#[test]
fn start_rejeita_tipos_faixas_campos_extras_e_nao_ecoa_valores() {
    let invalid = [
        json!("texto"),
        json!([]),
        json!({ "cols": 1 }),
        json!({ "cols": MAX_COLS + 1 }),
        json!({ "rows": 0 }),
        json!({ "rows": MAX_ROWS + 1 }),
        json!({ "cols": 30.5 }),
        json!({ "cols": "30" }),
        json!({ "outro": 1 }),
        json!({ "cols": 80, "extra": true }),
    ];
    for value in invalid {
        let error = handle_start_args(Some(&value)).unwrap_err();
        let text = error.to_string();
        assert!(!text.is_empty());
        assert!(!text.contains("texto"));
        assert!(!text.contains("extra"));
    }

    let secret = json!({ "cols": "SEGREDO-123" });
    let error = handle_start_args(Some(&secret)).unwrap_err();
    assert!(!error.to_string().contains("SEGREDO-123"));
}

#[test]
fn resize_exige_cols_e_rows_e_respeita_faixa() {
    assert_eq!(
        handle_resize_args(&json!({ "cols": 100, "rows": 40 })).unwrap(),
        (100, 40)
    );
    assert_eq!(
        handle_resize_args(&json!({ "cols": MIN_COLS, "rows": MIN_ROWS })).unwrap(),
        (MIN_COLS, MIN_ROWS)
    );
    assert!(handle_resize_args(&json!({ "cols": 100 })).is_err());
    assert!(handle_resize_args(&json!({ "rows": 40 })).is_err());
    assert!(handle_resize_args(&json!({ "cols": null, "rows": 10 })).is_err());
    assert!(handle_resize_args(&json!({ "cols": 1, "rows": 10 })).is_err());
    assert!(handle_resize_args(&json!({ "cols": 100, "rows": MAX_ROWS + 1 })).is_err());
    assert!(handle_resize_args(&json!({ "cols": 100, "rows": 10, "extra": 1 })).is_err());
    assert!(handle_resize_args(&json!(null)).is_err());
}

#[test]
fn entrada_do_terminal_limita_tamanho_e_preserva_conteudo_cru() {
    assert_eq!(
        validate_write_input(&json!("ls -la\r")).unwrap(),
        "ls -la\r"
    );
    assert_eq!(validate_write_input(&json!("  ")).unwrap(), "  ");
    assert!(validate_write_input(&json!("")).is_err());
    assert!(validate_write_input(&json!(123)).is_err());
    assert!(validate_write_input(&json!(null)).is_err());
    let exact = "a".repeat(INPUT_MAX_BYTES);
    assert_eq!(validate_write_input(&json!(exact.clone())).unwrap(), exact);
    let too_long = "a".repeat(INPUT_MAX_BYTES + 1);
    assert!(validate_write_input(&json!(too_long)).is_err());
}

#[test]
fn snapshot_respeita_contrato_camel_case_da_ui() {
    let snapshot = KolndIaSnapshot {
        status: KolndIaStatus::Ready,
        cols: 120,
        rows: 30,
        pid: Some(7),
        opencode_available: Some(true),
        message: None,
        logs: vec![KolndIaLogEntry {
            timestamp: "2026-12-16T00:00:00.000Z".to_owned(),
            level: KolndIaLogLevel::Info,
            message: "ok".to_owned(),
        }],
        output: "> ".to_owned(),
    };
    let envelope = IpcResponse::ok(snapshot);
    assert_eq!(
        serde_json::to_value(&envelope).unwrap(),
        json!({
            "success": true,
            "data": {
                "status": "ready",
                "cols": 120,
                "rows": 30,
                "pid": 7,
                "opencodeAvailable": true,
                "logs": [
                    {
                        "timestamp": "2026-12-16T00:00:00.000Z",
                        "level": "info",
                        "message": "ok"
                    }
                ],
                "output": "> "
            }
        })
    );
}

#[test]
fn erro_de_validacao_vira_ipc_error_sem_detalhes_crus() {
    let error = validate_write_input(&json!(12)).unwrap_err();
    let text = error.to_string();
    let mapped: IpcError = map_validation_error("kolnd-ia:write", error);
    assert_eq!(mapped.code, IpcErrorCode::InvalidArgument);
    assert_eq!(mapped.message, text);
    assert!(!mapped.message.contains('1'));
}

#[test]
fn entrada_aceita_controles_do_teclado_e_limita_por_bytes_utf8() {
    // Controles legítimos do terminal (Ctrl+C, setas em modo aplicação).
    assert_eq!(validate_write_input(&json!("\u{3}")).unwrap(), "\u{3}");
    assert_eq!(
        validate_write_input(&json!("\u{1b}[A\u{1b}[B")).unwrap(),
        "\u{1b}[A\u{1b}[B"
    );
    // "é" tem 2 bytes em UTF-8: o limite é por bytes, não por caracteres.
    let exact = "é".repeat(INPUT_MAX_BYTES / 2);
    assert_eq!(exact.len(), INPUT_MAX_BYTES);
    assert_eq!(validate_write_input(&json!(exact.clone())).unwrap(), exact);
    let too_long = "é".repeat(INPUT_MAX_BYTES / 2 + 1);
    assert!(validate_write_input(&json!(too_long)).is_err());
    for invalid in [json!(true), json!([]), json!({ "data": "x" }), json!(null)] {
        assert!(validate_write_input(&invalid).is_err());
    }
}

#[test]
fn resize_e_start_invalidos_viram_resposta_estruturada_sem_eco() {
    let resize_cases = [
        json!(null),
        json!({}),
        json!({ "cols": -5, "rows": 10 }),
        json!({ "cols": 80, "rows": 24, "extra": "SEGREDO" }),
        json!({ "cols": "SEGREDO", "rows": 24 }),
    ];
    for value in resize_cases {
        let error = handle_resize_args(&value).unwrap_err();
        let mapped = map_validation_error("kolnd-ia:resize", error);
        assert_eq!(mapped.code, IpcErrorCode::InvalidArgument);
        assert!(!mapped.message.is_empty());
        assert!(!mapped.message.contains("SEGREDO"));
    }
    let error = handle_start_args(Some(&json!({ "cols": 99999 }))).unwrap_err();
    let mapped = map_validation_error("kolnd-ia:start", error);
    assert_eq!(mapped.code, IpcErrorCode::InvalidArgument);
    assert!(!mapped.message.contains("99999"));
}

#[test]
fn run_kolnd_ia_task_executa_fora_da_thread_chamadora() {
    let caller = std::thread::current().id();
    let worker =
        tauri::async_runtime::block_on(run_kolnd_ia_task(|| Ok(std::thread::current().id())))
            .unwrap();
    assert_ne!(
        worker, caller,
        "o trabalho do terminal não pode rodar na thread do handler IPC"
    );
}

#[test]
fn run_kolnd_ia_task_mantem_o_executor_async_livre_durante_trabalho_bloqueante() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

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
        let _ = run_kolnd_ia_task(|| {
            std::thread::sleep(Duration::from_millis(80));
            Ok(())
        })
        .await;
        assert!(
            ticks.load(Ordering::SeqCst) > 0,
            "o runtime async deve continuar despachando enquanto o terminal espera"
        );
        let _ = ticker.await;
    });
}

#[test]
fn run_kolnd_ia_task_propaga_erro_estruturado_e_tem_mensagem_fixa() {
    let error: IpcError = tauri::async_runtime::block_on(run_kolnd_ia_task::<(), _>(|| {
        Err(IpcError::new(IpcErrorCode::NotAllowed, "recusado"))
    }))
    .unwrap_err();
    assert_eq!(error.code, IpcErrorCode::NotAllowed);
    assert_eq!(error.message, "recusado");
    assert!(!TASK_ABORTED_MESSAGE.is_empty());
}

#[test]
fn eventos_do_contrato_ipc_tem_nomes_estaveis() {
    assert_eq!(crate::kolnd_ia::EVENT_DATA, "kolnd-ia:data");
    assert_eq!(crate::kolnd_ia::EVENT_STATUS, "kolnd-ia:status");
    assert_eq!(crate::kolnd_ia::EVENT_EXIT, "kolnd-ia:exit");
    assert_eq!(crate::kolnd_ia::EVENT_LOG, "kolnd-ia:log");
    // Payload da saída em tempo real (`kolnd-ia:data`).
    assert_eq!(
        serde_json::to_value(crate::kolnd_ia::bridge::KolndIaDataPayload {
            data: "saida".to_owned(),
        })
        .unwrap(),
        json!({ "data": "saida" })
    );
}
