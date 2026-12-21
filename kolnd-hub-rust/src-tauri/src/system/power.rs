//! Desligamento programado do PC (aba V��deo e energia em Meu PC).
//!
//! O timer Ǹ do pr��prio Windows: o backend s�� chama `shutdown.exe` (sem shell)
//! e persiste a deadline localmente para a UI mostrar a contagem. O agendamento
//! continua valendo com o Hub fechado. O comando nunca vem livre do renderer:
//! o IPC aceita apenas o nǜmero inteiro de minutos (1..=1440) e o backend monta
//! `/s /t <segundos> /c <texto fixo>`. Nada sai da mǭquina.

#![allow(dead_code)]

use crate::ipc::validation::ValidationError;
use crate::logger;
use crate::system::now_ms;
use crate::system::process::run_process_str;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::Write as IoWrite;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

pub const MIN_SHUTDOWN_MINUTES: u32 = 1;
pub const MAX_SHUTDOWN_MINUTES: u32 = 1440;
pub const SHUTDOWN_TIMEOUT_MS: u64 = 10_000;
pub const SHUTDOWN_EXE: &str = "shutdown.exe";
pub const SHUTDOWN_COMMENT: &str = "Desligamento programado pelo Kolnd Hub";
/// `shutdown.exe` retorna 1116 quando nǜo hǡ desligamento em andamento.
pub const RC_NO_SHUTDOWN: i32 = 1116;
/// 1190: jǡ existe um desligamento agendado que o `/a` nǜo conseguiu limpar.
pub const RC_ALREADY_SCHEDULED: i32 = 1190;

pub const MSG_INVALID_MINUTES: &str = "Escolha um tempo entre 1 minuto e 24 horas.";
pub const MSG_ALREADY_SCHEDULED: &str =
    "Jǡ existe um desligamento agendado no Windows. Cancele-o e tente novamente.";
pub const MSG_SCHEDULE_FAILED: &str = "Nǜo foi poss��vel agendar o desligamento. Tente novamente.";
pub const MSG_CANCEL_FAILED: &str = "Nǜo foi poss��vel cancelar o desligamento. Tente novamente.";

/// Estado exposto �� UI (tempo restante derivado da deadline persistida).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerScheduleStatus {
    pub active: bool,
    /// Epoch em milissegundos em que o Windows vai desligar (`None` inativo).
    pub shutdown_at: Option<i64>,
    /// Segundos restantes arredondados para cima (`None` inativo).
    pub seconds_remaining: Option<i64>,
}

impl PowerScheduleStatus {
    pub fn inactive() -> Self {
        Self {
            active: false,
            shutdown_at: None,
            seconds_remaining: None,
        }
    }
}

/// Resultado de agendar/cancelar (mesmo contrato do Electron).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerActionResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub status: PowerScheduleStatus,
}

impl PowerActionResult {
    pub fn ok(status: PowerScheduleStatus) -> Self {
        Self {
            ok: true,
            error: None,
            status,
        }
    }

    pub fn fail(error: &str, status: PowerScheduleStatus) -> Self {
        Self {
            ok: false,
            error: Some(error.to_owned()),
            status,
        }
    }
}

/// Valida o argumento `minutes` do IPC: inteiro estrito entre 1 e 1440.
pub fn validate_shutdown_minutes(value: Option<&Value>) -> Result<u32, ValidationError> {
    let Some(value) = value else {
        return Err(ValidationError::invalid_type("minutes"));
    };
    let Some(number) = value.as_f64().filter(|number| number.is_finite()) else {
        return Err(ValidationError::invalid_type("minutes"));
    };
    if number.fract() != 0.0
        || number < f64::from(MIN_SHUTDOWN_MINUTES)
        || number > f64::from(MAX_SHUTDOWN_MINUTES)
    {
        return Err(ValidationError {
            field: "minutes",
            failure: crate::ipc::validation::ValidationFailure::InvalidFormat,
            message: format!(
                "fora da faixa permitida ({MIN_SHUTDOWN_MINUTES} a {MAX_SHUTDOWN_MINUTES})"
            ),
        });
    }
    Ok(number as u32)
}

/// Segundos atǸ a deadline, arredondados para cima e nunca negativos.
pub fn remaining_seconds(shutdown_at: Option<i64>, now_ms: i64) -> Option<i64> {
    let deadline = shutdown_at?;
    if deadline <= now_ms {
        return Some(0);
    }
    Some(((deadline - now_ms) + 999) / 1000)
}

/// Caminho padrǜo `%APPDATA%\kolnd-hub\system\power.json`.
pub fn default_power_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(
        Path::new(&appdata)
            .join("kolnd-hub")
            .join("system")
            .join("power.json"),
    )
}

fn load_deadline(path: &Path) -> Option<i64> {
    let text = fs::read_to_string(path).ok()?;
    let parsed: Value = serde_json::from_str(&text).ok()?;
    parsed
        .get("shutdownAt")
        .and_then(Value::as_i64)
        .filter(|value| *value > 0)
}

fn save_deadline(path: &Path, deadline: Option<i64>) -> Result<(), ()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|_| ())?;
    }
    let payload = serde_json::json!({ "shutdownAt": deadline });
    let content = serde_json::to_vec_pretty(&payload).map_err(|_| ())?;
    let tmp_name = match path.file_name().and_then(|name| name.to_str()) {
        Some(name) => format!("{name}.tmp-{}", std::process::id()),
        None => format!(".kolnd-power.tmp-{}", std::process::id()),
    };
    let tmp_path = path.with_file_name(tmp_name);
    let result = (|| -> Result<(), ()> {
        let mut file = fs::File::create(&tmp_path).map_err(|_| ())?;
        file.write_all(&content).map_err(|_| ())?;
        file.flush().map_err(|_| ())?;
        file.sync_all().map_err(|_| ())?;
        drop(file);
        fs::rename(&tmp_path, path).map_err(|_| ())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    result
}

/// Estado compartilhado do agendamento (deadline em memǭria + espelho em disco).
#[derive(Debug)]
pub struct PowerScheduleState {
    path: Option<PathBuf>,
    deadline: Mutex<Option<i64>>,
}

impl PowerScheduleState {
    pub fn at(path: Option<PathBuf>) -> Self {
        let deadline = path.as_deref().and_then(load_deadline);
        Self {
            path,
            deadline: Mutex::new(deadline),
        }
    }

    pub fn open_default() -> Self {
        Self::at(default_power_path())
    }

    pub fn in_memory() -> Self {
        Self::at(None)
    }

    fn lock(&self) -> MutexGuard<'_, Option<i64>> {
        self.deadline
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn deadline(&self) -> Option<i64> {
        *self.lock()
    }

    fn set_deadline(&self, deadline: Option<i64>) {
        {
            let mut guard = self.lock();
            *guard = deadline;
        }
        if let Some(path) = self.path.as_deref() {
            if save_deadline(path, deadline).is_err() {
                // O Windows jǡ aceitou o comando; a deadline em memǭria segue
                // valendo para a UI. Apenas registra o problema local.
                logger::warn(
                    "power",
                    "falha ao salvar o estado do desligamento programado",
                );
            }
        }
    }

    /// Status atual; deadline expirada Ǹ limpa e tratada como inativa.
    pub fn status(&self, now_ms: i64) -> PowerScheduleStatus {
        let Some(deadline) = self.deadline() else {
            return PowerScheduleStatus::inactive();
        };
        let seconds = remaining_seconds(Some(deadline), now_ms).unwrap_or(0);
        if seconds <= 0 {
            self.set_deadline(None);
            logger::info("power", "deadline expirada: estado do desligamento limpo");
            return PowerScheduleStatus::inactive();
        }
        PowerScheduleStatus {
            active: true,
            shutdown_at: Some(deadline),
            seconds_remaining: Some(seconds),
        }
    }

    /// Agenda usando um executor injetǡvel (testes nunca tocam no Windows).
    pub fn schedule_with<F>(&self, minutes: u32, now_ms: i64, runner: &mut F) -> PowerActionResult
    where
        F: FnMut(&[&str]) -> i32,
    {
        if self.deadline().is_some() {
            let cancel_rc = runner(&["/a"]);
            if cancel_rc != 0 && cancel_rc != RC_NO_SHUTDOWN {
                logger::warn(
                    "power",
                    &format!("nǜo foi poss��vel descartar o agendamento anterior (rc {cancel_rc})"),
                );
            }
        }
        let seconds = i64::from(minutes) * 60;
        let seconds_text = seconds.to_string();
        let rc = runner(&["/s", "/t", &seconds_text, "/c", SHUTDOWN_COMMENT]);
        if rc != 0 {
            logger::warn("power", &format!("shutdown /s recusado (rc {rc})"));
            let error = if rc == RC_ALREADY_SCHEDULED {
                MSG_ALREADY_SCHEDULED
            } else {
                MSG_SCHEDULE_FAILED
            };
            return PowerActionResult::fail(error, self.status(now_ms));
        }
        let shutdown_at = now_ms + seconds * 1000;
        self.set_deadline(Some(shutdown_at));
        logger::info(
            "power",
            &format!("desligamento agendado ({minutes} min, deadline {shutdown_at})"),
        );
        PowerActionResult::ok(self.status(now_ms))
    }

    /// Cancela usando um executor injetǡvel. 1116 conta como "jǡ inativo".
    pub fn cancel_with<F>(&self, now_ms: i64, runner: &mut F) -> PowerActionResult
    where
        F: FnMut(&[&str]) -> i32,
    {
        let rc = runner(&["/a"]);
        if rc != 0 && rc != RC_NO_SHUTDOWN {
            logger::warn("power", &format!("shutdown /a recusado (rc {rc})"));
            return PowerActionResult::fail(MSG_CANCEL_FAILED, self.status(now_ms));
        }
        self.set_deadline(None);
        logger::info(
            "power",
            if rc == RC_NO_SHUTDOWN {
                "cancelamento: nenhum desligamento em andamento"
            } else {
                "desligamento cancelado"
            },
        );
        PowerActionResult::ok(PowerScheduleStatus::inactive())
    }
}

/// Executa `shutdown.exe` de verdade, sem shell e sem janela.
pub fn run_shutdown_command(args: &[&str]) -> i32 {
    let output = run_process_str(SHUTDOWN_EXE, args, SHUTDOWN_TIMEOUT_MS);
    if output.spawn_error || output.timed_out {
        return -1;
    }
    output.code.unwrap_or(-1)
}

/// Agenda o desligamento real em N minutos (chame somente ap��s validação).
pub fn schedule_shutdown(state: &PowerScheduleState, minutes: u32) -> PowerActionResult {
    state.schedule_with(minutes, now_ms(), &mut run_shutdown_command)
}

/// Cancela o desligamento agendado no Windows.
pub fn cancel_shutdown(state: &PowerScheduleState) -> PowerActionResult {
    state.cancel_with(now_ms(), &mut run_shutdown_command)
}

#[cfg(test)]
#[path = "power.test.rs"]
mod tests;
