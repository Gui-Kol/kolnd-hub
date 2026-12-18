//! Camada de validação de IPC do backend Tauri.
//!
//! Regra de ouro (mesmo padrão do Electron): o main nunca confia no que chega
//! por IPC — todo comando valida tipo, tamanho, formato e allowlists antes de
//! usar o argumento. Falhas viram resposta estruturada (`IpcResponse`), nunca
//! pânico.
//!
//! Este módulo concentra:
//! - tipos de resposta/erro estruturados (`IpcResponse`, `IpcError`);
//! - invariantes de fluxo (`IpcFlowState`): trava durante desinstalação
//!   destrutiva e recusa reentrância;
//! - comandos de validação representativos registrados em `main.rs` (os
//!   comandos de domínio das próximas tasks reutilizam `validation` e os
//!   helpers de fluxo daqui).
//!
//! Nenhuma telemetria: mensagens de erro só citam campo fixo e motivo, nunca o
//! valor cru recebido do renderer.

#![allow(dead_code)]

pub mod app;
pub mod app_config;
pub mod big_picture;
pub mod chat;
pub mod chat_errors;
pub mod chat_media;
pub mod chat_prefs;
pub mod config;
pub mod dialog;
pub mod games;
pub mod kolnd_ia;
pub mod programas;
pub mod shell;
pub mod system;
pub mod uninstall;
pub mod updates;
pub mod validation;

use crate::logger;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use validation::{LaunchArgs, ValidationError, ValidationFailure};

/// Código estruturado de erro de IPC.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IpcErrorCode {
    InvalidArgument,
    NotAllowed,
    Busy,
    Locked,
}

/// Erro de IPC serializável (nunca contém o valor cru recebido do renderer).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IpcError {
    pub code: IpcErrorCode,
    pub message: String,
}

impl IpcError {
    pub fn new(code: IpcErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn busy(message: impl Into<String>) -> Self {
        Self::new(IpcErrorCode::Busy, message)
    }

    pub fn locked(message: impl Into<String>) -> Self {
        Self::new(IpcErrorCode::Locked, message)
    }
}

impl From<ValidationError> for IpcError {
    fn from(err: ValidationError) -> Self {
        let code = match err.failure {
            ValidationFailure::NotAllowed => IpcErrorCode::NotAllowed,
            ValidationFailure::InvalidType
            | ValidationFailure::Empty
            | ValidationFailure::TooLong
            | ValidationFailure::InvalidFormat
            | ValidationFailure::MissingField
            | ValidationFailure::UnknownField => IpcErrorCode::InvalidArgument,
        };
        Self {
            code,
            message: err.to_string(),
        }
    }
}

/// Resposta estruturada de um comando IPC: `success` + `data` em caso de êxito
/// ou `success: false` + `error` em caso de recusa. Nunca retorna pânico para o
/// renderer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IpcResponse<T> {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<IpcError>,
}

impl<T> IpcResponse<T> {
    pub fn ok(data: T) -> Self {
        Self {
            success: true,
            data: Some(data),
            error: None,
        }
    }

    pub fn fail(error: IpcError) -> Self {
        Self {
            success: false,
            data: None,
            error: Some(error),
        }
    }
}

impl IpcResponse<()> {
    /// Sucesso sem payload (`{ "success": true }`).
    pub fn done() -> Self {
        Self {
            success: true,
            data: None,
            error: None,
        }
    }
}

// ── Invariantes de fluxo ─────────────────────────────────────────────────

/// Estado compartilhado das invariantes de fluxo do IPC.
///
/// Durante a desinstalação destrutiva (`try_begin_destructive`), comandos
/// normais (fechar janela, sair, big picture etc.) ficam bloqueados via
/// `ensure_unlocked`/`run_normal_command`, e uma segunda entrada em fluxo
/// destrutivo é recusada com `Busy` (reentrância). O lock é liberado pelo Drop
/// do `DestructiveLock`, inclusive em caminho de erro.
#[derive(Debug, Default)]
pub struct IpcFlowState {
    destructive: AtomicBool,
}

impl IpcFlowState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_destructive_in_progress(&self) -> bool {
        self.destructive.load(Ordering::Acquire)
    }

    /// Tenta iniciar um fluxo destrutivo; falha com `Busy` se já houver um.
    pub fn try_begin_destructive(&self) -> Result<DestructiveLock<'_>, IpcError> {
        if self
            .destructive
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return Err(IpcError::busy(
                "operação destrutiva já em andamento; aguarde o término",
            ));
        }
        Ok(DestructiveLock { state: self })
    }

    /// Recusa operações normais enquanto a desinstalação destrutiva estiver ativa.
    pub fn ensure_unlocked(&self) -> Result<(), IpcError> {
        if self.is_destructive_in_progress() {
            return Err(IpcError::locked(
                "operação bloqueada durante desinstalação destrutiva",
            ));
        }
        Ok(())
    }
}

/// Guarda RAII do fluxo destrutivo; libera o lock ao sair de escopo.
#[derive(Debug)]
pub struct DestructiveLock<'a> {
    state: &'a IpcFlowState,
}

impl Drop for DestructiveLock<'_> {
    fn drop(&mut self) {
        self.state.destructive.store(false, Ordering::Release);
    }
}

/// Executa um handler normal respeitando o travamento da desinstalação.
pub fn run_normal_command<T>(
    flow: &IpcFlowState,
    action: impl FnOnce() -> IpcResponse<T>,
) -> IpcResponse<T> {
    match flow.ensure_unlocked() {
        Ok(()) => action(),
        Err(err) => IpcResponse::fail(err),
    }
}

/// Executa um handler destrutivo com exclusão de reentrância; o lock é
/// liberado quando `action` retorna (inclusive em falha).
pub fn run_destructive_command<T>(
    flow: &IpcFlowState,
    action: impl FnOnce() -> IpcResponse<T>,
) -> IpcResponse<T> {
    let _guard = match flow.try_begin_destructive() {
        Ok(guard) => guard,
        Err(err) => return IpcResponse::fail(err),
    };
    action()
}

// ── Handlers representativos (lógica pura) ───────────────────────────────

pub fn handle_validate_external_url(url: &Value) -> IpcResponse<String> {
    match validation::validate_external_url(url) {
        Ok(valid) => IpcResponse::ok(valid),
        Err(err) => IpcResponse::fail(err.into()),
    }
}

pub fn handle_validate_game_id(id: &Value) -> IpcResponse<String> {
    match validation::validate_id(id) {
        Ok(valid) => IpcResponse::ok(valid),
        Err(err) => IpcResponse::fail(err.into()),
    }
}

pub fn handle_validate_exe_path(exe_path: &Value) -> IpcResponse<String> {
    match validation::validate_exe_path(exe_path) {
        Ok(valid) => IpcResponse::ok(valid),
        Err(err) => IpcResponse::fail(err.into()),
    }
}

pub fn handle_validate_category(category: &Value) -> IpcResponse<String> {
    match validation::validate_app_category(category) {
        Ok(valid) => IpcResponse::ok(valid),
        Err(err) => IpcResponse::fail(err.into()),
    }
}

pub fn handle_validate_flag(flag: &Value) -> IpcResponse<bool> {
    match validation::validate_bool(flag, "flag") {
        Ok(valid) => IpcResponse::ok(valid),
        Err(err) => IpcResponse::fail(err.into()),
    }
}

pub fn handle_validate_launch(args: &Value) -> IpcResponse<LaunchArgs> {
    match validation::validate_launch_args(args) {
        Ok(valid) => IpcResponse::ok(valid),
        Err(err) => IpcResponse::fail(err.into()),
    }
}

pub fn handle_validate_clipboard_text(text: &Value) -> IpcResponse<usize> {
    match validation::validate_clipboard_text(text) {
        // O log/diagnóstico guarda só o tamanho, nunca o conteúdo copiado.
        Ok(valid) => IpcResponse::ok(valid.len()),
        Err(err) => IpcResponse::fail(err.into()),
    }
}

// ── Comandos Tauri registrados em main.rs ────────────────────────────────
//
// Os nomes usam `_` porque o Tauri não aceita `:` em nomes de comando
// (`shell:validate-external-url` vira `shell_validate_external_url`).
// Por ora estes comandos só validam (e devolvem o valor seguro ou o tamanho);
// os efeitos colaterais de domínio entram nas tasks seguintes reutilizando os
// mesmos validadores.

/// Valida URL externa (allowlist https/http/mailto) e devolve a URL segura.
#[tauri::command]
pub fn shell_validate_external_url(url: Value) -> IpcResponse<String> {
    let response = handle_validate_external_url(&url);
    match &response.error {
        Some(error) => logger::warn(
            "ipc",
            &format!("shell:validate-external-url rejeitado: {}", error.message),
        ),
        None => logger::info("ipc", "shell:validate-external-url aceito"),
    }
    response
}

/// Valida id de jogo/entrada.
#[tauri::command]
pub fn games_validate_id(id: Value) -> IpcResponse<String> {
    let response = handle_validate_game_id(&id);
    if let Some(error) = &response.error {
        logger::warn(
            "ipc",
            &format!("games:validate-id rejeitado: {}", error.message),
        );
    }
    response
}

/// Valida caminho de executável.
#[tauri::command]
pub fn games_validate_exe_path(exe_path: Value) -> IpcResponse<String> {
    let response = handle_validate_exe_path(&exe_path);
    if let Some(error) = &response.error {
        logger::warn(
            "ipc",
            &format!("games:validate-exe-path rejeitado: {}", error.message),
        );
    }
    response
}

/// Valida categoria de app (allowlist embutida ou seção `custom-*`).
#[tauri::command]
pub fn apps_validate_category(category: Value) -> IpcResponse<String> {
    let response = handle_validate_category(&category);
    if let Some(error) = &response.error {
        logger::warn(
            "ipc",
            &format!("apps:validate-category rejeitado: {}", error.message),
        );
    }
    response
}

/// Valida booleano estrito.
#[tauri::command]
pub fn prefs_validate_flag(flag: Value) -> IpcResponse<bool> {
    let response = handle_validate_flag(&flag);
    if let Some(error) = &response.error {
        logger::warn(
            "ipc",
            &format!("prefs:validate-flag rejeitado: {}", error.message),
        );
    }
    response
}

/// Valida o objeto estrito de argumentos de `app:launch`.
#[tauri::command]
pub fn app_validate_launch(args: Value) -> IpcResponse<LaunchArgs> {
    let response = handle_validate_launch(&args);
    if let Some(error) = &response.error {
        logger::warn(
            "ipc",
            &format!("app:validate-launch rejeitado: {}", error.message),
        );
    }
    response
}

/// Valida texto de clipboard (≤ 8 KB) e devolve só o tamanho em bytes.
#[tauri::command]
pub fn shell_validate_clipboard_text(text: Value) -> IpcResponse<usize> {
    let response = handle_validate_clipboard_text(&text);
    if let Some(error) = &response.error {
        logger::warn(
            "ipc",
            &format!("shell:validate-clipboard-text rejeitado: {}", error.message),
        );
    }
    response
}
