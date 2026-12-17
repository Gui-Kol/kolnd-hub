//! Limpeza conservadora de arquivos temporários (somente leitura no preview;
//! remoção apenas com confirmação explícita).
//!
//! Mesmas regras do `tempCleaner.ts` do Electron:
//! - só as raízes `%TEMP%`/`%TMP%`, `%LOCALAPPDATA%\Temp` e
//!   `%SystemRoot%\Temp` (deduplicadas);
//! - remove somente arquivos com mais de 24 h sem alteração;
//! - nunca segue links simbólicos/reparse points nem sai da raiz;
//! - pastas em uso são contadas como ignoradas e a varredura continua;
//! - a pasta raiz em si nunca é removida.

#![allow(dead_code)]

use crate::logger;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const TEMP_MIN_AGE: Duration = Duration::from_secs(24 * 60 * 60);
pub const PREVIEW_MAX_ENTRIES: usize = 200;
pub const TEMP_MAX_DEPTH: usize = 16;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TempFileEntry {
    /// Caminho relativo à raiz temporária (nunca absoluto com usuário).
    pub name: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TempPreview {
    pub roots: Vec<String>,
    pub files: Vec<TempFileEntry>,
    pub total_files: u64,
    pub total_bytes: u64,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TempCleanResult {
    pub ok: bool,
    pub files_removed: u64,
    pub bytes_freed: u64,
    pub skipped_locked: u64,
    pub errors: u64,
    pub paths: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Raízes temporárias candidatas (sem tocar no disco).
pub fn resolve_temp_roots() -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    for key in ["TEMP", "TMP"] {
        if let Some(value) = std::env::var_os(key) {
            if !value.is_empty() {
                candidates.push(PathBuf::from(value));
            }
        }
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        if !local.is_empty() {
            candidates.push(PathBuf::from(local).join("Temp"));
        }
    }
    let windows_root = std::env::var_os("SystemRoot")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("C:\\Windows"));
    candidates.push(windows_root.join("Temp"));

    let mut roots: Vec<PathBuf> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for candidate in candidates {
        let resolved = std::path::absolute(&candidate).unwrap_or(candidate);
        let key = resolved.to_string_lossy().to_ascii_lowercase();
        if !seen.contains(&key) {
            seen.push(key);
            roots.push(resolved);
        }
    }
    roots
}

fn recent_time(metadata: &fs::Metadata) -> Option<SystemTime> {
    // Usa a data de modificação (o `created` do Windows é a criação da pasta/
    // arquivo, que reinicia a idade a cada cópia — conservador demais).
    metadata.modified().ok().or_else(|| metadata.created().ok())
}

/// `true` quando o item está velho o suficiente (mais de 24 h) para remoção.
pub fn is_old_enough(recent: Option<SystemTime>, now: SystemTime) -> bool {
    match recent {
        Some(time) => now
            .duration_since(time)
            .map(|age| age > TEMP_MIN_AGE)
            .unwrap_or(false),
        None => false,
    }
}

fn system_time_ms(time: Option<SystemTime>) -> Option<u64> {
    let duration = time?.duration_since(UNIX_EPOCH).ok()?;
    u64::try_from(duration.as_millis()).ok()
}

fn is_locked_error(error: &std::io::Error) -> bool {
    use std::io::ErrorKind;
    matches!(
        error.kind(),
        ErrorKind::PermissionDenied | ErrorKind::ResourceBusy | ErrorKind::WouldBlock
    )
}

fn relative_name(root: &Path, path: &Path) -> String {
    let relative = path.strip_prefix(root).unwrap_or(path);
    let text = relative.to_string_lossy().replace('/', "\\");
    if text.chars().count() > 260 {
        text.chars().take(260).collect()
    } else {
        text
    }
}

struct PreviewScan<'a> {
    root: &'a Path,
    now: SystemTime,
    total_files: u64,
    total_bytes: u64,
    files: Vec<TempFileEntry>,
    truncated: bool,
    errors: u64,
}

impl PreviewScan<'_> {
    fn visit(&mut self, dir: &Path, depth: usize) {
        if depth > TEMP_MAX_DEPTH {
            return;
        }
        let entries = match fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(_) => {
                self.errors += 1;
                return;
            }
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            if file_type.is_dir() {
                self.visit(&path, depth + 1);
                continue;
            }
            if !file_type.is_file() {
                continue;
            }
            let Ok(metadata) = entry.metadata() else {
                self.errors += 1;
                continue;
            };
            if !is_old_enough(recent_time(&metadata), self.now) {
                continue;
            }
            self.total_files += 1;
            self.total_bytes = self.total_bytes.saturating_add(metadata.len());
            if self.files.len() < PREVIEW_MAX_ENTRIES {
                self.files.push(TempFileEntry {
                    name: relative_name(self.root, &path),
                    size_bytes: metadata.len(),
                });
            } else {
                self.truncated = true;
            }
        }
    }
}

/// Pré-visualiza o que seria removido nas raízes indicadas (sem apagar nada).
pub fn preview_temp_in(roots: &[PathBuf], now: SystemTime) -> TempPreview {
    let mut accessible: Vec<String> = Vec::new();
    let mut files: Vec<TempFileEntry> = Vec::new();
    let mut total_files = 0u64;
    let mut total_bytes = 0u64;
    let mut truncated = false;

    for root in roots {
        match fs::metadata(root) {
            Ok(metadata) if metadata.is_dir() => {
                accessible.push(root.to_string_lossy().into_owned())
            }
            Ok(_) => continue,
            Err(_) => continue,
        }
        let mut scan = PreviewScan {
            root,
            now,
            total_files: 0,
            total_bytes: 0,
            files: Vec::new(),
            truncated: false,
            errors: 0,
        };
        scan.visit(root, 0);
        total_files = total_files.saturating_add(scan.total_files);
        total_bytes = total_bytes.saturating_add(scan.total_bytes);
        for file in scan.files {
            if files.len() >= PREVIEW_MAX_ENTRIES {
                truncated = true;
                break;
            }
            files.push(file);
        }
        if scan.truncated {
            truncated = true;
        }
    }

    let error = if accessible.is_empty() {
        Some(
            "Não foi possível acessar as pastas temporárias. Verifique as permissões ou tente novamente."
                .to_owned(),
        )
    } else {
        None
    };
    TempPreview {
        roots: accessible,
        files,
        total_files,
        total_bytes,
        truncated,
        error,
    }
}

/// Pré-visualiza a limpeza nas raízes padrão do Windows.
pub fn preview_temp() -> TempPreview {
    preview_temp_in(&resolve_temp_roots(), SystemTime::now())
}

struct CleanScan {
    now: SystemTime,
    files_removed: u64,
    bytes_freed: u64,
    skipped_locked: u64,
    errors: u64,
}

impl CleanScan {
    fn visit(&mut self, dir: &Path, depth: usize) {
        if depth > TEMP_MAX_DEPTH {
            return;
        }
        let entries = match fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(error) => {
                if is_locked_error(&error) {
                    self.skipped_locked += 1;
                } else {
                    self.errors += 1;
                }
                return;
            }
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            if file_type.is_dir() {
                self.visit(&path, depth + 1);
                if let Ok(metadata) = fs::metadata(&path) {
                    if is_old_enough(recent_time(&metadata), self.now)
                        && fs::remove_dir(&path).is_err()
                    {
                        // Pasta não vazia ou em uso: normal, segue.
                    }
                }
                continue;
            }
            if !file_type.is_file() {
                continue;
            }
            let metadata = match entry.metadata() {
                Ok(metadata) => metadata,
                Err(error) => {
                    if is_locked_error(&error) {
                        self.skipped_locked += 1;
                    } else {
                        self.errors += 1;
                    }
                    continue;
                }
            };
            if !is_old_enough(recent_time(&metadata), self.now) {
                continue;
            }
            let size = metadata.len();
            match fs::remove_file(&path) {
                Ok(()) => {
                    self.files_removed += 1;
                    self.bytes_freed = self.bytes_freed.saturating_add(size);
                }
                Err(error) => {
                    if is_locked_error(&error) {
                        self.skipped_locked += 1;
                    } else {
                        self.errors += 1;
                    }
                }
            }
        }
    }
}

/// Remove os arquivos temporários elegíveis (> 24 h) das raízes indicadas.
pub fn clean_temp_in(roots: &[PathBuf], now: SystemTime) -> TempCleanResult {
    let mut scan = CleanScan {
        now,
        files_removed: 0,
        bytes_freed: 0,
        skipped_locked: 0,
        errors: 0,
    };
    let mut swept: Vec<String> = Vec::new();
    for root in roots {
        let Ok(metadata) = fs::metadata(root) else {
            continue;
        };
        if !metadata.is_dir() {
            continue;
        }
        swept.push(root.to_string_lossy().into_owned());
        scan.visit(root, 0);
    }
    if swept.is_empty() {
        return TempCleanResult {
            ok: false,
            files_removed: 0,
            bytes_freed: 0,
            skipped_locked: scan.skipped_locked,
            errors: scan.errors,
            paths: Vec::new(),
            error: Some(
                "Não foi possível acessar as pastas temporárias. Verifique as permissões ou tente novamente."
                    .to_owned(),
            ),
        };
    }
    logger::info(
        "system",
        &format!(
            "limpeza: {} arquivo(s) removido(s), {} ignorado(s) por uso",
            scan.files_removed, scan.skipped_locked
        ),
    );
    TempCleanResult {
        ok: true,
        files_removed: scan.files_removed,
        bytes_freed: scan.bytes_freed,
        skipped_locked: scan.skipped_locked,
        errors: scan.errors,
        paths: swept,
        error: None,
    }
}

/// Limpa as raízes temporárias padrão do Windows.
pub fn clean_temp() -> TempCleanResult {
    clean_temp_in(&resolve_temp_roots(), SystemTime::now())
}

// Testes co-localizados (regras de idade e limpeza real em pasta temporária).
#[cfg(test)]
#[path = "temp_clean.test.rs"]
mod tests;
