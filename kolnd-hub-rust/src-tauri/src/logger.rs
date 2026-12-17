//! Logger do backend Rust do Kolnd Hub.
//!
//! Reproduz o comportamento do logger do main do Electron (`kolnd-hub/src/main/logger.ts`):
//! - arquivo em `%APPDATA%\kolnd-hub\logs\kolnd-hub.log`;
//! - rotação por tamanho: limite de 5 MB e até 2 backups (`kolnd-hub.1.log`, `kolnd-hub.2.log`);
//! - redação automática de comandos e segredos em nível `info+` (em `debug` nada é mascarado);
//! - nível mínimo `info`; `debug` só com `KOLND_HUB_LOG_LEVEL=debug`;
//! - falha de disco NUNCA derruba o app (escrita best-effort em thread dedicada);
//! - nenhum dado sai da máquina: o log é apenas local.
//!
//! A escrita em disco é assíncrona (canal + thread `kolnd-logger`) para que handlers IPC
//! nunca paguem por operações de arquivo; se a thread não puder ser criada ou o disco
//! falhar, o logger degrada silenciosamente para o console (stderr).

// A API pública será consumida pelas próximas tasks (store, IPC, etc.); o crate é binário
// e ainda não usa todos os níveis, então silenciamos o dead_code deste módulo.
#![allow(dead_code)]

use std::fs::{self, OpenOptions};
use std::io::{self, Write as IoWrite};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::{Once, OnceLock};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Níveis de log suportados; a ordem define a severidade crescente.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum LogLevel {
    Debug,
    Info,
    Warn,
    Error,
}

impl LogLevel {
    /// Rótulo usado no arquivo/console, em maiúsculas.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Debug => "DEBUG",
            Self::Info => "INFO",
            Self::Warn => "WARN",
            Self::Error => "ERROR",
        }
    }

    /// Converte o nome do nível (case-insensitive) para `LogLevel`.
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "debug" => Some(Self::Debug),
            "info" => Some(Self::Info),
            "warn" => Some(Self::Warn),
            "error" => Some(Self::Error),
            _ => None,
        }
    }

    const fn to_level_filter(self) -> log::LevelFilter {
        match self {
            Self::Debug => log::LevelFilter::Debug,
            Self::Info => log::LevelFilter::Info,
            Self::Warn => log::LevelFilter::Warn,
            Self::Error => log::LevelFilter::Error,
        }
    }
}

/// Variável de ambiente que libera o nível `debug`.
pub const ENV_LOG_LEVEL: &str = "KOLND_HUB_LOG_LEVEL";

/// Tamanho máximo do arquivo ativo antes da rotação (5 MB).
pub const DEFAULT_MAX_BYTES: u64 = 5 * 1024 * 1024;
/// Quantidade de arquivos de backup mantidos (`.1` e `.2`).
pub const DEFAULT_KEEP: u32 = 2;

const REDACTED: &str = "[redigido]";

// Palavras-chave que introduzem comandos completos (`command=`, `argv=`, ...).
const COMMAND_KEYWORDS: &[&str] = &["command", "argv", "args", "cmd"];
// Palavras-chave de segredos, da mais longa para a mais curta para não casar prefixo errado.
const SECRET_KEYWORDS: &[&str] = &[
    "password", "passwd", "secret", "token", "api-key", "api_key", "apikey", "pwd", "senha",
    "chave",
];

/// Nível mínimo a partir de um texto bruto; padrão `info` (debug só explícito).
pub fn min_level_from_raw(raw: Option<&str>) -> LogLevel {
    raw.and_then(LogLevel::parse).unwrap_or(LogLevel::Info)
}

/// Nível mínimo lido de `KOLND_HUB_LOG_LEVEL` (padrão `info`).
pub fn min_level_from_env() -> LogLevel {
    let raw = std::env::var(ENV_LOG_LEVEL).ok();
    min_level_from_raw(raw.as_deref())
}

fn min_level() -> LogLevel {
    static MIN_LEVEL: OnceLock<LogLevel> = OnceLock::new();
    *MIN_LEVEL.get_or_init(min_level_from_env)
}

/// Redação mínima: em `debug` retorna o texto intacto; em `info`+ mascara comandos e segredos.
pub fn redact_for_level(level: LogLevel, text: &str) -> String {
    if level == LogLevel::Debug {
        return text.to_owned();
    }
    redact_text(text)
}

fn starts_with_keyword(text: &str, pos: usize, keyword: &str) -> bool {
    let bytes = text.as_bytes();
    let end = pos + keyword.len();
    end <= bytes.len() && bytes[pos..end].eq_ignore_ascii_case(keyword.as_bytes())
}

/// Consome o valor de um par chave/separador começando em `value_start`.
/// Retorna o índice imediatamente após o valor, ou `None` se não houver valor válido
/// (espelha as expressões regulares do logger do Electron).
fn consume_value(text: &str, value_start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let first = *bytes.get(value_start)?;
    match first {
        b'"' | b'\'' => {
            let quote = first;
            let mut idx = value_start + 1;
            while idx < bytes.len() {
                if bytes[idx] == quote {
                    return Some(idx + 1);
                }
                idx += 1;
            }
            None
        }
        b'[' => {
            let mut idx = value_start + 1;
            while idx < bytes.len() {
                if bytes[idx] == b']' {
                    return Some(idx + 1);
                }
                idx += 1;
            }
            None
        }
        _ => {
            let mut idx = value_start;
            while idx < bytes.len() && !bytes[idx].is_ascii_whitespace() {
                idx += 1;
            }
            // Precisa de ao menos um caractere. Bytes de continuação UTF-8 nunca são
            // whitespace ASCII, então `idx` para sempre em fronteira de caractere.
            if idx == value_start {
                None
            } else {
                Some(idx)
            }
        }
    }
}

/// Tenta casar um par chave/valor em `pos`. Retorna `(fim, substituição)`.
fn match_pair(text: &str, pos: usize) -> Option<(usize, String)> {
    for keyword in COMMAND_KEYWORDS {
        if starts_with_keyword(text, pos, keyword) {
            let mut idx = pos + keyword.len();
            while idx < text.len() && text.as_bytes()[idx].is_ascii_whitespace() {
                idx += 1;
            }
            if text.as_bytes().get(idx) != Some(&b'=') {
                continue;
            }
            idx += 1;
            while idx < text.len() && text.as_bytes()[idx].is_ascii_whitespace() {
                idx += 1;
            }
            if let Some(end) = consume_value(text, idx) {
                let replacement = format!(
                    "{keyword}={REDACTED}",
                    keyword = &text[pos..pos + keyword.len()]
                );
                return Some((end, replacement));
            }
        }
    }
    for keyword in SECRET_KEYWORDS {
        if starts_with_keyword(text, pos, keyword) {
            let key_end = pos + keyword.len();
            let sep_start = key_end;
            let mut sep_idx = sep_start;
            while sep_idx < text.len() && text.as_bytes()[sep_idx].is_ascii_whitespace() {
                sep_idx += 1;
            }
            match text.as_bytes().get(sep_idx) {
                Some(b'=') | Some(b':') => {}
                _ => continue,
            }
            sep_idx += 1;
            while sep_idx < text.len() && text.as_bytes()[sep_idx].is_ascii_whitespace() {
                sep_idx += 1;
            }
            if let Some(end) = consume_value(text, sep_idx) {
                let replacement = format!("{}{REDACTED}", &text[pos..sep_idx],);
                return Some((end, replacement));
            }
        }
    }
    None
}

fn redact_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;
    let mut last = 0;
    while cursor < text.len() {
        if let Some((end, replacement)) = match_pair(text, cursor) {
            out.push_str(&text[last..cursor]);
            out.push_str(&replacement);
            cursor = end;
            last = end;
        } else {
            let ch = text[cursor..].chars().next().unwrap_or('\0');
            cursor += ch.len_utf8();
        }
    }
    out.push_str(&text[last..]);
    out
}

/// Formata a linha `[ISO] [NÍVEL] [escopo] mensagem` (UTC, milissegundos).
pub fn format_log_line(level: LogLevel, scope: &str, message: &str, now: SystemTime) -> String {
    format!(
        "[{}] [{}] [{}] {}",
        iso8601_utc(now),
        level.as_str(),
        scope,
        message
    )
}

fn iso8601_utc(time: SystemTime) -> String {
    let duration = time.duration_since(UNIX_EPOCH).unwrap_or(Duration::ZERO);
    let secs = duration.as_secs();
    let millis = duration.subsec_millis();
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3_600;
    let minute = (rem % 3_600) / 60;
    let second = rem % 60;
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

/// Converte dias desde 1970-01-01 para (ano, mês, dia) no calendário gregoriano.
fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}

/// Caminho numerado de backup: `kolnd-hub.log` + 1 → `kolnd-hub.1.log`.
fn numbered_log_path(log_path: &Path, index: u32) -> PathBuf {
    let parent = log_path.parent().unwrap_or_else(|| Path::new(""));
    let stem = log_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("kolnd-hub");
    let name = match log_path.extension().and_then(|e| e.to_str()) {
        Some(ext) => format!("{stem}.{index}.{ext}"),
        None => format!("{stem}.{index}"),
    };
    parent.join(name)
}

/// Rotação por tamanho: se `log_path` atingiu `max_bytes`, descarta o arquivo mais
/// antigo, renomeia os demais (`.1 → .2`, ...) e `log_path → .1`. Best-effort: nunca lança.
pub fn rotate_if_needed(log_path: &Path, max_bytes: u64, keep: u32) {
    let size = match fs::metadata(log_path) {
        Ok(meta) => meta.len(),
        Err(_) => return, // arquivo inexistente (ou ilegível) — nada a rotacionar
    };
    if size < max_bytes {
        return;
    }
    if keep == 0 {
        let _ = fs::remove_file(log_path);
        return;
    }
    let oldest = numbered_log_path(log_path, keep);
    if oldest.exists() {
        let _ = fs::remove_file(&oldest);
    }
    for index in (1..keep).rev() {
        let from = numbered_log_path(log_path, index);
        if from.exists() {
            let _ = fs::rename(&from, numbered_log_path(log_path, index + 1));
        }
    }
    let _ = fs::rename(log_path, numbered_log_path(log_path, 1));
}

/// Resolve `%APPDATA%\kolnd-hub\logs\kolnd-hub.log` a partir de uma raiz de dados do app.
pub fn log_path_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir
        .join("kolnd-hub")
        .join("logs")
        .join("kolnd-hub.log")
}

/// Resolve o caminho padrão do log via `%APPDATA%` (best-effort; `None` degrada para console).
pub fn default_log_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(log_path_in(Path::new(&appdata)))
}

/// Anexa uma linha ao arquivo, criando a pasta e rotacionando antes. Retorna erro de I/O
/// para o chamador decidir (o logger em si nunca propaga para derrubar o app).
pub fn append_line(log_path: &Path, line: &str, max_bytes: u64, keep: u32) -> io::Result<()> {
    if let Some(parent) = log_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    rotate_if_needed(log_path, max_bytes, keep);
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)?;
    file.write_all(line.as_bytes())?;
    file.write_all(b"\n")?;
    Ok(())
}

fn spawn_writer(path: PathBuf) -> Option<Sender<String>> {
    let (tx, rx) = mpsc::channel::<String>();
    let spawned = thread::Builder::new()
        .name("kolnd-logger".to_owned())
        .spawn(move || {
            while let Ok(line) = rx.recv() {
                if let Err(err) = append_line(&path, &line, DEFAULT_MAX_BYTES, DEFAULT_KEEP) {
                    // Falha de disco NUNCA derruba o app: degrada para console e segue.
                    let _ = writeln!(
                        io::stderr(),
                        "[logger] Falha ao gravar log em disco (degrade para console): {err}"
                    );
                }
            }
        });
    match spawned {
        Ok(_) => Some(tx),
        Err(_) => None,
    }
}

fn writer_sender() -> Option<&'static Sender<String>> {
    static SENDER: OnceLock<Option<Sender<String>>> = OnceLock::new();
    SENDER
        .get_or_init(|| default_log_path().and_then(spawn_writer))
        .as_ref()
}

fn emit(line: &str) {
    // Espelha no console (stderr); em falha de disco é o degradê natural.
    let _ = writeln!(io::stderr(), "{line}");
    if let Some(sender) = writer_sender() {
        let _ = sender.send(line.to_owned());
    }
}

fn write(level: LogLevel, scope: &str, message: &str) {
    if level < min_level() {
        return;
    }
    let redacted = redact_for_level(level, message);
    let line = format_log_line(level, scope, &redacted, SystemTime::now());
    emit(&line);
}

/// Loga em nível `debug` (visível só com `KOLND_HUB_LOG_LEVEL=debug`).
pub fn debug(scope: &str, message: &str) {
    write(LogLevel::Debug, scope, message);
}

/// Loga em nível `info`.
pub fn info(scope: &str, message: &str) {
    write(LogLevel::Info, scope, message);
}

/// Loga em nível `warn`.
pub fn warn(scope: &str, message: &str) {
    write(LogLevel::Warn, scope, message);
}

/// Loga em nível `error`.
pub fn error(scope: &str, message: &str) {
    write(LogLevel::Error, scope, message);
}

struct HubLog;

static HUB_LOG: HubLog = HubLog;

fn from_log_level(level: log::Level) -> LogLevel {
    match level {
        log::Level::Error => LogLevel::Error,
        log::Level::Warn => LogLevel::Warn,
        log::Level::Info => LogLevel::Info,
        log::Level::Debug | log::Level::Trace => LogLevel::Debug,
    }
}

impl log::Log for HubLog {
    fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
        from_log_level(metadata.level()) >= min_level()
    }

    fn log(&self, record: &log::Record<'_>) {
        if !self.enabled(record.metadata()) {
            return;
        }
        let level = from_log_level(record.level());
        let message = format!("{}", record.args());
        write(level, record.target(), &message);
    }

    fn flush(&self) {}
}

/// Inicializa o logger global do crate `log` e a thread de escrita em disco.
/// Seguro para chamar antes do bootstrap da janela; idempotente.
pub fn init() {
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        let _ = log::set_logger(&HUB_LOG);
        log::set_max_level(min_level().to_level_filter());
        // Inicia a thread de escrita desde já (se o caminho estiver disponível).
        let _ = writer_sender();
    });
}

// Testes co-localizados (lógica pura: redação, rotação, formatação e caminho).
#[cfg(test)]
#[path = "logger.test.rs"]
mod tests;
