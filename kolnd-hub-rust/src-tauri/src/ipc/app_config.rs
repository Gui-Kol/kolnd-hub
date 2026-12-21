//! Comandos IPC da configuração persistente de apps (paridade com os canais do
//! Electron `config:get`, `config:setApps`, `config:setSections`,
//! `config:setStartupImportance` e `config:migrate`).
//!
//! Todos foram renomeados com `_` (o Tauri não aceita `:` no nome):
//! - `config_get()` → `{ apps, startupImportance, sections }` (apps e
//!   importância são `null` quando vazios, como o `getConfigSnapshot` do
//!   Electron para permitir o fallback do renderer);
//! - `config_set_apps(apps)` / `config_set_sections(sections)` /
//!   `config_set_startup_importance(importance)`;
//! - `config_migrate(payload)` (`{ apps?, startupImportance? }`).
//!
//! Todo argumento passa pela validação da Task 04 (tipo, allowlist, limites)
//! antes de tocar no `ConfigStore`; a normalização/escrita atômica continua no
//! store (`store_schema.rs`). Falhas viram `IpcResponse` pt-BR com mensagem
//! fixa — nunca o valor cru recebido. Nenhuma telemetria: tudo fica local.

#![allow(dead_code)]

use crate::ipc::validation::{
    validate_strict_object, ValidationError, ValidationFailure, APP_ID_MAX_LENGTH,
    IMPORTANCE_LEVELS,
};
use crate::ipc::{run_normal_command, IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::store::{ConfigKey, ConfigSetResult, ConfigStore, StoreError};
use crate::store_schema::{AppSection, Config, ImportanceLevel, StoredAppConfig, MAX_APP_SECTIONS};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use tauri::{AppHandle, Manager};

/// Limite defensivo de apps aceitos em um único `config_set_apps`.
pub const MAX_APP_CONFIGS: usize = 500;
/// Limite defensivo de entradas no mapa `startupImportance`.
pub const MAX_STARTUP_IMPORTANCE_ENTRIES: usize = 500;
const MIGRATE_ALLOWED_KEYS: [&str; 2] = ["apps", "startupImportance"];

/// Snapshot no formato do `config:get` do Electron.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigSnapshot {
    pub apps: Option<Vec<StoredAppConfig>>,
    pub startup_importance: Option<BTreeMap<String, ImportanceLevel>>,
    pub sections: Vec<AppSection>,
}

/// Converte o config persistido no snapshot do renderer (lista/mapa vazios
/// viram `null` para o fallback; `sections` é sempre lista normalizada).
pub fn snapshot_from_config(config: &Config) -> ConfigSnapshot {
    ConfigSnapshot {
        apps: if config.apps.is_empty() {
            None
        } else {
            Some(config.apps.clone())
        },
        startup_importance: if config.startup_importance.is_empty() {
            None
        } else {
            Some(config.startup_importance.clone())
        },
        sections: config.sections.clone(),
    }
}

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

fn map_store_error(command: &str, error: StoreError) -> IpcError {
    let message = match &error {
        StoreError::Unavailable => "Store persistente indisponível.",
        StoreError::InvalidPatch => "Configuração inválida.",
        StoreError::UnknownKey(_) => "Chave de configuração desconhecida.",
        StoreError::InvalidValue(_) => "Valor inválido para a configuração.",
        StoreError::Io(_) => "Não foi possível salvar a configuração.",
    };
    let mapped = IpcError::new(IpcErrorCode::InvalidArgument, message);
    rejected(command, &mapped);
    if let StoreError::Io(io_error) = error {
        logger::error(
            "config",
            &format!("falha de disco ao salvar config.json: {io_error}"),
        );
    }
    mapped
}

// ── Validação pura (testada em `app_config.test.rs`) ─────────────────────

/// `apps`: array (até 500 itens; a normalização por item fica no schema).
pub fn validate_apps_payload(value: &Value) -> Result<(), ValidationError> {
    let Some(items) = value.as_array() else {
        return Err(ValidationError::invalid_type("apps"));
    };
    if items.len() > MAX_APP_CONFIGS {
        return Err(ValidationError::too_long("apps", MAX_APP_CONFIGS));
    }
    Ok(())
}

/// `sections`: array de até 20 tabelas personalizadas (normalização por item
/// no schema).
pub fn validate_sections_payload(value: &Value) -> Result<(), ValidationError> {
    let Some(items) = value.as_array() else {
        return Err(ValidationError::invalid_type("sections"));
    };
    if items.len() > MAX_APP_SECTIONS {
        return Err(ValidationError {
            field: "sections",
            failure: ValidationFailure::InvalidFormat,
            message: format!("máximo de {MAX_APP_SECTIONS} tabelas personalizadas"),
        });
    }
    Ok(())
}

/// `startupImportance`: objeto cujo valores pertencem à allowlist
/// `critico|recomendado|opcional|inutil`; chaves não vazias, ≤ 200 bytes.
pub fn validate_startup_importance_payload(value: &Value) -> Result<(), ValidationError> {
    let Some(map) = value.as_object() else {
        return Err(ValidationError::invalid_type("startupImportance"));
    };
    if map.len() > MAX_STARTUP_IMPORTANCE_ENTRIES {
        return Err(ValidationError {
            field: "startupImportance",
            failure: ValidationFailure::TooLong,
            message: format!("excede o máximo de {MAX_STARTUP_IMPORTANCE_ENTRIES} entradas"),
        });
    }
    for (key, raw) in map {
        let trimmed = key.trim();
        if trimmed.is_empty() {
            return Err(ValidationError {
                field: "startupImportance",
                failure: ValidationFailure::InvalidFormat,
                message: "identificador de inicialização vazio".to_owned(),
            });
        }
        if key.len() > APP_ID_MAX_LENGTH {
            return Err(ValidationError::too_long(
                "startupImportance",
                APP_ID_MAX_LENGTH,
            ));
        }
        let level = raw
            .as_str()
            .ok_or_else(|| ValidationError::invalid_type("startupImportance"))?;
        if !IMPORTANCE_LEVELS.contains(&level) {
            return Err(ValidationError {
                field: "startupImportance",
                failure: ValidationFailure::NotAllowed,
                message: "nível de importância inválido".to_owned(),
            });
        }
    }
    Ok(())
}

/// Payload já validado de `config_migrate` (chaves opcionais).
#[derive(Debug, Clone, PartialEq)]
pub struct MigratePayload {
    pub apps: Option<Value>,
    pub startup_importance: Option<Value>,
}

/// `payload`: objeto estrito `{ apps?, startupImportance? }` (sem chaves extras).
pub fn validate_migrate_payload(value: &Value) -> Result<MigratePayload, ValidationError> {
    let map = validate_strict_object(value, "payload", &MIGRATE_ALLOWED_KEYS, &[])?;
    let apps = match map.get("apps") {
        None => None,
        Some(raw) => {
            validate_apps_payload(raw)?;
            Some(raw.clone())
        }
    };
    let startup_importance = match map.get("startupImportance") {
        None => None,
        Some(raw) => {
            validate_startup_importance_payload(raw)?;
            Some(raw.clone())
        }
    };
    Ok(MigratePayload {
        apps,
        startup_importance,
    })
}

// ── Handlers puros (recebem o store; testáveis sem Tauri) ─────────────────

/// Snapshot da configuração atual.
pub fn handle_config_get(store: &ConfigStore) -> IpcResponse<ConfigSnapshot> {
    IpcResponse::ok(snapshot_from_config(&store.snapshot()))
}

fn apply_set(
    store: &ConfigStore,
    key: ConfigKey,
    value: &Value,
    command: &str,
    count: impl FnOnce(&Config) -> usize,
    label: &str,
) -> IpcResponse<ConfigSetResult> {
    match store.set_key(key, value) {
        Ok(config) => {
            let total = count(&config);
            logger::info("config", &format!("{total} {label} salvos em config.json"));
            IpcResponse::ok(ConfigSetResult::ok())
        }
        Err(error) => IpcResponse::fail(map_store_error(command, error)),
    }
}

pub fn handle_config_set_apps(store: &ConfigStore, apps: &Value) -> IpcResponse<ConfigSetResult> {
    let command = "config:setApps";
    if let Err(error) = map_validation(command, validate_apps_payload(apps)) {
        return IpcResponse::fail(error);
    }
    apply_set(
        store,
        ConfigKey::Apps,
        apps,
        command,
        |config| config.apps.len(),
        "app(s)",
    )
}

pub fn handle_config_set_sections(
    store: &ConfigStore,
    sections: &Value,
) -> IpcResponse<ConfigSetResult> {
    let command = "config:setSections";
    if let Err(error) = map_validation(command, validate_sections_payload(sections)) {
        return IpcResponse::fail(error);
    }
    apply_set(
        store,
        ConfigKey::Sections,
        sections,
        command,
        |config| config.sections.len(),
        "tabela(s) personalizada(s)",
    )
}

pub fn handle_config_set_startup_importance(
    store: &ConfigStore,
    importance: &Value,
) -> IpcResponse<ConfigSetResult> {
    let command = "config:setStartupImportance";
    if let Err(error) = map_validation(command, validate_startup_importance_payload(importance)) {
        return IpcResponse::fail(error);
    }
    apply_set(
        store,
        ConfigKey::StartupImportance,
        importance,
        command,
        |config| config.startup_importance.len(),
        "entrada(s) de importância",
    )
}

pub fn handle_config_migrate(store: &ConfigStore, payload: &Value) -> IpcResponse<ConfigSetResult> {
    let command = "config:migrate";
    let parsed = match map_validation(command, validate_migrate_payload(payload)) {
        Ok(parsed) => parsed,
        Err(error) => return IpcResponse::fail(error),
    };
    if parsed.apps.is_none() && parsed.startup_importance.is_none() {
        logger::info("config", "migração sem chaves para aplicar");
        return IpcResponse::ok(ConfigSetResult::ok());
    }
    let had_apps = parsed.apps.is_some();
    let had_importance = parsed.startup_importance.is_some();
    let mut patch = Map::new();
    if let Some(apps) = parsed.apps {
        patch.insert("apps".to_owned(), apps);
    }
    if let Some(importance) = parsed.startup_importance {
        patch.insert("startupImportance".to_owned(), importance);
    }
    match store.set_patch(&Value::Object(patch)) {
        Ok(_) => {
            logger::info(
                "config",
                &format!(
                    "migração de configuração concluída (apps: {}, startupImportance: {})",
                    if had_apps { "sim" } else { "não" },
                    if had_importance { "sim" } else { "não" }
                ),
            );
            IpcResponse::ok(ConfigSetResult::ok())
        }
        Err(error) => IpcResponse::fail(map_store_error(command, error)),
    }
}

// ── Comandos Tauri (registrados em main.rs) ──────────────────────────────

/// `config:get` — snapshot `{ apps, startupImportance, sections }`.
#[tauri::command]
pub fn config_get(app: AppHandle) -> IpcResponse<ConfigSnapshot> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || handle_config_get(&app.state::<ConfigStore>()))
}

/// `config:setApps` — valida e grava a lista de apps gerenciados.
#[tauri::command]
pub fn config_set_apps(app: AppHandle, apps: Value) -> IpcResponse<ConfigSetResult> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || {
        handle_config_set_apps(&app.state::<ConfigStore>(), &apps)
    })
}

/// `config:setSections` — valida e grava as tabelas personalizadas.
#[tauri::command]
pub fn config_set_sections(app: AppHandle, sections: Value) -> IpcResponse<ConfigSetResult> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || {
        handle_config_set_sections(&app.state::<ConfigStore>(), &sections)
    })
}

/// `config:setStartupImportance` — valida e grava o mapa de importância.
#[tauri::command]
pub fn config_set_startup_importance(
    app: AppHandle,
    importance: Value,
) -> IpcResponse<ConfigSetResult> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || {
        handle_config_set_startup_importance(&app.state::<ConfigStore>(), &importance)
    })
}

/// `config:migrate` — aplica a migração de chaves legadas (`apps`,
/// `startupImportance`) em uma única escrita atômica.
#[tauri::command]
pub fn config_migrate(app: AppHandle, payload: Value) -> IpcResponse<ConfigSetResult> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || {
        handle_config_migrate(&app.state::<ConfigStore>(), &payload)
    })
}

#[cfg(test)]
#[path = "app_config.test.rs"]
mod tests;
