//! Resíduos da aba **Programas**: pré-visualização e exclusão de pastas de
//! cache/configuração deixadas por apps desinstalados.
//!
//! Escopo: somente pastas (nada de chaves de registro, serviços ou tarefas).
//! Raízes permitidas: `%APPDATA%`, `%LOCALAPPDATA%`, `%LOCALAPPDATA%\Programs`
//! e `%ProgramData%`. Só filhos diretos dessas raízes podem ser apagados;
//! symlinks/junctions e nomes protegidos são recusados. Toda operação de disco
//! roda dentro de `spawn_blocking` no handler IPC (nunca na thread da UI).

#![allow(dead_code)]

use super::{
    is_absolute_windows_path, is_protected_program_name, normalize_program_name,
    resolve_program_entry_by_id, ProgramRecord,
};
use crate::games::icons::normalize_lexical;
use crate::logger;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub const RESIDUE_TIME_LIMIT_MS: u64 = 3000;
pub const RESIDUE_MAX_DEPTH: usize = 8;
pub const RESIDUE_MAX_ENTRIES: usize = 20_000;
pub const RESIDUE_BLOCKED_BASENAMES: [&str; 5] =
    ["microsoft", "windows", "temp", "programs", "common files"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgramaResidue {
    pub path: String,
    pub size_bytes: Option<u64>,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgramasResiduesResult {
    pub id: String,
    pub name: String,
    pub residues: Vec<ProgramaResidue>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgramaDeleteResidueError {
    pub path: String,
    pub error: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgramaDeleteResiduesResult {
    pub ok: bool,
    pub deleted: Vec<String>,
    pub errors: Vec<ProgramaDeleteResidueError>,
}

/// Normaliza um caminho Windows para comparação (barras consistentes, sem
/// separadores repetidos, sem barra final, minúsculo). Preserva o prefixo UNC.
pub fn normalize_windows_path_for_compare(value: &str) -> String {
    let replaced = value.trim().replace('/', "\\");
    let leading_unc = replaced.starts_with("\\\\");
    let body = if leading_unc {
        &replaced[2..]
    } else {
        replaced.as_str()
    };
    let mut collapsed = String::with_capacity(body.len());
    let mut previous_sep = false;
    for ch in body.chars() {
        if ch == '\\' {
            if !previous_sep {
                collapsed.push('\\');
            }
            previous_sep = true;
        } else {
            collapsed.push(ch);
            previous_sep = false;
        }
    }
    let collapsed = collapsed.trim_start_matches('\\').to_owned();
    let mut normalized = if leading_unc {
        format!("\\\\{collapsed}")
    } else {
        collapsed
    };
    while normalized.ends_with('\\') {
        normalized.pop();
    }
    normalized.to_lowercase()
}

/// `true` quando o nome da pasta está na lista de pastas protegidas.
pub fn is_blocked_residue_name(name: &str) -> bool {
    let normalized = normalize_program_name(name);
    RESIDUE_BLOCKED_BASENAMES.contains(&normalized.as_str())
}

/// Raízes permitidas a partir das variáveis de ambiente atuais.
pub fn collect_residue_roots() -> Vec<PathBuf> {
    let appdata = std::env::var_os("APPDATA")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    let local = std::env::var_os("LOCALAPPDATA")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    let program_data = std::env::var_os("ProgramData")
        .or_else(|| std::env::var_os("PROGRAMDATA"))
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    collect_residue_roots_from(
        appdata.as_deref(),
        local.as_deref(),
        program_data.as_deref(),
    )
}

/// Raízes permitidas a partir de caminhos injetados (testável sem ambiente).
pub fn collect_residue_roots_from(
    appdata: Option<&Path>,
    local_appdata: Option<&Path>,
    program_data: Option<&Path>,
) -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(path) = appdata {
        candidates.push(path.to_path_buf());
    }
    if let Some(path) = local_appdata {
        candidates.push(path.to_path_buf());
        candidates.push(path.join("Programs"));
    }
    if let Some(path) = program_data {
        candidates.push(path.to_path_buf());
    }
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for candidate in candidates {
        if candidate.as_os_str().is_empty() {
            continue;
        }
        let display = candidate.to_string_lossy();
        if !is_absolute_windows_path(&display) {
            continue;
        }
        let resolved = normalize_lexical(&candidate);
        let key = normalize_windows_path_for_compare(&resolved.to_string_lossy());
        if key.is_empty() || seen.contains(&key) {
            continue;
        }
        seen.push(key);
        roots.push(resolved);
    }
    roots
}

/// Alvos de casamento: nome normalizado do app e do editor.
pub fn residue_targets(name: &str, publisher: Option<&str>) -> Vec<String> {
    let mut targets: Vec<String> = Vec::new();
    for raw in [Some(name), publisher].into_iter().flatten() {
        let normalized = normalize_program_name(raw);
        if !normalized.is_empty() && !targets.contains(&normalized) {
            targets.push(normalized);
        }
    }
    targets
}

fn is_safe_directory(path: &Path) -> bool {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return false;
    };
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return false;
        }
    }
    true
}

fn scan_root(root: &Path, targets: &[String]) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut candidates: Vec<PathBuf> = Vec::new();
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() || file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_blocked_residue_name(&name) || is_protected_program_name(&name) {
            continue;
        }
        if !targets.contains(&normalize_program_name(&name)) {
            continue;
        }
        let path = entry.path();
        if is_safe_directory(&path) {
            candidates.push(path);
        }
    }
    candidates
}

/// Mede o tamanho da pasta com tetos de tempo, profundidade e entradas.
pub fn measure_directory(
    root: &Path,
    time_limit_ms: u64,
    max_depth: usize,
    max_entries: usize,
) -> (u64, bool) {
    let started = Instant::now();
    let deadline = Duration::from_millis(time_limit_ms.max(1));
    let mut pending: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    let mut total: u64 = 0;
    let mut visited: usize = 0;
    let mut truncated = false;

    'outer: while let Some((dir, depth)) = pending.pop() {
        if started.elapsed() > deadline {
            truncated = true;
            break;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            truncated = true;
            continue;
        };
        for entry in entries {
            let Ok(entry) = entry else {
                truncated = true;
                continue;
            };
            visited += 1;
            if visited > max_entries {
                truncated = true;
                break 'outer;
            }
            let Ok(file_type) = entry.file_type() else {
                truncated = true;
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            if file_type.is_dir() {
                if depth >= max_depth {
                    truncated = true;
                    continue;
                }
                pending.push((entry.path(), depth + 1));
                continue;
            }
            if !file_type.is_file() {
                continue;
            }
            match entry.metadata() {
                Ok(metadata) => total = total.saturating_add(metadata.len()),
                Err(_) => truncated = true,
            }
            if started.elapsed() > deadline {
                truncated = true;
                break 'outer;
            }
        }
    }
    (total, truncated)
}

/// Procura pastas de resíduos de uma entrada já resolvida nas raízes dadas.
pub fn find_residues_for_entry(
    entry: &ProgramRecord,
    roots: &[PathBuf],
) -> ProgramasResiduesResult {
    let targets = residue_targets(&entry.name, entry.publisher.as_deref());
    if targets.is_empty() {
        return ProgramasResiduesResult {
            id: entry.id.clone(),
            name: entry.name.clone(),
            residues: Vec::new(),
        };
    }
    let mut seen: Vec<String> = Vec::new();
    let mut residues: Vec<ProgramaResidue> = Vec::new();
    for root in roots {
        for path in scan_root(root, &targets) {
            let display = path.to_string_lossy().into_owned();
            let key = normalize_windows_path_for_compare(&display);
            if seen.contains(&key) {
                continue;
            }
            seen.push(key);
            let (size_bytes, truncated) = measure_directory(
                &path,
                RESIDUE_TIME_LIMIT_MS,
                RESIDUE_MAX_DEPTH,
                RESIDUE_MAX_ENTRIES,
            );
            residues.push(ProgramaResidue {
                path: display,
                size_bytes: Some(size_bytes),
                truncated,
            });
        }
    }
    residues.sort_by(|left, right| {
        left.path
            .to_lowercase()
            .cmp(&right.path.to_lowercase())
            .then_with(|| left.path.cmp(&right.path))
    });
    ProgramasResiduesResult {
        id: entry.id.clone(),
        name: entry.name.clone(),
        residues,
    }
}

/// Procura resíduos (pastas) de um programa pelo id opaco. Aceita o cache em
/// memória da sessão porque o app pode ter acabado de ser desinstalado.
pub fn find_programa_residues(id: &str) -> Result<ProgramasResiduesResult, String> {
    let entry = resolve_program_entry_by_id(id, true)?;
    let roots = collect_residue_roots();
    Ok(find_residues_for_entry(&entry, &roots))
}

/// Valida um caminho de resíduo antes de qualquer exclusão.
pub fn validate_residue_path(target: &str, roots: &[PathBuf]) -> Result<(), String> {
    if target.trim().is_empty() {
        return Err("Caminho vazio.".to_owned());
    }
    let normalized = normalize_windows_path_for_compare(target);
    if !is_absolute_windows_path(&normalized) {
        return Err("O caminho do resíduo precisa ser absoluto.".to_owned());
    }
    let parts: Vec<&str> = normalized.split('\\').collect();
    if parts.iter().any(|part| *part == "." || *part == "..") {
        return Err("O caminho contém segmentos inválidos (./..).".to_owned());
    }
    let Some(base) = parts.last().copied() else {
        return Err("Caminho sem nome de pasta.".to_owned());
    };
    if base.is_empty() {
        return Err("Caminho sem nome de pasta.".to_owned());
    }
    if is_blocked_residue_name(base) {
        return Err(format!("Pasta protegida ({base}) — não pode ser apagada."));
    }
    let mut matched_root = false;
    for root in roots {
        let normalized_root = normalize_windows_path_for_compare(&root.to_string_lossy());
        if normalized_root.is_empty() {
            continue;
        }
        if normalized == normalized_root {
            return Err("A própria raiz permitida não pode ser apagada.".to_owned());
        }
        let prefix = format!("{normalized_root}\\");
        if !normalized.starts_with(&prefix) {
            continue;
        }
        matched_root = true;
        let relative = &normalized[prefix.len()..];
        if !relative.is_empty() && !relative.contains('\\') {
            return Ok(());
        }
    }
    if matched_root {
        Err("Só pastas diretamente dentro das raízes permitidas.".to_owned())
    } else {
        Err("Caminho fora das raízes permitidas.".to_owned())
    }
}

/// Valida e apaga as pastas de resíduos escolhidas contra as raízes dadas.
/// Falha de um item não impede os outros.
pub fn delete_residues_in(paths: &[String], roots: &[PathBuf]) -> ProgramaDeleteResiduesResult {
    let mut deleted: Vec<String> = Vec::new();
    let mut errors: Vec<ProgramaDeleteResidueError> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for raw_path in paths {
        let trimmed = raw_path.trim();
        if trimmed.is_empty() {
            errors.push(ProgramaDeleteResidueError {
                path: raw_path.clone(),
                error: "Caminho vazio.".to_owned(),
            });
            continue;
        }
        let key = normalize_windows_path_for_compare(trimmed);
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        if let Err(reason) = validate_residue_path(trimmed, roots) {
            errors.push(ProgramaDeleteResidueError {
                path: trimmed.to_owned(),
                error: reason,
            });
            continue;
        }
        let target = normalize_lexical(Path::new(trimmed));
        let target_display = target.to_string_lossy().into_owned();
        if let Err(reason) = validate_residue_path(&target_display, roots) {
            errors.push(ProgramaDeleteResidueError {
                path: trimmed.to_owned(),
                error: reason,
            });
            continue;
        }
        let base = target
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("");
        if is_protected_program_name(base) {
            errors.push(ProgramaDeleteResidueError {
                path: trimmed.to_owned(),
                error: "Pasta do próprio Hub/Kloud Games — protegida.".to_owned(),
            });
            continue;
        }
        if !is_safe_directory(&target) {
            errors.push(ProgramaDeleteResidueError {
                path: trimmed.to_owned(),
                error: "O caminho não é uma pasta válida (ou é um link).".to_owned(),
            });
            continue;
        }
        match fs::remove_dir_all(&target) {
            Ok(()) => deleted.push(target_display),
            Err(_) => {
                logger::warn("system", "programas: falha ao apagar pasta de resíduos");
                errors.push(ProgramaDeleteResidueError {
                    path: trimmed.to_owned(),
                    error: "Não foi possível excluir a pasta de resíduos.".to_owned(),
                });
            }
        }
    }
    ProgramaDeleteResiduesResult {
        ok: errors.is_empty(),
        deleted,
        errors,
    }
}

/// Valida e apaga as pastas de resíduos escolhidas nas raízes permitidas.
pub fn delete_programa_residues(paths: &[String]) -> ProgramaDeleteResiduesResult {
    let roots = collect_residue_roots();
    delete_residues_in(paths, &roots)
}

#[cfg(test)]
#[path = "residues.test.rs"]
mod tests;
