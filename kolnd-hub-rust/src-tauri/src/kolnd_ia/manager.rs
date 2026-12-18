//! Gerenciador de sessão única do terminal Kolnd-IA (Task 23).

use crate::kolnd_ia::bridge::{
    default_working_dir, find_opencode_in_path, opencode_command_for_path, startup_script_for,
    ByteRing, KolndIaDataPayload, KolndIaExitPayload, KolndIaLogEntry, KolndIaLogLevel,
    KolndIaSnapshot, KolndIaStatus, KolndIaStatusPayload, RingBuffer, Utf8StreamDecoder,
    DEFAULT_COLS, DEFAULT_ROWS, LOG_RING_CAPACITY, MAX_COLS, MAX_ROWS, MIN_COLS, MIN_ROWS,
    MSG_NOT_RUNNING, MSG_OPENCODE_MISSING, MSG_OPENCODE_READY, MSG_RESIZE_FAILED,
    MSG_SESSION_ENDED, MSG_START_FAILED, MSG_WRITE_FAILED, OUTPUT_RING_MAX_BYTES, TERMINAL_SCOPE,
};
use crate::kolnd_ia::history::KolndIaHistory;
use crate::kolnd_ia::prefs::{resolve_working_dir, terminal_env_overrides, KolndIaPrefsState};
use crate::kolnd_ia::pty::{self, ExitCallback, OutputCallback, PtySpawnOptions};
use crate::kolnd_ia::{EVENT_DATA, EVENT_EXIT, EVENT_LOG, EVENT_STATUS};
use serde::Serialize;
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{AppHandle, Emitter, Manager};

/// Erros da sessão do terminal (virão de erros de IPC com mensagem fixa).
#[derive(Debug, thiserror::Error)]
pub enum KolndIaError {
    #[error("falha ao iniciar o terminal: {0}")]
    Spawn(#[from] pty::PtyError),
    #[error("o terminal não está em execução")]
    NotRunning,
    #[error("falha ao enviar entrada para o terminal")]
    Write,
    #[error("falha ao redimensionar o terminal")]
    Resize,
}

/// Fila de escrita da entrada do PTY + ring buffers de log/saída + histórico.
struct Inner {
    session: Option<pty::PtySession>,
    status: KolndIaStatus,
    cols: u16,
    rows: u16,
    pid: Option<u32>,
    opencode_available: Option<bool>,
    message: Option<String>,
    logs: RingBuffer<KolndIaLogEntry>,
    output: ByteRing,
    generation: u64,
    history: KolndIaHistory,
}

impl Inner {
    fn new(history: KolndIaHistory) -> Self {
        Self {
            session: None,
            status: KolndIaStatus::Stopped,
            cols: DEFAULT_COLS,
            rows: DEFAULT_ROWS,
            pid: None,
            opencode_available: None,
            message: None,
            logs: RingBuffer::new(LOG_RING_CAPACITY),
            output: ByteRing::new(OUTPUT_RING_MAX_BYTES),
            generation: 0,
            history,
        }
    }

    fn snapshot(&self) -> KolndIaSnapshot {
        KolndIaSnapshot {
            status: self.status,
            cols: self.cols,
            rows: self.rows,
            pid: self.pid,
            opencode_available: self.opencode_available,
            message: self.message.clone(),
            logs: self.logs.snapshot(),
            output: self.output.to_lossy_string(),
        }
    }
}

/// Estado compartilhado do Kolnd-IA gerenciado pelo Tauri (`app.manage`).
#[derive(Clone)]
pub struct KolndIaManager {
    shared: Arc<Mutex<Inner>>,
}

impl Default for KolndIaManager {
    fn default() -> Self {
        Self::new()
    }
}

impl KolndIaManager {
    /// Gerenciador com o histórico padrão em `%APPDATA%\kolnd-hub\kolnd-ia\logs`
    /// (a thread de escrita só nasce no primeiro registro).
    pub fn new() -> Self {
        Self::with_history(KolndIaHistory::open_default())
    }

    /// Gerenciador com um serviço de histórico específico (testes/injeção).
    pub fn with_history(history: KolndIaHistory) -> Self {
        Self {
            shared: Arc::new(Mutex::new(Inner::new(history))),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        lock_inner(&self.shared)
    }

    fn history(&self) -> KolndIaHistory {
        self.lock().history.clone()
    }

    /// Inicia (ou devolve a sessão viva de) o terminal PowerShell com PTY real.
    ///
    /// Idempotente enquanto houver sessão viva; se a sessão anterior já
    /// terminou, encerra o handle antigo e cria outra. O PowerShell já nasce
    /// executando a OpenCode (`-NoExit -EncodedCommand`, usando `opencode.cmd`
    /// por padrão). Se a OpenCode não estiver no `PATH`, o PowerShell continua
    /// utilizável e o estado vira `error` com mensagem amigável.
    pub fn start(
        &self,
        app: &AppHandle,
        cols: u16,
        rows: u16,
    ) -> Result<KolndIaSnapshot, KolndIaError> {
        let cols = cols.clamp(MIN_COLS, MAX_COLS);
        let rows = rows.clamp(MIN_ROWS, MAX_ROWS);

        let (generation, stale) = {
            let mut inner = self.lock();
            if inner.session.is_some() && inner.status.is_live() {
                return Ok(inner.snapshot());
            }
            let stale = inner.session.take();
            inner.generation = inner.generation.wrapping_add(1);
            inner.cols = cols;
            inner.rows = rows;
            inner.pid = None;
            inner.opencode_available = None;
            inner.message = None;
            inner.output.clear();
            inner.status = KolndIaStatus::Starting;
            (inner.generation, stale)
        };
        // Encerra sessão antiga fora do lock (o Drop faz join das threads e os
        // callbacks da geração antiga são ignorados).
        drop(stale);

        emit_event(
            app,
            EVENT_STATUS,
            &KolndIaStatusPayload {
                status: KolndIaStatus::Starting,
                message: None,
                pid: None,
                opencode_available: None,
            },
        );
        record_log(
            &self.shared,
            app,
            generation,
            KolndIaLogLevel::Info,
            "Iniciando terminal PowerShell (ConPTY) com OpenCode.",
        );

        // Pasta de trabalho e preferências de início (API/código): a pasta
        // configurada vence quando ainda for um diretório válido; senão volta
        // para `%USERPROFILE%` com aviso amigável.
        let (configured_cwd, configured_api, configured_startup) =
            match app.try_state::<KolndIaPrefsState>() {
                Some(state) => (
                    state.configured_cwd(),
                    state.configured_opencode_api(),
                    state.configured_startup_command(),
                ),
                None => (None, None, None),
            };
        let resolved_cwd = resolve_working_dir(configured_cwd.as_deref(), default_working_dir());
        if let Some(warning) = resolved_cwd.warning {
            record_log(
                &self.shared,
                app,
                generation,
                KolndIaLogLevel::Warn,
                warning,
            );
        }
        if configured_api.is_some() {
            record_log(
                &self.shared,
                app,
                generation,
                KolndIaLogLevel::Info,
                "API/configuração do OpenCode será aplicada ao iniciar.",
            );
        }
        if configured_startup.is_some() {
            record_log(
                &self.shared,
                app,
                generation,
                KolndIaLogLevel::Info,
                "Código de início configurado será executado no terminal.",
            );
        }

        let opencode_path = find_opencode_in_path();
        let opencode_available = opencode_path.is_some();
        let opencode_command = opencode_path.as_deref().map(opencode_command_for_path);
        let api_configured = configured_api.is_some();
        let startup_script = startup_script_for(
            opencode_command.as_deref(),
            configured_startup.as_deref(),
            api_configured,
        );
        let env_overrides = terminal_env_overrides(configured_api.as_deref());
        let options = PtySpawnOptions {
            cols,
            rows,
            cwd: resolved_cwd.path,
            env_overrides,
            startup_script,
        };
        let decoder = Arc::new(Mutex::new(Utf8StreamDecoder::new()));
        let history = self.history();

        let decoder_output = Arc::clone(&decoder);
        let shared_output = Arc::clone(&self.shared);
        let app_output = app.clone();
        let history_output = history.clone();
        let on_output: OutputCallback = Box::new(move |bytes: &[u8]| {
            let text = {
                let mut guard = decoder_output
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                guard.push(bytes)
            };
            if text.is_empty() {
                return;
            }
            let accepted = {
                let mut inner = lock_inner(&shared_output);
                if inner.generation != generation {
                    false
                } else {
                    inner.output.push_bytes(text.as_bytes());
                    true
                }
            };
            if accepted {
                // Histórico em disco: só a saída do PTY (nunca a entrada).
                history_output.record_output(&text);
                emit_event(&app_output, EVENT_DATA, &KolndIaDataPayload { data: text });
            }
        });

        let decoder_exit = Arc::clone(&decoder);
        let shared_exit = Arc::clone(&self.shared);
        let app_exit = app.clone();
        let history_exit = history.clone();
        let on_exit: ExitCallback = Box::new(move |code: Option<i32>| {
            let trailing = {
                let mut guard = decoder_exit
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                guard.finish()
            };
            if !trailing.is_empty() {
                let accepted = {
                    let mut inner = lock_inner(&shared_exit);
                    if inner.generation != generation {
                        false
                    } else {
                        inner.output.push_bytes(trailing.as_bytes());
                        true
                    }
                };
                if accepted {
                    history_exit.record_output(&trailing);
                    emit_event(
                        &app_exit,
                        EVENT_DATA,
                        &KolndIaDataPayload { data: trailing },
                    );
                }
            }

            let log_message = match code {
                Some(code) => format!("Processo do terminal encerrado (código {code})."),
                None => "Processo do terminal encerrado.".to_owned(),
            };
            let status_message = match code {
                Some(code) => format!("Processo encerrado (código {code})."),
                None => MSG_SESSION_ENDED.to_owned(),
            };
            let (entry, payload) = {
                let mut inner = lock_inner(&shared_exit);
                if inner.generation != generation {
                    return;
                }
                inner.status = KolndIaStatus::Stopped;
                inner.pid = None;
                inner.message = Some(status_message.clone());
                let entry = KolndIaLogEntry::new(KolndIaLogLevel::Info, log_message.clone());
                inner.logs.push(entry.clone());
                let payload = KolndIaStatusPayload {
                    status: KolndIaStatus::Stopped,
                    message: Some(status_message),
                    pid: None,
                    opencode_available: inner.opencode_available,
                };
                (entry, payload)
            };
            history_exit.record_system(&entry);
            crate::logger::info(TERMINAL_SCOPE, &log_message);
            emit_event(&app_exit, EVENT_LOG, &entry);
            emit_event(&app_exit, EVENT_STATUS, &payload);
            emit_event(&app_exit, EVENT_EXIT, &KolndIaExitPayload { code });
        });

        let session = match pty::spawn(options, on_output, on_exit) {
            Ok(session) => session,
            Err(err) => {
                let message = format!("{MSG_START_FAILED} ({err}).");
                {
                    let mut inner = self.lock();
                    if inner.generation == generation {
                        inner.status = KolndIaStatus::Error;
                        inner.pid = None;
                        inner.opencode_available = None;
                        inner.message = Some(MSG_START_FAILED.to_owned());
                    }
                }
                record_log(
                    &self.shared,
                    app,
                    generation,
                    KolndIaLogLevel::Error,
                    &message,
                );
                emit_event(
                    app,
                    EVENT_STATUS,
                    &KolndIaStatusPayload {
                        status: KolndIaStatus::Error,
                        message: Some(MSG_START_FAILED.to_owned()),
                        pid: None,
                        opencode_available: None,
                    },
                );
                return Err(KolndIaError::Spawn(err));
            }
        };

        let pid = session.pid();

        let (status, message, initial_level, initial_log) = if opencode_available {
            (
                KolndIaStatus::Ready,
                None,
                KolndIaLogLevel::Info,
                MSG_OPENCODE_READY,
            )
        } else {
            (
                KolndIaStatus::Error,
                Some(MSG_OPENCODE_MISSING.to_owned()),
                KolndIaLogLevel::Warn,
                MSG_OPENCODE_MISSING,
            )
        };
        let status_payload = KolndIaStatusPayload {
            status,
            message: message.clone(),
            pid: Some(pid),
            opencode_available: Some(opencode_available),
        };

        let mut session = Some(session);
        let stored = {
            let mut inner = self.lock();
            if inner.generation == generation {
                inner.session = session.take();
                inner.status = status;
                inner.pid = Some(pid);
                inner.opencode_available = Some(opencode_available);
                inner.message = message;
                true
            } else {
                false
            }
        };
        if !stored {
            // Um stop concorrente invalidou esta sessão: encerra sem deixar
            // processo órfão e devolve o snapshot do estado atual.
            drop(session);
            return Ok(self.snapshot());
        }

        crate::logger::info(
            TERMINAL_SCOPE,
            &format!("Terminal PowerShell/OpenCode iniciado via ConPTY (PID {pid})."),
        );
        record_log(&self.shared, app, generation, initial_level, initial_log);
        emit_event(app, EVENT_STATUS, &status_payload);
        Ok(self.snapshot())
    }

    /// Envia entrada do renderer para o stdin do PTY. O conteúdo nunca é logado.
    pub fn write(&self, data: &str) -> Result<(), KolndIaError> {
        if data.is_empty() {
            return Ok(());
        }
        let inner = self.lock();
        if inner.status == KolndIaStatus::Stopped {
            return Err(KolndIaError::NotRunning);
        }
        let session = inner.session.as_ref().ok_or(KolndIaError::NotRunning)?;
        session
            .write(data.as_bytes())
            .map_err(|_| KolndIaError::Write)
    }

    /// Redimensiona o terminal (colunas × linhas). Antes de iniciar, só guarda a
    /// dimensão desejada para o próximo `start`.
    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), KolndIaError> {
        let cols = cols.clamp(MIN_COLS, MAX_COLS);
        let rows = rows.clamp(MIN_ROWS, MAX_ROWS);
        let mut inner = self.lock();
        let live = inner.status != KolndIaStatus::Stopped;
        if live {
            if let Some(session) = inner.session.as_ref() {
                session
                    .resize(cols, rows)
                    .map_err(|_| KolndIaError::Resize)?;
            }
        }
        inner.cols = cols;
        inner.rows = rows;
        Ok(())
    }

    /// Encerra a sessão ativa (e a árvore do processo) de forma limpa. Idempotente.
    pub fn stop(&self, app: &AppHandle) -> KolndIaSnapshot {
        let history = self.history();
        let (stale, emitted) = {
            let mut inner = self.lock();
            inner.generation = inner.generation.wrapping_add(1);
            let stale = inner.session.take();
            let emitted = if inner.status.is_live() {
                inner.status = KolndIaStatus::Stopped;
                inner.pid = None;
                inner.message = Some(MSG_SESSION_ENDED.to_owned());
                let entry =
                    KolndIaLogEntry::new(KolndIaLogLevel::Info, "Sessão do terminal encerrada.");
                inner.logs.push(entry.clone());
                let payload = KolndIaStatusPayload {
                    status: KolndIaStatus::Stopped,
                    message: Some(MSG_SESSION_ENDED.to_owned()),
                    pid: None,
                    opencode_available: inner.opencode_available,
                };
                Some((entry, payload))
            } else {
                None
            };
            (stale, emitted)
        };

        // Fecha processo/threads fora do lock antes de avisar a UI.
        if let Some(session) = stale {
            drop(session);
        }
        if let Some((entry, payload)) = emitted {
            history.record_system(&entry);
            crate::logger::info(TERMINAL_SCOPE, "Sessão do terminal encerrada.");
            emit_event(app, EVENT_LOG, &entry);
            emit_event(app, EVENT_STATUS, &payload);
            emit_event(app, EVENT_EXIT, &KolndIaExitPayload { code: None });
        }
        self.snapshot()
    }

    /// Snapshot atual (inclui logs em ring buffer e saída recente para replay).
    pub fn snapshot(&self) -> KolndIaSnapshot {
        self.lock().snapshot()
    }

    /// Encerramento no shutdown do Hub: sem eventos, garante que nenhum
    /// processo do terminal fique órfão e drena o histórico em disco.
    pub fn shutdown(&self) {
        let history = self.history();
        let stale = {
            let mut inner = self.lock();
            inner.generation = inner.generation.wrapping_add(1);
            let stale = inner.session.take();
            if inner.status.is_live() {
                inner.status = KolndIaStatus::Stopped;
                inner.pid = None;
            }
            stale
        };
        if let Some(session) = stale {
            drop(session);
        }
        history.flush();
    }

    /// Entradas recentes do histórico em memória (ring buffer do histórico).
    pub fn recent_history(&self) -> Vec<crate::kolnd_ia::history::HistoryRecord> {
        self.lock().history.recent()
    }
}

impl Drop for KolndIaManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn lock_inner(shared: &Arc<Mutex<Inner>>) -> MutexGuard<'_, Inner> {
    shared
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn emit_event<T>(app: &AppHandle, event: &str, payload: &T)
where
    T: Serialize + Clone,
{
    if let Err(err) = app.emit_to(crate::window::MAIN_WINDOW_LABEL, event, payload.clone()) {
        crate::logger::debug(
            TERMINAL_SCOPE,
            &format!("falha ao emitir evento {event}: {err}"),
        );
    }
}

fn record_log(
    shared: &Arc<Mutex<Inner>>,
    app: &AppHandle,
    generation: u64,
    level: KolndIaLogLevel,
    message: &str,
) {
    let entry = KolndIaLogEntry::new(level, message);
    let history = {
        let mut inner = lock_inner(shared);
        if inner.generation != generation {
            return;
        }
        inner.logs.push(entry.clone());
        inner.history.clone()
    };
    history.record_system(&entry);
    match level {
        KolndIaLogLevel::Info => crate::logger::info(TERMINAL_SCOPE, message),
        KolndIaLogLevel::Warn => crate::logger::warn(TERMINAL_SCOPE, message),
        KolndIaLogLevel::Error => crate::logger::error(TERMINAL_SCOPE, message),
    }
    emit_event(app, EVENT_LOG, &entry);
}

/// Mensagens amigáveis dos erros de sessão para o IPC (nunca ecoam valores).
pub fn error_message(error: &KolndIaError) -> &'static str {
    match error {
        KolndIaError::Spawn(_) => MSG_START_FAILED,
        KolndIaError::NotRunning => MSG_NOT_RUNNING,
        KolndIaError::Write => MSG_WRITE_FAILED,
        KolndIaError::Resize => MSG_RESIZE_FAILED,
    }
}

#[cfg(test)]
#[path = "manager.test.rs"]
mod tests;
