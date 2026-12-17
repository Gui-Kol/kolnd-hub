//! Desinstalação do Kloud Games e do Kolnd Hub (Task 16).
//!
//! Mesmo desenho do Electron (`kolnd-hub/src/main/uninstall/*`):
//! - `detection`: leitura tolerante do registro/serviço/executável e tabela
//!   pura de códigos do msiexec — nada aqui apaga arquivo nem eleva;
//! - `kloud`: MSI per-machine (`msiexec /x {ProductCode} /qn /norestart`)
//!   elevado por um único UAC via PowerShell `-Verb RunAs` + `-EncodedCommand`
//!   (nunca um `.ps1` em pasta gravável pelo usuário), encerramento do
//!   `KLOUD_GAMES.exe` em duas tentativas, limpeza de `config\` e das pastas
//!   por usuário e laudo pós-desinstalação;
//! - `hub`: resolve o desinstalador (NSIS/MSI) ANTES de qualquer destruição,
//!   roda o fluxo do Kloud Games, inicia o desinstalador desanexado e só
//!   então apaga (wipe opcional) `%APPDATA%\kolnd-hub` e `%APPDATA%\absolem`;
//! - `backup`: cópia opcional de `%APPDATA%\kolnd-hub` antes do wipe;
//! - `wipe`: apagamento item a item, tolerante a falhas individuais e com
//!   trava de nome de pasta (nunca apaga fora dos nomes esperados).
//!
//! Toda ação destrutiva exige confirmação digitada (`KLOUD_GAMES` ou
//! `Kolnd Hub`, case-insensitive) e roda sob o `IpcFlowState` (bandeja, X da
//! janela e `app:shutdown` inertes). Nenhum dado sai da máquina.

#![allow(dead_code)]

pub mod backup;
pub mod detection;
pub mod hub;
pub mod kloud;
pub mod wipe;

use crate::ipc::validation::{ValidationError, ValidationFailure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

/// Nome da imagem do processo do Kloud Games.
pub const KLOUD_PROCESS_NAME: &str = "KLOUD_GAMES.exe";
/// Nome do serviço per-machine do Kloud Games.
pub const KLOUD_SERVICE_NAME: &str = "KLOUD_GAMESsvc";
/// Pasta temporária do Kloud Games em `%TEMP%`.
pub const KLOUD_TEMP_DIR_NAME: &str = "KLOUD_GAMES";
/// Frase de confirmação digitada para desinstalar o Kloud Games.
pub const KLOUD_CONFIRMATION_PHRASE: &str = "KLOUD_GAMES";
/// Frase de confirmação digitada para desinstalar o Kolnd Hub.
pub const HUB_CONFIRMATION_PHRASE: &str = "Kolnd Hub";
/// Nome do log de desinstalação do Kloud Games (dentro de `logs\`).
pub const KLOUD_UNINSTALL_LOG_FILE: &str = "kloud-games-uninstall.log";

/// Status de um evento de progresso (mesmo contrato do Electron).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProgressStatus {
    Running,
    Done,
    Error,
}

/// Evento `uninstall:progress` (`{ stepId, status, progress, message? }`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallProgress {
    pub step_id: String,
    pub status: ProgressStatus,
    pub progress: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl UninstallProgress {
    pub fn new(step_id: &str, status: ProgressStatus, progress: u8, message: Option<&str>) -> Self {
        Self {
            step_id: step_id.to_owned(),
            status,
            progress: progress.min(100),
            message: message.map(str::to_owned),
        }
    }
}

/// Destino de eventos de progresso/log do fluxo (IPC implementa emitindo
/// eventos Tauri; testes usam um coletor em memória).
pub trait ProgressSink {
    fn progress(&mut self, event: UninstallProgress);
    fn log(&mut self, line: &str);
}

/// Emite um evento de progresso já normalizado (clamp 0–100).
pub fn emit_progress(
    sink: &mut dyn ProgressSink,
    step_id: &str,
    status: ProgressStatus,
    progress: u8,
    message: Option<&str>,
) {
    sink.progress(UninstallProgress::new(step_id, status, progress, message));
}

/// Faixa de progresso usada pelo wipe item a item.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WipeProgressSpec {
    pub step_id: &'static str,
    pub start: u8,
    pub end: u8,
}

/// Erro individual de um item durante o wipe.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HubWipeItemError {
    pub item: String,
    pub error: String,
}

/// Resultado item a item de uma varredura/apagamento de pasta.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HubWipeResult {
    pub inventory: Vec<String>,
    pub deleted: Vec<String>,
    pub errors: Vec<HubWipeItemError>,
}

/// Laudo pós-desinstalação do Kloud Games (`uninstallVerify.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KloudGamesUninstallReport {
    pub exe_gone: bool,
    pub service_gone: bool,
    pub registry_gone: bool,
    pub shortcuts_gone: bool,
    pub temp_cleaned: bool,
    pub config_gone: bool,
    pub remaining: Vec<String>,
    pub log_path: String,
}

/// Relatório completo de uma desinstalação (Kloud Games ou etapa do Hub).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallReport {
    pub success: bool,
    pub cancelled: bool,
    pub needs_reboot: bool,
    pub remaining: Vec<String>,
    pub log_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub report: Option<KloudGamesUninstallReport>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub msiexec_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orphan_manual: Option<bool>,
}

impl UninstallReport {
    pub fn new(log_path: String) -> Self {
        Self {
            success: false,
            cancelled: false,
            needs_reboot: false,
            remaining: Vec::new(),
            log_path,
            report: None,
            error: None,
            stage: None,
            msiexec_kind: None,
            orphan_manual: None,
        }
    }
}

// ── Confirmação digitada ──────────────────────────────────────────────────

/// `true` quando o texto digitado confere com a frase (case-insensitive,
/// ignorando espaços nas pontas).
pub fn matches_confirmation_phrase(typed: &str, expected: &str) -> bool {
    typed.trim().eq_ignore_ascii_case(expected)
}

/// Valida a frase digitada de uma ação destrutiva. Nunca ecoa o valor
/// recebido na mensagem de erro.
pub fn validate_confirmation_phrase(
    value: &Value,
    field: &'static str,
    expected: &str,
) -> Result<(), ValidationError> {
    let raw = value
        .as_str()
        .ok_or_else(|| ValidationError::invalid_type(field))?;
    if matches_confirmation_phrase(raw, expected) {
        Ok(())
    } else {
        Err(ValidationError {
            field,
            failure: ValidationFailure::InvalidFormat,
            message: format!("digite {expected} para confirmar"),
        })
    }
}

// ── Caminhos e log local ──────────────────────────────────────────────────

/// `%APPDATA%` (best-effort; `None` sem a variável ou vazia).
pub fn default_appdata_dir() -> Option<PathBuf> {
    let value = std::env::var_os("APPDATA")?;
    if value.is_empty() {
        return None;
    }
    Some(PathBuf::from(value))
}

/// Pasta de dados do Hub em `%APPDATA%`.
pub fn kolnd_hub_data_dir_in(appdata: &Path) -> PathBuf {
    appdata.join("kolnd-hub")
}

/// Pasta de dados do Absolem em `%APPDATA%`.
pub fn absolem_data_dir_in(appdata: &Path) -> PathBuf {
    appdata.join("absolem")
}

/// Pasta de logs do Hub em `%APPDATA%\kolnd-hub\logs`.
pub fn hub_logs_dir_in(appdata: &Path) -> PathBuf {
    kolnd_hub_data_dir_in(appdata).join("logs")
}

/// Log de desinstalação do Kloud Games (`...\logs\kloud-games-uninstall.log`).
pub fn kloud_uninstall_log_path_in(appdata: &Path) -> PathBuf {
    hub_logs_dir_in(appdata).join(KLOUD_UNINSTALL_LOG_FILE)
}

/// Caminho padrão do log de desinstalação (best-effort).
pub fn default_kloud_uninstall_log_path() -> Option<PathBuf> {
    default_appdata_dir().map(|appdata| kloud_uninstall_log_path_in(&appdata))
}

/// Acrescenta uma entrada carimbada ao log de desinstalação. Best-effort:
/// nunca lança e nunca derruba o fluxo.
pub fn append_uninstall_log_in(path: &Path, entry: &str) -> bool {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            let _ = fs::create_dir_all(parent);
        }
    }
    let stamp = crate::system::now_iso();
    let line = format!("[{stamp}] {entry}\n");
    match OpenOptions::new().create(true).append(true).open(path) {
        Ok(mut file) => file.write_all(line.as_bytes()).is_ok(),
        Err(_) => false,
    }
}

/// Acrescenta ao log padrão de desinstalação (best-effort; sem `%APPDATA%`,
/// apenas registra no logger local).
pub fn append_uninstall_log(entry: &str) {
    match default_kloud_uninstall_log_path() {
        Some(path) => {
            if !append_uninstall_log_in(&path, entry) {
                crate::logger::warn("uninstall", "falha ao gravar o log de desinstalação");
            }
        }
        None => crate::logger::warn(
            "uninstall",
            "APPDATA indisponível; entrada do log de desinstalação descartada",
        ),
    }
}

impl std::fmt::Display for HubWipeItemError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.item, self.error)
    }
}

#[cfg(test)]
#[path = "mod.test.rs"]
mod tests;
