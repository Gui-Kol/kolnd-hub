//! Saúde do PC: coleta local de métricas agregadas (CPU, RAM, disco do
//! sistema) e histórico limitado a 500 amostras / 30 dias na chave
//! `saudeHistory` do store.
//!
//! Nenhum dado pessoal: sem nome de PC/usuário, serial, volume ou rótulo de
//! disco — apenas percentuais agregados e a letra do volume do sistema.

#![allow(dead_code)]

use crate::logger;
use crate::store::{ConfigKey, ConfigStore};
use crate::store_schema::{
    normalize_saude_history, now_ms, SaudeAmostra, SaudeAmostraDisco, SaudeAmostraVolume,
    SaudeNivel,
};
use crate::system::hwmon::{collect_hwmon_snapshot, HwmonSnapshot};
use crate::system::now_iso;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const HEALTH_DRIVE_ID: &str = "system";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthSnapshot {
    pub at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_usage_percent: Option<f64>,
    pub ram_used_percent: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_disk_free_percent: Option<f64>,
    pub sample: SaudeAmostra,
    pub history_count: usize,
}

/// Letra do volume do sistema normalizada (`C:`), ou `None` se inválida.
pub fn normalize_drive_letter(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches(['\\', '/']);
    let candidate = trimmed.strip_suffix(':').unwrap_or(trimmed);
    let mut chars = candidate.chars();
    let letter = chars.next()?;
    if chars.next().is_some() || !letter.is_ascii_alphabetic() {
        return None;
    }
    Some(format!("{}:", letter.to_ascii_uppercase()))
}

/// Monta uma amostra de saúde no formato do store (sem dados pessoais).
pub fn build_health_sample(
    at: &str,
    ram_used_percent: f64,
    disk_free_percent: Option<f64>,
    drive_letter: Option<&str>,
) -> SaudeAmostra {
    let mut volumes = Vec::new();
    if let (Some(free), Some(letter)) = (
        disk_free_percent,
        drive_letter.and_then(normalize_drive_letter),
    ) {
        volumes.push(SaudeAmostraVolume {
            letra: letter,
            livre_percent: Some(free.clamp(0.0, 100.0)),
        });
    }
    SaudeAmostra {
        at: at.to_owned(),
        cpu_temp_c: None,
        gpu_temp_c: None,
        ram_used_percent: Some(ram_used_percent.clamp(0.0, 100.0)),
        discos: vec![SaudeAmostraDisco {
            id: HEALTH_DRIVE_ID.to_owned(),
            saude: SaudeNivel::Desconhecido,
            desgaste: None,
            temperatura_c: None,
            volumes,
        }],
    }
}

/// Insere a amostra no histórico e aplica os limites/ordenacão do schema
/// (500 amostras, 30 dias, deduplicação por `at`, mais recente primeiro).
pub fn merge_health_history(
    existing: &[SaudeAmostra],
    sample: &SaudeAmostra,
    now_ms_value: i64,
) -> Vec<SaudeAmostra> {
    let mut items: Vec<Value> = Vec::with_capacity(existing.len() + 1);
    items.push(serde_json::to_value(sample).unwrap_or(Value::Null));
    for entry in existing {
        items.push(serde_json::to_value(entry).unwrap_or(Value::Null));
    }
    normalize_saude_history(&Value::Array(items), now_ms_value)
}

/// Snapshot da saúde a partir de uma amostra já coletada (puro).
pub fn build_health_snapshot(
    hw: &HwmonSnapshot,
    sample: SaudeAmostra,
    history_count: usize,
) -> HealthSnapshot {
    HealthSnapshot {
        at: sample.at.clone(),
        cpu_usage_percent: hw.cpu_usage_percent,
        ram_used_percent: hw.ram_used_percent,
        system_disk_free_percent: hw.system_disk_free_percent,
        sample,
        history_count,
    }
}

/// Persiste o histórico normalizado; falha de store não derruba a coleta.
fn persist_history(store: &ConfigStore, history: &[SaudeAmostra]) -> Result<usize, String> {
    let value = serde_json::to_value(history)
        .map_err(|_| "Não foi possível serializar o histórico de saúde.".to_owned())?;
    let entries: Vec<Value> = value
        .as_array()
        .map(|array| array.to_vec())
        .unwrap_or_default();
    if store
        .set_key(ConfigKey::SaudeHistory, &Value::Array(entries))
        .is_err()
    {
        logger::warn(
            "system",
            "saude: não foi possível salvar o histórico no store",
        );
        return Err("Não foi possível salvar o histórico de saúde.".to_owned());
    }
    Ok(history.len())
}

/// Coleta uma amostra agregada, atualiza o histórico no store e devolve o snapshot.
pub fn collect_health(store: &ConfigStore) -> HealthSnapshot {
    let hw = collect_hwmon_snapshot();
    record_health_snapshot(store, &hw)
}

/// Registra a saúde a partir de uma amostra de hardware já coletada (usado
/// pelo IPC depois do `spawn_blocking` da coleta pesada).
pub fn record_health_snapshot(store: &ConfigStore, hw: &HwmonSnapshot) -> HealthSnapshot {
    let drive_letter = std::env::var("SystemDrive").ok();
    let at = now_iso();
    let sample = build_health_sample(
        &at,
        hw.ram_used_percent,
        hw.system_disk_free_percent,
        drive_letter.as_deref(),
    );
    let existing = store.snapshot().saude_history;
    let merged = merge_health_history(&existing, &sample, now_ms());
    let history_count = match persist_history(store, &merged) {
        Ok(count) => count,
        Err(_) => merged.len(),
    };
    logger::info(
        "system",
        &format!("saude: amostra coletada ({} no histórico)", history_count),
    );
    build_health_snapshot(hw, sample, history_count)
}

/// Histórico atual de saúde (mais recente primeiro, normalizado pelo store).
pub fn health_history(store: &ConfigStore) -> Vec<SaudeAmostra> {
    store.snapshot().saude_history
}

// Testes co-localizados (letra de volume, amostra, merge/limites e persistência).
#[cfg(test)]
#[path = "health.test.rs"]
mod tests;
