//! Localização do executável principal de um jogo instalado.
//!
//! Porte da heurística do Electron (`games/exeFinder.ts`): varre a pasta de
//! instalação até profundidade 2, sem seguir links, ignora instaladores,
//! redistribuíveis e pastas de ferramentas, prioriza a raiz e prefere o
//! binário cujo nome lembra a pasta do jogo (senão o maior `.exe` da raiz).
//! Leitura apenas — nenhuma escrita no disco.

#![allow(dead_code)]

use std::fs;
use std::path::{Path, PathBuf};

/// Profundidade máxima da varredura a partir da raiz do jogo (0 = só a raiz).
pub const EXE_SCAN_MAX_DEPTH: usize = 2;

/// Padrões de executável que nunca são o jogo em si (instaladores/crash handlers).
const EXE_EXCLUDE_SUBSTRINGS: [&str; 4] = ["setup", "redist", "crashhandler", "prereq"];
const EXE_EXCLUDE_PREFIXES: [&str; 4] = ["unins", "vc_redist", "unitycrashhandler", "ueprereq"];

/// Pastas de ferramentas/redistribuíveis (comparadas normalizadas).
const EXE_TOOL_DIRECTORIES: [&str; 16] = [
    "tools",
    "tool",
    "redist",
    "redists",
    "redistributable",
    "redistributables",
    "commonredist",
    "support",
    "installers",
    "installer",
    "directx",
    "vcredist",
    "dotnet",
    "battleye",
    "easyanticheat",
    "steamworks",
];

struct ExeCandidate {
    path: PathBuf,
    size: u64,
    depth: usize,
}

fn is_excluded_exe_name(file_name: &str) -> bool {
    let lower = file_name.to_ascii_lowercase();
    if EXE_EXCLUDE_PREFIXES
        .iter()
        .any(|prefix| lower.starts_with(prefix))
    {
        return true;
    }
    EXE_EXCLUDE_SUBSTRINGS
        .iter()
        .any(|part| lower.contains(part))
}

/// Normaliza para comparação heurística: minúsculas, só alfanumérico.
pub fn normalize_for_match(value: &str) -> String {
    value
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .map(|ch| ch.to_ascii_lowercase())
        .collect()
}

pub fn is_tool_directory(directory_name: &str) -> bool {
    let normalized = normalize_for_match(directory_name);
    EXE_TOOL_DIRECTORIES.contains(&normalized.as_str())
}

fn is_exe_file(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
}

fn collect_candidates(root: &Path) -> Vec<ExeCandidate> {
    let mut candidates = Vec::new();
    let mut pending: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    while let Some((dir, depth)) = pending.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            // Nunca seguir links/reparse points (evita sair da pasta do jogo).
            if file_type.is_symlink() {
                continue;
            }
            let name = entry.file_name();
            let name_text = name.to_string_lossy();
            let full_path = entry.path();
            if file_type.is_dir() {
                if depth < EXE_SCAN_MAX_DEPTH && !is_tool_directory(&name_text) {
                    pending.push((full_path, depth + 1));
                }
                continue;
            }
            if !file_type.is_file() || !is_exe_file(&full_path) {
                continue;
            }
            if is_excluded_exe_name(&name_text) {
                continue;
            }
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            candidates.push(ExeCandidate {
                path: full_path,
                size: metadata.len(),
                depth,
            });
        }
    }
    candidates
}

/// Varre `install_path` e devolve o executável escolhido, ou `None`.
pub fn find_game_executable(install_path: &Path) -> Option<PathBuf> {
    let metadata = fs::metadata(install_path).ok()?;
    if !metadata.is_dir() {
        return None;
    }
    let candidates = collect_candidates(install_path);
    if candidates.is_empty() {
        return None;
    }

    let has_root = candidates.iter().any(|candidate| candidate.depth == 0);
    let pool: Vec<&ExeCandidate> = candidates
        .iter()
        .filter(|candidate| !has_root || candidate.depth == 0)
        .collect();

    // (a) nome do exe relacionado ao nome da pasta de instalação.
    let folder_key = install_path
        .file_name()
        .map(|name| normalize_for_match(&name.to_string_lossy()))
        .unwrap_or_default();
    if !folder_key.is_empty() {
        for candidate in &pool {
            let exe_key = candidate
                .path
                .file_stem()
                .map(|stem| normalize_for_match(&stem.to_string_lossy()))
                .unwrap_or_default();
            if exe_key.len() < 4 {
                continue;
            }
            if exe_key.contains(&folder_key) || folder_key.contains(&exe_key) {
                return Some(candidate.path.clone());
            }
        }
    }

    // (b) maior `.exe` do pool (empate determinístico pelo caminho).
    let mut sorted: Vec<&ExeCandidate> = pool;
    sorted.sort_by(|left, right| {
        right
            .size
            .cmp(&left.size)
            .then_with(|| left.path.cmp(&right.path))
    });
    sorted.first().map(|candidate| candidate.path.clone())
}

/// Deriva a raiz da instalação de um jogo Steam a partir do caminho salvo
/// (`...\steamapps\common\<installDir>\...`). `None` se o formato não casar.
pub fn steam_game_root_from_exe(exe_path: &str) -> Option<PathBuf> {
    let trimmed = exe_path.trim();
    if trimmed.is_empty() {
        return None;
    }
    let normalized = trimmed.replace('/', "\\");
    let marker = "\\steamapps\\common\\";
    let lower = normalized.to_ascii_lowercase();
    let index = lower.find(marker)?;
    let common_end = index + marker.len();
    let rest = normalized.get(common_end..)?;
    let install_dir = rest.split('\\').next().unwrap_or("").trim();
    if install_dir.is_empty() {
        return None;
    }
    let common_prefix = normalized.get(..common_end)?;
    Some(PathBuf::from(format!("{common_prefix}{install_dir}")))
}

// Testes co-localizados (relação do exe, exclusões, raiz Steam).
#[cfg(test)]
#[path = "exe_finder.test.rs"]
mod tests;
