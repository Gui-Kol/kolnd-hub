//! Comandos IPC da aba **Rede/DNS** (Meu PC → Rede/DNS).
//!
//! Nomes Tauri equivalentes aos canais do Electron (o Tauri não aceita `:`):
//! - `rede_dns_test` → `rede-dns:test` (sem argumentos);
//! - `rede_dns_apply` → `rede-dns:apply` (`{ adapterIndex, servers }`);
//! - `rede_dns_undo` → `rede-dns:undo` (sem argumentos);
//! - `rede_dns_status` → `rede-dns:status` (sem argumentos).
//!
//! Segurança (padrão Task 04): o `IpcFlowState` é conferido antes do despacho,
//! `rede-dns:apply` valida objeto estrito/whitelist/IPv4 antes de qualquer
//! PowerShell/UAC e toda resposta é `IpcResponse` pt-BR sem ecoar valores crus.
//! Todo trabalho pesado roda em `spawn_blocking`.

#![allow(dead_code)]

use crate::ipc::system::validate_no_payload;
use crate::ipc::validation::{validate_strict_object, ValidationError};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::system::rede_dns::rede_dns::{
    is_valid_ipv4, RedeDnsAcaoResultado, RedeDnsApplyParams, RedeDnsState, RedeDnsStatus,
    RedeDnsTeste, REDE_DNS_MAX_SERVIDORES,
};
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Manager};

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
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

fn state_of(app: &AppHandle) -> Arc<RedeDnsState> {
    Arc::clone(app.state::<Arc<RedeDnsState>>().inner())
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

// ── Validação de payloads (puras, testadas em `ipc.test.rs`) ─────────────

const APPLY_FIELDS: [&str; 2] = ["adapterIndex", "servers"];

/// `rede-dns:apply`: objeto estrito `{ adapterIndex, servers }`. O índice
/// precisa ser número inteiro 0..=100000 e `servers` uma lista de 1–4 IPv4
/// (duplicatas são ignoradas antes do limite, como no Electron).
pub fn validate_apply_payload(
    payload: Option<&Value>,
) -> Result<RedeDnsApplyParams, ValidationError> {
    let value = payload.ok_or_else(|| ValidationError::invalid_type("payload"))?;
    if value.is_null() {
        return Err(ValidationError::invalid_type("payload"));
    }
    let map = validate_strict_object(value, "payload", &APPLY_FIELDS, &APPLY_FIELDS)?;

    let raw_index = map
        .get("adapterIndex")
        .ok_or_else(|| ValidationError::invalid_type("adapterIndex"))?;
    let Value::Number(number) = raw_index else {
        return Err(ValidationError::invalid_type("adapterIndex"));
    };
    let parsed = number
        .as_f64()
        .filter(|value| value.is_finite() && value.fract() == 0.0)
        .ok_or_else(|| ValidationError::invalid_format("adapterIndex"))?;
    if !(0.0..=100_000.0).contains(&parsed) {
        return Err(ValidationError::invalid_format("adapterIndex"));
    }
    let adapter_index = parsed as u32;

    let raw_servers = map
        .get("servers")
        .ok_or_else(|| ValidationError::invalid_type("servers"))?;
    let Value::Array(items) = raw_servers else {
        return Err(ValidationError::invalid_type("servers"));
    };
    let mut servers: Vec<String> = Vec::new();
    for item in items {
        let text = item
            .as_str()
            .ok_or_else(|| ValidationError::invalid_type("servers"))?;
        if !is_valid_ipv4(text) {
            return Err(ValidationError::invalid_format("servers"));
        }
        if !servers.iter().any(|value| value == text) {
            servers.push(text.to_owned());
        }
    }
    if servers.is_empty() || servers.len() > REDE_DNS_MAX_SERVIDORES {
        return Err(ValidationError::invalid_format("servers"));
    }
    Ok(RedeDnsApplyParams {
        adapter_index,
        servers,
    })
}

// ── Comandos Tauri registrados em main.rs ────────────────────────────────

/// Teste completo de conexão (sem UAC): gateway + Internet TCP + DNS neutro.
#[tauri::command]
pub async fn rede_dns_test(app: AppHandle, payload: Option<Value>) -> IpcResponse<RedeDnsTeste> {
    let command = "rede-dns:test";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let state = state_of(&app);
    blocking(command, move || Ok(state.test_connection())).await
}

/// Aplica o DNS escolhido em um adaptador físico (um UAC).
#[tauri::command]
pub async fn rede_dns_apply(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<RedeDnsAcaoResultado> {
    let command = "rede-dns:apply";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let params = match map_validation(command, validate_apply_payload(payload.as_ref())) {
        Ok(params) => params,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = state_of(&app);
    blocking(command, move || Ok(state.aplicar(&params))).await
}

/// Restaura o backup do DNS anterior (um UAC).
#[tauri::command]
pub async fn rede_dns_undo(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<RedeDnsAcaoResultado> {
    let command = "rede-dns:undo";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let state = state_of(&app);
    blocking(command, move || Ok(state.desfazer())).await
}

/// Status da rede/DNS: adaptadores, backup e suporte da plataforma.
#[tauri::command]
pub async fn rede_dns_status(app: AppHandle, payload: Option<Value>) -> IpcResponse<RedeDnsStatus> {
    let command = "rede-dns:status";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let state = state_of(&app);
    blocking(command, move || Ok(state.status())).await
}

#[cfg(test)]
#[path = "ipc.test.rs"]
mod tests;
