//! Histórico em disco do terminal Kolnd-IA (Task 24).
//!
//! Decisão de privacidade (confirmada na task): o histórico grava apenas
//! **saída do PTY** (`[OUTPUT]`) e **logs de sistema/ciclo de vida**
//! (`INFO`/`WARN`/`ERROR`), nunca a entrada digitada pelo usuário
//! (`kolnd-ia:input`/`kolnd-ia:write` não passam por aqui). Nada sai da
//! máquina: os arquivos ficam somente em
//! `%APPDATA%\kolnd-hub\kolnd-ia\logs\`.
//!
//! Estrutura:
//! - um arquivo por dia local (`kolnd-ia-AAAA-MM-DD.log`);
//! - rotação por tamanho dentro do dia (`kolnd-ia-AAAA-MM-DD.1.log`,
//!   `.2.log`, ... até `HISTORY_KEEP_BACKUPS` backups);
//! - escrita assíncrona: as chamadas de registro apenas enfileiram a linha
//!   num canal `mpsc` consumido pela thread `kolnd-ia-history`, então o handler
//!   IPC e a leitura do PTY nunca pagam por operações de disco;
//! - ring buffer em memória (`HISTORY_RING_CAPACITY` entradas) para streaming
//!   rápido/replay sem tocar no disco;
//! - falha de disco ou de thread nunca panica nem derruba o app: o ring em
//!   memória continua funcionando e a falha só vira aviso no logger global.

#![allow(dead_code)]

use crate::kolnd_ia::bridge::{KolndIaLogEntry, KolndIaLogLevel, RingBuffer, TERMINAL_SCOPE};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{self, Write as IoWrite};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

/// Tamanho máximo do arquivo ativo do dia antes da rotação (2 MB).
pub const HISTORY_MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// Quantidade de backups por dia mantidos na rotação por tamanho.
pub const HISTORY_KEEP_BACKUPS: u32 = 2;
/// Entradas recentes mantidas em memória (ring buffer) para streaming rápido.
pub const HISTORY_RING_CAPACITY: usize = 1000;
/// Prefixo dos arquivos diários do histórico.
pub const HISTORY_FILE_PREFIX: &str = "kolnd-ia";
/// Extensão dos arquivos diários do histórico.
pub const HISTORY_FILE_EXTENSION: &str = "log";
/// Limite de caracteres de uma linha de saída gravada em disco.
pub const HISTORY_MAX_OUTPUT_CHARS: usize = 4096;
/// Tempo máximo de espera de `flush` em testes/shutdown (proteção contra hang).
const FLUSH_TIMEOUT: Duration = Duration::from_secs(2);

/// Como uma entrada do histórico foi originada.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HistoryRecordKind {
    /// Log de sistema/ciclo de vida (spawn, exit, avisos).
    System,
    /// Saída do PTY (texto sanitizado, sem sequências ANSI).
    Output,
}

/// Entrada do histórico mantida no ring buffer em memória.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryRecord {
    pub timestamp: String,
    pub kind: HistoryRecordKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<KolndIaLogLevel>,
    pub message: String,
}

/// Diretório do histórico a partir de uma raiz de dados do app
/// (`<app_data>\kolnd-hub\kolnd-ia\logs`).
pub fn history_dir_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("kolnd-hub").join("kolnd-ia").join("logs")
}

/// `%APPDATA%\kolnd-hub\kolnd-ia\logs` (best-effort; `None` sem `%APPDATA%`).
pub fn default_history_dir() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(history_dir_in(Path::new(&appdata)))
}

/// Data local atual no formato `AAAA-MM-DD` (chave do arquivo diário).
pub fn current_day_key() -> String {
    crate::usage_log::LocalDateTime::now().date_key()
}

/// Caminho do arquivo diário `kolnd-ia-AAAA-MM-DD.log`.
pub fn history_file_path(dir: &Path, day_key: &str) -> PathBuf {
    dir.join(format!(
        "{HISTORY_FILE_PREFIX}-{day_key}.{HISTORY_FILE_EXTENSION}"
    ))
}

/// `true` quando o nome é um arquivo do histórico do Kolnd-IA (ativo ou backup).
pub fn is_history_file_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix(HISTORY_FILE_PREFIX) else {
        return false;
    };
    let Some(rest) = rest.strip_prefix('-') else {
        return false;
    };
    let Some(stem) = rest.strip_suffix(&format!(".{HISTORY_FILE_EXTENSION}")) else {
        return false;
    };
    let day_key = match stem.split_once('.') {
        Some((day, backup)) => {
            if backup.is_empty() || !backup.bytes().all(|byte| byte.is_ascii_digit()) {
                return false;
            }
            day
        }
        None => stem,
    };
    crate::usage_log::is_date_key(day_key)
}

// ── Sanitização e formatação ──────────────────────────────────────────────

/// Remove sequências ANSI (CSI, OSC e escapes simples) de um texto de
/// terminal. Nunca entra em pânico com UTF-8 arbitrário.
pub fn strip_ansi_sequences(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '\u{1b}' {
            out.push(ch);
            continue;
        }
        match chars.peek().copied() {
            Some('[') => {
                chars.next();
                for c in chars.by_ref() {
                    if ('\u{40}'..='\u{7e}').contains(&c) {
                        break;
                    }
                }
            }
            Some(']') => {
                chars.next();
                for c in chars.by_ref() {
                    if c == '\u{07}' {
                        break;
                    }
                    if c == '\u{1b}' {
                        if chars.peek() == Some(&'\\') {
                            chars.next();
                        }
                        break;
                    }
                }
            }
            Some('(') | Some(')') | Some('*') | Some('+') => {
                chars.next();
                let _ = chars.next();
            }
            Some(_) => {
                chars.next();
            }
            None => {}
        }
    }
    out
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }
    let keep = max_chars.saturating_sub(1);
    let mut out: String = text.chars().take(keep).collect();
    out.push('…');
    out
}

fn replace_controls(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        let code = ch as u32;
        if code < 0x20 || code == 0x7f {
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    out
}

/// Sanitiza uma mensagem de sistema para caber em uma única linha.
pub fn sanitize_single_line(text: &str) -> String {
    let clean = replace_controls(text);
    truncate_chars(clean.trim(), HISTORY_MAX_OUTPUT_CHARS)
}

/// Sanitiza a saída bruta do PTY para o histórico em disco: remove ANSI,
/// troca quebras/controles por espaço e limita o tamanho por linha.
pub fn sanitize_output_text(text: &str) -> String {
    let stripped = strip_ansi_sequences(text);
    let clean = replace_controls(&stripped);
    let trimmed = clean.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    truncate_chars(trimmed, HISTORY_MAX_OUTPUT_CHARS)
}

/// Formata uma entrada de log de sistema (`[ISO] [NÍVEL] [kolnd-ia] mensagem`).
pub fn format_system_history_line(entry: &KolndIaLogEntry) -> String {
    let level = match entry.level {
        KolndIaLogLevel::Info => "INFO",
        KolndIaLogLevel::Warn => "WARN",
        KolndIaLogLevel::Error => "ERROR",
    };
    let message = sanitize_single_line(&entry.message);
    format!(
        "[{}] [{}] [{}] {}",
        entry.timestamp, level, TERMINAL_SCOPE, message
    )
}

/// Formata uma saída do PTY; devolve `None` quando não sobra texto legível
/// (ex.: chunk só com sequências ANSI/controle).
pub fn format_output_history_line(timestamp: &str, text: &str) -> Option<String> {
    let clean = sanitize_output_text(text);
    if clean.is_empty() {
        return None;
    }
    Some(format!("[{timestamp}] [OUTPUT] [{TERMINAL_SCOPE}] {clean}"))
}

// ── Gravação em disco (rotação por dia/tamanho) ───────────────────────────

/// Anexa uma linha ao arquivo diário, rotacionando por tamanho antes de
/// escrever. Cria o diretório se preciso. `day_key` precisa ser `AAAA-MM-DD`
/// válido (rejeita qualquer outra coisa para não montar caminho arbitrário).
pub fn append_history_line_in(
    dir: &Path,
    day_key: &str,
    line: &str,
    max_bytes: u64,
    keep_backups: u32,
) -> io::Result<()> {
    if !crate::usage_log::is_date_key(day_key) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "chave de dia inválida",
        ));
    }
    fs::create_dir_all(dir)?;
    let path = history_file_path(dir, day_key);
    crate::logger::rotate_if_needed(&path, max_bytes.max(1), keep_backups);
    let mut file = OpenOptions::new().create(true).append(true).open(&path)?;
    file.write_all(line.as_bytes())?;
    if !line.ends_with('\n') {
        file.write_all(b"\n")?;
    }
    Ok(())
}

// ── Serviço assíncrono com ring buffer em memória ─────────────────────────

enum HistoryMessage {
    Line { day_key: String, line: String },
    Flush(Sender<()>),
}

struct HistoryInner {
    dir: Option<PathBuf>,
    max_bytes: u64,
    keep_backups: u32,
    ring: Mutex<RingBuffer<HistoryRecord>>,
    writer: Mutex<Option<Sender<HistoryMessage>>>,
}

/// Serviço de histórico do Kolnd-IA (clone barato via `Arc`).
#[derive(Clone)]
pub struct KolndIaHistory {
    inner: Arc<HistoryInner>,
}

impl KolndIaHistory {
    /// Histórico em um diretório (ou só memória quando `dir` é `None`).
    pub fn new(dir: Option<PathBuf>) -> Self {
        Self::with_config(
            dir,
            HISTORY_MAX_FILE_BYTES,
            HISTORY_KEEP_BACKUPS,
            HISTORY_RING_CAPACITY,
        )
    }

    /// Histórico padrão em `%APPDATA%\kolnd-hub\kolnd-ia\logs` (ou só memória).
    pub fn open_default() -> Self {
        Self::new(default_history_dir())
    }

    /// Histórico somente em memória (usado em testes/sem `%APPDATA%`).
    pub fn memory() -> Self {
        Self::new(None)
    }

    pub fn with_config(
        dir: Option<PathBuf>,
        max_bytes: u64,
        keep_backups: u32,
        ring_capacity: usize,
    ) -> Self {
        Self {
            inner: Arc::new(HistoryInner {
                dir,
                max_bytes: max_bytes.max(1),
                keep_backups,
                ring: Mutex::new(RingBuffer::new(ring_capacity)),
                writer: Mutex::new(None),
            }),
        }
    }

    pub fn dir(&self) -> Option<&Path> {
        self.inner.dir.as_deref()
    }

    fn lock_ring(&self) -> MutexGuard<'_, RingBuffer<HistoryRecord>> {
        lock_mutex(&self.inner.ring)
    }

    fn push_record(&self, record: HistoryRecord) {
        self.lock_ring().push(record);
    }

    fn writer_sender(&self) -> Option<Sender<HistoryMessage>> {
        let mut guard = lock_mutex(&self.inner.writer);
        if let Some(sender) = guard.as_ref() {
            return Some(sender.clone());
        }
        let dir = self.inner.dir.clone()?;
        let max_bytes = self.inner.max_bytes;
        let keep_backups = self.inner.keep_backups;
        let (tx, rx) = mpsc::channel::<HistoryMessage>();
        let spawned = thread::Builder::new()
            .name("kolnd-ia-history".to_owned())
            .spawn(move || history_writer_loop(rx, &dir, max_bytes, keep_backups));
        match spawned {
            Ok(_) => {
                *guard = Some(tx.clone());
                Some(tx)
            }
            Err(err) => {
                crate::logger::warn(
                    TERMINAL_SCOPE,
                    &format!("falha ao iniciar a thread do histórico do terminal: {err}"),
                );
                None
            }
        }
    }

    fn enqueue_line(&self, day_key: String, line: String) {
        if self.inner.dir.is_none() {
            return;
        }
        if let Some(sender) = self.writer_sender() {
            let _ = sender.send(HistoryMessage::Line { day_key, line });
        }
    }

    /// Registra um log de sistema (ciclo de vida). Nunca recebe entrada do
    /// usuário: a digitação do terminal não passa por este serviço.
    pub fn record_system(&self, entry: &KolndIaLogEntry) {
        let record = HistoryRecord {
            timestamp: entry.timestamp.clone(),
            kind: HistoryRecordKind::System,
            level: Some(entry.level),
            message: sanitize_single_line(&entry.message),
        };
        self.push_record(record);
        let line = format_system_history_line(entry);
        self.enqueue_line(current_day_key(), line);
    }

    /// Registra saída do PTY sanitizada (sem ANSI/controles). A entrada
    /// digitada pelo usuário nunca é registrada por aqui.
    pub fn record_output(&self, text: &str) {
        let clean = sanitize_output_text(text);
        if clean.is_empty() {
            return;
        }
        let timestamp = crate::system::now_iso();
        let record = HistoryRecord {
            timestamp: timestamp.clone(),
            kind: HistoryRecordKind::Output,
            level: None,
            message: clean.clone(),
        };
        self.push_record(record);
        let line = format!("[{timestamp}] [OUTPUT] [{TERMINAL_SCOPE}] {clean}");
        self.enqueue_line(current_day_key(), line);
    }

    /// Últimas entradas do ring buffer em memória (ordem cronológica).
    pub fn recent(&self) -> Vec<HistoryRecord> {
        self.lock_ring().snapshot()
    }

    pub fn ring_len(&self) -> usize {
        self.lock_ring().len()
    }

    /// Espera a fila de escrita assíncrona ser drenada (shutdown/testes).
    pub fn flush(&self) {
        let sender = {
            let guard = lock_mutex(&self.inner.writer);
            guard.clone()
        };
        let Some(sender) = sender else {
            return;
        };
        let (done_tx, done_rx) = mpsc::channel();
        if sender.send(HistoryMessage::Flush(done_tx)).is_ok() {
            let _ = done_rx.recv_timeout(FLUSH_TIMEOUT);
        }
    }
}

fn lock_mutex<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn history_writer_loop(
    receiver: Receiver<HistoryMessage>,
    dir: &Path,
    max_bytes: u64,
    keep_backups: u32,
) {
    while let Ok(message) = receiver.recv() {
        match message {
            HistoryMessage::Line { day_key, line } => {
                if let Err(err) =
                    append_history_line_in(dir, &day_key, &line, max_bytes, keep_backups)
                {
                    // Best-effort: nunca derruba o app; o conteúdo do terminal
                    // não vai para o logger global.
                    crate::logger::warn(
                        TERMINAL_SCOPE,
                        &format!(
                            "falha ao gravar o histórico do terminal em disco ({})",
                            err.kind()
                        ),
                    );
                }
            }
            HistoryMessage::Flush(done) => {
                let _ = done.send(());
            }
        }
    }
}

#[cfg(test)]
#[path = "history.test.rs"]
mod tests;
