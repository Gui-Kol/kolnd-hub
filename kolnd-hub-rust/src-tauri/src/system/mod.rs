//! Domínios de sistema da tela Meu PC (Task 13).
//!
//! Todo acesso ao Windows passa por comandos assíncronos (executados fora da
//! thread da UI via `tauri::async_runtime::spawn_blocking`) e por APIs locais
//! permitidas. Nenhum dado sai da máquina: nada de telemetria, rede ou logs com
//! valores do PC (nomes de processos, IP, MAC, serial, rótulo de volume).

#![allow(dead_code)]

pub mod benchmark;
pub mod display;
pub mod gpu;
pub mod health;
pub mod hwmon;
pub mod memory;
pub mod network;
pub mod power;
pub mod process;
pub mod programs;
pub mod ram_auto;
pub mod rede_dns;
pub mod saude;
pub mod smbios;
pub mod speedtest;
pub mod startup;
pub mod temp_clean;
pub mod video;
pub mod winget;

use std::time::{SystemTime, UNIX_EPOCH};

pub use crate::store_schema::now_ms;

/// Formata um instante em ISO 8601 UTC com milissegundos (`YYYY-MM-DDTHH:MM:SS.mmmZ`).
pub fn iso8601_utc(time: SystemTime) -> String {
    let duration = time.duration_since(UNIX_EPOCH).unwrap_or_default();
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

/// Instante atual em ISO 8601 UTC com milissegundos.
pub fn now_iso() -> String {
    iso8601_utc(SystemTime::now())
}

const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Codifica bytes em base64 padrão (sem dependência externa).
pub fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(BASE64_ALPHABET[((triple >> 18) & 0x3F) as usize] as char);
        out.push(BASE64_ALPHABET[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(BASE64_ALPHABET[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(BASE64_ALPHABET[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn base64_value(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

/// Decodifica base64 padrão; qualquer caractere inválido ou tamanho inválido → `None`.
pub fn base64_decode(text: &str) -> Option<Vec<u8>> {
    let bytes: Vec<u8> = text
        .bytes()
        .filter(|byte| !byte.is_ascii_whitespace())
        .collect();
    if bytes.is_empty() || !bytes.len().is_multiple_of(4) {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for chunk in bytes.chunks(4) {
        let c0 = base64_value(chunk[0])?;
        let c1 = base64_value(chunk[1])?;
        let c2 = if chunk[2] == b'=' {
            None
        } else {
            Some(base64_value(chunk[2])?)
        };
        let c3 = if chunk[3] == b'=' {
            None
        } else {
            Some(base64_value(chunk[3])?)
        };
        out.push((c0 << 2) | (c1 >> 4));
        if let Some(c2) = c2 {
            out.push(((c1 & 0x0F) << 4) | (c2 >> 2));
            if let Some(c3) = c3 {
                out.push(((c2 & 0x03) << 6) | c3);
            }
        } else if c3.is_some() {
            return None;
        }
    }
    Some(out)
}

/// Codifica um script PowerShell em `-EncodedCommand` (UTF-16LE + base64).
pub fn encode_powershell_script(script: &str) -> String {
    let mut bytes = Vec::with_capacity(script.len() * 2);
    for unit in script.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    base64_encode(&bytes)
}

/// Executa um script PowerShell sem janela, sem perfil e sem shell.
pub fn run_powershell(script: &str, timeout_ms: u64) -> process::ProcessOutput {
    let encoded = encode_powershell_script(script);
    process::run_process(
        "powershell.exe",
        &[
            "-NoProfile".to_owned(),
            "-NonInteractive".to_owned(),
            "-ExecutionPolicy".to_owned(),
            "Bypass".to_owned(),
            "-EncodedCommand".to_owned(),
            encoded,
        ],
        timeout_ms,
    )
}

/// Escapa aspas simples para literal PowerShell (`'` → `''`).
pub fn ps_quote(value: &str) -> String {
    value.replace('\'', "''")
}

#[cfg(test)]
#[path = "mod.test.rs"]
mod tests;
