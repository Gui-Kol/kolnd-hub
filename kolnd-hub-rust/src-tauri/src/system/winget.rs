//! Atualizações de programas via `winget` (somente leitura na listagem;
//! upgrade/cancelamento explícitos do usuário).
//!
//! - lista de upgrades com cache em memória de 10 minutos (`force` ignora o cache);
//! - execução assíncrona sem shell (`winget` recebe argumentos em array), com
//!   timeout e cancelamento cooperativo (kill + wait);
//! - parsers puros para a tabela, progresso e códigos ANSI;
//! - nenhum dado é enviado para fora nem gravado em log.

#![allow(dead_code)]

use crate::ipc::validation::{ValidationError, ValidatorRule};
use crate::logger;
use crate::system::now_iso;
use crate::system::process::{run_process, run_process_cancellable};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const WINGET_LIST_TIMEOUT_MS: u64 = 180_000;
pub const WINGET_UPGRADE_TIMEOUT_MS: u64 = 180_000;
pub const WINGET_CACHE_TTL_MS: u64 = 10 * 60 * 1000;
pub const WINGET_ID_MAX_LENGTH: usize = 128;
pub const UPGRADE_LOG_MAX_LINES: usize = 50;
pub const UPGRADE_LOG_MAX_CHARS: usize = 3000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WingetUpgrade {
    pub name: String,
    pub id: String,
    pub current_version: String,
    pub available_version: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WingetListResult {
    pub ok: bool,
    pub items: Vec<WingetUpgrade>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub winget_missing: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_cache: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WingetUpgradeResult {
    pub ok: bool,
    pub exit_code: Option<i32>,
    pub log: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WingetCancelResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

struct CachedList {
    items: Vec<WingetUpgrade>,
    checked_at: String,
    at: Instant,
}

/// Estado compartilhado do winget (cache de lista + upgrade em andamento).
#[derive(Default)]
pub struct WingetState {
    cache: Mutex<Option<CachedList>>,
    running: AtomicBool,
    cancel: AtomicBool,
}

impl WingetState {
    pub fn new() -> Self {
        Self::default()
    }

    fn invalidate_cache(&self) {
        if let Ok(mut guard) = self.cache.lock() {
            *guard = None;
        }
    }
}

/// Regra de validação (Task 04) para id de pacote do winget.
#[derive(Debug, Clone, Copy)]
pub struct WingetIdRule;

impl ValidatorRule for WingetIdRule {
    type Output = String;

    fn validate(&self, value: &Value) -> Result<String, ValidationError> {
        let raw = value
            .as_str()
            .ok_or_else(|| ValidationError::invalid_type("id"))?;
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(ValidationError::empty("id"));
        }
        if trimmed.len() > WINGET_ID_MAX_LENGTH {
            return Err(ValidationError::too_long("id", WINGET_ID_MAX_LENGTH));
        }
        let valid = trimmed
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '+' | '-'));
        if !valid {
            return Err(ValidationError::invalid_format("id"));
        }
        Ok(trimmed.to_owned())
    }
}

/// Remove sequências ANSI (cor/controle de cursor) da saída do winget.
pub fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            for next in chars.by_ref() {
                if next.is_ascii_alphabetic() {
                    break;
                }
            }
            continue;
        }
        out.push(ch);
    }
    out
}

/// Divide a saída em linhas tolerantes a `\r`, `\n` e `\r\n`, sem vazias finais.
pub fn output_lines(text: &str) -> Vec<String> {
    let clean = strip_ansi(text);
    let mut lines: Vec<String> = Vec::new();
    for segment in clean.split(['\r', '\n']) {
        lines.push(segment.to_owned());
    }
    while lines.last().is_some_and(|line| line.trim().is_empty()) {
        lines.pop();
    }
    lines
}

/// Últimas `n` linhas (com teto de caracteres), para o laudo do upgrade.
pub fn last_lines(text: &str, n: usize) -> String {
    let lines = output_lines(text);
    let start = lines.len().saturating_sub(n);
    let joined = lines[start..].join("\n");
    if joined.chars().count() > UPGRADE_LOG_MAX_CHARS {
        let skip = joined.chars().count() - UPGRADE_LOG_MAX_CHARS;
        joined.chars().skip(skip).collect()
    } else {
        joined
    }
}

/// Extrai o percentual mais recente da saída do winget (0–100), ou `None`.
pub fn parse_progress_percent(text: &str) -> Option<u32> {
    if text.is_empty() {
        return None;
    }
    let clean = strip_ansi(text);
    for segment in clean.split(['\r', '\n']).rev() {
        let chars: Vec<char> = segment.chars().collect();
        let mut last_percent: Option<u32> = None;
        for index in 0..chars.len() {
            if chars[index] != '%' {
                continue;
            }
            let mut end = index;
            while end > 0 && chars[end - 1].is_whitespace() {
                end -= 1;
            }
            let mut start = end;
            while start > 0
                && (chars[start - 1].is_ascii_digit()
                    || chars[start - 1] == '.'
                    || chars[start - 1] == ',')
            {
                start -= 1;
            }
            let mut digits = String::new();
            for ch in &chars[start..end] {
                if ch.is_ascii_digit() {
                    digits.push(*ch);
                } else {
                    break;
                }
            }
            if let Ok(parsed) = digits.parse::<u32>() {
                last_percent = Some(parsed.min(100));
            }
        }
        if last_percent.is_some() {
            return last_percent;
        }
    }
    None
}

fn slice_chars(chars: &[char], start: usize, end: usize) -> String {
    let end = end.min(chars.len());
    let start = start.min(end);
    chars[start..end]
        .iter()
        .collect::<String>()
        .trim()
        .to_owned()
}

/// Minúscula ASCII dobrada para comparação: acentos comuns do pt-BR caem na
/// letra base (`Versão` → `versao`, `Disponível` → `disponivel`). Mantém 1:1
/// por caractere para que as posições de coluna do cabeçalho continuem válidas.
fn fold_char(ch: char) -> char {
    let lower = ch.to_lowercase().next().unwrap_or(ch);
    match lower {
        'á' | 'à' | 'â' | 'ã' | 'ä' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' => 'i',
        'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        'ç' => 'c',
        other => other,
    }
}

fn fold_chars(text: &str) -> Vec<char> {
    text.chars().map(fold_char).collect()
}

fn folded_lower(text: &str) -> String {
    fold_chars(text).into_iter().collect()
}

fn find_header_token(chars: &[char], token: &str, from: usize) -> Option<usize> {
    let token_chars: Vec<char> = fold_chars(token);
    if token_chars.is_empty() || chars.len() < token_chars.len() {
        return None;
    }
    let mut index = from;
    while index + token_chars.len() <= chars.len() {
        let before = index == 0 || chars[index - 1].is_whitespace();
        let after = index + token_chars.len() == chars.len()
            || chars[index + token_chars.len()].is_whitespace();
        let matches = before
            && after
            && chars[index..index + token_chars.len()]
                .iter()
                .zip(token_chars.iter())
                .all(|(left, right)| left == right);
        if matches {
            return Some(index);
        }
        index += 1;
    }
    None
}

/// Procura a primeira ocorrência de qualquer um dos apelidos (pt-BR/en-US).
fn find_header_any(chars: &[char], tokens: &[&str], from: usize) -> Option<usize> {
    let mut best: Option<usize> = None;
    for token in tokens {
        if let Some(index) = find_header_token(chars, token, from) {
            if best.is_none_or(|current| index < current) {
                best = Some(index);
            }
        }
    }
    best
}

/// Colunas da tabela do winget a partir da linha de cabeçalho, em pt-BR
/// (`Nome  ID  Versão  Disponível  Origem`) ou em inglês
/// (`Name  Id  Version  Available  Source`).
fn header_columns(header: &str) -> Option<Vec<(usize, usize)>> {
    let chars = fold_chars(header);
    let name = find_header_any(&chars, &["nome", "name"], 0)?;
    let id = find_header_any(&chars, &["identificador", "id"], name + 1)?;
    let version = find_header_any(&chars, &["versao", "version"], id + 1)?;
    let available = find_header_any(&chars, &["disponivel", "available"], version + 1)?;
    let source = find_header_any(&chars, &["origem", "source"], available + 1);
    let line_len = chars.len();
    Some(vec![
        (name, id),
        (id, version),
        (version, available),
        (available, source.unwrap_or(line_len)),
    ])
}

/// Marcadores (já dobrados: minúsculos e sem acento) de "nenhuma atualização".
const NO_UPDATE_MARKERS: [&str; 14] = [
    "no installed package found",
    "no applicable update found",
    "no newer package versions found",
    "no upgrades available",
    "no updates available",
    "0 upgrades available",
    "0 updates available",
    "nenhuma atualizacao disponivel",
    "nenhuma atualizacao aplicavel",
    "nenhuma atualizacao encontrada",
    "nao ha atualizacoes",
    "0 atualizacoes disponiveis",
    "nenhum pacote instalado encontrado",
    "tudo atualizado",
];

fn has_no_update_marker(text: &str) -> bool {
    let folded = folded_lower(text);
    NO_UPDATE_MARKERS
        .iter()
        .any(|marker| folded.contains(marker))
}

/// Saída degenerada das flags `--accept-*` em algumas versões do winget
/// (tabela de 2 colunas + "Multiple installed packages found…"): precisa
/// refazer a consulta sem as flags em vez de tratar como lista vazia.
pub fn is_degenerate_list_output(text: &str) -> bool {
    let folded = folded_lower(text);
    [
        "varios pacotes instalados encontraram criterios",
        "multiple installed packages found",
        "especifique um pacote usando --id",
        "specify a package using --id",
    ]
    .iter()
    .any(|marker| folded.contains(marker))
}

fn row_from_columns(line: &str, columns: &[(usize, usize)]) -> Option<WingetUpgrade> {
    let chars: Vec<char> = line.chars().collect();
    if columns.len() < 4 {
        return None;
    }
    let name = slice_chars(&chars, columns[0].0, columns[0].1);
    let id = slice_chars(&chars, columns[1].0, columns[1].1);
    let current_version = slice_chars(&chars, columns[2].0, columns[2].1);
    let available_version = slice_chars(&chars, columns[3].0, columns[3].1);
    if name.is_empty() || id.is_empty() || available_version.is_empty() {
        return None;
    }
    let id_valid = id
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '+' | '-'));
    if !id_valid {
        return None;
    }
    Some(WingetUpgrade {
        name,
        id,
        current_version,
        available_version,
    })
}

/// Interpreta a tabela de `winget upgrade` (colunas do cabeçalho). Retorna
/// `Err` quando não encontra cabeçalho/tabela reconhecível.
pub fn parse_upgrade_table(text: &str) -> Result<Vec<WingetUpgrade>, String> {
    let lines = output_lines(text);
    let header_index = lines.iter().position(|line| header_columns(line).is_some());
    let Some(header_index) = header_index else {
        if has_no_update_marker(&lines.join("\n")) {
            return Ok(Vec::new());
        }
        return Err("Não foi possível interpretar a lista de atualizações do winget.".to_owned());
    };
    let columns = header_columns(&lines[header_index]).ok_or_else(|| {
        "Não foi possível interpretar a lista de atualizações do winget.".to_owned()
    })?;
    let mut items = Vec::new();
    for line in lines.iter().skip(header_index + 1) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed
            .chars()
            .all(|ch| matches!(ch, '-' | '─' | '━' | '═') || ch.is_whitespace())
        {
            continue;
        }
        if has_no_update_marker(trimmed) {
            break;
        }
        if let Some(item) = row_from_columns(line, &columns) {
            items.push(item);
        }
    }
    Ok(items)
}

fn winget_list_args(with_accept_flags: bool) -> Vec<String> {
    if with_accept_flags {
        vec![
            "upgrade".to_owned(),
            "--accept-source-agreements".to_owned(),
            "--accept-package-agreements".to_owned(),
        ]
    } else {
        vec!["upgrade".to_owned()]
    }
}

fn run_winget_list(args: &[String]) -> Result<Vec<WingetUpgrade>, (String, bool)> {
    let output = run_process("winget", args, WINGET_LIST_TIMEOUT_MS);
    if output.spawn_error {
        return Err(("O winget não está disponível neste PC.".to_owned(), true));
    }
    if output.timed_out {
        return Err((
            "A consulta ao winget demorou mais que o esperado. Tente novamente.".to_owned(),
            false,
        ));
    }
    let combined = output.combined();
    if is_degenerate_list_output(&combined) {
        logger::info(
            "system",
            "winget: saída degenerada com --accept-*; tentando a listagem sem as flags",
        );
    }
    match parse_upgrade_table(&combined) {
        Ok(items) => Ok(items),
        Err(message) => Err((message, false)),
    }
}

/// Lista upgrades do winget usando cache de 10 minutos (ou executa agora com
/// `force`). Nunca entra em pânico e não abre janela.
pub fn list_upgrades(state: &WingetState, force: bool) -> WingetListResult {
    if !force {
        if let Ok(guard) = state.cache.lock() {
            if let Some(cached) = guard.as_ref() {
                if cached.at.elapsed() < Duration::from_millis(WINGET_CACHE_TTL_MS) {
                    return WingetListResult {
                        ok: true,
                        items: cached.items.clone(),
                        error: None,
                        winget_missing: None,
                        checked_at: Some(cached.checked_at.clone()),
                        from_cache: Some(true),
                    };
                }
            }
        }
    }

    let first = run_winget_list(&winget_list_args(true));
    let result = match first {
        Ok(items) => Ok(items),
        Err((_, true)) => Err(("O winget não está disponível neste PC.".to_owned(), true)),
        Err(_) => run_winget_list(&winget_list_args(false)).map_err(|(message, missing)| {
            if missing {
                ("O winget não está disponível neste PC.".to_owned(), true)
            } else {
                (message, false)
            }
        }),
    };

    match result {
        Ok(items) => {
            let checked_at = now_iso();
            if let Ok(mut guard) = state.cache.lock() {
                *guard = Some(CachedList {
                    items: items.clone(),
                    checked_at: checked_at.clone(),
                    at: Instant::now(),
                });
            }
            logger::info(
                "system",
                &format!("winget: {} atualização(ões) disponível(is)", items.len()),
            );
            WingetListResult {
                ok: true,
                items,
                error: None,
                winget_missing: None,
                checked_at: Some(checked_at),
                from_cache: Some(false),
            }
        }
        Err((message, missing)) => WingetListResult {
            ok: false,
            items: Vec::new(),
            error: Some(message),
            winget_missing: if missing { Some(true) } else { None },
            checked_at: None,
            from_cache: Some(false),
        },
    }
}

/// Valida o payload `{ "id": "..." }` de `system_winget_upgrade`.
pub fn validate_upgrade_payload(payload: &Value) -> Result<String, ValidationError> {
    let map = crate::ipc::validation::validate_strict_object(payload, "payload", &["id"], &["id"])?;
    let id = map.get("id").cloned().unwrap_or(Value::Null);
    WingetIdRule.validate(&id)
}

/// Atualiza um pacote do winget (assíncrono no chamador; timeout e cancelamento).
pub fn upgrade_one(state: &WingetState, id: &str) -> WingetUpgradeResult {
    if state.running.swap(true, Ordering::AcqRel) {
        return WingetUpgradeResult {
            ok: false,
            exit_code: None,
            log: String::new(),
            cancelled: None,
            error: Some("Já existe uma atualização em andamento.".to_owned()),
        };
    }
    state.cancel.store(false, Ordering::Release);
    let args = vec![
        "upgrade".to_owned(),
        "--id".to_owned(),
        id.to_owned(),
        "--exact".to_owned(),
        "--accept-package-agreements".to_owned(),
        "--accept-source-agreements".to_owned(),
    ];
    let output = run_process_cancellable("winget", &args, WINGET_UPGRADE_TIMEOUT_MS, &state.cancel);
    state.cancel.store(false, Ordering::Release);
    state.running.store(false, Ordering::Release);

    let log = last_lines(&output.combined(), UPGRADE_LOG_MAX_LINES);
    let ok = output.success();
    if ok {
        state.invalidate_cache();
    } else if output.timed_out {
        logger::warn("system", "winget: upgrade interrompido por timeout");
    } else if !output.spawn_error {
        logger::warn("system", "winget: upgrade não concluiu");
    }
    WingetUpgradeResult {
        ok,
        exit_code: output.code,
        log,
        cancelled: if output.cancelled { Some(true) } else { None },
        error: if output.spawn_error {
            Some("O winget não está disponível neste PC.".to_owned())
        } else if output.timed_out {
            Some("A atualização demorou mais que o esperado e foi interrompida.".to_owned())
        } else if output.cancelled {
            Some("Atualização cancelada.".to_owned())
        } else if !ok {
            Some("Não foi possível atualizar este pacote.".to_owned())
        } else {
            None
        },
    }
}

/// Sinaliza cancelamento do upgrade em andamento.
pub fn cancel_upgrade(state: &WingetState) -> WingetCancelResult {
    if !state.running.load(Ordering::Acquire) {
        return WingetCancelResult {
            ok: false,
            error: Some("Nenhuma atualização em andamento.".to_owned()),
        };
    }
    state.cancel.store(true, Ordering::Release);
    WingetCancelResult {
        ok: true,
        error: None,
    }
}

// Testes co-localizados (parsers puros da tabela, progresso, ANSI e ids).
#[cfg(test)]
#[path = "winget.test.rs"]
mod tests;
