//! Lógica pura da ponte do terminal Kolnd-IA (Task 23).
//!
//! Aqui ficam apenas tipos de contrato, decodificação incremental de UTF-8,
//! ring buffers (logs e saída recente), busca de executáveis no PATH e a
//! montagem do bloco de ambiente do processo. Nada aqui faz I/O de terminal
//! nem acessa handles do Windows — é tudo testável sem PTY real.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// Dimensões padrão do terminal (colunas × linhas).
pub const DEFAULT_COLS: u16 = 120;
pub const DEFAULT_ROWS: u16 = 30;
/// Faixa plausível aceita para redimensionamento (validada também no IPC).
pub const MIN_COLS: u16 = 2;
pub const MAX_COLS: u16 = 500;
pub const MIN_ROWS: u16 = 1;
pub const MAX_ROWS: u16 = 200;
/// Limite de bytes UTF-8 de uma escrita de entrada no PTY.
pub const INPUT_MAX_BYTES: usize = 64 * 1024;
/// Entradas de log interno mantidas em memória (ring buffer) para replay.
pub const LOG_RING_CAPACITY: usize = 1000;
/// Saída recente do terminal mantida em memória (bytes) para replay.
pub const OUTPUT_RING_MAX_BYTES: usize = 64 * 1024;

/// Escopo usado no logger do Hub para eventos de ciclo de vida do terminal.
pub const TERMINAL_SCOPE: &str = "kolnd-ia";

pub const MSG_OPENCODE_MISSING: &str =
    "OpenCode não foi encontrado no PATH. O PowerShell continua disponível; instale o OpenCode e digite opencode.cmd para iniciar.";
pub const MSG_START_FAILED: &str = "Não foi possível iniciar o terminal PowerShell (ConPTY).";
pub const MSG_NOT_RUNNING: &str = "O terminal não está em execução.";
pub const MSG_WRITE_FAILED: &str = "Não foi possível enviar entrada para o terminal.";
pub const MSG_RESIZE_FAILED: &str = "Não foi possível redimensionar o terminal.";
pub const MSG_SESSION_ENDED: &str = "Sessão encerrada.";
pub const MSG_OPENCODE_READY: &str = "OpenCode carregada e pronta para uso.";

/// Variaveis de ambiente locais adicionadas ao PowerShell para a TUI.
pub const DEFAULT_ENV_OVERRIDES: [(&str, &str); 3] = [
    ("TERM", "xterm-256color"),
    ("COLORTERM", "truecolor"),
    ("KOLND_IA", "1"),
];

/// Estados do ciclo de vida da sessão do terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KolndIaStatus {
    Starting,
    Ready,
    Error,
    Stopped,
}

impl KolndIaStatus {
    /// `true` enquanto o processo/terminal ainda pode estar vivo.
    pub fn is_live(self) -> bool {
        !matches!(self, Self::Stopped)
    }
}

/// Nível de uma entrada do log interno do Kolnd-IA.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KolndIaLogLevel {
    Info,
    Warn,
    Error,
}

/// Entrada do log interno (eventos de ciclo de vida, nunca conteúdo digitado).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KolndIaLogEntry {
    pub timestamp: String,
    pub level: KolndIaLogLevel,
    pub message: String,
}

impl KolndIaLogEntry {
    pub fn new(level: KolndIaLogLevel, message: impl Into<String>) -> Self {
        Self {
            timestamp: crate::system::now_iso(),
            level,
            message: message.into(),
        }
    }
}

/// Payload do evento `kolnd-ia:data` (saída do PTY em tempo real).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KolndIaDataPayload {
    pub data: String,
}

/// Payload do evento `kolnd-ia:status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KolndIaStatusPayload {
    pub status: KolndIaStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opencode_available: Option<bool>,
}

/// Payload do evento `kolnd-ia:exit`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KolndIaExitPayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<i32>,
}

/// Snapshot completo da sessão (retorno de start/stop/state_get e replay).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KolndIaSnapshot {
    pub status: KolndIaStatus,
    pub cols: u16,
    pub rows: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opencode_available: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub logs: Vec<KolndIaLogEntry>,
    pub output: String,
}

// ── Decodificação incremental de UTF-8 ───────────────────────────────────

/// Decodificador de UTF-8 em streaming: um chunk do ConPTY pode cortar um
/// caractere multibyte ao meio; bytes incompletos ficam pendentes até o
/// próximo pedaço (ou vaozam como U+FFFD em `finish`).
#[derive(Debug, Default)]
pub struct Utf8StreamDecoder {
    pending: Vec<u8>,
}

impl Utf8StreamDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, bytes: &[u8]) -> String {
        if bytes.is_empty() && self.pending.is_empty() {
            return String::new();
        }
        let mut buffer = std::mem::take(&mut self.pending);
        buffer.extend_from_slice(bytes);
        let mut out = String::new();
        let mut rest: &[u8] = &buffer;
        loop {
            match std::str::from_utf8(rest) {
                Ok(valid) => {
                    out.push_str(valid);
                    break;
                }
                Err(err) => {
                    let valid_up_to = err.valid_up_to();
                    if let Ok(prefix) = std::str::from_utf8(&rest[..valid_up_to]) {
                        out.push_str(prefix);
                    }
                    match err.error_len() {
                        None => {
                            self.pending.extend_from_slice(&rest[valid_up_to..]);
                            break;
                        }
                        Some(invalid_len) => {
                            out.push('\u{FFFD}');
                            rest = &rest[valid_up_to + invalid_len..];
                        }
                    }
                }
            }
        }
        out
    }

    /// Descarta bytes incompletos restantes, convertendo com substituição.
    pub fn finish(&mut self) -> String {
        if self.pending.is_empty() {
            return String::new();
        }
        let pending = std::mem::take(&mut self.pending);
        String::from_utf8_lossy(&pending).into_owned()
    }

    pub fn pending_len(&self) -> usize {
        self.pending.len()
    }
}

// ── Ring buffers ─────────────────────────────────────────────────────────

/// Ring buffer genérico com capacidade fixa que descarta o item mais antigo.
#[derive(Debug, Clone)]
pub struct RingBuffer<T> {
    capacity: usize,
    items: VecDeque<T>,
}

impl<T> RingBuffer<T> {
    pub fn new(capacity: usize) -> Self {
        let capacity = capacity.max(1);
        Self {
            capacity,
            items: VecDeque::with_capacity(capacity.min(256)),
        }
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    pub fn push(&mut self, item: T) {
        if self.items.len() >= self.capacity {
            self.items.pop_front();
        }
        self.items.push_back(item);
    }

    pub fn iter(&self) -> impl Iterator<Item = &T> {
        self.items.iter()
    }

    pub fn snapshot(&self) -> Vec<T>
    where
        T: Clone,
    {
        self.items.iter().cloned().collect()
    }

    pub fn clear(&mut self) {
        self.items.clear();
    }
}

/// Ring buffer de bytes da saída recente do PTY.
#[derive(Debug, Clone)]
pub struct ByteRing {
    capacity: usize,
    bytes: VecDeque<u8>,
}

impl ByteRing {
    pub fn new(capacity: usize) -> Self {
        let capacity = capacity.max(1);
        Self {
            capacity,
            bytes: VecDeque::with_capacity(capacity.min(4096)),
        }
    }

    pub fn push_bytes(&mut self, data: &[u8]) {
        for &byte in data {
            if self.bytes.len() >= self.capacity {
                self.bytes.pop_front();
            }
            self.bytes.push_back(byte);
        }
    }

    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    pub fn clear(&mut self) {
        self.bytes.clear();
    }

    /// Converte o conteúdo atual em `String` (substitui sequências inválidas).
    pub fn to_lossy_string(&self) -> String {
        let (first, second) = self.bytes.as_slices();
        let mut bytes = Vec::with_capacity(self.bytes.len());
        bytes.extend_from_slice(first);
        bytes.extend_from_slice(second);
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

// ── Descoberta da OpenCode e script inicial do PowerShell ────────────────

/// Comando padrão usado para abrir a OpenCode no PowerShell. No Windows o
/// `opencode.cmd` tem prioridade sobre o script `.ps1`/`opencode` sem extensão,
/// que o PowerShell resolveria de forma menos confiável.
#[cfg(windows)]
pub const OPENCODE_COMMAND: &str = "opencode.cmd";
#[cfg(not(windows))]
pub const OPENCODE_COMMAND: &str = "opencode";

/// Candidatos procurados no `PATH`, em ordem de preferência (o `.cmd` vem
/// primeiro no Windows por ser o launcher mais confiável no PowerShell).
#[cfg(windows)]
pub const OPENCODE_EXECUTABLE_NAMES: [&str; 5] = [
    "opencode.cmd",
    "opencode.exe",
    "opencode.bat",
    "opencode.com",
    "opencode",
];
#[cfg(not(windows))]
pub const OPENCODE_EXECUTABLE_NAMES: [&str; 1] = ["opencode"];

/// Procura a OpenCode em uma lista de diretórios (ordem preservada).
pub fn find_opencode_in_dirs<I>(dirs: I) -> Option<PathBuf>
where
    I: IntoIterator<Item = PathBuf>,
{
    for dir in dirs {
        for name in OPENCODE_EXECUTABLE_NAMES {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Procura a OpenCode no `PATH` atual (somente leitura local).
pub fn find_opencode_in_path() -> Option<PathBuf> {
    let raw = std::env::var_os("PATH")?;
    find_opencode_in_dirs(
        std::env::split_paths(&raw)
            .filter(|dir| !dir.as_os_str().is_empty())
            .collect::<Vec<_>>(),
    )
}

/// Deriva o nome do comando a executar a partir do caminho encontrado
/// (ex.: `C:\...\opencode.cmd` → `opencode.cmd`). Sem nome de arquivo válido,
/// cai no comando padrão (`OPENCODE_COMMAND`).
pub fn opencode_command_for_path(path: &Path) -> String {
    match path.file_name().and_then(|name| name.to_str()) {
        Some(name) if !name.trim().is_empty() => name.trim().to_owned(),
        _ => OPENCODE_COMMAND.to_owned(),
    }
}

/// Monta o script PowerShell inicial executado pelo próprio `powershell.exe`
/// ao abrir o terminal (`-NoExit -EncodedCommand`).
///
/// - `opencode_command`: `Some(cmd)` quando a OpenCode está disponível;
///   `None` quando ausente.
/// - `startup`: código de início configurado; sofre `trim`, é ignorado se
///   vazio e descartado se contiver qualquer caractere de controle/quebra de
///   linha.
/// - `api_configured`: com API configurada a OpenCode roda com `--standalone`
///   (servidor privado da sessão) para que o `OPENCODE_CONFIG_CONTENT` definido
///   no ambiente seja aplicado; sem API, usa o serviço em segundo plano padrão.
///
/// O código de início (quando houver) vira a primeira linha e a OpenCode a
/// segunda, separadas por `\r\n`, preservando o comportamento de linha única já
/// validado. Retorna `None` quando não há nem código de início nem OpenCode.
pub fn startup_script_for(
    opencode_command: Option<&str>,
    startup: Option<&str>,
    api_configured: bool,
) -> Option<String> {
    let startup = startup
        .map(str::trim)
        .filter(|code| !code.is_empty() && !code.chars().any(char::is_control));
    let opencode_command = opencode_command
        .map(str::trim)
        .filter(|command| !command.is_empty());
    if startup.is_none() && opencode_command.is_none() {
        return None;
    }
    let mut lines: Vec<String> = Vec::new();
    if let Some(code) = startup {
        lines.push(code.to_owned());
    }
    if let Some(command) = opencode_command {
        if api_configured {
            lines.push(format!("{command} --standalone"));
        } else {
            lines.push(command.to_owned());
        }
    }
    Some(lines.join("\r\n"))
}

/// Diretório inicial do terminal: `%USERPROFILE%` quando existir.
pub fn default_working_dir() -> Option<PathBuf> {
    let value = std::env::var_os("USERPROFILE")?;
    if value.is_empty() {
        return None;
    }
    let path = PathBuf::from(value);
    if path.is_dir() {
        Some(path)
    } else {
        None
    }
}

// ── Bloco de ambiente do processo ────────────────────────────────────────

/// Monta o bloco `KEY=VALUE\0...\0\0` (UTF-16) para `CreateProcessW`. As
/// variáveis são ordenadas por nome (sem diferenciar caixa) e as sobrescritas
/// substituem qualquer entrada equivalente herdada.
pub fn build_environment_block<I>(base: I, overrides: &[(&str, &str)]) -> Vec<u16>
where
    I: IntoIterator<Item = (OsString, OsString)>,
{
    let mut vars: Vec<(String, OsString)> = Vec::new();
    for (key, value) in base {
        let key = key.to_string_lossy().into_owned();
        if key.is_empty() || key.contains('=') || key.contains('\0') {
            continue;
        }
        vars.push((key, value));
    }
    for (key, value) in overrides {
        if key.is_empty() || key.contains('=') || key.contains('\0') {
            continue;
        }
        let lower = key.to_ascii_lowercase();
        vars.retain(|(existing, _)| existing.to_ascii_lowercase() != lower);
        vars.push(((*key).to_owned(), OsString::from(value)));
    }
    vars.sort_by(|(left, _), (right, _)| {
        left.to_ascii_uppercase().cmp(&right.to_ascii_uppercase())
    });

    let mut block: Vec<u16> = Vec::new();
    for (key, value) in vars {
        let rendered = format!("{key}={}", value.to_string_lossy());
        if rendered.contains('\0') {
            continue;
        }
        block.extend(rendered.encode_utf16());
        block.push(0);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    block
}

/// Bloco de ambiente padrão do terminal: ambiente herdado + `TERM`,
/// `COLORTERM` e `KOLND_IA` locais.
pub fn build_default_environment_block() -> Vec<u16> {
    build_environment_block(std::env::vars_os(), &DEFAULT_ENV_OVERRIDES)
}

#[cfg(test)]
#[path = "bridge.test.rs"]
mod tests;
