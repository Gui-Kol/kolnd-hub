//! Comandos IPC da aba **Programas** (Meu PC → Programas).
//!
//! Nomes Tauri equivalentes aos canais do Electron (o Tauri não aceita `:`):
//! - `programas_list` ↔ `programas:list` (sem argumentos);
//! - `programas_uninstall` ↔ `programas:uninstall` (`{ ids: string[] }`, 1–50);
//! - `programas_uninstall_one` ↔ `programas:uninstall-one` (`{ id, elevated }`);
//! - `programas_residues` ↔ `programas:residues` (`{ id }`);
//! - `programas_delete_residues` ↔ `programas:delete-residues` (`{ paths: string[] }`);
//! - evento `programas:progress` emitido por item durante a desinstalação.
//!
//! Segurança: o renderer só envia o id opaco; antes de executar, o backend
//! re-lê o registro e re-resolve id → entrada, bloqueia Hub/Kloud Games,
//! interpretadores de script e executáveis da pasta do Windows. Todo trabalho
//! pesado roda em `spawn_blocking` e uma desinstalação por vez é garantida por
//! `ProgramUninstallState`; o `IpcFlowState` é checado antes do despacho.

#![allow(dead_code)]

use crate::ipc::validation::{
    validate_bool, validate_strict_object, ValidationError, ValidationFailure, ValidatorRule,
};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::system::programs::residues::{
    self, ProgramaDeleteResiduesResult, ProgramasResiduesResult,
};
use crate::system::programs::{
    self, InstalledProgram, ProgramIdRule, ProgramUninstallPayload, ProgramUninstallResult,
    ProgramUninstallState, ProgramaProgress, ProgramasUninstallResult, MAX_BATCH_IDS,
    MAX_RESIDUE_PATHS, MSG_PROGRAMS_BUSY, MSG_RESIDUES_BUSY, PROGRAMS_PROGRESS_EVENT,
    RESIDUE_PATH_MAX_LENGTH,
};
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

fn invalid_field(
    field: &'static str,
    failure: ValidationFailure,
    message: impl Into<String>,
) -> ValidationError {
    ValidationError {
        field,
        failure,
        message: message.into(),
    }
}

fn map_validation<T>(command: &str, result: Result<T, ValidationError>) -> Result<T, IpcError> {
    result.map_err(|error| {
        let mapped = IpcError::from(error);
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
        Err(_) => IpcResponse::fail(IpcError::new(
            IpcErrorCode::InvalidArgument,
            "A operação foi interrompida antes de terminar. Tente novamente.",
        )),
    }
}

// ── Validação de payloads (puras, testadas em `ipc/programas.test.rs`) ────

/// `programas_list` não aceita argumentos (`None`/`null` apenas).
pub fn validate_list_payload(payload: Option<&Value>) -> Result<(), ValidationError> {
    match payload {
        None | Some(Value::Null) => Ok(()),
        Some(_) => Err(ValidationError::invalid_format("payload")),
    }
}

/// Payload `{ ids: string[] }`: objeto estrito, 1–50 ids hex sem duplicados.
pub fn validate_uninstall_batch_payload(payload: &Value) -> Result<Vec<String>, ValidationError> {
    let map = validate_strict_object(payload, "payload", &["ids"], &["ids"])?;
    let Some(Value::Array(items)) = map.get("ids") else {
        return Err(ValidationError::invalid_type("ids"));
    };
    if items.is_empty() || items.len() > MAX_BATCH_IDS {
        return Err(invalid_field(
            "ids",
            ValidationFailure::InvalidFormat,
            format!("selecione entre 1 e {MAX_BATCH_IDS} programas por vez"),
        ));
    }
    let mut ids: Vec<String> = Vec::with_capacity(items.len());
    for item in items {
        let id = ProgramIdRule.validate(item)?;
        if ids.contains(&id) {
            return Err(invalid_field(
                "ids",
                ValidationFailure::InvalidFormat,
                "a lista contém ids duplicados",
            ));
        }
        ids.push(id);
    }
    Ok(ids)
}

/// Payload `{ id, elevated }`: objeto estrito com `elevated` booleano obrigatório.
pub fn validate_uninstall_one_payload(
    payload: &Value,
) -> Result<ProgramUninstallPayload, ValidationError> {
    let map = validate_strict_object(payload, "payload", &["id", "elevated"], &["id", "elevated"])?;
    let id = ProgramIdRule.validate(map.get("id").unwrap_or(&Value::Null))?;
    let elevated = validate_bool(map.get("elevated").unwrap_or(&Value::Null), "elevated")?;
    Ok(ProgramUninstallPayload { id, elevated })
}

/// Payload `{ id }` (busca de resíduos).
pub fn validate_residues_payload(payload: &Value) -> Result<String, ValidationError> {
    let map = validate_strict_object(payload, "payload", &["id"], &["id"])?;
    ProgramIdRule.validate(map.get("id").unwrap_or(&Value::Null))
}

/// Payload `{ paths: string[] }`: objeto estrito, 1–100 caminhos sem controles
/// e sem duplicados (case-insensitive).
pub fn validate_delete_residues_payload(payload: &Value) -> Result<Vec<String>, ValidationError> {
    let map = validate_strict_object(payload, "payload", &["paths"], &["paths"])?;
    let Some(Value::Array(items)) = map.get("paths") else {
        return Err(ValidationError::invalid_type("paths"));
    };
    if items.is_empty() || items.len() > MAX_RESIDUE_PATHS {
        return Err(invalid_field(
            "paths",
            ValidationFailure::InvalidFormat,
            format!("selecione entre 1 e {MAX_RESIDUE_PATHS} pastas de resíduos por vez"),
        ));
    }
    let mut paths: Vec<String> = Vec::with_capacity(items.len());
    let mut seen: Vec<String> = Vec::with_capacity(items.len());
    for item in items {
        let Some(raw) = item.as_str() else {
            return Err(ValidationError::invalid_type("paths"));
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(ValidationError::empty("paths"));
        }
        if trimmed.len() > RESIDUE_PATH_MAX_LENGTH {
            return Err(ValidationError::too_long("paths", RESIDUE_PATH_MAX_LENGTH));
        }
        if trimmed.chars().any(char::is_control) {
            return Err(ValidationError::invalid_format("paths"));
        }
        let key = trimmed.to_lowercase();
        if seen.contains(&key) {
            return Err(invalid_field(
                "paths",
                ValidationFailure::InvalidFormat,
                "a lista contém caminhos duplicados",
            ));
        }
        seen.push(key);
        paths.push(trimmed.to_owned());
    }
    Ok(paths)
}

// ── Emissão de progresso ─────────────────────────────────────────────────

/// Publica `programas:progress` na janela principal (se ainda existir).
/// Falha de emissão é só informativa: o laudo do item já foi devolvido.
pub fn emit_program_progress(app: &AppHandle, progress: &ProgramaProgress) {
    if crate::window::main_window(app).is_none() {
        logger::debug(
            "system",
            "janela principal ausente; programas:progress não emitido",
        );
        return;
    }
    if let Err(err) = app.emit_to(
        crate::window::MAIN_WINDOW_LABEL,
        PROGRAMS_PROGRESS_EVENT,
        progress,
    ) {
        logger::debug(
            "system",
            &format!("falha ao emitir programas:progress: {err}"),
        );
    }
}

fn progress_emitter(app: AppHandle) -> impl FnMut(ProgramaProgress) + Send + 'static {
    move |progress| emit_program_progress(&app, &progress)
}

// ── Comandos Tauri registrados em main.rs ────────────────────────────────

/// Lista os programas instalados (enumeração somente leitura, sem argumentos).
#[tauri::command]
pub async fn programas_list(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<Vec<InstalledProgram>> {
    let command = "programas:list";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_list_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    blocking(command, || {
        programs::list_programas()
            .map_err(|message| IpcError::new(IpcErrorCode::InvalidArgument, message))
    })
    .await
}

/// Desinstala em lote (máx. 50 ids hex, sequencial, com progresso por item).
#[tauri::command]
pub async fn programas_uninstall(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<ProgramasUninstallResult> {
    let command = "programas:uninstall";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let ids = match map_validation(command, validate_uninstall_batch_payload(&payload)) {
        Ok(ids) => ids,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = Arc::clone(app.state::<Arc<ProgramUninstallState>>().inner());
    let progress_app = app.clone();
    blocking(command, move || {
        let _guard = state
            .try_begin()
            .ok_or_else(|| IpcError::new(IpcErrorCode::Busy, MSG_PROGRAMS_BUSY))?;
        logger::info(
            "system",
            &format!(
                "programas: desinstalação em lote solicitada ({} item(ns))",
                ids.len()
            ),
        );
        let mut emit = progress_emitter(progress_app);
        programs::uninstall_programas_batch_with(&ids, &mut emit)
            .map_err(|message| IpcError::new(IpcErrorCode::InvalidArgument, message))
    })
    .await
}

/// Desinstala um programa `{ id, elevated }` (MSI sempre elevado; EXE tenta
/// sem elevação e devolve `needsAdmin` quando exigir administrador).
#[tauri::command]
pub async fn programas_uninstall_one(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<ProgramUninstallResult> {
    let command = "programas:uninstall-one";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let input = match map_validation(command, validate_uninstall_one_payload(&payload)) {
        Ok(input) => input,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = Arc::clone(app.state::<Arc<ProgramUninstallState>>().inner());
    let progress_app = app.clone();
    blocking(command, move || {
        let _guard = state
            .try_begin()
            .ok_or_else(|| IpcError::new(IpcErrorCode::Busy, MSG_PROGRAMS_BUSY))?;
        logger::info("system", "programas: desinstalação solicitada");
        let mut emit = progress_emitter(progress_app);
        Ok(programs::uninstall_program_with(
            &input.id,
            input.elevated,
            &mut emit,
        ))
    })
    .await
}

/// Procura pastas de resíduos de um programa pelo id opaco.
#[tauri::command]
pub async fn programas_residues(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<ProgramasResiduesResult> {
    let command = "programas:residues";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let id = match map_validation(command, validate_residues_payload(&payload)) {
        Ok(id) => id,
        Err(error) => return IpcResponse::fail(error),
    };
    blocking(command, move || {
        residues::find_programa_residues(&id)
            .map_err(|message| IpcError::new(IpcErrorCode::InvalidArgument, message))
    })
    .await
}

/// Exclui as pastas de resíduos escolhidas (validação dupla de caminho).
#[tauri::command]
pub async fn programas_delete_residues(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<ProgramaDeleteResiduesResult> {
    let command = "programas:delete-residues";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let paths = match map_validation(command, validate_delete_residues_payload(&payload)) {
        Ok(paths) => paths,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = Arc::clone(app.state::<Arc<ProgramUninstallState>>().inner());
    blocking(command, move || {
        let _guard = state
            .try_begin()
            .ok_or_else(|| IpcError::new(IpcErrorCode::Busy, MSG_RESIDUES_BUSY))?;
        logger::info(
            "system",
            &format!(
                "programas: exclusão de resíduos solicitada ({} pasta(s))",
                paths.len()
            ),
        );
        Ok(residues::delete_programa_residues(&paths))
    })
    .await
}

#[cfg(test)]
#[path = "programas.test.rs"]
mod tests;
