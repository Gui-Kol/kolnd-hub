//! Testes co-localizados dos comandos de erro/recarga do Chat (Task 20).

use super::*;
use crate::chat::errors::{ChatErrorReason, ChatFailureKind};
use serde_json::json;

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
        assert!(!mapped.message.is_empty());
        assert!(!mapped.message.contains("segredo"));
        assert!(!mapped.message.contains("https://"));
        assert!(!mapped.message.contains("evil"));
    }
}

#[test]
fn snapshot_de_erro_serializa_em_camel_case() {
    let snapshot = ChatLoadSnapshot {
        partition: "persist:golive".to_owned(),
        state: ChatLoadPhase::Error,
        retries: 2,
        error: Some(crate::chat::errors::chat_load_error_payload(
            ChatPartition::GoLive,
            &crate::chat::errors::describe_chat_load_error_for(
                ChatPartition::GoLive,
                -106,
                "ERR_INTERNET_DISCONNECTED",
                true,
            ),
            2,
        )),
    };
    let value = serde_json::to_value(&snapshot).unwrap();
    assert_eq!(
        value,
        json!({
            "partition": "persist:golive",
            "state": "error",
            "retries": 2,
            "error": {
                "partition": "persist:golive",
                "kind": "load",
                "reason": "offline",
                "title": "Não foi possível abrir o Chat",
                "message": "Você está sem conexão. Verifique sua rede e tente novamente.",
                "retryable": true,
                "retries": 2
            }
        })
    );
    assert_eq!(snapshot.error.unwrap().reason, ChatErrorReason::Offline);
    assert_eq!(
        serde_json::to_value(ChatFailureKind::Crash).unwrap(),
        json!("crash")
    );
}

#[test]
fn comandos_respeitam_travamento_de_fluxo() {
    let flow = IpcFlowState::new();
    {
        let _guard = flow.try_begin_destructive().unwrap();
        let response: IpcResponse<()> = run_normal_command(&flow, IpcResponse::done);
        assert!(!response.success);
        assert_eq!(response.error.unwrap().code, IpcErrorCode::Locked);
    }
    let response: IpcResponse<()> = run_normal_command(&flow, IpcResponse::done);
    assert!(response.success);
}

#[test]
fn particao_invalida_vira_erro_estruturado_sem_ecoar_valor() {
    let error = validate_chat_partition(&json!("persist:outra")).unwrap_err();
    let mapped = invalid_partition("chat:restart", error);
    assert_eq!(mapped.code, IpcErrorCode::NotAllowed);
    assert!(!mapped.message.contains("persist:outra"));

    let error = validate_chat_partition(&json!("golive")).unwrap_err();
    let mapped = invalid_partition("chat:restart", error);
    assert_eq!(mapped.code, IpcErrorCode::NotAllowed);
    assert!(!mapped.message.contains("golive"));
}
