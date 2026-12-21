//! Orquestração da importação de jogos instalados ("Buscar jogos").
//!
//! Cada fonte (Steam, Epic Games, Minecraft Launcher) roda em sequência e
//! devolve seu próprio relatório; uma falha em uma fonte não aborta as demais.
//! Os jogos descobertos são persistidos via `library::add_game` (store da Task
//! 03, deduplicado) e ganham um ícone SVG gerado dentro de
//! `%APPDATA%\kolnd-hub\game-icons` (nunca fora do diretório do app). Nada é
//! enviado pela rede.

#![allow(dead_code)]

use crate::games::icons;
use crate::games::library::{self, LibraryError, NewGame};
use crate::games::scanners::{
    scan_epic, scan_minecraft, scan_steam, SourceScan, EPIC_LABEL, MINECRAFT_LABEL, STEAM_LABEL,
};
use crate::logger;
use crate::store::ConfigStore;
use crate::store_schema::{IconOrigin, StoredGame};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

/// Ids das fontes suportadas (mesmos do Electron).
pub const SOURCE_STEAM: &str = "steam";
pub const SOURCE_EPIC: &str = "epic";
pub const SOURCE_MINECRAFT: &str = "minecraft";
pub const SOURCE_ALL: &str = "all";
pub const IMPORT_SOURCES: [&str; 4] = [SOURCE_ALL, SOURCE_STEAM, SOURCE_EPIC, SOURCE_MINECRAFT];

/// Função de varredura de uma fonte (injetável em testes).
pub type ScanFn = fn(&[StoredGame]) -> SourceScan;

/// Definição de uma fonte de importação.
#[derive(Debug, Clone, Copy)]
pub struct ImportSourceDef {
    pub id: &'static str,
    pub label: &'static str,
    pub scan: ScanFn,
}

/// Fontes padrão habilitadas no app (ordem fixa: Steam → Epic → Minecraft).
pub fn default_sources() -> Vec<ImportSourceDef> {
    vec![
        ImportSourceDef {
            id: SOURCE_STEAM,
            label: STEAM_LABEL,
            scan: scan_steam,
        },
        ImportSourceDef {
            id: SOURCE_EPIC,
            label: EPIC_LABEL,
            scan: scan_epic,
        },
        ImportSourceDef {
            id: SOURCE_MINECRAFT,
            label: MINECRAFT_LABEL,
            scan: scan_minecraft,
        },
    ]
}

/// Seleciona as fontes pela whitelist (`all`/`steam`/`epic`/`minecraft`).
/// `None` para id desconhecido.
pub fn select_sources(source: &str) -> Option<Vec<ImportSourceDef>> {
    if source == SOURCE_ALL {
        return Some(default_sources());
    }
    default_sources()
        .into_iter()
        .find(|def| def.id == source)
        .map(|def| vec![def])
}

/// Relatório de importação de uma fonte (serializado para o renderer).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSourceImportReport {
    pub source: String,
    pub label: String,
    pub detected: bool,
    pub imported: u64,
    pub already_in_library: u64,
    pub ignored: u64,
    pub no_exe: u64,
    pub errors: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// Relatório agregado da busca de jogos.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameImportReport {
    pub ok: bool,
    pub cancelled: bool,
    pub sources: Vec<GameSourceImportReport>,
    pub imported: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Trava de reentrância: só uma busca por vez.
#[derive(Debug, Default)]
pub struct ImportState {
    busy: AtomicBool,
}

impl ImportState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_busy(&self) -> bool {
        self.busy.load(Ordering::Acquire)
    }

    /// Tenta iniciar uma busca; o guarda libera a trava ao sair de escopo.
    pub fn try_begin(&self) -> Option<ImportGuard<'_>> {
        if self
            .busy
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            Some(ImportGuard { state: self })
        } else {
            None
        }
    }
}

/// Guarda RAII da busca em andamento.
#[derive(Debug)]
pub struct ImportGuard<'a> {
    state: &'a ImportState,
}

impl Drop for ImportGuard<'_> {
    fn drop(&mut self) {
        self.state.busy.store(false, Ordering::Release);
    }
}

impl From<&SourceScan> for GameSourceImportReport {
    fn from(scan: &SourceScan) -> Self {
        Self {
            source: scan.source.to_owned(),
            label: scan.label.to_owned(),
            detected: scan.detected,
            imported: 0,
            already_in_library: scan.already_in_library,
            ignored: scan.ignored,
            no_exe: scan.no_exe,
            errors: scan.errors.clone(),
            message: scan.message.clone(),
        }
    }
}

/// Executa uma fonte: usa o scanner injetado, persiste os jogos descobertos
/// (com ícone SVG gerado) e devolve o relatório da fonte.
fn import_one_source(
    store: &ConfigStore,
    icons_dir: &Path,
    covers_dir: &Path,
    source: ImportSourceDef,
) -> GameSourceImportReport {
    let existing = library::get_games(store);
    let scan = (source.scan)(&existing);
    let mut report = GameSourceImportReport::from(&scan);
    for game in scan.games {
        // Preferência: ícone real embutido no `.exe`; se a extração falhar
        // (exe ausente/sem ícone), cai no SVG determinístico de iniciais.
        let extracted = icons::extract_icon_from_exe(Path::new(&game.exe_path))
            .and_then(|png| icons::write_managed_icon(icons_dir, &game.id, ".png", &png))
            .map(|path| (path.to_string_lossy().into_owned(), IconOrigin::Derived));
        let (icon_path, icon_origin) = match extracted {
            Some((path, origin)) => (Some(path), origin),
            None => (
                icons::ensure_generated_icon(icons_dir, &game.id, &game.name)
                    .map(|path| path.to_string_lossy().into_owned()),
                IconOrigin::Generated,
            ),
        };
        let input = NewGame {
            id: game.id.clone(),
            name: game.name.clone(),
            exe_path: game.exe_path,
            icon_path,
            cover_path: None,
            icon_origin: Some(icon_origin),
            origin: game.origin,
            steam_app_id: game.steam_app_id,
            added_at: None,
            favorite: None,
            collections: None,
            playtime_seconds: None,
        };
        match library::add_game(store, input, icons_dir, covers_dir) {
            Ok(_) => report.imported += 1,
            Err(LibraryError::DuplicateId)
            | Err(LibraryError::DuplicateSteam)
            | Err(LibraryError::DuplicateExe) => report.already_in_library += 1,
            Err(err) => report.errors.push(format!("{}: {}", game.name, err)),
        }
    }
    report
}

/// Roda as fontes informadas em sequência e devolve o relatório agregado.
pub fn import_games_from_sources(
    store: &ConfigStore,
    icons_dir: &Path,
    covers_dir: &Path,
    sources: &[ImportSourceDef],
) -> GameImportReport {
    let mut reports = Vec::with_capacity(sources.len());
    for source in sources {
        reports.push(import_one_source(store, icons_dir, covers_dir, *source));
    }
    let imported: u64 = reports.iter().map(|report| report.imported).sum();
    logger::info(
        "games",
        &format!(
            "Busca de jogos concluída: {} jogo(s) adicionado(s) em {} fonte(s)",
            imported,
            reports.len()
        ),
    );
    GameImportReport {
        ok: true,
        cancelled: false,
        sources: reports,
        imported,
        error: None,
    }
}

// Testes co-localizados (orquestração com fontes sintéticas e persistência).
#[cfg(test)]
#[path = "import.test.rs"]
mod tests;
