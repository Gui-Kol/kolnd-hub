//! Comandos IPC de mídia do Chat (Task 18): microfone, câmera,
//! compartilhamento de tela, áudio do sistema (loopback) e seletor de fontes.
//!
//! Os nomes usam `_` porque o Tauri não aceita `:` no nome
//! (`chat:media-*` vira `chat_media_*`). Todo argumento vindo do renderer
//! chega como `Value` e passa pela validação da Task 04 (objeto estrito,
//! allowlists fechadas, tamanhos máximos) antes de qualquer efeito. O
//! renderer nunca informa captura contínua nem fonte fora da lista do pedido
//! atual: a resposta devolve apenas o id escolhido (ou `null` ao cancelar).
//!
//! Comandos:
//! - `chat_media_status()` — estados de mic/câmera + disponibilidade do loopback
//! - `chat_media_permission_get()` — estados de mic/câmera e loopback
//! - `chat_media_permission_set(args)` — decisão explícita do usuário
//! - `chat_media_list_sources()` — lista telas/janelas (miniaturas estáticas,
//!   até 50) e abre um pedido pendente com timeout de 30 s
//! - `chat_media_respond_display(args)` — escolhe uma fonte do pedido
//!   (`sourceId: null` cancela; `audio` só com loopback disponível)
//!
//! Sem telemetria: nada sai da máquina; nomes/títulos de janela nunca vão
//! para o log (só contagem por tipo).

#![allow(dead_code)]

use crate::chat::media::{
    emit_display_request, emit_display_response, is_display_audio_available,
    list_chat_display_sources, next_display_request_id, ChatDisplayRequestPayload,
    ChatDisplayResolution, ChatMediaKind, ChatMediaPermissionSnapshot, ChatMediaState,
    ChatMediaStatus, DisplayRespondOutcome, MediaPermissionState, CHAT_DISPLAY_MAX_REQUEST_ID,
    CHAT_DISPLAY_MAX_SOURCES, CHAT_DISPLAY_MAX_SOURCE_ID, CHAT_MEDIA_KINDS,
    CHAT_MEDIA_PERMISSION_STATES,
};
use crate::ipc::validation::{
    validate_bool, validate_strict_object, BoundedString, ValidationError, ValidatorRule, Whitelist,
};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use serde_json::Value;
use std::sync::Arc;
use std::time::Instant;
use tauri::{AppHandle, Manager};

pub const DISPLAY_RESPONSE_FIELDS: [&str; 3] = ["requestId", "sourceId", "audio"];
pub const PERMISSION_SET_FIELDS: [&str; 2] = ["kind", "state"];

/// Payload validado de `chat_media_respond_display`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplayResponseArgs {
    pub request_id: String,
    pub source_id: Option<String>,
    pub audio: bool,
}

/// Payload validado de `chat_media_permission_set`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PermissionSetArgs {
    pub kind: ChatMediaKind,
    pub state: MediaPermissionState,
}

fn is_clean_id(raw: &str) -> bool {
    !raw.chars().any(|ch| ch.is_control() || ch.is_whitespace())
}

/// Aceita apenas `microphone`/`camera`.
pub fn validate_media_kind(value: &Value) -> Result<ChatMediaKind, ValidationError> {
    let raw = Whitelist {
        field: "kind",
        allowed: &CHAT_MEDIA_KINDS,
    }
    .validate(value)?;
    ChatMediaKind::parse(&raw).ok_or_else(|| ValidationError::not_allowed("kind"))
}

/// Aceita apenas `allowed`/`blocked`/`prompt`.
pub fn validate_permission_state(value: &Value) -> Result<MediaPermissionState, ValidationError> {
    let raw = Whitelist {
        field: "state",
        allowed: &CHAT_MEDIA_PERMISSION_STATES,
    }
    .validate(value)?;
    MediaPermissionState::parse(&raw).ok_or_else(|| ValidationError::not_allowed("state"))
}

/// Valida o objeto estrito `{ kind, state }`.
pub fn validate_permission_set_args(value: &Value) -> Result<PermissionSetArgs, ValidationError> {
    let map = validate_strict_object(
        value,
        "permission",
        &PERMISSION_SET_FIELDS,
        &PERMISSION_SET_FIELDS,
    )?;
    let kind = validate_media_kind(map.get("kind").unwrap_or(&Value::Null))?;
    let state = validate_permission_state(map.get("state").unwrap_or(&Value::Null))?;
    Ok(PermissionSetArgs { kind, state })
}

/// Valida o objeto estrito `{ requestId, sourceId, audio }`; `sourceId` pode
/// ser `null` (cancelar) ou o id de uma fonte da lista do pedido atual.
pub fn validate_display_response_args(
    value: &Value,
) -> Result<DisplayResponseArgs, ValidationError> {
    let map = validate_strict_object(
        value,
        "response",
        &DISPLAY_RESPONSE_FIELDS,
        &DISPLAY_RESPONSE_FIELDS,
    )?;
    let request_id = BoundedString::new("requestId", CHAT_DISPLAY_MAX_REQUEST_ID)
        .validate(map.get("requestId").unwrap_or(&Value::Null))?;
    if !is_clean_id(&request_id) {
        return Err(ValidationError::invalid_format("requestId"));
    }
    let source_id = match map.get("sourceId") {
        None | Some(Value::Null) => None,
        Some(Value::String(_)) => {
            let raw = BoundedString::new("sourceId", CHAT_DISPLAY_MAX_SOURCE_ID)
                .validate(map.get("sourceId").unwrap_or(&Value::Null))?;
            if !is_clean_id(&raw) {
                return Err(ValidationError::invalid_format("sourceId"));
            }
            Some(raw)
        }
        Some(_) => return Err(ValidationError::invalid_type("sourceId")),
    };
    let audio = validate_bool(map.get("audio").unwrap_or(&Value::Null), "audio")?;
    Ok(DisplayResponseArgs {
        request_id,
        source_id,
        audio,
    })
}

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

fn media_state(app: &AppHandle) -> Arc<ChatMediaState> {
    Arc::clone(app.state::<Arc<ChatMediaState>>().inner())
}

/// Status completo de mídia para o renderer (permissões + loopback + limites).
#[tauri::command]
pub fn chat_media_status(app: AppHandle) -> IpcResponse<ChatMediaStatus> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("chat:media-status", &error);
        return IpcResponse::fail(error);
    }
    IpcResponse::ok(media_state(&app).status())
}

/// Estados atuais de microfone/câmera e disponibilidade do áudio do sistema.
#[tauri::command]
pub fn chat_media_permission_get(app: AppHandle) -> IpcResponse<ChatMediaPermissionSnapshot> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("chat:media-permission-get", &error);
        return IpcResponse::fail(error);
    }
    IpcResponse::ok(media_state(&app).permission_snapshot())
}

/// Registra a decisão explícita do usuário para microfone ou câmera.
#[tauri::command]
pub fn chat_media_permission_set(
    app: AppHandle,
    args: Value,
) -> IpcResponse<ChatMediaPermissionSnapshot> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("chat:media-permission-set", &error);
        return IpcResponse::fail(error);
    }
    let parsed = match validate_permission_set_args(&args) {
        Ok(parsed) => parsed,
        Err(error) => {
            let mapped: IpcError = error.into();
            rejected("chat:media-permission-set", &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    let state = media_state(&app);
    state.set_permission(parsed.kind, parsed.state);
    logger::info(
        "chat",
        &format!(
            "permissão de mídia alterada pelo usuário: {} = {}",
            parsed.kind.id(),
            parsed.state.id()
        ),
    );
    IpcResponse::ok(state.permission_snapshot())
}

/// Lista telas/janelas disponíveis (miniaturas estáticas 320×180, até 50) e
/// abre um pedido pendente. Nada é capturado continuamente: a captura só pode
/// começar depois da resposta explícita do usuário. A enumeração/captura Win32
/// roda fora da thread principal (`spawn_blocking`), como os demais comandos
/// do Chat.
#[tauri::command]
pub async fn chat_media_list_sources(app: AppHandle) -> IpcResponse<ChatDisplayRequestPayload> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("chat:media-list-sources", &error);
        return IpcResponse::fail(error);
    }
    let state = media_state(&app);
    let app_task = app.clone();
    match tauri::async_runtime::spawn_blocking(move || {
        let response = list_sources_for(&state);
        if let Some(payload) = response.data.as_ref() {
            emit_display_request(&app_task, payload);
        }
        response
    })
    .await
    {
        Ok(response) => response,
        Err(_) => IpcResponse::fail(IpcError::new(
            IpcErrorCode::InvalidArgument,
            "Não foi possível listar telas e janelas agora. Tente novamente.",
        )),
    }
}

fn list_sources_for(state: &ChatMediaState) -> IpcResponse<ChatDisplayRequestPayload> {
    let sources = list_chat_display_sources(CHAT_DISPLAY_MAX_SOURCES);
    let audio_available = is_display_audio_available();
    let request_id = next_display_request_id();
    if sources.is_empty() {
        logger::info("chat", "seletor de tela: nenhuma tela ou janela disponível");
        return IpcResponse::ok(ChatDisplayRequestPayload {
            request_id,
            sources,
            audio_available,
            error: Some("Nenhuma tela ou janela disponível para compartilhar.".to_owned()),
        });
    }
    let screen_count = sources.iter().filter(|source| source.is_screen).count();
    let window_count = sources.len() - screen_count;
    let now = Instant::now();
    state.prune_expired_display_requests(now);
    if !state.create_display_request(&request_id, &sources, audio_available, now) {
        let error = IpcError::new(
            IpcErrorCode::Busy,
            "Não foi possível abrir o seletor de tela. Tente novamente.",
        );
        rejected("chat:media-list-sources", &error);
        return IpcResponse::fail(error);
    }
    logger::info(
        "chat",
        &format!("seletor de tela: {screen_count} tela(s) e {window_count} janela(s) disponíveis"),
    );
    IpcResponse::ok(ChatDisplayRequestPayload {
        request_id,
        sources,
        audio_available,
        error: None,
    })
}

/// Resolve o pedido pendente com a fonte escolhida (`sourceId: null` cancela).
/// Devolve apenas o id escolhido e o áudio efetivamente autorizado. Emite a
/// resposta para a janela principal (`chat:respond-display-request`) fora da
/// thread do handler IPC (`spawn_blocking`).
#[tauri::command]
pub async fn chat_media_respond_display(
    app: AppHandle,
    args: Value,
) -> IpcResponse<ChatDisplayResolution> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("chat:media-respond-display", &error);
        return IpcResponse::fail(error);
    }
    let parsed = match validate_display_response_args(&args) {
        Ok(parsed) => parsed,
        Err(error) => {
            let mapped: IpcError = error.into();
            rejected("chat:media-respond-display", &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    let app_task = app.clone();
    match tauri::async_runtime::spawn_blocking(move || respond_display_for(&app_task, parsed)).await
    {
        Ok(response) => response,
        Err(_) => IpcResponse::fail(IpcError::new(
            IpcErrorCode::InvalidArgument,
            "Não foi possível responder ao pedido de compartilhamento de tela.",
        )),
    }
}

fn respond_display_for(
    app: &AppHandle,
    parsed: DisplayResponseArgs,
) -> IpcResponse<ChatDisplayResolution> {
    let state = media_state(app);
    let now = Instant::now();
    match state.respond_display(&parsed.request_id, parsed.source_id, parsed.audio, now) {
        DisplayRespondOutcome::Resolved {
            source_id,
            audio,
            cancelled,
        } => {
            let resolution = ChatDisplayResolution {
                request_id: parsed.request_id,
                source_id,
                audio,
                cancelled,
            };
            emit_display_response(app, &resolution);
            IpcResponse::ok(resolution)
        }
        DisplayRespondOutcome::UnknownRequest => {
            let error = IpcError::new(
                IpcErrorCode::InvalidArgument,
                "O pedido de compartilhamento de tela expirou ou não está pendente.",
            );
            rejected("chat:media-respond-display", &error);
            IpcResponse::fail(error)
        }
        DisplayRespondOutcome::UnknownSource => {
            let error = IpcError::new(
                IpcErrorCode::NotAllowed,
                "A fonte escolhida não está disponível neste pedido.",
            );
            rejected("chat:media-respond-display", &error);
            IpcResponse::fail(error)
        }
        DisplayRespondOutcome::AudioUnavailable => {
            let error = IpcError::new(
                IpcErrorCode::InvalidArgument,
                "Áudio do sistema não está disponível neste sistema.",
            );
            rejected("chat:media-respond-display", &error);
            IpcResponse::fail(error)
        }
        DisplayRespondOutcome::Expired => {
            let error = IpcError::new(
                IpcErrorCode::InvalidArgument,
                "O pedido de compartilhamento de tela expirou.",
            );
            rejected("chat:media-respond-display", &error);
            IpcResponse::fail(error)
        }
    }
}

// Testes co-localizados (validação dos argumentos e mapeamento de erro).
#[cfg(test)]
#[path = "chat_media.test.rs"]
mod tests;
