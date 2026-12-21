//! Comandos IPC de preferências/bloqueador/sessão do Chat e tela cheia
//! (Task 22).
//!
//! Os nomes usam `_` porque o Tauri não aceita `:` no nome
//! (`chat:get-preferences` vira `chat_get_preferences`). Todo argumento vindo
//! do renderer chega como `Value` e passa pela validação da Task 04 (objeto
//! estrito, whitelist, booleano estrito, limites) antes de qualquer efeito.
//!
//! Comandos:
//! - `chat_get_preferences()` — `{ lastPath, adBlock, whatsapp }`
//! - `chat_set_adblock(args)` — `{ enabled: bool }`, só na sessão do Chat
//! - `chat_set_whatsapp_prefs(args)` — patch parcial estrito de `whatsapp`
//! - `chat_adblock_stats()` — contador agregado só em memória
//! - `chat_clear_session(partition?)` — sem argumento limpa APENAS
//!   `persist:golive` (o argumento opcional preserva a limpeza por aba já
//!   usada pela tela do Chat); nunca toca outra partição
//! - `window_set_full_screen(value)` — tela cheia HTML do Chat; só booleano
//!
//! Todos os comandos que tocam janela/WebView são `async` + `spawn_blocking`
//! (nunca rodam na thread do handler IPC), checam o `IpcFlowState` antes de
//! qualquer efeito e devolvem `IpcResponse` com mensagens fixas em pt-BR. Sem
//! telemetria: tudo fica local.

#![allow(dead_code)]

use super::adblock::{
    adblock_applies_to, chat_adblock_toggle_script, ChatAdBlockState, ChatAdBlockStats,
};
use super::origin::ChatPartition;
use super::preferences::{ChatPreferencesPayload, ChatPreferencesState, ChatWhatsAppPrefsPatch};
use super::prefs::ChatPrefsState;
use super::session::clear_chat_session_for;
use crate::ipc::chat::{log_webview_failure, map_webview_error, run_chat_task};
use crate::ipc::validation::{validate_bool, validate_strict_object, ValidationError};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use serde_json::Value;
use tauri::{AppHandle, Manager};

pub const ADBLOCK_ALLOWED_FIELDS: [&str; 1] = ["enabled"];
pub const ADBLOCK_REQUIRED_FIELDS: [&str; 1] = ["enabled"];
pub const WHATSAPP_PREFS_FIELDS: [&str; 3] = ["enabled", "sound", "muted"];

/// Payload já validado de `chat_set_adblock`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChatAdBlockArgs {
    pub enabled: bool,
}

/// Valida `{ enabled: boolean }` sem aceitar chaves extras.
pub fn validate_adblock_args(value: &Value) -> Result<ChatAdBlockArgs, ValidationError> {
    let map = validate_strict_object(
        value,
        "adblock",
        &ADBLOCK_ALLOWED_FIELDS,
        &ADBLOCK_REQUIRED_FIELDS,
    )?;
    let enabled = validate_bool(map.get("enabled").unwrap_or(&Value::Null), "enabled")?;
    Ok(ChatAdBlockArgs { enabled })
}

/// Valida um patch parcial estrito de `chatPrefs.whatsapp`: objeto com ao
/// menos uma das chaves `enabled`/`sound`/`muted`, todas booleanas e nenhuma
/// chave desconhecida.
pub fn validate_whatsapp_prefs_args(
    value: &Value,
) -> Result<ChatWhatsAppPrefsPatch, ValidationError> {
    let map = validate_strict_object(value, "whatsapp", &WHATSAPP_PREFS_FIELDS, &[])?;
    if map.is_empty() {
        return Err(ValidationError::empty("whatsapp"));
    }
    let enabled = match map.get("enabled") {
        Some(raw) => Some(validate_bool(raw, "enabled")?),
        None => None,
    };
    let sound = match map.get("sound") {
        Some(raw) => Some(validate_bool(raw, "sound")?),
        None => None,
    };
    let muted = match map.get("muted") {
        Some(raw) => Some(validate_bool(raw, "muted")?),
        None => None,
    };
    Ok(ChatWhatsAppPrefsPatch {
        enabled,
        sound,
        muted,
    })
}

/// Valida o booleano estrito de `window:set-full-screen`.
pub fn validate_full_screen_arg(value: &Value) -> Result<bool, ValidationError> {
    validate_bool(value, "fullscreen")
}

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

fn store_failure(command: &str, message: &'static str) -> IpcError {
    logger::warn("chat", &format!("{command} falhou ao gravar preferências"));
    IpcError::new(IpcErrorCode::InvalidArgument, message)
}

fn ensure_unlocked(app: &AppHandle, command: &str) -> Result<(), IpcError> {
    match app.state::<IpcFlowState>().ensure_unlocked() {
        Ok(()) => Ok(()),
        Err(error) => {
            rejected(command, &error);
            Err(error)
        }
    }
}

/// Preferências do Chat: `lastPath` (fonte: sessão da Task 19, espelhada em
/// `chat/prefs.json`), `adBlock` e `whatsapp`.
#[tauri::command]
pub async fn chat_get_preferences(app: AppHandle) -> IpcResponse<ChatPreferencesPayload> {
    if let Err(error) = ensure_unlocked(&app, "chat:get-preferences") {
        return IpcResponse::fail(error);
    }
    let app_task = app.clone();
    match run_chat_task(move || Ok(read_preferences(&app_task))).await {
        Ok(payload) => IpcResponse::ok(payload),
        Err(error) => IpcResponse::fail(error),
    }
}

fn read_preferences(app: &AppHandle) -> ChatPreferencesPayload {
    let mut payload = app
        .try_state::<ChatPreferencesState>()
        .map(|state| state.snapshot())
        .unwrap_or_default();
    let legacy_last_path = app
        .try_state::<ChatPrefsState>()
        .map(|prefs| prefs.last_path())
        .unwrap_or_default();
    if !legacy_last_path.is_empty() && payload.last_path != legacy_last_path {
        if let Some(state) = app.try_state::<ChatPreferencesState>() {
            match state.set_last_path(&legacy_last_path) {
                Some(updated) => payload.last_path = updated,
                None => payload.last_path = legacy_last_path,
            }
        } else {
            payload.last_path = legacy_last_path;
        }
    }
    payload
}

/// Liga/desliga o bloqueador de anúncios SÓ na sessão do Chat: persiste em
/// `chat/prefs.json`, atualiza o estado em memória e aplica ao guest Go Live
/// já montado (sem recriar o WebView).
#[tauri::command]
pub async fn chat_set_adblock(app: AppHandle, args: Value) -> IpcResponse<()> {
    if let Err(error) = ensure_unlocked(&app, "chat:set-adblock") {
        return IpcResponse::fail(error);
    }
    let parsed = match validate_adblock_args(&args) {
        Ok(parsed) => parsed,
        Err(error) => {
            let mapped: IpcError = error.into();
            rejected("chat:set-adblock", &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    let app_task = app.clone();
    match run_chat_task(move || apply_adblock_setting(&app_task, parsed.enabled)).await {
        Ok(()) => IpcResponse::done(),
        Err(error) => IpcResponse::fail(error),
    }
}

fn apply_adblock_setting(app: &AppHandle, enabled: bool) -> Result<(), IpcError> {
    let Some(prefs) = app.try_state::<ChatPreferencesState>() else {
        return Err(store_failure(
            "chat:set-adblock",
            "Não foi possível salvar a preferência do bloqueador de anúncios.",
        ));
    };
    prefs.set_ad_block(enabled).map_err(|_| {
        store_failure(
            "chat:set-adblock",
            "Não foi possível salvar a preferência do bloqueador de anúncios.",
        )
    })?;
    let state = app.state::<ChatAdBlockState>();
    state.set_enabled(enabled);
    if adblock_applies_to(ChatPartition::GoLive) {
        if let Some(webview) = app.get_webview(ChatPartition::GoLive.webview_label()) {
            if webview.eval(chat_adblock_toggle_script(enabled)).is_err() {
                logger::warn("chat", "falha ao aplicar o bloqueador no guest Go Live");
            }
        }
    }
    logger::info(
        "chat",
        if enabled {
            "bloqueador de anúncios do Chat ligado"
        } else {
            "bloqueador de anúncios do Chat desligado"
        },
    );
    Ok(())
}

/// Aplica um patch parcial estrito de `chatPrefs.whatsapp` em `chat/prefs.json`.
#[tauri::command]
pub async fn chat_set_whatsapp_prefs(app: AppHandle, args: Value) -> IpcResponse<()> {
    if let Err(error) = ensure_unlocked(&app, "chat:set-whatsapp-prefs") {
        return IpcResponse::fail(error);
    }
    let parsed = match validate_whatsapp_prefs_args(&args) {
        Ok(parsed) => parsed,
        Err(error) => {
            let mapped: IpcError = error.into();
            rejected("chat:set-whatsapp-prefs", &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    let app_task = app.clone();
    match run_chat_task(move || apply_whatsapp_prefs(&app_task, parsed)).await {
        Ok(()) => IpcResponse::done(),
        Err(error) => IpcResponse::fail(error),
    }
}

fn apply_whatsapp_prefs(app: &AppHandle, patch: ChatWhatsAppPrefsPatch) -> Result<(), IpcError> {
    let Some(prefs) = app.try_state::<ChatPreferencesState>() else {
        return Err(store_failure(
            "chat:set-whatsapp-prefs",
            "Não foi possível salvar as preferências do WhatsApp.",
        ));
    };
    prefs.set_whatsapp_prefs(patch).map_err(|_| {
        store_failure(
            "chat:set-whatsapp-prefs",
            "Não foi possível salvar as preferências do WhatsApp.",
        )
    })?;
    logger::info("chat", "preferências do WhatsApp atualizadas");
    Ok(())
}

/// Contador agregado e em memória do bloqueador do Chat.
#[tauri::command]
pub fn chat_adblock_stats(app: AppHandle) -> IpcResponse<ChatAdBlockStats> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("chat:adblock-stats", &error);
        return IpcResponse::fail(error);
    }
    let stats = app
        .try_state::<ChatAdBlockState>()
        .map(|state| state.stats())
        .unwrap_or_default();
    IpcResponse::ok(stats)
}

/// Sem argumento (ou `null`): limpa APENAS `persist:golive`. Com
/// `{ partition }` (fluxo já existente da tela): limpa a partição validada
/// pela allowlist (`persist:golive`/`persist:whatsapp`).
#[tauri::command]
pub async fn chat_clear_session(app: AppHandle, partition: Option<Value>) -> IpcResponse<()> {
    if let Err(error) = ensure_unlocked(&app, "chat:clear-session") {
        return IpcResponse::fail(error);
    }
    let requested = match partition {
        None | Some(Value::Null) => None,
        Some(value) => match crate::ipc::chat::validate_chat_partition(&value) {
            Ok(parsed) => Some(parsed),
            Err(error) => {
                let mapped: IpcError = error.into();
                rejected("chat:clear-session", &mapped);
                return IpcResponse::fail(mapped);
            }
        },
    };
    let app_task = app.clone();
    match run_chat_task(move || {
        let target = requested.unwrap_or(ChatPartition::GoLive);
        clear_chat_session_for(&app_task, target).map_err(|err| {
            log_webview_failure("chat:clear-session", Some(target), &err);
            map_webview_error(&err)
        })
    })
    .await
    {
        Ok(()) => IpcResponse::done(),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Tela cheia HTML do Chat (vídeo/chamada): só booleano, na janela principal
/// obtida via `window::main_window` (compatível com WebViews filhos do Chat).
#[tauri::command]
pub async fn window_set_full_screen(app: AppHandle, value: Value) -> IpcResponse<()> {
    if let Err(error) = ensure_unlocked(&app, "window:set-full-screen") {
        return IpcResponse::fail(error);
    }
    let enabled = match validate_full_screen_arg(&value) {
        Ok(enabled) => enabled,
        Err(error) => {
            let mapped: IpcError = error.into();
            rejected("window:set-full-screen", &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    let app_task = app.clone();
    match run_chat_task(move || apply_full_screen(&app_task, enabled)).await {
        Ok(()) => IpcResponse::done(),
        Err(error) => IpcResponse::fail(error),
    }
}

fn apply_full_screen(app: &AppHandle, enabled: bool) -> Result<(), IpcError> {
    let Some(window) = crate::window::main_window(app) else {
        let error = IpcError::new(
            IpcErrorCode::InvalidArgument,
            "A janela principal não está disponível para alterar a tela cheia.",
        );
        rejected("window:set-full-screen", &error);
        return Err(error);
    };
    if window.set_fullscreen(enabled).is_err() {
        let error = IpcError::new(
            IpcErrorCode::InvalidArgument,
            "Não foi possível alterar a tela cheia da janela do Hub.",
        );
        rejected("window:set-full-screen", &error);
        return Err(error);
    }
    logger::info(
        "chat",
        if enabled {
            "tela cheia do Chat ativada"
        } else {
            "tela cheia do Chat desativada"
        },
    );
    Ok(())
}

// Testes co-localizados (validação dos argumentos e serialização dos payloads).
#[cfg(test)]
#[path = "ipc.test.rs"]
mod tests;
