//! Comandos IPC do modo Big Picture (equivalente ao `bigPicture:*` do
//! Electron, com nomes Tauri sem `:`):
//! - `big_picture_get_prefs` / `big_picture_set_prefs` (chave `bigPicture` do
//!   ConfigStore; patch parcial validado/normalizado);
//! - `big_picture_get_monitors` (monitores reais do Windows);
//! - `big_picture_enter` / `big_picture_exit` / `big_picture_status`.
//!
//! Todos os comandos são `async` + `spawn_blocking`: no Windows, mexer em
//! janela/emit na thread síncrona do IPC trava o event loop (regra de ouro).
//! `IpcFlowState::ensure_unlocked` é checado antes do despacho: durante a
//! desinstalação destrutiva o Big Picture fica bloqueado (`Locked`).
//!
//! Erros viram `IpcResponse::fail` com mensagem fixa em pt-BR; nenhum valor
//! cru do renderer é logado ou ecoado.

use super::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::big_picture::{
    apply_prefs_patch, enter_big_picture, exit_big_picture, prefs_to_value, validate_prefs_patch,
    BigPictureEnterResult, BigPictureError, BigPictureMonitor, BigPictureState, BigPictureStatus,
};
use crate::logger;
use crate::store::{ConfigKey, ConfigStore};
use crate::store_schema::BigPicturePrefs;
use serde_json::Value;
use tauri::{AppHandle, Manager};

pub const INTERNAL_ERROR: &str = "Não foi possível concluir a operação do Big Picture.";
const PREF_FIELDS: [&str; 3] = ["monitorId", "hudButton", "sounds"];

fn flow_error(flow: &IpcFlowState) -> Option<IpcError> {
    flow.ensure_unlocked().err()
}

fn internal_error() -> IpcError {
    IpcError::new(IpcErrorCode::InvalidArgument, INTERNAL_ERROR)
}

fn rejected(command: &str, error: &IpcError) {
    logger::warn(
        "big-picture",
        &format!("{command} rejeitado: {}", error.message),
    );
}

// ── Lógica pura/testável (sem AppHandle) ──────────────────────────────────

pub fn handle_get_prefs(store: &ConfigStore) -> IpcResponse<BigPicturePrefs> {
    IpcResponse::ok(store.snapshot().big_picture)
}

pub fn handle_set_prefs(store: &ConfigStore, patch: &Value) -> IpcResponse<BigPicturePrefs> {
    let parsed = match validate_prefs_patch(patch) {
        Ok(parsed) => parsed,
        Err(err) => {
            let mapped: IpcError = err.into();
            rejected("bigPicture:set-prefs", &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    let current = store.snapshot().big_picture;
    let next = apply_prefs_patch(&current, &parsed);
    let value = prefs_to_value(&next);
    match store.set_key(ConfigKey::BigPicture, &value) {
        Ok(config) => IpcResponse::ok(config.big_picture),
        Err(err) => {
            logger::warn(
                "big-picture",
                &format!("falha ao salvar preferências do Big Picture: {err}"),
            );
            IpcResponse::fail(BigPictureError::SavePrefs.into_ipc_error())
        }
    }
}

pub fn handle_status(state: &BigPictureState) -> IpcResponse<BigPictureStatus> {
    IpcResponse::ok(state.status())
}

/// Campos aceitos do patch (documentação/consistência com o validador).
pub fn prefs_patch_fields() -> &'static [&'static str] {
    &PREF_FIELDS
}

async fn run_big_picture_task<T, F>(task: F) -> IpcResponse<T>
where
    T: Send + 'static,
    F: FnOnce() -> IpcResponse<T> + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(task).await {
        Ok(response) => response,
        Err(_) => {
            logger::warn(
                "big-picture",
                "tarefa do Big Picture interrompida antes de terminar",
            );
            IpcResponse::fail(internal_error())
        }
    }
}

// ── Comandos Tauri (registrados em main.rs) ───────────────────────────────

#[tauri::command]
pub async fn big_picture_get_prefs(app: AppHandle) -> IpcResponse<BigPicturePrefs> {
    if let Some(error) = flow_error(&app.state::<IpcFlowState>()) {
        rejected("bigPicture:get-prefs", &error);
        return IpcResponse::fail(error);
    }
    let handle = app.clone();
    run_big_picture_task(move || handle_get_prefs(&handle.state::<ConfigStore>())).await
}

#[tauri::command]
pub async fn big_picture_set_prefs(app: AppHandle, patch: Value) -> IpcResponse<BigPicturePrefs> {
    if let Some(error) = flow_error(&app.state::<IpcFlowState>()) {
        rejected("bigPicture:set-prefs", &error);
        return IpcResponse::fail(error);
    }
    let handle = app.clone();
    run_big_picture_task(move || handle_set_prefs(&handle.state::<ConfigStore>(), &patch)).await
}

#[tauri::command]
pub async fn big_picture_get_monitors(app: AppHandle) -> IpcResponse<Vec<BigPictureMonitor>> {
    if let Some(error) = flow_error(&app.state::<IpcFlowState>()) {
        rejected("bigPicture:get-monitors", &error);
        return IpcResponse::fail(error);
    }
    run_big_picture_task(|| IpcResponse::ok(crate::big_picture::list_monitors())).await
}

#[tauri::command]
pub async fn big_picture_enter(app: AppHandle) -> IpcResponse<BigPictureEnterResult> {
    if let Some(error) = flow_error(&app.state::<IpcFlowState>()) {
        rejected("bigPicture:enter", &error);
        return IpcResponse::fail(error);
    }
    let handle = app.clone();
    run_big_picture_task(move || match enter_big_picture(&handle, false) {
        Ok(result) => IpcResponse::ok(result),
        Err(error) => IpcResponse::fail(error),
    })
    .await
}

#[tauri::command]
pub async fn big_picture_exit(app: AppHandle) -> IpcResponse<BigPictureStatus> {
    let handle = app.clone();
    if let Some(error) = flow_error(&handle.state::<IpcFlowState>()) {
        rejected("bigPicture:exit", &error);
        return IpcResponse::fail(error);
    }
    run_big_picture_task(move || match exit_big_picture(&handle) {
        Ok(status) => IpcResponse::ok(status),
        Err(error) => IpcResponse::fail(error),
    })
    .await
}

#[tauri::command]
pub async fn big_picture_status(app: AppHandle) -> IpcResponse<BigPictureStatus> {
    if let Some(error) = flow_error(&app.state::<IpcFlowState>()) {
        rejected("bigPicture:status", &error);
        return IpcResponse::fail(error);
    }
    let handle = app.clone();
    run_big_picture_task(move || handle_status(&handle.state::<BigPictureState>())).await
}

// Testes co-localizados (prefs via store temporária, validação, status e lock).
#[cfg(test)]
#[path = "big_picture.test.rs"]
mod tests;
