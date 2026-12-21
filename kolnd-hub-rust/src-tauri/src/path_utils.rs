//! Utilitários de caminho compartilhados pelo IPC (diálogos, shell e ícone).
//!
//! Espelham `expandPath`/`resolvePath` do Electron (`kolnd-hub/src/main/processManager.ts`):
//! - expande `~`/`~/` com o diretório do usuário;
//! - expande `%VAR%` com o ambiente do processo (mantendo o texto original se a
//!   variável não existir);
//! - resolve caminhos relativos contra a base do app (cwd em build de
//!   desenvolvimento; pasta do executável em produção);
//! - normaliza lexicalmente (`a/./b/../c` → `a/c`) sem tocar no disco.
//!
//! Nada aqui acessa a rede nem loga valores: os caminhos são dados locais do
//! usuário e nunca entram no log global.

#![allow(dead_code)]

pub use crate::games::icons::normalize_lexical;
use std::path::{Path, PathBuf};

/// Expande `%VAR%` usando o lookup informado (variável ausente preserva o texto).
/// Comportamento equivalente ao `replace(/%([^%]+)%/g, …)` do Electron.
pub fn expand_env_vars_with(input: &str, lookup: impl Fn(&str) -> Option<String>) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut index = 0usize;
    while index < chars.len() {
        if chars[index] == '%' {
            if let Some(relative_end) = chars[index + 1..].iter().position(|ch| *ch == '%') {
                let end = index + 1 + relative_end;
                if end > index + 1 {
                    let name: String = chars[index + 1..end].iter().collect();
                    match lookup(&name) {
                        Some(value) => out.push_str(&value),
                        None => out.extend(&chars[index..=end]),
                    }
                    index = end + 1;
                    continue;
                }
            }
        }
        out.push(chars[index]);
        index += 1;
    }
    out
}

/// Expande `%VAR%` com o ambiente do processo atual.
pub fn expand_env_vars(input: &str) -> String {
    expand_env_vars_with(input, |name| std::env::var(name).ok())
}

/// Expande `~` e `~/…`/`~\…` contra `home` (sem home, devolve só o texto aparado).
pub fn expand_home_with(input: &str, home: Option<&Path>) -> String {
    let trimmed = input.trim();
    let Some(home) = home else {
        return trimmed.to_owned();
    };
    if trimmed == "~" {
        return home.to_string_lossy().into_owned();
    }
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        return home.join(rest).to_string_lossy().into_owned();
    }
    trimmed.to_owned()
}

/// Ordem do `expandPath` do Electron: `trim` → `~` → `%VAR%`.
pub fn expand_path_with(
    input: &str,
    home: Option<&Path>,
    lookup: impl Fn(&str) -> Option<String>,
) -> String {
    let expanded_home = expand_home_with(input, home);
    expand_env_vars_with(&expanded_home, lookup)
}

/// Resolve `input` contra `base_dir` (caminho absoluto é preservado) e normaliza
/// lexicalmente. Nunca acessa o disco.
pub fn resolve_path_with(
    base_dir: &Path,
    input: &str,
    home: Option<&Path>,
    lookup: impl Fn(&str) -> Option<String>,
) -> PathBuf {
    let expanded = expand_path_with(input, home, lookup);
    let candidate = PathBuf::from(expanded);
    if candidate.is_absolute() {
        normalize_lexical(&candidate)
    } else {
        normalize_lexical(&base_dir.join(candidate))
    }
}

/// Diretório do usuário (`USERPROFILE` no Windows, `HOME` nos demais).
pub fn default_home_dir() -> Option<PathBuf> {
    let raw = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    if raw.is_empty() {
        return None;
    }
    Some(PathBuf::from(raw))
}

/// Base de resolução de caminhos relativos: em build de desenvolvimento o
/// diretório atual (equivalente a `is.dev ? process.cwd()` do Electron) e em
/// produção a pasta do executável (`dirname(app.getPath('exe'))`).
pub fn app_base_dir() -> PathBuf {
    if !cfg!(debug_assertions) {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(parent) = exe.parent() {
                return parent.to_path_buf();
            }
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// Resolve com o ambiente atual (`default_home_dir` + variáveis do processo).
pub fn resolve_path(base_dir: &Path, input: &str) -> PathBuf {
    let home = default_home_dir();
    resolve_path_with(base_dir, input, home.as_deref(), |name| {
        std::env::var(name).ok()
    })
}

/// Resolve contra `app_base_dir()` com o ambiente atual.
pub fn resolve_path_default(input: &str) -> PathBuf {
    resolve_path(&app_base_dir(), input)
}

#[cfg(test)]
#[path = "path_utils.test.rs"]
mod tests;
