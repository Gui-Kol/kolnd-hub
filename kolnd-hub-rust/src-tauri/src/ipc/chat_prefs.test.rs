//! Testes co-localizados dos payloads de preferências/não lidas do Chat (Task 19).

use super::*;
use crate::chat::prefs::ChatPrefsPayload;
use crate::chat::unread::{ChatUnread, ChatUnreadSnapshot};
use crate::ipc::{IpcErrorCode, IpcFlowState, IpcResponse};
use serde_json::json;

#[test]
fn payload_de_preferencias_serializa_lastpath_normalizado() {
    let payload = ChatPrefsPayload {
        last_path: "/rooms/42".to_owned(),
    };
    assert_eq!(
        serde_json::to_value(&payload).unwrap(),
        json!({ "lastPath": "/rooms/42" })
    );
    let envelope = IpcResponse::ok(payload);
    assert_eq!(
        serde_json::to_value(&envelope).unwrap(),
        json!({ "success": true, "data": { "lastPath": "/rooms/42" } })
    );
}

#[test]
fn snapshot_de_nao_lidas_serializa_as_duas_particoes() {
    let snapshot = ChatUnreadSnapshot {
        golive: ChatUnread {
            count: 3,
            has_unread: true,
        },
        whatsapp: ChatUnread {
            count: 0,
            has_unread: false,
        },
    };
    let envelope = IpcResponse::ok(snapshot);
    assert_eq!(
        serde_json::to_value(&envelope).unwrap(),
        json!({
            "success": true,
            "data": {
                "golive": { "count": 3, "hasUnread": true },
                "whatsapp": { "count": 0, "hasUnread": false }
            }
        })
    );
}

#[test]
fn comandos_respeitam_travamento_de_fluxo() {
    let flow = IpcFlowState::new();
    {
        let _guard = flow.try_begin_destructive().unwrap();
        let response: IpcResponse<ChatPrefsPayload> = run_normal_command(&flow, || {
            IpcResponse::ok(ChatPrefsPayload {
                last_path: String::new(),
            })
        });
        assert!(!response.success);
        assert_eq!(response.error.unwrap().code, IpcErrorCode::Locked);
    }
    let response: IpcResponse<ChatPrefsPayload> = run_normal_command(&flow, || {
        IpcResponse::ok(ChatPrefsPayload {
            last_path: String::new(),
        })
    });
    assert!(response.success);
}
