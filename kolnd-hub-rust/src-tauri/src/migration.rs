//! Migração do `config.json` antigo do Electron para o schema Rust.
//!
//! O app Electron gravava em `%APPDATA%\kolnd-hub\config.json` (electron-store)
//! com chaves extras (`__internal__`, `notifyOnCrash`, `benchmarkHistory`,
//! `gameCollections`, `remoteAccess`, `telemetry` etc.). O store Rust usa o
//! mesmo caminho, então a primeira execução precisa reconhecer um arquivo no
//! formato antigo, mapear as chaves conhecidas sem perda, gravar o novo formato
//! de forma atômica (reutilizando `ConfigStore::set_patch`) e registrar para
//! auditoria local as chaves antigas que não existem no schema novo.
//!
//! Regras:
//! - arquivo ausente → nada a fazer;
//! - JSON corrompido ou não-objeto → loga e ignora a migração; o store cai nos
//!   defaults sem derrubar o app e o arquivo antigo fica intacto;
//! - chaves não mapeadas nunca são silenciosas: loga só os NOMES das chaves
//!   (nunca os valores, que podem conter segredo como `telemetry.apiKey`);
//! - idempotente: um arquivo já no formato novo (exatamente as 11 chaves do
//!   schema) é reconhecido e não é regravado;
//! - chaves legadas de recursos removidos (`launchKloudOnStart` e `modoFoco`,
//!   do Kloud Games e do modo foco) são descartadas com segurança na migração:
//!   o valor antigo nunca impede a leitura nem quebra o `config.json`;
//! - nenhum dado sai da máquina: tudo fica no disco local do usuário.

// A API auxiliar é exercitada pelos testes co-localizados; o crate é binário,
// então silenciamos o dead_code para helpers não usados no fluxo principal.
#![allow(dead_code)]

use crate::logger;
use crate::store::{self, ConfigKey, ConfigStore};
use crate::store_schema::Config;
use serde_json::Value;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const SCOPE: &str = "migration";

/// Resultado da tentativa de migração (sempre retornado; nunca derruba o app).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MigrationOutcome {
    /// Não existe `config.json` antigo no caminho esperado.
    NoLegacyConfig,
    /// O arquivo já está no formato novo (todas as chaves do schema, sem extras).
    AlreadyMigrated,
    /// JSON ilegível/corrompido ou que não é objeto; arquivo original preservado.
    Corrupted(String),
    /// Falha de leitura/escrita; o arquivo original é mantido intacto.
    Failed(String),
    /// Migrado com sucesso; lista de chaves antigas não mapeadas (só nomes).
    Migrated {
        mapped_keys: Vec<&'static str>,
        legacy_keys: Vec<String>,
    },
}

/// Caminho do `config.json` antigo (`%APPDATA%\kolnd-hub\config.json`).
pub fn legacy_config_path() -> Option<PathBuf> {
    store::default_config_path()
}

/// Chaves de topo presentes no arquivo que não pertencem ao schema Rust
/// (ordenadas para relatório/log determinístico). Só os nomes, nunca valores.
pub fn unmapped_keys(value: &Value) -> Vec<String> {
    let Some(raw) = value.as_object() else {
        return Vec::new();
    };
    let mut keys: Vec<String> = raw
        .keys()
        .filter(|key| ConfigKey::parse(key).is_none())
        .cloned()
        .collect();
    keys.sort();
    keys
}

/// `true` quando o objeto já está exatamente no formato escrito pelo Rust:
/// todas as chaves do schema presentes e nenhuma chave desconhecida.
pub fn is_new_format(value: &Value) -> bool {
    let Some(raw) = value.as_object() else {
        return false;
    };
    let all_present = ConfigKey::ALL
        .iter()
        .all(|key| raw.contains_key(key.as_str()));
    all_present && raw.keys().all(|key| ConfigKey::parse(key).is_some())
}

/// Parseia o texto do config antigo exigindo um objeto JSON na raiz.
/// A mensagem de erro nunca inclui o conteúdo do arquivo.
pub fn parse_legacy_json(raw: &str) -> Result<Value, String> {
    let value: Value = serde_json::from_str(raw).map_err(|err| err.to_string())?;
    if !value.is_object() {
        return Err("config.json antigo não é um objeto JSON".to_owned());
    }
    Ok(value)
}

/// Resultado puro do mapeamento (sem tocar no disco).
#[derive(Debug, Clone, PartialEq)]
pub struct MappedConfig {
    pub config: Config,
    pub legacy_keys: Vec<String>,
}

/// Mapeia o JSON antigo para o schema Rust usando os normalizadores do store.
/// Valores válidos das chaves conhecidas são preservados; qualquer lixo por
/// chave cai no default daquela chave.
pub fn map_legacy_value(value: &Value) -> MappedConfig {
    MappedConfig {
        config: Config::from_value(value),
        legacy_keys: unmapped_keys(value),
    }
}

/// Migra o `config.json` no caminho indicado, se estiver no formato antigo.
/// Nunca propaga panic: qualquer falha é logada e vira `Corrupted`/`Failed`.
pub fn migrate_at(path: &Path) -> MigrationOutcome {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return MigrationOutcome::NoLegacyConfig;
        }
        Err(err) => {
            logger::warn(
                SCOPE,
                &format!("falha ao ler config.json antigo; migração ignorada: {err}"),
            );
            return MigrationOutcome::Failed(err.to_string());
        }
    };

    let value = match parse_legacy_json(&raw) {
        Ok(value) => value,
        Err(reason) => {
            logger::error(
                SCOPE,
                &format!(
                    "config.json antigo corrompido; migração ignorada e defaults preservados: {reason}"
                ),
            );
            return MigrationOutcome::Corrupted(reason);
        }
    };

    if is_new_format(&value) {
        logger::info(
            SCOPE,
            "config.json já está no formato novo; migração ignorada",
        );
        return MigrationOutcome::AlreadyMigrated;
    }

    let mapped = map_legacy_value(&value);
    if !mapped.legacy_keys.is_empty() {
        logger::warn(
            SCOPE,
            &format!(
                "chaves antigas sem equivalente no schema Rust (apenas nomes registrados): {}",
                mapped.legacy_keys.join(", ")
            ),
        );
    }

    let patch = match serde_json::to_value(&mapped.config) {
        Ok(patch) => patch,
        Err(err) => {
            logger::error(
                SCOPE,
                &format!("falha ao serializar config migrado; migração ignorada: {err}"),
            );
            return MigrationOutcome::Failed(err.to_string());
        }
    };

    // Reutiliza a escrita atômica + validação da store (Task 03): o arquivo
    // temporário só vira `config.json` depois de flush/sync_all/rename.
    let config_store = ConfigStore::at(path);
    match config_store.set_patch(&patch) {
        Ok(_) => {
            logger::info(
                SCOPE,
                &format!(
                    "config.json migrado para o formato Rust ({} chaves do schema)",
                    ConfigKey::ALL.len()
                ),
            );
            MigrationOutcome::Migrated {
                mapped_keys: ConfigKey::ALL.iter().map(|key| key.as_str()).collect(),
                legacy_keys: mapped.legacy_keys,
            }
        }
        Err(err) => {
            logger::error(
                SCOPE,
                &format!("falha ao gravar config.json migrado; arquivo anterior preservado: {err}"),
            );
            MigrationOutcome::Failed(err.to_string())
        }
    }
}

/// Executa a migração no caminho padrão (`%APPDATA%\kolnd-hub\config.json`).
/// Sem `%APPDATA%` degrada para `NoLegacyConfig`, sem tocar no disco.
pub fn migrate_default() -> MigrationOutcome {
    let Some(path) = legacy_config_path() else {
        logger::warn(
            SCOPE,
            "APPDATA indisponível; migração do config.json ignorada",
        );
        return MigrationOutcome::NoLegacyConfig;
    };
    migrate_at(&path)
}

// Testes co-localizados (mapeamento, preservação, corrupção e idempotência).
#[cfg(test)]
#[path = "migration.test.rs"]
mod tests;
