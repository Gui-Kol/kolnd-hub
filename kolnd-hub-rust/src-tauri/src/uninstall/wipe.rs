//! Apagamento de pastas de dados/configuração da desinstalação.
//!
//! Sempre item a item, tolerando falhas individuais (listadas no resultado) e
//! com trava de nome: a pasta-alvo precisa terminar com um dos `basename`
//! esperados (`kolnd-hub`, `absolem`). Nunca apaga nada fora de
//! `%APPDATA%\kolnd-hub` ou `%APPDATA%\absolem`. Nada aqui eleva privilégios.

use crate::uninstall::{
    emit_progress, HubWipeItemError, HubWipeResult, ProgressSink, ProgressStatus, WipeProgressSpec,
};
use std::fs;
use std::io;
use std::path::Path;

/// Nome esperado da pasta de dados do Absolem.
pub const ABSOLEM_DATA_BASENAME: &str = "absolem";
/// Nome esperado da pasta de dados do Hub.
pub const KOLND_HUB_DATA_BASENAME: &str = "kolnd-hub";

// No Windows `set_readonly(false)` só remove o atributo somente-leitura (não
// concede permissão de escrita a mais); o alvo é estritamente o arquivo/pasta
// que está sendo apagado.
#[allow(clippy::permissions_set_readonly_false)]
fn clear_readonly(path: &Path, metadata: &fs::Metadata) {
    if metadata.permissions().readonly() {
        let mut permissions = metadata.permissions();
        permissions.set_readonly(false);
        let _ = fs::set_permissions(path, permissions);
    }
}

/// Remove arquivo/pasta recursivamente, limpando o atributo somente-leitura
/// quando necessário (equivale ao `force` do `rmSync`/`Remove-Item -Force`).
pub(crate) fn force_remove_path(path: &Path) -> io::Result<()> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    };
    if metadata.file_type().is_dir() && !metadata.file_type().is_symlink() {
        for entry in fs::read_dir(path)? {
            let entry = entry?;
            force_remove_path(&entry.path())?;
        }
        match fs::remove_dir(path) {
            Ok(()) => Ok(()),
            Err(first) => {
                if metadata.permissions().readonly() {
                    clear_readonly(path, &metadata);
                    fs::remove_dir(path).map_err(|_| first)
                } else {
                    Err(first)
                }
            }
        }
    } else {
        match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(first) => {
                if metadata.permissions().readonly() {
                    clear_readonly(path, &metadata);
                    fs::remove_file(path).map_err(|_| first)
                } else {
                    Err(first)
                }
            }
        }
    }
}

fn path_text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// Apaga o conteúdo de `target_dir` item a item (tolerante a falhas), emite
/// log pelo `prefix` e devolve inventário/apagados/erros.
///
/// A decisão de onde apagar fica com o chamador; aqui há a trava extra de
/// `basename` — qualquer alvo fora dos nomes esperados é recusado sem tocar
/// no disco.
pub fn wipe_folder(
    target_dir: &Path,
    expected_basenames: &[&str],
    sink: &mut dyn ProgressSink,
    prefix: &str,
    progress: Option<WipeProgressSpec>,
) -> HubWipeResult {
    let mut result = HubWipeResult::default();
    let name = target_dir
        .file_name()
        .map(|value| value.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let allowed: Vec<String> = expected_basenames
        .iter()
        .map(|value| value.to_lowercase())
        .collect();
    if !allowed.iter().any(|value| value == &name) {
        let message = format!(
            "Recusando apagar pasta inesperada (esperado {}): {}",
            allowed.join(" ou "),
            path_text(target_dir)
        );
        sink.log(&format!("{prefix} {message}"));
        result.errors.push(HubWipeItemError {
            item: path_text(target_dir),
            error: message,
        });
        return result;
    }

    if !target_dir.exists() {
        sink.log(&format!(
            "{prefix} {} não existe — nada para apagar.",
            path_text(target_dir)
        ));
        return result;
    }

    let read_dir = match fs::read_dir(target_dir) {
        Ok(read_dir) => read_dir,
        Err(err) => {
            let message = err.to_string();
            sink.log(&format!(
                "{prefix} Não foi possível ler o inventário de {}: {message}",
                path_text(target_dir)
            ));
            result.errors.push(HubWipeItemError {
                item: path_text(target_dir),
                error: message,
            });
            return result;
        }
    };

    let mut entries: Vec<String> = read_dir
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    entries.sort_by_key(|entry| entry.to_lowercase());
    result.inventory = entries.clone();
    sink.log(&format!(
        "{prefix} Inventário de {} ({} {}): {}",
        path_text(target_dir),
        entries.len(),
        if entries.len() == 1 { "item" } else { "itens" },
        if entries.is_empty() {
            "(pasta vazia)".to_owned()
        } else {
            entries.join(", ")
        }
    ));

    let total = entries.len().max(1);
    for (index, entry) in entries.iter().enumerate() {
        let target = target_dir.join(entry);
        match force_remove_path(&target) {
            Ok(()) => {
                result.deleted.push(entry.clone());
                sink.log(&format!("{prefix} Apagado: {}", path_text(&target)));
            }
            Err(err) => {
                let message = err.to_string();
                result.errors.push(HubWipeItemError {
                    item: entry.clone(),
                    error: message.clone(),
                });
                sink.log(&format!(
                    "{prefix} Falha ao apagar {}: {message}",
                    path_text(&target)
                ));
            }
        }
        if let Some(spec) = progress {
            let done = index + 1;
            let span = spec.end.saturating_sub(spec.start) as usize;
            let value = usize::from(spec.start) + (done * span) / total;
            emit_progress(
                sink,
                spec.step_id,
                ProgressStatus::Running,
                u8::try_from(value).unwrap_or(spec.end),
                None,
            );
        }
    }

    // Se sobrou algo (falhas), a pasta permanece com esses itens; senão, some a raiz.
    let _ = fs::remove_dir(target_dir);
    result
}

/// Wipe da pasta de dados do Hub (`%APPDATA%\kolnd-hub`).
pub fn wipe_kolnd_hub_user_data(
    root_dir: &Path,
    sink: &mut dyn ProgressSink,
    progress: Option<WipeProgressSpec>,
) -> HubWipeResult {
    wipe_folder(
        root_dir,
        &[KOLND_HUB_DATA_BASENAME],
        sink,
        "[wipe]",
        progress,
    )
}

/// Wipe das configurações do Absolem (`%APPDATA%\absolem`).
pub fn wipe_absolem_data(absolem_dir: &Path, sink: &mut dyn ProgressSink) -> HubWipeResult {
    wipe_folder(
        absolem_dir,
        &[ABSOLEM_DATA_BASENAME],
        sink,
        "[absolem]",
        None,
    )
}

#[cfg(test)]
#[path = "wipe.test.rs"]
mod tests;
