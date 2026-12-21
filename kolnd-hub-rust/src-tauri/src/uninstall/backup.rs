//! Backup opcional de `%APPDATA%\kolnd-hub` antes do wipe.
//!
//! O usuário pode escolher uma pasta de destino (caminho validado no IPC) ou
//! deixar em branco para o padrão `Documentos\KolndHub-Backup-<AAAAMMDD-HHmmss>`
//! (mesmo padrão do Electron). Nunca sobrescreve um backup existente e recusa
//! destino dentro da própria pasta de dados. Nada sai da máquina.

use crate::logger;
use crate::uninstall::kolnd_hub_data_dir_in;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// Resultado de `uninstall:backup-data`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub canceled: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
}

impl BackupResult {
    pub fn failed(message: impl Into<String>) -> Self {
        Self {
            success: false,
            path: None,
            error: Some(message.into()),
            canceled: false,
        }
    }

    pub fn exported(path: &Path) -> Self {
        Self {
            success: true,
            path: Some(path.to_string_lossy().into_owned()),
            error: None,
            canceled: false,
        }
    }
}

/// `AAAAMMDD-HHmmss` a partir de um ISO 8601 UTC (`YYYY-MM-DDTHH:MM:SS...`).
pub fn backup_stamp(iso: &str) -> String {
    let digits: String = iso
        .chars()
        .filter(|ch| ch.is_ascii_digit())
        .take(14)
        .collect();
    if digits.len() == 14 {
        format!("{}-{}", &digits[..8], &digits[8..])
    } else {
        "00000000-000000".to_owned()
    }
}

/// Pasta Documentos do usuário (`%USERPROFILE%\Documents`), best-effort.
pub fn default_documents_dir() -> Option<PathBuf> {
    let profile = std::env::var_os("USERPROFILE")?;
    if profile.is_empty() {
        return None;
    }
    Some(PathBuf::from(profile).join("Documents"))
}

/// `base` se ainda não existir; senão `base-2`, `base-3`, … (nunca sobrescreve).
pub fn unique_destination(base: &Path) -> PathBuf {
    if !base.exists() {
        return base.to_path_buf();
    }
    let Some(name) = base
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
    else {
        return base.to_path_buf();
    };
    let parent = base.parent().map(Path::to_path_buf).unwrap_or_default();
    for suffix in 2..10_000u32 {
        let candidate = parent.join(format!("{name}-{suffix}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    base.to_path_buf()
}

fn path_norm(path: &Path) -> String {
    path.to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

/// `true` quando `child` é `parent` ou está dentro dele (comparação lexical,
/// case-insensitive).
pub fn is_same_or_inside(child: &Path, parent: &Path) -> bool {
    let child_norm = path_norm(child);
    let parent_norm = path_norm(parent);
    if parent_norm.is_empty() {
        return false;
    }
    child_norm == parent_norm || child_norm.starts_with(&format!("{parent_norm}\\"))
}

/// Copia `src` para `dst` recursivamente (cria `dst` se necessário).
pub fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|err| err.to_string())?;
    let entries = fs::read_dir(src).map_err(|err| err.to_string())?;
    for entry in entries {
        let entry = entry.map_err(|err| err.to_string())?;
        let target = dst.join(entry.file_name());
        let file_type = entry.file_type().map_err(|err| err.to_string())?;
        if file_type.is_dir() {
            copy_dir_recursive(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), &target).map_err(|err| err.to_string())?;
        }
    }
    Ok(())
}

/// Faz o backup de `%APPDATA%\kolnd-hub` para `target_dir` (pasta escolhida)
/// ou para `documents_dir\KolndHub-Backup-<stamp>` quando `target_dir` é
/// `None`.
///
/// - `target_dir` inexistente → vira o próprio destino (com `create_dir_all`);
/// - `target_dir` existente e pasta → recebe a subpasta
///   `KolndHub-Backup-<stamp>` (nunca mistura arquivos com os do usuário);
/// - `target_dir` existente e arquivo → erro amigável;
/// - destino dentro da pasta de origem → recusado.
pub fn backup_kolnd_hub_data(
    appdata: &Path,
    target_dir: Option<&Path>,
    documents_dir: Option<&Path>,
    stamp: &str,
) -> BackupResult {
    let source = kolnd_hub_data_dir_in(appdata);
    if !source.is_dir() {
        return BackupResult::failed(
            "A pasta %APPDATA%\\kolnd-hub não existe — nada para fazer backup.",
        );
    }
    let base_name = format!("KolndHub-Backup-{stamp}");
    let destination = match target_dir {
        Some(target) => {
            if target.exists() {
                if !target.is_dir() {
                    return BackupResult::failed("O destino do backup precisa ser uma pasta.");
                }
                unique_destination(&target.join(&base_name))
            } else {
                unique_destination(target)
            }
        }
        None => {
            let Some(documents) = documents_dir else {
                return BackupResult::failed(
                    "Não foi possível localizar a pasta Documentos para o backup.",
                );
            };
            unique_destination(&documents.join(&base_name))
        }
    };

    if is_same_or_inside(&destination, &source) {
        return BackupResult::failed(
            "O destino do backup não pode ficar dentro de %APPDATA%\\kolnd-hub.",
        );
    }

    if let Some(parent) = destination.parent() {
        if !parent.as_os_str().is_empty() {
            if let Err(err) = fs::create_dir_all(parent) {
                logger::warn(
                    "uninstall",
                    &format!("backup: falha ao preparar pasta de destino: {err}"),
                );
                return BackupResult::failed("Não foi possível fazer o backup dos dados do Hub.");
            }
        }
    }

    match copy_dir_recursive(&source, &destination) {
        Ok(()) => BackupResult::exported(&destination),
        Err(err) => {
            logger::warn(
                "uninstall",
                &format!("backup: falha ao copiar dados: {err}"),
            );
            BackupResult::failed("Não foi possível fazer o backup dos dados do Hub.")
        }
    }
}

#[cfg(test)]
#[path = "backup.test.rs"]
mod tests;
