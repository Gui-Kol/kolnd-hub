//! Testes co-localizados da validação de argumentos dos comandos do Chat.

use super::*;
use serde_json::json;

const BOUNDS_OK: [&str; 6] = ["partition", "x", "y", "width", "height", "visible"];

fn bounds_payload(partition: &str) -> serde_json::Value {
    json!({
        "partition": partition,
        "x": 12.5,
        "y": 40,
        "width": 640,
        "height": 480.5,
        "visible": true
    })
}

#[test]
fn validate_chat_partition_aceita_apenas_as_duas_particoes() {
    assert_eq!(
        validate_chat_partition(&json!("persist:golive")).unwrap(),
        ChatPartition::GoLive
    );
    assert_eq!(
        validate_chat_partition(&json!("persist:whatsapp")).unwrap(),
        ChatPartition::WhatsApp
    );
    for value in [
        json!("golive"),
        json!("persist:golive "),
        json!("persist:outra"),
        json!(""),
        json!(1),
        json!(null),
        json!(true),
        json!(["persist:golive"]),
        json!({"partition": "persist:golive"}),
    ] {
        let error = validate_chat_partition(&value).unwrap_err();
        assert!(matches!(
            error.failure,
            crate::ipc::validation::ValidationFailure::NotAllowed
                | crate::ipc::validation::ValidationFailure::InvalidType
        ));
        // Nunca ecoa o valor cru recebido do renderer.
        if let Some(raw) = value.as_str() {
            if !raw.is_empty() {
                assert!(!error.message.contains(raw), "valor: {raw}");
            }
        }
    }
}

#[test]
fn validate_bounds_args_aceita_objeto_estrito_valido() {
    let parsed = validate_bounds_args(&bounds_payload("persist:golive")).unwrap();
    assert_eq!(parsed.partition, ChatPartition::GoLive);
    assert_eq!(parsed.bounds.x, 12.5);
    assert_eq!(parsed.bounds.y, 40.0);
    assert_eq!(parsed.bounds.width, 640.0);
    assert_eq!(parsed.bounds.height, 480.5);
    assert!(parsed.visible);

    let whatsapp = validate_bounds_args(&bounds_payload("persist:whatsapp")).unwrap();
    assert_eq!(whatsapp.partition, ChatPartition::WhatsApp);

    let hidden = validate_bounds_args(&json!({
        "partition": "persist:whatsapp",
        "x": 0,
        "y": 0,
        "width": 0,
        "height": 0,
        "visible": false
    }))
    .unwrap();
    assert!(!hidden.visible);
    assert_eq!(hidden.bounds.width, 0.0);
}

#[test]
fn validate_bounds_args_rejeita_campo_extra_ausente_tipo_e_limite() {
    // Chave extra.
    let mut extra = bounds_payload("persist:golive");
    extra
        .as_object_mut()
        .unwrap()
        .insert("url".to_owned(), json!("https://evil.example"));
    assert!(validate_bounds_args(&extra).is_err());

    // Campo obrigatório ausente (um por vez).
    for missing in BOUNDS_OK {
        let mut payload = bounds_payload("persist:golive");
        payload.as_object_mut().unwrap().remove(missing);
        let error = validate_bounds_args(&payload).unwrap_err();
        assert_eq!(
            error.failure,
            crate::ipc::validation::ValidationFailure::MissingField,
            "campo ausente: {missing}"
        );
    }

    // Tipos errados e números inválidos.
    for (field, value) in [
        ("partition", json!("golive")),
        ("partition", json!(42)),
        ("x", json!("12")),
        ("y", json!(null)),
        ("width", json!("640")),
        ("height", json!(true)),
        ("visible", json!("true")),
        ("visible", json!(1)),
        ("x", json!(100_000.5)),
        ("x", json!(-100_000.5)),
        ("y", json!(1e12)),
        ("width", json!(-1)),
        ("height", json!(-0.1)),
        ("width", json!(100_001)),
    ] {
        let mut payload = bounds_payload("persist:golive");
        payload
            .as_object_mut()
            .unwrap()
            .insert(field.to_owned(), value);
        let error = validate_bounds_args(&payload).unwrap_err();
        assert!(
            matches!(
                error.failure,
                crate::ipc::validation::ValidationFailure::InvalidType
                    | crate::ipc::validation::ValidationFailure::InvalidFormat
                    | crate::ipc::validation::ValidationFailure::NotAllowed
            ),
            "campo {field} deveria falhar: {error:?}"
        );
    }

    // Limites exatos são aceitos (fronteira).
    let edge = validate_bounds_args(&json!({
        "partition": "persist:golive",
        "x": -CHAT_BOUNDS_LIMIT,
        "y": CHAT_BOUNDS_LIMIT,
        "width": CHAT_BOUNDS_LIMIT,
        "height": 0,
        "visible": false
    }))
    .unwrap();
    assert_eq!(edge.bounds.x, -CHAT_BOUNDS_LIMIT);
    assert_eq!(edge.bounds.width, CHAT_BOUNDS_LIMIT);

    // Não-objeto.
    for value in [json!(null), json!("x"), json!(1), json!([])] {
        assert!(validate_bounds_args(&value).is_err());
    }
}

#[test]
fn validate_visible_args_valida_objeto_estrito() {
    let parsed =
        validate_visible_args(&json!({"partition": "persist:whatsapp", "visible": false})).unwrap();
    assert_eq!(parsed.partition, ChatPartition::WhatsApp);
    assert!(!parsed.visible);

    for payload in [
        json!({"partition": "persist:golive"}),
        json!({"visible": true}),
        json!({"partition": "persist:golive", "visible": "true"}),
        json!({"partition": "persist:golive", "visible": 1}),
        json!({"partition": "outra", "visible": true}),
        json!({"partition": "persist:golive", "visible": true, "extra": 1}),
        json!(null),
    ] {
        assert!(validate_visible_args(&payload).is_err(), "valor: {payload}");
    }
}

#[test]
fn run_chat_task_executa_fora_da_thread_chamadora() {
    let caller = std::thread::current().id();
    let worker =
        tauri::async_runtime::block_on(run_chat_task(|| Ok(std::thread::current().id()))).unwrap();
    assert_ne!(
        worker, caller,
        "o trabalho do Chat não pode rodar na thread do handler IPC"
    );
}

#[test]
fn run_chat_task_mantem_o_executor_async_livre_durante_trabalho_bloqueante() {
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
        // Simula a operação síncrona do WebView que espera o event loop/outra
        // thread: o executor async (que atende novos IPCs) precisa continuar
        // despachando trabalho enquanto ela espera.
        let _ = run_chat_task(|| {
            std::thread::sleep(Duration::from_millis(80));
            Ok(())
        })
        .await;
        assert!(
            ticks.load(Ordering::SeqCst) > 0,
            "o runtime async deve continuar despachando enquanto o Chat espera"
        );
        let _ = ticker.await;
    });
}

#[test]
fn run_chat_task_propaga_erro_estruturado_da_tarefa() {
    let response: IpcError = tauri::async_runtime::block_on(run_chat_task::<(), _>(|| {
        Err(IpcError::new(IpcErrorCode::NotAllowed, "recusado"))
    }))
    .unwrap_err();
    assert_eq!(response.code, IpcErrorCode::NotAllowed);
    assert_eq!(response.message, "recusado");
}

#[test]
fn map_webview_error_devolve_mensagens_fixas_sem_detalhes_crus() {
    let errors = [
        ChatWebviewError::WindowUnavailable,
        ChatWebviewError::DataDirUnavailable,
        ChatWebviewError::DataDirCreateFailed,
        ChatWebviewError::CreateFailed("C:/Users/segredo".to_owned()),
        ChatWebviewError::DispatchFailed("https://evil.example?token=x".to_owned()),
        ChatWebviewError::NotCreated,
        ChatWebviewError::NoBounds,
    ];
    for err in &errors {
        let mapped = map_webview_error(err);
        assert_eq!(mapped.code, IpcErrorCode::InvalidArgument);
        assert!(!mapped.message.contains("segredo"));
        assert!(!mapped.message.contains("https://"));
        assert!(!mapped.message.contains("evil"));
        assert!(!mapped.message.is_empty());
    }
}
