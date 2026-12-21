//! CRUD da biblioteca de jogos persistida na chave `games` do `config.json`
//! (Task 03), sem reimplementar a store: toda escrita passa por
//! `ConfigStore::set_key(ConfigKey::Games, ...)` (validação + normalização +
//! escrita atômica) e toda leitura usa `ConfigStore::snapshot()`.
//!
//! Regras de segurança:
//! - caminhos de ícone/capa só são aceitos dentro das pastas canônicas do app
//!   (`game-icons` e `game-icons\covers`);
//! - ao remover/trocar, só se apaga arquivo gerenciado que pertença à pasta do
//!   app — nunca nada de fora;
//! - logs não gravam caminhos completos do usuário.

#![allow(dead_code)]

use crate::games::icons::{
    canonical_cover_path, canonical_icon_path, cover_extension, delete_managed_cover,
    delete_managed_icon, normalize_image_extension, resolve_cover_inside_game_covers,
    resolve_icon_inside_game_icons,
};
use crate::logger;
use crate::store::{ConfigKey, ConfigStore, StoreError};
use crate::store_schema::{
    normalize_game, normalize_game_collections, now_iso8601_utc, Config, GameOrigin, IconOrigin,
    StoredGame, MAX_GAME_COLLECTION_TAGS,
};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

/// Erros de domínio da biblioteca (mensagens curtas em pt-BR para o IPC).
#[derive(Debug, thiserror::Error)]
pub enum LibraryError {
    #[error("Jogo não encontrado na biblioteca.")]
    NotFound,
    #[error("Já existe um jogo com este identificador.")]
    DuplicateId,
    #[error("Este jogo da Steam já está na sua biblioteca.")]
    DuplicateSteam,
    #[error("Este executável já está na sua biblioteca.")]
    DuplicateExe,
    #[error("O ícone deve estar dentro da pasta de ícones do Kolnd Hub.")]
    IconOutsideDir,
    #[error("A capa deve estar dentro da pasta de capas do Kolnd Hub.")]
    CoverOutsideDir,
    #[error("Dados do jogo inválidos.")]
    InvalidGame,
    #[error("Dados do jogo inválidos após a alteração.")]
    InvalidAfterPatch,
    #[error("Falha ao serializar a biblioteca de jogos.")]
    Serialize,
    #[error(transparent)]
    Store(#[from] StoreError),
}

/// Entrada tipada de `games:add` (já validada na borda IPC).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewGame {
    pub id: String,
    pub name: String,
    pub exe_path: String,
    pub icon_path: Option<String>,
    pub cover_path: Option<String>,
    pub icon_origin: Option<IconOrigin>,
    pub origin: GameOrigin,
    pub steam_app_id: Option<u64>,
    pub added_at: Option<String>,
    pub favorite: Option<bool>,
    pub collections: Option<Vec<String>>,
    pub playtime_seconds: Option<u64>,
}

impl Default for NewGame {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            exe_path: String::new(),
            icon_path: None,
            cover_path: None,
            icon_origin: None,
            origin: GameOrigin::Custom,
            steam_app_id: None,
            added_at: None,
            favorite: None,
            collections: None,
            playtime_seconds: None,
        }
    }
}

/// Alterações tipadas de `games:update` (já validadas na borda IPC).
/// `Option<Option<T>>` distingue campo ausente (`None`) de `null` (`Some(None)`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct GamePatch {
    pub name: Option<String>,
    pub exe_path: Option<String>,
    pub icon_path: Option<Option<String>>,
    pub icon_origin: Option<Option<IconOrigin>>,
    pub cover_path: Option<Option<String>>,
    pub favorite: Option<bool>,
    pub collections: Option<Vec<String>>,
    pub origin: Option<GameOrigin>,
    pub steam_app_id: Option<Option<u64>>,
    pub playtime_seconds: Option<u64>,
    pub last_played_at: Option<Option<String>>,
}

impl GamePatch {
    pub fn is_empty(&self) -> bool {
        self.name.is_none()
            && self.exe_path.is_none()
            && self.icon_path.is_none()
            && self.icon_origin.is_none()
            && self.cover_path.is_none()
            && self.favorite.is_none()
            && self.collections.is_none()
            && self.origin.is_none()
            && self.steam_app_id.is_none()
            && self.playtime_seconds.is_none()
            && self.last_played_at.is_none()
    }
}

fn normalize_collections(tags: Option<Vec<String>>) -> Option<Vec<String>> {
    let values: Vec<Value> = tags?.into_iter().map(Value::String).collect();
    let normalized = normalize_game_collections(&Value::Array(values), MAX_GAME_COLLECTION_TAGS);
    if normalized.is_empty() {
        None
    } else {
        Some(normalized)
    }
}

fn path_text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn normalize_icon_for_store(
    raw: Option<String>,
    icons_dir: &Path,
) -> Result<Option<String>, LibraryError> {
    match raw {
        None => Ok(None),
        Some(candidate) => {
            let resolved = resolve_icon_inside_game_icons(&candidate, icons_dir)
                .ok_or(LibraryError::IconOutsideDir)?;
            Ok(Some(path_text(&resolved)))
        }
    }
}

fn normalize_cover_for_store(
    raw: Option<String>,
    covers_dir: &Path,
) -> Result<Option<String>, LibraryError> {
    match raw {
        None => Ok(None),
        Some(candidate) => {
            let resolved = resolve_cover_inside_game_covers(&candidate, covers_dir)
                .ok_or(LibraryError::CoverOutsideDir)?;
            Ok(Some(path_text(&resolved)))
        }
    }
}

fn to_store_value(games: &[StoredGame]) -> Result<Value, LibraryError> {
    serde_json::to_value(games).map_err(|_| LibraryError::Serialize)
}

fn persist_games(
    store: &ConfigStore,
    games: &[StoredGame],
) -> Result<Vec<StoredGame>, LibraryError> {
    let value = to_store_value(games)?;
    let config: Config = store.set_key(ConfigKey::Games, &value)?;
    Ok(config.games)
}

/// Lista os jogos persistidos (snapshot normalizado da store).
pub fn get_games(store: &ConfigStore) -> Vec<StoredGame> {
    store.snapshot().games
}

/// Busca um jogo pelo id (comparação exata após trim).
pub fn get_game(store: &ConfigStore, id: &str) -> Option<StoredGame> {
    let target = id.trim();
    store
        .snapshot()
        .games
        .into_iter()
        .find(|game| game.id == target)
}

fn find_by_id<'a>(games: &'a [StoredGame], id: &str) -> Option<&'a StoredGame> {
    games.iter().find(|game| game.id == id)
}

/// Adiciona um jogo à biblioteca após validar duplicatas e caminhos de mídia.
pub fn add_game(
    store: &ConfigStore,
    input: NewGame,
    icons_dir: &Path,
    covers_dir: &Path,
) -> Result<StoredGame, LibraryError> {
    let id = input.id.trim().to_owned();
    let name = input.name.trim().to_owned();
    let exe_path = input.exe_path.trim().to_owned();
    if id.is_empty() || name.is_empty() || exe_path.is_empty() {
        return Err(LibraryError::InvalidGame);
    }
    let icon_path = normalize_icon_for_store(input.icon_path, icons_dir)?;
    let cover_path = normalize_cover_for_store(input.cover_path, covers_dir)?;
    let collections = normalize_collections(input.collections);

    let built = StoredGame {
        id: id.clone(),
        name,
        exe_path,
        icon_path,
        icon_sha: None,
        icon_ext: None,
        icon_origin: input.icon_origin,
        origin: input.origin,
        steam_app_id: input.steam_app_id,
        added_at: input.added_at.unwrap_or_else(now_iso8601_utc),
        favorite: input.favorite,
        collections,
        playtime_seconds: input.playtime_seconds,
        playtime_days: None,
        last_played_at: None,
        cover_path,
    };
    // Passa pelo normalizador canônico da store para manter o mesmo shape.
    let built_value = serde_json::to_value(&built).map_err(|_| LibraryError::Serialize)?;
    let normalized = normalize_game(&built_value).ok_or(LibraryError::InvalidGame)?;

    let games = get_games(store);
    if games.iter().any(|game| game.id == normalized.id) {
        return Err(LibraryError::DuplicateId);
    }
    if let Some(steam_id) = normalized.steam_app_id {
        if games.iter().any(|game| game.steam_app_id == Some(steam_id)) {
            return Err(LibraryError::DuplicateSteam);
        }
    }
    let exe_key = normalized.exe_path.to_ascii_lowercase();
    if games
        .iter()
        .any(|game| game.exe_path.to_ascii_lowercase() == exe_key)
    {
        return Err(LibraryError::DuplicateExe);
    }

    let mut next = games;
    next.push(normalized.clone());
    let persisted = persist_games(store, &next)?;
    let saved = persisted
        .into_iter()
        .find(|game| game.id == normalized.id)
        .ok_or(LibraryError::NotFound)?;
    logger::info(
        "games",
        &format!("Jogo adicionado: {} ({})", saved.name, saved.id),
    );
    Ok(saved)
}

fn remove_if_managed_icon(icons_dir: &Path, icon_path: Option<&str>, keep: Option<&Path>) {
    let Some(resolved) = icon_path.and_then(|raw| resolve_icon_inside_game_icons(raw, icons_dir))
    else {
        return;
    };
    if Some(resolved.as_path()) == keep {
        return;
    }
    let _ = fs::remove_file(resolved);
}

fn remove_if_managed_cover(covers_dir: &Path, cover_path: Option<&str>, keep: Option<&Path>) {
    let Some(resolved) =
        cover_path.and_then(|raw| resolve_cover_inside_game_covers(raw, covers_dir))
    else {
        return;
    };
    if Some(resolved.as_path()) == keep {
        return;
    }
    let _ = fs::remove_file(resolved);
}

/// Atualiza campos permitidos de um jogo (whitelist já filtrada no IPC).
pub fn update_game(
    store: &ConfigStore,
    id: &str,
    patch: GamePatch,
    icons_dir: &Path,
    covers_dir: &Path,
) -> Result<StoredGame, LibraryError> {
    let target = id.trim();
    let games = get_games(store);
    let index = games
        .iter()
        .position(|game| game.id == target)
        .ok_or(LibraryError::NotFound)?;
    let current = games[index].clone();
    if patch.is_empty() {
        return Ok(current);
    }

    let mut updated = current.clone();
    if let Some(name) = patch.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(LibraryError::InvalidGame);
        }
        updated.name = trimmed.to_owned();
    }
    if let Some(exe_path) = patch.exe_path {
        let trimmed = exe_path.trim();
        if trimmed.is_empty() {
            return Err(LibraryError::InvalidGame);
        }
        updated.exe_path = trimmed.to_owned();
    }
    if let Some(icon) = patch.icon_path {
        match icon {
            None => {
                updated.icon_path = None;
                updated.icon_sha = None;
                updated.icon_ext = None;
                updated.icon_origin = None;
            }
            Some(raw) => {
                updated.icon_path = normalize_icon_for_store(Some(raw), icons_dir)?;
            }
        }
    }
    if let Some(icon_origin) = patch.icon_origin {
        updated.icon_origin = icon_origin;
    }
    if let Some(cover) = patch.cover_path {
        match cover {
            None => updated.cover_path = None,
            Some(raw) => {
                updated.cover_path = normalize_cover_for_store(Some(raw), covers_dir)?;
            }
        }
    }
    if let Some(favorite) = patch.favorite {
        updated.favorite = Some(favorite);
    }
    if let Some(collections) = patch.collections {
        updated.collections = normalize_collections(Some(collections));
    }
    if let Some(origin) = patch.origin {
        updated.origin = origin;
    }
    if let Some(steam_app_id) = patch.steam_app_id {
        updated.steam_app_id = steam_app_id;
    }
    if let Some(playtime_seconds) = patch.playtime_seconds {
        updated.playtime_seconds = Some(playtime_seconds);
    }
    if let Some(last_played_at) = patch.last_played_at {
        updated.last_played_at = last_played_at;
    }

    // Revalida/normaliza com o mesmo schema da store.
    let value = serde_json::to_value(&updated).map_err(|_| LibraryError::Serialize)?;
    let normalized = normalize_game(&value).ok_or(LibraryError::InvalidAfterPatch)?;
    if normalized.id != current.id {
        return Err(LibraryError::InvalidAfterPatch);
    }

    if !normalized.exe_path.eq_ignore_ascii_case(&current.exe_path)
        && games.iter().enumerate().any(|(other_index, game)| {
            other_index != index && game.exe_path.eq_ignore_ascii_case(&normalized.exe_path)
        })
    {
        return Err(LibraryError::DuplicateExe);
    }
    if let Some(steam_id) = normalized.steam_app_id {
        if steam_id != current.steam_app_id.unwrap_or(u64::MAX)
            && games.iter().enumerate().any(|(other_index, game)| {
                other_index != index && game.steam_app_id == Some(steam_id)
            })
        {
            return Err(LibraryError::DuplicateSteam);
        }
    }

    let mut next = games;
    next[index] = normalized.clone();
    let persisted = persist_games(store, &next)?;
    let saved = persisted
        .into_iter()
        .find(|game| game.id == normalized.id)
        .ok_or(LibraryError::NotFound)?;

    // Depois de persistir: apaga mídia antiga que ficou órfã (só dentro do app).
    if patch_icon_changed(&current, &saved) {
        let new_icon = saved
            .icon_path
            .as_deref()
            .and_then(|raw| resolve_icon_inside_game_icons(raw, icons_dir));
        remove_if_managed_icon(icons_dir, current.icon_path.as_deref(), new_icon.as_deref());
    }
    if patch_cover_changed(&current, &saved) {
        let new_cover = saved
            .cover_path
            .as_deref()
            .and_then(|raw| resolve_cover_inside_game_covers(raw, covers_dir));
        remove_if_managed_cover(
            covers_dir,
            current.cover_path.as_deref(),
            new_cover.as_deref(),
        );
    }
    logger::info(
        "games",
        &format!("Jogo atualizado: {} ({})", saved.name, saved.id),
    );
    Ok(saved)
}

fn patch_icon_changed(current: &StoredGame, saved: &StoredGame) -> bool {
    current.icon_path != saved.icon_path
}

fn patch_cover_changed(current: &StoredGame, saved: &StoredGame) -> bool {
    current.cover_path != saved.cover_path
}

/// Remove um jogo da biblioteca (e sua mídia gerenciada, após persistir).
pub fn remove_game(
    store: &ConfigStore,
    id: &str,
    icons_dir: &Path,
    covers_dir: &Path,
) -> Result<StoredGame, LibraryError> {
    let target = id.trim();
    let games = get_games(store);
    let index = games
        .iter()
        .position(|game| game.id == target)
        .ok_or(LibraryError::NotFound)?;
    let removed = games[index].clone();
    let mut next = games;
    next.remove(index);
    let _ = persist_games(store, &next)?;
    delete_managed_icon(icons_dir, removed.icon_path.as_deref());
    delete_managed_cover(covers_dir, removed.cover_path.as_deref());
    logger::info(
        "games",
        &format!("Jogo removido: {} ({})", removed.name, removed.id),
    );
    Ok(removed)
}

/// Soma tempo de jogo (segundos) e marca `lastPlayedAt` (best-effort no IPC de
/// launch/stop). Também acumula no mapa diário `playtimeDays` (YYYY-MM-DD).
pub fn record_playtime(
    store: &ConfigStore,
    id: &str,
    elapsed_seconds: u64,
) -> Result<StoredGame, LibraryError> {
    let target = id.trim();
    let games = get_games(store);
    let index = games
        .iter()
        .position(|game| game.id == target)
        .ok_or(LibraryError::NotFound)?;
    let mut updated = games[index].clone();
    let now = now_iso8601_utc();
    updated.playtime_seconds = Some(
        updated
            .playtime_seconds
            .unwrap_or(0)
            .saturating_add(elapsed_seconds),
    );
    if elapsed_seconds > 0 {
        let day = now.chars().take(10).collect::<String>();
        if day.len() == 10 {
            let days: &mut BTreeMap<String, u64> =
                updated.playtime_days.get_or_insert_with(BTreeMap::new);
            let entry = days.entry(day).or_insert(0);
            *entry = entry.saturating_add(elapsed_seconds);
        }
    }
    updated.last_played_at = Some(now);
    let value = serde_json::to_value(&updated).map_err(|_| LibraryError::Serialize)?;
    let normalized = normalize_game(&value).ok_or(LibraryError::InvalidAfterPatch)?;
    let mut next = games;
    next[index] = normalized;
    let persisted = persist_games(store, &next)?;
    persisted
        .into_iter()
        .find(|game| game.id == target)
        .ok_or(LibraryError::NotFound)
}

/// Marca o último momento em que o jogo foi aberto (`lastPlayedAt`), sem
/// alterar mídia/coleções. Usado no `games:launch` (best-effort no IPC).
pub fn mark_last_played(
    store: &ConfigStore,
    id: &str,
    at: &str,
) -> Result<StoredGame, LibraryError> {
    let target = id.trim();
    let games = get_games(store);
    let index = games
        .iter()
        .position(|game| game.id == target)
        .ok_or(LibraryError::NotFound)?;
    let mut updated = games[index].clone();
    updated.last_played_at = Some(at.to_owned());
    let value = serde_json::to_value(&updated).map_err(|_| LibraryError::Serialize)?;
    let normalized = normalize_game(&value).ok_or(LibraryError::InvalidAfterPatch)?;
    let mut next = games;
    next[index] = normalized;
    let persisted = persist_games(store, &next)?;
    persisted
        .into_iter()
        .find(|game| game.id == target)
        .ok_or(LibraryError::NotFound)
}

/// Resolve o caminho de um ícone já persistido, só dentro de `icons_dir`.
pub fn resolved_icon_path(icons_dir: &Path, icon_path: Option<&str>) -> Option<std::path::PathBuf> {
    icon_path.and_then(|raw| resolve_icon_inside_game_icons(raw, icons_dir))
}

/// Resolve o caminho de uma capa já persistida, só dentro de `covers_dir`.
pub fn resolved_cover_path(
    covers_dir: &Path,
    cover_path: Option<&str>,
) -> Option<std::path::PathBuf> {
    cover_path.and_then(|raw| resolve_cover_inside_game_covers(raw, covers_dir))
}

/// Nome canônico de ícone para o jogo (extensão validada).
pub fn icon_target_path(icons_dir: &Path, id: &str, ext: &str) -> Option<std::path::PathBuf> {
    let ext = normalize_image_extension(ext)?;
    canonical_icon_path(icons_dir, id, ext)
}

/// Nome canônico de capa para o jogo (extensão validada).
pub fn cover_target_path(covers_dir: &Path, id: &str, ext: &str) -> Option<std::path::PathBuf> {
    let ext = cover_extension(ext)?;
    canonical_cover_path(covers_dir, id, ext)
}

/// Usado apenas para deixar explícita a origem de ícone padrão dos scanners.
pub const DEFAULT_SCANNER_ICON_ORIGIN: IconOrigin = IconOrigin::Derived;

// Testes co-localizados (CRUD na store, duplicatas, caminhos de mídia, playtime).
#[cfg(test)]
#[path = "library.test.rs"]
mod tests;
