//! Diagnóstico sanitizado do Hub (equivalente ao `diagnostic.ts` do Electron).
//!
//! Monta um relatório em texto puro (pt-BR) para suporte com:
//! - versões do ambiente (app, motor, Windows, arquitetura);
//! - contagens do store (apps, seções, jogos, importâncias) — NUNCA
//!   comandos, `cwd`, URLs, tags, nomes de jogos ou caminhos pessoais;
//! - últimas 200 linhas dos logs locais (`kolnd-hub.log`, `absolem.log`),
//!   lidas só do final do arquivo (até 256 KiB).
//!
//! Todo o corpo passa por `redact_secrets` (rótulos de segredo como
//! `token=`, `apiKey:` etc. viram `[redigido]`). Nada é enviado para fora da
//! máquina: o texto vai para a área de transferência via `diagnostic_export`.

#![allow(dead_code)]

use crate::store_schema::{now_iso8601_utc, Config, ImportanceLevel};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// Quantidade máxima de linhas de log no relatório.
pub const DIAGNOSTIC_TAIL_LINES: usize = 200;
/// Teto de bytes lidos do final de cada log (256 KiB).
pub const DIAGNOSTIC_MAX_TAIL_BYTES: u64 = 256 * 1024;
/// Nome do log principal do Hub.
pub const HUB_LOG_FILE: &str = "kolnd-hub.log";
/// Nome do log do Absolem (quando existir).
pub const ABSOLEM_LOG_FILE: &str = "absolem.log";
/// Marcador de redação de segredos.
pub const REDACTED: &str = "[redigido]";

/// Conteúdo resumido de um log para o relatório.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LogTail {
    Missing,
    Empty,
    Lines(String),
}

/// Seção de log com rótulo fixo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogSection {
    pub label: String,
    pub tail: LogTail,
}

/// Redação pura de segredos: `rótulo: valor` / `rótulo=valor` viram
/// `rótulo: [redigido]`, preservando o prefixo (rótulo, separador, espaços e
/// eventual `Bearer`/`Basic`). Cobre `api-key`/`api_key`/`apikey`, `token`,
/// `secret`, `senha`, `password`, `passwd`, `pwd`, `authorization` e `chave`.
pub fn redact_secrets(text: &str) -> String {
    if text.is_empty() {
        return String::new();
    }
    let mut output = String::with_capacity(text.len());
    let mut cursor = 0usize;
    let mut index = 0usize;
    while index < text.len() {
        if let Some((value_start, value_end)) = match_secret_at(text, index) {
            output.push_str(&text[cursor..value_start]);
            output.push_str(REDACTED);
            cursor = value_end;
            index = value_end;
            continue;
        }
        match text[index..].chars().next() {
            Some(ch) => index += ch.len_utf8(),
            None => break,
        }
    }
    output.push_str(&text[cursor..]);
    output
}

const SECRET_KEYWORDS: [&str; 11] = [
    "api-key",
    "api_key",
    "apikey",
    "authorization",
    "password",
    "passwd",
    "token",
    "secret",
    "senha",
    "chave",
    "pwd",
];

fn starts_with_ci_at(text: &str, index: usize, needle: &str) -> bool {
    let end = index + needle.len();
    end <= text.len()
        && text.is_char_boundary(index)
        && text.is_char_boundary(end)
        && text[index..end].eq_ignore_ascii_case(needle)
}

fn skip_ws(text: &str, mut index: usize) -> usize {
    while index < text.len() {
        let Some(ch) = text[index..].chars().next() else {
            break;
        };
        if !ch.is_whitespace() {
            break;
        }
        index += ch.len_utf8();
    }
    index
}

fn is_secret_value_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'=' | b'.' | b'_' | b'%' | b'-')
}

fn consume_secret_value(text: &str, start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let first = *bytes.get(start)?;
    if first == b'"' || first == b'\'' {
        let quote = first;
        let mut index = start + 1;
        while index < bytes.len() {
            if bytes[index] == quote {
                return Some(index + 1);
            }
            index += 1;
        }
        // Sem fechamento: cai para o ramo `\S+` (consome o token até espaço).
    }
    let mut run = start;
    while run < bytes.len() && is_secret_value_byte(bytes[run]) {
        run += 1;
    }
    if run - start >= 8 {
        return Some(run);
    }
    let mut end = start;
    while end < bytes.len() && !bytes[end].is_ascii_whitespace() {
        end += 1;
    }
    if end > start {
        Some(end)
    } else {
        None
    }
}

/// Devolve `(início do valor, fim do valor)` se houver um segredo em `start`.
fn match_secret_at(text: &str, start: usize) -> Option<(usize, usize)> {
    if !text.is_char_boundary(start) {
        return None;
    }
    for keyword in SECRET_KEYWORDS {
        if !starts_with_ci_at(text, start, keyword) {
            continue;
        }
        let keyword_end = start + keyword.len();
        let mut cursor = skip_ws(text, keyword_end);
        let bytes = text.as_bytes();
        match bytes.get(cursor) {
            Some(b'=') | Some(b':') => cursor += 1,
            _ => continue,
        }
        cursor = skip_ws(text, cursor);
        for scheme in ["bearer", "basic"] {
            if starts_with_ci_at(text, cursor, scheme) {
                let scheme_end = cursor + scheme.len();
                let after = skip_ws(text, scheme_end);
                if after > scheme_end {
                    cursor = after;
                }
                break;
            }
        }
        if let Some(end) = consume_secret_value(text, cursor) {
            return Some((cursor, end));
        }
    }
    None
}

/// Versão do Windows no formato `major.minor.build` (via `RtlGetVersion`).
pub fn windows_version_string() -> String {
    #[cfg(windows)]
    {
        #[repr(C)]
        struct OsVersionInfoW {
            os_version_info_size: u32,
            major_version: u32,
            minor_version: u32,
            build_number: u32,
            platform_id: u32,
            csd_version: [u16; 128],
        }

        #[link(name = "ntdll")]
        unsafe extern "system" {
            fn RtlGetVersion(info: *mut OsVersionInfoW) -> i32;
        }

        let mut info = OsVersionInfoW {
            os_version_info_size: std::mem::size_of::<OsVersionInfoW>() as u32,
            major_version: 0,
            minor_version: 0,
            build_number: 0,
            platform_id: 0,
            csd_version: [0; 128],
        };
        // SAFETY: `info` é uma estrutura válida com o tamanho preenchido.
        let status = unsafe { RtlGetVersion(&mut info as *mut OsVersionInfoW) };
        if status == 0 {
            return format!(
                "{}.{}.{}",
                info.major_version, info.minor_version, info.build_number
            );
        }
        "indisponível".to_owned()
    }
    #[cfg(not(windows))]
    {
        "indisponível".to_owned()
    }
}

/// Versões do ambiente — sem caminhos pessoais (usa nomes lógicos de variável).
pub fn collect_system_info(version: &str, windows: &str, arch: &str) -> Vec<String> {
    vec![
        format!("Versão do app: {version}"),
        format!(
            "Backend: Tauri 2 (Rust {})",
            if cfg!(debug_assertions) {
                "debug"
            } else {
                "release"
            }
        ),
        format!("Windows: {windows}"),
        format!("Arquitetura: {arch}"),
        "userData: %APPDATA%\\kolnd-hub".to_owned(),
    ]
}

/// Contagens e metadados do store — nunca valores de comandos, cwd, URLs,
/// tags ou nomes de jogos.
pub fn collect_store_summary(config: &Config) -> Vec<String> {
    let mut lines = Vec::new();
    lines.push(format!("Apps configurados: {}", config.apps.len()));
    lines.push(format!("Jogos na biblioteca: {}", config.games.len()));
    lines.push(format!("Seções personalizadas: {}", config.sections.len()));
    let importance_count = config.startup_importance.len();
    lines.push(format!("Importâncias configuradas: {importance_count}"));
    if importance_count > 0 {
        let count = |level: ImportanceLevel| {
            config
                .startup_importance
                .values()
                .filter(|value| **value == level)
                .count()
        };
        let breakdown = format!(
            "critico: {}, recomendado: {}, opcional: {}, inutil: {}",
            count(ImportanceLevel::Critico),
            count(ImportanceLevel::Recomendado),
            count(ImportanceLevel::Opcional),
            count(ImportanceLevel::Inutil)
        );
        lines.push(format!("  ({breakdown})"));
    }
    lines
}

/// Lê apenas o final do arquivo (últimos `max_bytes`) e devolve as últimas
/// `lines` linhas. Ausente/ilegível → string vazia (nunca lança).
pub fn read_tail(file: &Path, lines: usize, max_bytes: u64) -> String {
    let Ok(metadata) = fs::metadata(file) else {
        return String::new();
    };
    if !metadata.is_file() {
        return String::new();
    }
    let size = metadata.len();
    let start = size.saturating_sub(max_bytes);
    let Ok(mut handle) = fs::File::open(file) else {
        return String::new();
    };
    if start > 0 && handle.seek(SeekFrom::Start(start)).is_err() {
        return String::new();
    }
    let mut bytes = Vec::new();
    if handle.read_to_end(&mut bytes).is_err() {
        return String::new();
    }
    let text = String::from_utf8_lossy(&bytes);
    // Se começamos no meio de uma linha, descarta o fragmento inicial.
    let body = if start > 0 {
        match text.find('\n') {
            Some(index) => &text[index + 1..],
            None => "",
        }
    } else {
        text.as_ref()
    };
    let all_lines: Vec<&str> = body.split('\n').collect();
    let skip = all_lines.len().saturating_sub(lines);
    all_lines[skip.min(all_lines.len())..]
        .join("\n")
        .trim_end()
        .to_owned()
}

/// Monta a seção de log a partir do arquivo (ausente/vazio tratados).
pub fn log_section_from_path(label: &str, path: Option<&Path>) -> LogSection {
    let Some(path) = path else {
        return LogSection {
            label: label.to_owned(),
            tail: LogTail::Missing,
        };
    };
    if !path.exists() {
        return LogSection {
            label: label.to_owned(),
            tail: LogTail::Missing,
        };
    }
    let tail = read_tail(path, DIAGNOSTIC_TAIL_LINES, DIAGNOSTIC_MAX_TAIL_BYTES);
    let tail = if tail.is_empty() {
        LogTail::Empty
    } else {
        LogTail::Lines(tail)
    };
    LogSection {
        label: label.to_owned(),
        tail,
    }
}

/// Seções de log padrão (`%APPDATA%\kolnd-hub\logs`).
pub fn default_log_sections() -> Vec<LogSection> {
    let logs_dir = crate::uninstall::default_appdata_dir()
        .map(|appdata| crate::uninstall::hub_logs_dir_in(&appdata));
    let hub_log = logs_dir.as_ref().map(|dir| dir.join(HUB_LOG_FILE));
    let absolem_log = logs_dir.as_ref().map(|dir| dir.join(ABSOLEM_LOG_FILE));
    vec![
        log_section_from_path(HUB_LOG_FILE, hub_log.as_deref()),
        log_section_from_path(ABSOLEM_LOG_FILE, absolem_log.as_deref()),
    ]
}

/// Renderiza o relatório completo (pt-BR) e aplica `redact_secrets` a TODO o
/// corpo. Função pura para testes.
pub fn render_report(
    version: &str,
    generated_at: &str,
    system_info: &[String],
    store_summary: &[String],
    log_sections: &[LogSection],
) -> String {
    let mut sections: Vec<String> = Vec::new();
    sections.push(format!("Kolnd Hub {version} — Diagnóstico"));
    sections.push(format!("Gerado em: {generated_at}"));
    sections.push(String::new());
    sections.push("## Sistema".to_owned());
    sections.extend(system_info.iter().cloned());
    sections.push(String::new());
    sections.push("## Store (contagens e metadados)".to_owned());
    sections.extend(store_summary.iter().cloned());
    sections.push(String::new());
    sections.push(format!("## Logs (últimas {DIAGNOSTIC_TAIL_LINES} linhas)"));
    for section in log_sections {
        sections.push(format!("### {}", section.label));
        match &section.tail {
            LogTail::Missing => sections.push(format!("({} ausente)", section.label)),
            LogTail::Empty => sections.push("(arquivo vazio)".to_owned()),
            LogTail::Lines(text) => sections.push(text.clone()),
        }
        sections.push(String::new());
    }
    sections.push("## Aviso".to_owned());
    sections.push(
        "Este diagnóstico não contém comandos, caminhos pessoais nem chaves. Revise antes de colar em um ticket público."
            .to_owned(),
    );
    redact_secrets(&sections.join("\n"))
}

/// Monta o relatório de produção a partir do snapshot do store e dos logs
/// padrão. A versão vem do crate (`CARGO_PKG_VERSION`).
pub fn build_diagnostic_report(config: &Config) -> String {
    let version = env!("CARGO_PKG_VERSION");
    let generated_at = now_iso8601_utc();
    let windows = windows_version_string();
    let system_info = collect_system_info(version, &windows, std::env::consts::ARCH);
    let store_summary = collect_store_summary(config);
    let log_sections = default_log_sections();
    render_report(
        version,
        &generated_at,
        &system_info,
        &store_summary,
        &log_sections,
    )
}

/// Lista de caminhos padrão de log (útil para testes/documentação).
pub fn default_log_paths() -> Vec<(&'static str, Option<PathBuf>)> {
    let logs_dir = crate::uninstall::default_appdata_dir()
        .map(|appdata| crate::uninstall::hub_logs_dir_in(&appdata));
    vec![
        (
            HUB_LOG_FILE,
            logs_dir.as_ref().map(|dir| dir.join(HUB_LOG_FILE)),
        ),
        (
            ABSOLEM_LOG_FILE,
            logs_dir.as_ref().map(|dir| dir.join(ABSOLEM_LOG_FILE)),
        ),
    ]
}

pub mod ipc;

#[cfg(test)]
#[path = "mod.test.rs"]
mod tests;
