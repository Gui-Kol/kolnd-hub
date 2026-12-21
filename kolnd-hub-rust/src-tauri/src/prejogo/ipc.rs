//! Comandos IPC do checklist pré-jogo.
//!
//! Nomes Tauri (o Tauri não aceita `:` no nome do comando):
//! - `prejogo_check` ↔ `pre-jogo:check` (ausente/`{}`/objeto estrito
//!   `{ force?: boolean, gameId?: string }`);
//! - `prejogo_open_settings` ↔ `pre-jogo:open-settings` (uma chave fixa da
//!   whitelist; o backend resolve a tela `ms-settings:` nativa).
//!
//! Todo trabalho pesado (probes `powercfg`/`reg`/CIM/discos) roda em
//! `tauri::async_runtime::spawn_blocking`; o `IpcFlowState` é conferido antes
//! do despacho e os payloads passam pela validação da Task 04 (objetos
//! estritos, allowlist e limites), com `IpcResponse` pt-BR sem ecoar valores
//! crus. Nenhum log carrega caminho de jogo, nome de usuário ou segredo.

#![allow(dead_code)]

use super::{
    check_pre_jogo, validate_check_payload, PreJogoCheckParams, PreJogoSettingsKey,
    PreJogoSnapshot, PreJogoState,
};
use crate::ipc::validation::ValidationError;
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

/// Resultado de `pre-jogo:open-settings` (`{ ok }`, mesmo contrato do
/// Electron).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreJogoOpenSettingsResult {
    pub ok: bool,
}

impl PreJogoOpenSettingsResult {
    pub const fn ok() -> Self {
        Self { ok: true }
    }

    pub const fn failed() -> Self {
        Self { ok: false }
    }
}

pub const MSG_TASK_ABORTED: &str =
    "A verificação pré-jogo foi interrompida antes de terminar. Tente novamente.";

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

fn map_validation<T>(command: &str, result: Result<T, ValidationError>) -> Result<T, IpcError> {
    result.map_err(|error| {
        let mapped: IpcError = error.into();
        rejected(command, &mapped);
        mapped
    })
}

fn flow_check(app: &AppHandle, command: &str) -> Result<(), IpcError> {
    let result = app.state::<IpcFlowState>().ensure_unlocked();
    if let Err(error) = &result {
        rejected(command, error);
    }
    result
}

async fn blocking<T, F>(command: &str, task: F) -> IpcResponse<T>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, IpcError> + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(task).await {
        Ok(Ok(data)) => IpcResponse::ok(data),
        Ok(Err(error)) => {
            rejected(command, &error);
            IpcResponse::fail(error)
        }
        Err(_) => {
            logger::warn(command, MSG_TASK_ABORTED);
            IpcResponse::fail(IpcError::new(
                IpcErrorCode::InvalidArgument,
                MSG_TASK_ABORTED,
            ))
        }
    }
}

// ── Validação de payloads (puras) ─────────────────────────────────────────

/// `pre-jogo:open-settings` aceita exatamente uma chave fixa da whitelist.
/// Qualquer outro tipo/valor é recusado antes de abrir qualquer tela.
pub fn validate_settings_payload(
    payload: Option<&Value>,
) -> Result<PreJogoSettingsKey, ValidationError> {
    let Some(value) = payload else {
        return Err(ValidationError::invalid_type("payload"));
    };
    let raw = value
        .as_str()
        .ok_or_else(|| ValidationError::invalid_type("payload"))?;
    PreJogoSettingsKey::parse(raw).ok_or_else(|| ValidationError::not_allowed("payload"))
}

/// Reexporta a validação de `pre-jogo:check` (objeto estrito/limites).
pub fn validate_check(payload: Option<&Value>) -> Result<PreJogoCheckParams, ValidationError> {
    validate_check_payload(payload)
}

// ── Lógica pura de abertura de Configurações ──────────────────────────────

/// Abre a primeira tela `ms-settings:` aceita pelo abridor (testável com
/// closure). Nunca recebe URI do renderer: o mapa é fixo por chave.
pub fn open_settings_with<F>(key: PreJogoSettingsKey, mut opener: F) -> PreJogoOpenSettingsResult
where
    F: FnMut(&str) -> bool,
{
    for uri in key.settings_uris() {
        if opener(uri) {
            logger::info(
                "pre-jogo",
                &format!("Configurações abertas ({})", key.as_str()),
            );
            return PreJogoOpenSettingsResult::ok();
        }
    }
    logger::warn(
        "pre-jogo",
        &format!("não foi possível abrir Configurações ({})", key.as_str()),
    );
    PreJogoOpenSettingsResult::failed()
}

/// Abre uma URI fixa de Configurações no shell do Windows (`ShellExecuteW`).
#[cfg(windows)]
fn open_settings_uri(uri: &str) -> bool {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show: i32,
        ) -> *mut c_void;
    }

    const SW_SHOWNORMAL: i32 = 1;
    let to_wide = |text: &str| -> Vec<u16> {
        std::ffi::OsStr::new(text)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };
    let operation = to_wide("open");
    let file = to_wide(uri);
    // SAFETY: strings terminadas em NUL vivem até o retorno da chamada.
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    (result as isize) > 32
}

#[cfg(not(windows))]
fn open_settings_uri(_uri: &str) -> bool {
    false
}

// ── Comandos Tauri registrados em main.rs ─────────────────────────────────

/// Executa o checklist pré-jogo (somente leitura, com cache de 30 s).
#[tauri::command]
pub async fn prejogo_check(app: AppHandle, payload: Option<Value>) -> IpcResponse<PreJogoSnapshot> {
    let command = "pre-jogo:check";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let params = match map_validation(command, validate_check_payload(payload.as_ref())) {
        Ok(params) => params,
        Err(error) => return IpcResponse::fail(error),
    };
    let app_for_task = app.clone();
    blocking(command, move || {
        let state = app_for_task.state::<PreJogoState>();
        Ok(check_pre_jogo(&app_for_task, state.inner(), &params))
    })
    .await
}

/// Abre a tela nativa das Configurações do Windows para a chave validada.
#[tauri::command]
pub async fn prejogo_open_settings(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<PreJogoOpenSettingsResult> {
    let command = "pre-jogo:open-settings";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let key = match map_validation(command, validate_settings_payload(payload.as_ref())) {
        Ok(key) => key,
        Err(error) => return IpcResponse::fail(error),
    };
    blocking(command, move || {
        Ok(open_settings_with(key, open_settings_uri))
    })
    .await
}

// Testes co-localizados (validação, abertura de Configurações e contrato).
#[cfg(test)]
#[path = "ipc.test.rs"]
mod tests;
