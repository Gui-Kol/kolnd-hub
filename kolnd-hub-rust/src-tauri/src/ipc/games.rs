//! Comandos IPC da biblioteca de jogos (Task 12).
//!
//! Os nomes dos comandos Tauri usam `_` porque o Tauri não aceita `:` no nome
//! (`games:get` vira `games_get`, como em `config_get` da Task 03). Todo
//! argumento vindo do renderer chega como `Value` e passa pela validação da
//! Task 04 (tipo, tamanho, allowlist, objeto estrito) antes de chegar à store
//! ou ao disco. Nenhuma mensagem de erro ecoa o valor cru recebido.
//!
//! Canais equivalentes aos do Electron:
//! - `games:get` / `games:add` / `games:update` / `games:remove`
//! - `games:launch` / `games:stop` / `games:running-map` (`games_running`)
//! - `games:get-icon` / `games:set-icon` / `games:get-cover` / `games:set-cover`
//! - `games:collections`
//! - `games:import-all` / `games:import-source` (Steam/Epic/Minecraft)
//! - `games:can-run` ("I CAN RUN?" local)
//!
//! Sem telemetria: tudo lê e grava apenas no disco local do usuário.

#![allow(dead_code)]

use crate::games::can_run::{
    self, build_catalog_can_run, build_generic_can_run, build_no_data_can_run, CanRunResult,
    GameRequirements, HardwareInfo, RequirementSet,
};
use crate::games::compatibilidade;
use crate::games::icons::{
    default_game_icons_dir, encode_base64, ensure_generated_icon, extract_icon_from_exe,
    game_covers_dir_in, generated_icon_svg, image_extension_of, parse_raster_data_url,
    png_is_lower_resolution_than_target, read_cover_data_url, read_icon_data_url,
    resolve_cover_inside_game_covers, resolve_icon_inside_game_icons, write_managed_cover,
    write_managed_icon, COVER_MAX_BYTES, ICON_MAX_BYTES,
};
use crate::games::import::{
    import_games_from_sources, select_sources, GameImportReport, ImportState, IMPORT_SOURCES,
};
use crate::games::launch::{LaunchGameResult, RunningGameInfo, RunningGames, StopGameResult};
use crate::games::library::{self, GamePatch, LibraryError, NewGame};
use crate::games::scanners::exe_path_hash;
use crate::ipc::validation::{
    validate_exe_path, validate_id, validate_strict_object, BoundedString, ValidationError,
    ValidatorRule, Whitelist, EXE_PATH_MAX_LENGTH,
};
use crate::ipc::{run_normal_command, IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::store::ConfigStore;
use crate::store_schema::{
    normalize_game_collections, parse_iso_timestamp_ms, GameOrigin, IconOrigin, StoredGame,
    MAX_COLLECTION_NAME_LENGTH, MAX_GAME_COLLECTION_TAGS,
};
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use tauri::Manager;

/// Tamanho máximo do nome de um jogo no IPC.
pub const GAME_NAME_MAX_LENGTH: usize = 120;
/// Tamanho máximo de notas/requisitos textuais.
pub const GAME_NOTES_MAX_LENGTH: usize = 500;
/// Tamanho máximo de `gpuNameContains` no payload de requisitos.
pub const GPU_NAME_MAX_LENGTH: usize = 100;
/// Tamanho máximo do timestamp `lastPlayedAt`.
pub const LAST_PLAYED_MAX_LENGTH: usize = 40;

pub const GAME_ORIGINS: [&str; 4] = ["steam", "epic", "minecraft", "custom"];

const ADD_ALLOWED_KEYS: [&str; 10] = [
    "id",
    "name",
    "exePath",
    "iconPath",
    "coverPath",
    "origin",
    "steamAppId",
    "favorite",
    "collections",
    "playtimeSeconds",
];
const ADD_REQUIRED_KEYS: [&str; 2] = ["name", "exePath"];

const PATCH_ALLOWED_KEYS: [&str; 10] = [
    "name",
    "exePath",
    "iconPath",
    "coverPath",
    "favorite",
    "collections",
    "origin",
    "steamAppId",
    "playtimeSeconds",
    "lastPlayedAt",
];

const REQUIREMENTS_ALLOWED_KEYS: [&str; 3] = ["minimum", "recommended", "notes"];
const REQUIREMENTS_REQUIRED_KEYS: [&str; 1] = ["minimum"];
const REQUIREMENT_SET_ALLOWED_KEYS: [&str; 5] = [
    "cpuCores",
    "cpuGhz",
    "ramMb",
    "gpuVramMb",
    "gpuNameContains",
];

/// Diretórios canônicos de mídia da biblioteca (injetáveis em testes).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GameDirs {
    pub icons_dir: PathBuf,
    pub covers_dir: PathBuf,
}

impl GameDirs {
    pub fn new(icons_dir: impl Into<PathBuf>) -> Self {
        let icons_dir = icons_dir.into();
        let covers_dir = game_covers_dir_in(&icons_dir);
        Self {
            icons_dir,
            covers_dir,
        }
    }

    /// `%APPDATA%\kolnd-hub\game-icons` (+ `covers`). `None` sem `%APPDATA%`.
    pub fn default_dirs() -> Option<Self> {
        let icons_dir = default_game_icons_dir()?;
        Some(Self::new(icons_dir))
    }
}

fn resolve_default_dirs() -> Result<GameDirs, IpcError> {
    GameDirs::default_dirs().ok_or_else(|| {
        IpcError::new(
            IpcErrorCode::InvalidArgument,
            "Pasta de dados do aplicativo indisponível.",
        )
    })
}

fn map_library_error(err: LibraryError) -> IpcError {
    let code = match &err {
        LibraryError::IconOutsideDir | LibraryError::CoverOutsideDir => IpcErrorCode::NotAllowed,
        _ => IpcErrorCode::InvalidArgument,
    };
    IpcError::new(code, err.to_string())
}

fn map_launch_error(err: crate::games::launch::LaunchError) -> IpcError {
    IpcError::new(IpcErrorCode::InvalidArgument, err.to_string())
}

fn log_rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

// ── Ícone derivado do executável do jogo ─────────────────────────────────

fn is_generated_svg_icon(game: &StoredGame) -> bool {
    game.icon_path
        .as_deref()
        .map(Path::new)
        .and_then(image_extension_of)
        .is_some_and(|extension| extension == ".svg")
}

/// Ícone derivado/gerado em resolução antiga (ex.: PNG 128×128 de versões
/// anteriores) e que deve ser reextraído do `.exe` em 256×256. Ícones manuais
/// (e de origem `legacy`/`online`) nunca são trocados automaticamente.
fn is_low_res_auto_icon(game: &StoredGame, icons_dir: &Path) -> bool {
    let auto_origin = matches!(
        game.icon_origin,
        None | Some(IconOrigin::Derived) | Some(IconOrigin::Generated)
    );
    if !auto_origin {
        return false;
    }
    let Some(path) = game
        .icon_path
        .as_deref()
        .and_then(|raw| resolve_icon_inside_game_icons(raw, icons_dir))
    else {
        return false;
    };
    png_is_lower_resolution_than_target(&path)
}

fn png_data_url_from_bytes(bytes: &[u8]) -> String {
    format!("data:image/png;base64,{}", encode_base64(bytes))
}

fn apply_icon_patch(
    store: &ConfigStore,
    dirs: &GameDirs,
    id: &str,
    path: &Path,
    origin: IconOrigin,
) -> Option<StoredGame> {
    let patch = GamePatch {
        icon_path: Some(Some(path.to_string_lossy().into_owned())),
        icon_origin: Some(Some(origin)),
        ..Default::default()
    };
    library::update_game(store, id, patch, &dirs.icons_dir, &dirs.covers_dir).ok()
}

/// Extrai o ícone do `.exe` do jogo (caminho vindo do store), grava em
/// `game-icons/<id>.png` e atualiza o `iconPath`/`iconOrigin` no store.
/// Devolve o game atualizado (ou o original se a persistência falhar) e o
/// data URL PNG para exibição imediata.
fn extract_and_store_game_icon(
    store: &ConfigStore,
    dirs: &GameDirs,
    game: &StoredGame,
) -> Option<(StoredGame, String)> {
    let png = extract_icon_from_exe(Path::new(game.exe_path.trim()))?;
    let data_url = png_data_url_from_bytes(&png);
    let updated = write_managed_icon(&dirs.icons_dir, &game.id, ".png", &png)
        .and_then(|path| apply_icon_patch(store, dirs, &game.id, &path, IconOrigin::Derived))
        .unwrap_or_else(|| game.clone());
    Some((updated, data_url))
}

/// Garante o ícone SVG de iniciais em `game-icons/<id>.svg` e persiste o
/// caminho no store (quando ainda não era o ícone gerado salvo).
fn store_generated_icon(
    store: &ConfigStore,
    dirs: &GameDirs,
    game: &StoredGame,
) -> Option<StoredGame> {
    let path = ensure_generated_icon(&dirs.icons_dir, &game.id, &game.name)?;
    let path_text = path.to_string_lossy().into_owned();
    if game.icon_path.as_deref() == Some(path_text.as_str()) {
        return Some(game.clone());
    }
    Some(
        apply_icon_patch(store, dirs, &game.id, &path, IconOrigin::Generated)
            .unwrap_or_else(|| game.clone()),
    )
}

/// Completa o ícone de um jogo recém-cadastrado: mantém ícone manual; para
/// ícone ausente ou SVG gerado antigo, tenta extrair do `.exe` e, em falha,
/// garante o SVG de iniciais.
fn hydrate_game_icon(store: &ConfigStore, dirs: &GameDirs, game: StoredGame) -> StoredGame {
    if game.icon_path.is_some() && !is_generated_svg_icon(&game) {
        return game;
    }
    if let Some((updated, _)) = extract_and_store_game_icon(store, dirs, &game) {
        return updated;
    }
    store_generated_icon(store, dirs, &game).unwrap_or(game)
}

// ── Validação de argumentos ──────────────────────────────────────────────

fn parse_nonneg_integer(value: &Value, field: &'static str) -> Result<u64, ValidationError> {
    value
        .as_u64()
        .or_else(|| {
            // Aceita inteiros não negativos que o serde_json parseou como f64
            // inteiro (ex.: `1e3`), mas nunca frações, negativos ou strings.
            let number = value.as_f64()?;
            if number.is_finite()
                && number >= 0.0
                && number.fract() == 0.0
                && number <= u64::MAX as f64
            {
                Some(number as u64)
            } else {
                None
            }
        })
        .ok_or_else(|| ValidationError::invalid_format(field))
}

fn parse_origin_value(value: &Value, field: &'static str) -> Result<GameOrigin, ValidationError> {
    let raw = Whitelist {
        field,
        allowed: &GAME_ORIGINS,
    }
    .validate(value)?;
    match raw.as_str() {
        "steam" => Ok(GameOrigin::Steam),
        "epic" => Ok(GameOrigin::Epic),
        "minecraft" => Ok(GameOrigin::Minecraft),
        _ => Ok(GameOrigin::Custom),
    }
}

fn validate_collections_value(value: &Value) -> Result<Vec<String>, ValidationError> {
    let Some(items) = value.as_array() else {
        return Err(ValidationError::invalid_type("collections"));
    };
    if items.len() > MAX_GAME_COLLECTION_TAGS {
        return Err(ValidationError::too_long(
            "collections",
            MAX_GAME_COLLECTION_TAGS,
        ));
    }
    let mut strings: Vec<Value> = Vec::with_capacity(items.len());
    for item in items {
        let raw = item
            .as_str()
            .ok_or_else(|| ValidationError::invalid_type("collections"))?;
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(ValidationError::empty("collections"));
        }
        if trimmed.chars().count() > MAX_COLLECTION_NAME_LENGTH {
            return Err(ValidationError::too_long(
                "collections",
                MAX_COLLECTION_NAME_LENGTH,
            ));
        }
        strings.push(Value::String(trimmed.to_owned()));
    }
    let normalized = normalize_game_collections(&Value::Array(strings), MAX_GAME_COLLECTION_TAGS);
    Ok(normalized)
}

fn validate_icon_path(raw: &Value, dirs: &GameDirs) -> Result<String, ValidationError> {
    let value = BoundedString::new("iconPath", EXE_PATH_MAX_LENGTH).validate(raw)?;
    let resolved = resolve_icon_inside_game_icons(&value, &dirs.icons_dir)
        .ok_or_else(|| ValidationError::not_allowed("iconPath"))?;
    Ok(resolved.to_string_lossy().into_owned())
}

fn validate_cover_path(raw: &Value, dirs: &GameDirs) -> Result<String, ValidationError> {
    let value = BoundedString::new("coverPath", EXE_PATH_MAX_LENGTH).validate(raw)?;
    let resolved = resolve_cover_inside_game_covers(&value, &dirs.covers_dir)
        .ok_or_else(|| ValidationError::not_allowed("coverPath"))?;
    Ok(resolved.to_string_lossy().into_owned())
}

/// Converte o payload de `games:add` em `NewGame` já validado.
pub fn parse_new_game(input: &Value, dirs: &GameDirs) -> Result<NewGame, ValidationError> {
    let map = validate_strict_object(input, "game", &ADD_ALLOWED_KEYS, &ADD_REQUIRED_KEYS)?;
    let name_value = map.get("name").cloned().unwrap_or(Value::Null);
    let name = BoundedString::new("name", GAME_NAME_MAX_LENGTH).validate(&name_value)?;
    let exe_value = map.get("exePath").cloned().unwrap_or(Value::Null);
    let exe_path = validate_exe_path(&exe_value)?;

    let id = match map.get("id") {
        None | Some(Value::Null) => format!("custom-{}", exe_path_hash(&exe_path)),
        Some(value) => validate_id(value)?,
    };

    let origin = match map.get("origin") {
        None => GameOrigin::Custom,
        Some(value) => parse_origin_value(value, "origin")?,
    };

    let icon_path = match map.get("iconPath") {
        None | Some(Value::Null) => None,
        Some(value) => Some(validate_icon_path(value, dirs)?),
    };
    let cover_path = match map.get("coverPath") {
        None | Some(Value::Null) => None,
        Some(value) => Some(validate_cover_path(value, dirs)?),
    };

    let favorite = match map.get("favorite") {
        None => None,
        Some(value) => Some(crate::ipc::validation::validate_bool(value, "favorite")?),
    };
    let collections = match map.get("collections") {
        None => None,
        Some(value) => Some(validate_collections_value(value)?),
    };
    let steam_app_id = match map.get("steamAppId") {
        None | Some(Value::Null) => None,
        Some(value) => Some(parse_nonneg_integer(value, "steamAppId")?),
    };
    let playtime_seconds = match map.get("playtimeSeconds") {
        None | Some(Value::Null) => None,
        Some(value) => Some(parse_nonneg_integer(value, "playtimeSeconds")?),
    };

    Ok(NewGame {
        id,
        name,
        exe_path,
        icon_path,
        cover_path,
        icon_origin: None,
        origin,
        steam_app_id,
        added_at: None,
        favorite,
        collections,
        playtime_seconds,
    })
}

/// Converte o patch de `games:update` em `GamePatch` validado.
pub fn parse_game_patch(patch: &Value, dirs: &GameDirs) -> Result<GamePatch, ValidationError> {
    let map = validate_strict_object(patch, "patch", &PATCH_ALLOWED_KEYS, &[])?;
    let mut out = GamePatch::default();

    if let Some(value) = map.get("name") {
        out.name = Some(BoundedString::new("name", GAME_NAME_MAX_LENGTH).validate(value)?);
    }
    if let Some(value) = map.get("exePath") {
        out.exe_path = Some(validate_exe_path(value)?);
    }
    if let Some(value) = map.get("iconPath") {
        out.icon_path = Some(match value {
            Value::Null => None,
            other => Some(validate_icon_path(other, dirs)?),
        });
    }
    if let Some(value) = map.get("coverPath") {
        out.cover_path = Some(match value {
            Value::Null => None,
            other => Some(validate_cover_path(other, dirs)?),
        });
    }
    if let Some(value) = map.get("favorite") {
        out.favorite = Some(crate::ipc::validation::validate_bool(value, "favorite")?);
    }
    if let Some(value) = map.get("collections") {
        out.collections = Some(validate_collections_value(value)?);
    }
    if let Some(value) = map.get("origin") {
        out.origin = Some(parse_origin_value(value, "origin")?);
    }
    if let Some(value) = map.get("steamAppId") {
        out.steam_app_id = Some(match value {
            Value::Null => None,
            other => Some(parse_nonneg_integer(other, "steamAppId")?),
        });
    }
    if let Some(value) = map.get("playtimeSeconds") {
        out.playtime_seconds = Some(parse_nonneg_integer(value, "playtimeSeconds")?);
    }
    if let Some(value) = map.get("lastPlayedAt") {
        out.last_played_at = Some(match value {
            Value::Null => None,
            other => {
                let raw =
                    BoundedString::new("lastPlayedAt", LAST_PLAYED_MAX_LENGTH).validate(other)?;
                let trimmed = raw.trim();
                if parse_iso_timestamp_ms(trimmed).is_none() {
                    return Err(ValidationError::invalid_format("lastPlayedAt"));
                }
                Some(trimmed.to_owned())
            }
        });
    }
    Ok(out)
}

fn parse_requirement_set(
    value: &Value,
    field: &'static str,
) -> Result<RequirementSet, ValidationError> {
    let map = validate_strict_object(value, field, &REQUIREMENT_SET_ALLOWED_KEYS, &[])?;
    let mut set = RequirementSet::default();
    if let Some(raw) = map.get("cpuCores") {
        let cores = parse_nonneg_integer(raw, "cpuCores")?;
        if !(1..=256).contains(&cores) {
            return Err(ValidationError::invalid_format("cpuCores"));
        }
        set.cpu_cores = Some(cores as u32);
    }
    if let Some(raw) = map.get("cpuGhz") {
        let value = raw
            .as_f64()
            .filter(|number| number.is_finite() && (0.1..=20.0).contains(number))
            .ok_or_else(|| ValidationError::invalid_format("cpuGhz"))?;
        set.cpu_ghz = Some(value);
    }
    if let Some(raw) = map.get("ramMb") {
        let ram = parse_nonneg_integer(raw, "ramMb")?;
        if !(1..=1_048_576).contains(&ram) {
            return Err(ValidationError::invalid_format("ramMb"));
        }
        set.ram_mb = Some(ram);
    }
    if let Some(raw) = map.get("gpuVramMb") {
        let vram = parse_nonneg_integer(raw, "gpuVramMb")?;
        if !(1..=1_048_576).contains(&vram) {
            return Err(ValidationError::invalid_format("gpuVramMb"));
        }
        set.gpu_vram_mb = Some(vram);
    }
    if let Some(raw) = map.get("gpuNameContains") {
        let value = BoundedString::new("gpuNameContains", GPU_NAME_MAX_LENGTH).validate(raw)?;
        set.gpu_name_contains = Some(value.trim().to_owned());
    }
    Ok(set)
}

/// Valida o payload opcional de requisitos enviado em `games:can-run`.
pub fn parse_requirements(value: &Value) -> Result<GameRequirements, ValidationError> {
    let map = validate_strict_object(
        value,
        "requirements",
        &REQUIREMENTS_ALLOWED_KEYS,
        &REQUIREMENTS_REQUIRED_KEYS,
    )?;
    let minimum_value = map.get("minimum").cloned().unwrap_or(Value::Null);
    let minimum = parse_requirement_set(&minimum_value, "minimum")?;
    let recommended = match map.get("recommended") {
        None | Some(Value::Null) => None,
        Some(other) => Some(parse_requirement_set(other, "recommended")?),
    };
    let notes = match map.get("notes") {
        None | Some(Value::Null) => None,
        Some(other) => {
            let raw = BoundedString::new("notes", GAME_NOTES_MAX_LENGTH).validate(other)?;
            Some(raw.trim().to_owned())
        }
    };
    Ok(GameRequirements {
        minimum,
        recommended,
        notes,
    })
}

// ── Handlers puros (testáveis sem Tauri) ─────────────────────────────────

pub fn handle_games_get(store: &ConfigStore) -> IpcResponse<Vec<StoredGame>> {
    IpcResponse::ok(library::get_games(store))
}

pub fn handle_games_add(
    store: &ConfigStore,
    dirs: &GameDirs,
    input: &Value,
) -> IpcResponse<StoredGame> {
    let parsed = match parse_new_game(input, dirs) {
        Ok(parsed) => parsed,
        Err(err) => {
            let error = IpcError::from(err);
            log_rejected("games:add", &error);
            return IpcResponse::fail(error);
        }
    };
    match library::add_game(store, parsed, &dirs.icons_dir, &dirs.covers_dir) {
        Ok(saved) => IpcResponse::ok(hydrate_game_icon(store, dirs, saved)),
        Err(err) => {
            let error = map_library_error(err);
            log_rejected("games:add", &error);
            IpcResponse::fail(error)
        }
    }
}

pub fn handle_games_update(
    store: &ConfigStore,
    dirs: &GameDirs,
    id: &Value,
    patch: &Value,
) -> IpcResponse<StoredGame> {
    let id = match validate_id(id) {
        Ok(id) => id,
        Err(err) => {
            let error = IpcError::from(err);
            log_rejected("games:update", &error);
            return IpcResponse::fail(error);
        }
    };
    let patch = match parse_game_patch(patch, dirs) {
        Ok(patch) => patch,
        Err(err) => {
            let error = IpcError::from(err);
            log_rejected("games:update", &error);
            return IpcResponse::fail(error);
        }
    };
    match library::update_game(store, &id, patch, &dirs.icons_dir, &dirs.covers_dir) {
        Ok(saved) => IpcResponse::ok(saved),
        Err(err) => {
            let error = map_library_error(err);
            log_rejected("games:update", &error);
            IpcResponse::fail(error)
        }
    }
}

pub fn handle_games_remove(
    store: &ConfigStore,
    dirs: &GameDirs,
    id: &Value,
) -> IpcResponse<StoredGame> {
    let id = match validate_id(id) {
        Ok(id) => id,
        Err(err) => {
            let error = IpcError::from(err);
            log_rejected("games:remove", &error);
            return IpcResponse::fail(error);
        }
    };
    match library::remove_game(store, &id, &dirs.icons_dir, &dirs.covers_dir) {
        Ok(removed) => IpcResponse::ok(removed),
        Err(err) => {
            let error = map_library_error(err);
            log_rejected("games:remove", &error);
            IpcResponse::fail(error)
        }
    }
}

pub fn handle_games_get_icon(
    store: &ConfigStore,
    dirs: &GameDirs,
    id: &Value,
) -> IpcResponse<Option<String>> {
    let id = match validate_id(id) {
        Ok(id) => id,
        Err(err) => return IpcResponse::fail(err.into()),
    };
    let Some(game) = library::get_game(store, &id) else {
        return IpcResponse::ok(None);
    };
    let stored_url = read_icon_data_url(&dirs.icons_dir, game.icon_path.as_deref());
    // Ícone ausente/ilegível, SVG gerado antigo ou PNG de baixa resolução
    // (128×128 de versões anteriores): tenta o ícone real do .exe em 256×256.
    if stored_url.is_none()
        || is_generated_svg_icon(&game)
        || is_low_res_auto_icon(&game, &dirs.icons_dir)
    {
        if let Some((_, url)) = extract_and_store_game_icon(store, dirs, &game) {
            return IpcResponse::ok(Some(url));
        }
    }
    if stored_url.is_some() {
        return IpcResponse::ok(stored_url);
    }
    // Sem ícone salvo e sem ícone extraível: SVG determinístico de iniciais.
    let generated = store_generated_icon(store, dirs, &game);
    let data_url = generated
        .as_ref()
        .and_then(|saved| read_icon_data_url(&dirs.icons_dir, saved.icon_path.as_deref()))
        .or_else(|| {
            let svg = generated_icon_svg(&game.name, &game.id);
            Some(format!(
                "data:image/svg+xml;base64,{}",
                encode_base64(svg.as_bytes())
            ))
        });
    IpcResponse::ok(data_url)
}

pub fn handle_games_get_cover(
    store: &ConfigStore,
    dirs: &GameDirs,
    id: &Value,
) -> IpcResponse<Option<String>> {
    let id = match validate_id(id) {
        Ok(id) => id,
        Err(err) => return IpcResponse::fail(err.into()),
    };
    let Some(game) = library::get_game(store, &id) else {
        return IpcResponse::ok(None);
    };
    let data_url = read_cover_data_url(&dirs.covers_dir, game.cover_path.as_deref());
    IpcResponse::ok(data_url)
}

fn invalid_image_error() -> IpcError {
    IpcError::new(
        IpcErrorCode::InvalidArgument,
        "Formato de imagem não suportado. Use PNG, JPG ou WebP.",
    )
}

fn data_url_value(data_url: &Value) -> Result<&str, IpcError> {
    data_url
        .as_str()
        .ok_or_else(|| IpcError::new(IpcErrorCode::InvalidArgument, "Imagem inválida."))
}

pub fn handle_games_set_icon(
    store: &ConfigStore,
    dirs: &GameDirs,
    id: &Value,
    data_url: &Value,
) -> IpcResponse<StoredGame> {
    let id = match validate_id(id) {
        Ok(id) => id,
        Err(err) => return IpcResponse::fail(err.into()),
    };
    if library::get_game(store, &id).is_none() {
        let error = map_library_error(LibraryError::NotFound);
        log_rejected("games:set-icon", &error);
        return IpcResponse::fail(error);
    }
    let raw = match data_url_value(data_url) {
        Ok(raw) => raw,
        Err(error) => {
            log_rejected("games:set-icon", &error);
            return IpcResponse::fail(error);
        }
    };
    let Some((bytes, ext)) = parse_raster_data_url(raw, ICON_MAX_BYTES) else {
        let error = invalid_image_error();
        log_rejected("games:set-icon", &error);
        return IpcResponse::fail(error);
    };
    let Some(path) = write_managed_icon(&dirs.icons_dir, &id, ext, &bytes) else {
        let error = IpcError::new(
            IpcErrorCode::InvalidArgument,
            "Não foi possível gravar a imagem na pasta de ícones.",
        );
        log_rejected("games:set-icon", &error);
        return IpcResponse::fail(error);
    };
    let patch = GamePatch {
        icon_path: Some(Some(path.to_string_lossy().into_owned())),
        icon_origin: Some(Some(IconOrigin::Manual)),
        ..Default::default()
    };
    match library::update_game(store, &id, patch, &dirs.icons_dir, &dirs.covers_dir) {
        Ok(saved) => IpcResponse::ok(saved),
        Err(err) => {
            let error = map_library_error(err);
            log_rejected("games:set-icon", &error);
            IpcResponse::fail(error)
        }
    }
}

pub fn handle_games_set_cover(
    store: &ConfigStore,
    dirs: &GameDirs,
    id: &Value,
    data_url: &Value,
) -> IpcResponse<StoredGame> {
    let id = match validate_id(id) {
        Ok(id) => id,
        Err(err) => return IpcResponse::fail(err.into()),
    };
    if library::get_game(store, &id).is_none() {
        let error = map_library_error(LibraryError::NotFound);
        log_rejected("games:set-cover", &error);
        return IpcResponse::fail(error);
    }
    let raw = match data_url_value(data_url) {
        Ok(raw) => raw,
        Err(error) => {
            log_rejected("games:set-cover", &error);
            return IpcResponse::fail(error);
        }
    };
    let Some((bytes, ext)) = parse_raster_data_url(raw, COVER_MAX_BYTES) else {
        let error = invalid_image_error();
        log_rejected("games:set-cover", &error);
        return IpcResponse::fail(error);
    };
    let Some(path) = write_managed_cover(&dirs.covers_dir, &id, ext, &bytes) else {
        let error = IpcError::new(
            IpcErrorCode::InvalidArgument,
            "Não foi possível gravar a imagem na pasta de capas.",
        );
        log_rejected("games:set-cover", &error);
        return IpcResponse::fail(error);
    };
    let patch = GamePatch {
        cover_path: Some(Some(path.to_string_lossy().into_owned())),
        ..Default::default()
    };
    match library::update_game(store, &id, patch, &dirs.icons_dir, &dirs.covers_dir) {
        Ok(saved) => IpcResponse::ok(saved),
        Err(err) => {
            let error = map_library_error(err);
            log_rejected("games:set-cover", &error);
            IpcResponse::fail(error)
        }
    }
}

pub fn handle_games_launch(
    store: &ConfigStore,
    running: &RunningGames,
    id: &Value,
) -> IpcResponse<LaunchGameResult> {
    let id = match validate_id(id) {
        Ok(id) => id,
        Err(err) => return IpcResponse::fail(err.into()),
    };
    match running.launch(store, &id) {
        Ok(result) => IpcResponse::ok(result),
        Err(err) => {
            let error = map_launch_error(err);
            log_rejected("games:launch", &error);
            IpcResponse::fail(error)
        }
    }
}

pub fn handle_games_stop(
    store: &ConfigStore,
    running: &RunningGames,
    id: &Value,
) -> IpcResponse<StopGameResult> {
    let id = match validate_id(id) {
        Ok(id) => id,
        Err(err) => return IpcResponse::fail(err.into()),
    };
    match running.stop(store, &id) {
        Ok(result) => IpcResponse::ok(result),
        Err(err) => {
            let error = map_launch_error(err);
            log_rejected("games:stop", &error);
            IpcResponse::fail(error)
        }
    }
}

pub fn handle_games_running(
    store: &ConfigStore,
    running: &RunningGames,
) -> IpcResponse<Vec<RunningGameInfo>> {
    IpcResponse::ok(running.list_running(store))
}

/// Lista distinta e ordenada das coleções presentes nos jogos.
pub fn collect_collections(games: &[StoredGame]) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for game in games {
        if let Some(tags) = &game.collections {
            for tag in tags {
                let trimmed = tag.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if seen.insert(trimmed.to_lowercase()) {
                    out.push(trimmed.to_owned());
                }
            }
        }
    }
    out.sort_by(|left, right| {
        left.to_lowercase()
            .cmp(&right.to_lowercase())
            .then_with(|| left.cmp(right))
    });
    out
}

pub fn handle_games_collections(store: &ConfigStore) -> IpcResponse<Vec<String>> {
    let games = library::get_games(store);
    IpcResponse::ok(collect_collections(&games))
}

pub fn handle_games_import_source(
    store: &ConfigStore,
    dirs: &GameDirs,
    import_state: &ImportState,
    source: &Value,
) -> IpcResponse<GameImportReport> {
    let rule = Whitelist {
        field: "source",
        allowed: &IMPORT_SOURCES,
    };
    let source = match rule.validate(source) {
        Ok(value) => value,
        Err(err) => {
            let error = IpcError::from(err);
            log_rejected("games:import-source", &error);
            return IpcResponse::fail(error);
        }
    };
    let Some(sources) = select_sources(&source) else {
        let error = IpcError::new(IpcErrorCode::NotAllowed, "source: valor fora da allowlist");
        log_rejected("games:import-source", &error);
        return IpcResponse::fail(error);
    };
    let Some(_guard) = import_state.try_begin() else {
        let error =
            IpcError::busy("Já existe uma busca em andamento. Aguarde ou cancele a busca atual.");
        log_rejected("games:import-source", &error);
        return IpcResponse::fail(error);
    };
    let report = import_games_from_sources(store, &dirs.icons_dir, &dirs.covers_dir, &sources);
    IpcResponse::ok(report)
}

pub fn handle_games_import_all(
    store: &ConfigStore,
    dirs: &GameDirs,
    import_state: &ImportState,
) -> IpcResponse<GameImportReport> {
    handle_games_import_source(
        store,
        dirs,
        import_state,
        &Value::String(crate::games::import::SOURCE_ALL.to_owned()),
    )
}

fn parse_custom_requirements(
    requirements: Option<&Value>,
) -> Result<Option<GameRequirements>, IpcError> {
    match requirements {
        None => Ok(None),
        Some(value) if value.is_null() => Ok(None),
        Some(value) => parse_requirements(value).map(Some).map_err(|err| {
            let error = IpcError::from(err);
            log_rejected("games:can-run", &error);
            error
        }),
    }
}

fn evaluate_stored_game(
    game: &StoredGame,
    custom: Option<GameRequirements>,
    hardware: &HardwareInfo,
    storage_free_gb: Option<f64>,
) -> CanRunResult {
    if let Some(custom) = custom {
        return can_run::build_can_run_result(
            custom,
            can_run::RequirementSource::Custom,
            hardware.clone(),
        );
    }
    match compatibilidade::find_catalog_game_for_title(&game.name) {
        Some(catalog) => build_catalog_can_run(catalog, hardware, storage_free_gb),
        None => build_generic_can_run(hardware, storage_free_gb),
    }
}

/// Núcleo testável de `games:can-run` por id, com armazenamento opcional.
pub fn handle_games_can_run_with_hardware_and_storage(
    store: &ConfigStore,
    id: &Value,
    requirements: Option<&Value>,
    hardware: &HardwareInfo,
    storage_free_gb: Option<f64>,
) -> IpcResponse<CanRunResult> {
    let id = match validate_id(id) {
        Ok(id) => id,
        Err(err) => return IpcResponse::fail(err.into()),
    };
    let Some(game) = library::get_game(store, &id) else {
        let error = map_library_error(LibraryError::NotFound);
        log_rejected("games:can-run", &error);
        return IpcResponse::fail(error);
    };
    let custom = match parse_custom_requirements(requirements) {
        Ok(custom) => custom,
        Err(error) => return IpcResponse::fail(error),
    };
    let result = evaluate_stored_game(&game, custom, hardware, storage_free_gb);
    IpcResponse::ok(result)
}

/// Núcleo testável de `games:can-run` por id (compat: sem espaço em disco).
pub fn handle_games_can_run_with_hardware(
    store: &ConfigStore,
    id: &Value,
    requirements: Option<&Value>,
    hardware: &HardwareInfo,
) -> IpcResponse<CanRunResult> {
    handle_games_can_run_with_hardware_and_storage(store, id, requirements, hardware, None)
}

/// Núcleo testável de `games:can-run` por nome (base local do Electron).
/// Nome sem correspondência devolve `source: none` e veredito `unknown`, sem
/// inventar requisitos.
pub fn handle_games_can_run_by_name_with_hardware(
    name: &Value,
    requirements: Option<&Value>,
    hardware: &HardwareInfo,
    storage_free_gb: Option<f64>,
) -> IpcResponse<CanRunResult> {
    let raw = match BoundedString::new("name", GAME_NAME_MAX_LENGTH).validate(name) {
        Ok(value) => value,
        Err(err) => {
            let error = IpcError::from(err);
            log_rejected("games:can-run", &error);
            return IpcResponse::fail(error);
        }
    };
    let trimmed = raw.trim();
    let custom = match parse_custom_requirements(requirements) {
        Ok(custom) => custom,
        Err(error) => return IpcResponse::fail(error),
    };
    if let Some(custom) = custom {
        return IpcResponse::ok(can_run::build_can_run_result(
            custom,
            can_run::RequirementSource::Custom,
            hardware.clone(),
        ));
    }
    match compatibilidade::match_games(trimmed).first() {
        Some(game) => IpcResponse::ok(build_catalog_can_run(game, hardware, storage_free_gb)),
        None => IpcResponse::ok(build_no_data_can_run(hardware)),
    }
}

/// `games:can-run`: detecta o hardware local (cache em memória, sem rede).
pub fn handle_games_can_run(
    store: &ConfigStore,
    id: &Value,
    requirements: Option<&Value>,
) -> IpcResponse<CanRunResult> {
    let hardware = can_run::detect_hardware();
    let storage = can_run::detect_storage_free_gb();
    handle_games_can_run_with_hardware_and_storage(store, id, requirements, &hardware, storage)
}

/// Lista de nomes da base local de compatibilidade (para sugestões do modal).
pub fn handle_games_can_run_catalog() -> IpcResponse<Vec<String>> {
    IpcResponse::ok(
        compatibilidade::catalog_names()
            .into_iter()
            .map(str::to_owned)
            .collect(),
    )
}

// ── Comandos Tauri registrados em main.rs ────────────────────────────────

/// Executa um comando da biblioteca fora da thread do IPC (extração de ícone,
/// disco e store não podem bloquear a janela/WebView).
async fn spawn_games_command<T, F>(app: tauri::AppHandle, task: F) -> IpcResponse<T>
where
    T: Send + 'static,
    F: FnOnce(&tauri::AppHandle, &ConfigStore) -> IpcResponse<T> + Send + 'static,
{
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        return IpcResponse::fail(error);
    }
    match tauri::async_runtime::spawn_blocking(move || {
        let flow = app.state::<IpcFlowState>();
        let store = app.state::<ConfigStore>();
        run_normal_command(&flow, || task(&app, &store))
    })
    .await
    {
        Ok(response) => response,
        Err(_) => IpcResponse::fail(IpcError::new(
            IpcErrorCode::InvalidArgument,
            "Não foi possível concluir a operação.",
        )),
    }
}

#[tauri::command]
pub fn games_get(
    flow: tauri::State<'_, IpcFlowState>,
    store: tauri::State<'_, ConfigStore>,
) -> IpcResponse<Vec<StoredGame>> {
    run_normal_command(&flow, || handle_games_get(&store))
}

#[tauri::command]
pub async fn games_add(app: tauri::AppHandle, input: Value) -> IpcResponse<StoredGame> {
    spawn_games_command(app, move |_app, store| match resolve_default_dirs() {
        Ok(dirs) => handle_games_add(store, &dirs, &input),
        Err(error) => IpcResponse::fail(error),
    })
    .await
}

#[tauri::command]
pub fn games_update(
    flow: tauri::State<'_, IpcFlowState>,
    store: tauri::State<'_, ConfigStore>,
    id: Value,
    patch: Value,
) -> IpcResponse<StoredGame> {
    run_normal_command(&flow, || match resolve_default_dirs() {
        Ok(dirs) => handle_games_update(&store, &dirs, &id, &patch),
        Err(error) => IpcResponse::fail(error),
    })
}

#[tauri::command]
pub fn games_remove(
    flow: tauri::State<'_, IpcFlowState>,
    store: tauri::State<'_, ConfigStore>,
    id: Value,
) -> IpcResponse<StoredGame> {
    run_normal_command(&flow, || match resolve_default_dirs() {
        Ok(dirs) => handle_games_remove(&store, &dirs, &id),
        Err(error) => IpcResponse::fail(error),
    })
}

#[tauri::command]
pub async fn games_get_icon(app: tauri::AppHandle, id: Value) -> IpcResponse<Option<String>> {
    spawn_games_command(app, move |_app, store| match resolve_default_dirs() {
        Ok(dirs) => handle_games_get_icon(store, &dirs, &id),
        Err(error) => IpcResponse::fail(error),
    })
    .await
}

#[tauri::command]
pub fn games_set_icon(
    flow: tauri::State<'_, IpcFlowState>,
    store: tauri::State<'_, ConfigStore>,
    id: Value,
    data_url: Value,
) -> IpcResponse<StoredGame> {
    run_normal_command(&flow, || match resolve_default_dirs() {
        Ok(dirs) => handle_games_set_icon(&store, &dirs, &id, &data_url),
        Err(error) => IpcResponse::fail(error),
    })
}

#[tauri::command]
pub fn games_get_cover(
    flow: tauri::State<'_, IpcFlowState>,
    store: tauri::State<'_, ConfigStore>,
    id: Value,
) -> IpcResponse<Option<String>> {
    run_normal_command(&flow, || match resolve_default_dirs() {
        Ok(dirs) => handle_games_get_cover(&store, &dirs, &id),
        Err(error) => IpcResponse::fail(error),
    })
}

#[tauri::command]
pub fn games_set_cover(
    flow: tauri::State<'_, IpcFlowState>,
    store: tauri::State<'_, ConfigStore>,
    id: Value,
    data_url: Value,
) -> IpcResponse<StoredGame> {
    run_normal_command(&flow, || match resolve_default_dirs() {
        Ok(dirs) => handle_games_set_cover(&store, &dirs, &id, &data_url),
        Err(error) => IpcResponse::fail(error),
    })
}

#[tauri::command]
pub fn games_launch(
    flow: tauri::State<'_, IpcFlowState>,
    store: tauri::State<'_, ConfigStore>,
    running: tauri::State<'_, RunningGames>,
    id: Value,
) -> IpcResponse<LaunchGameResult> {
    run_normal_command(&flow, || handle_games_launch(&store, &running, &id))
}

#[tauri::command]
pub fn games_stop(
    flow: tauri::State<'_, IpcFlowState>,
    store: tauri::State<'_, ConfigStore>,
    running: tauri::State<'_, RunningGames>,
    id: Value,
) -> IpcResponse<StopGameResult> {
    run_normal_command(&flow, || handle_games_stop(&store, &running, &id))
}

#[tauri::command]
pub fn games_running(
    flow: tauri::State<'_, IpcFlowState>,
    store: tauri::State<'_, ConfigStore>,
    running: tauri::State<'_, RunningGames>,
) -> IpcResponse<Vec<RunningGameInfo>> {
    run_normal_command(&flow, || handle_games_running(&store, &running))
}

#[tauri::command]
pub fn games_collections(
    flow: tauri::State<'_, IpcFlowState>,
    store: tauri::State<'_, ConfigStore>,
) -> IpcResponse<Vec<String>> {
    run_normal_command(&flow, || handle_games_collections(&store))
}

#[tauri::command]
pub async fn games_import_all(app: tauri::AppHandle) -> IpcResponse<GameImportReport> {
    spawn_games_command(app, move |app, store| {
        let import_state = app.state::<ImportState>();
        match resolve_default_dirs() {
            Ok(dirs) => handle_games_import_all(store, &dirs, &import_state),
            Err(error) => IpcResponse::fail(error),
        }
    })
    .await
}

#[tauri::command]
pub async fn games_import_source(
    app: tauri::AppHandle,
    source: Value,
) -> IpcResponse<GameImportReport> {
    spawn_games_command(app, move |app, store| {
        let import_state = app.state::<ImportState>();
        match resolve_default_dirs() {
            Ok(dirs) => handle_games_import_source(store, &dirs, &import_state, &source),
            Err(error) => IpcResponse::fail(error),
        }
    })
    .await
}

#[tauri::command]
pub fn games_can_run(
    flow: tauri::State<'_, IpcFlowState>,
    store: tauri::State<'_, ConfigStore>,
    id: Option<Value>,
    name: Option<Value>,
    requirements: Option<Value>,
) -> IpcResponse<CanRunResult> {
    run_normal_command(&flow, || {
        let hardware = can_run::detect_hardware();
        let storage = can_run::detect_storage_free_gb();
        match id.as_ref() {
            Some(value) if !value.is_null() => handle_games_can_run_with_hardware_and_storage(
                &store,
                value,
                requirements.as_ref(),
                &hardware,
                storage,
            ),
            _ => match name.as_ref() {
                Some(value) if !value.is_null() => handle_games_can_run_by_name_with_hardware(
                    value,
                    requirements.as_ref(),
                    &hardware,
                    storage,
                ),
                _ => IpcResponse::fail(IpcError::new(
                    IpcErrorCode::InvalidArgument,
                    "Informe o jogo para analisar.",
                )),
            },
        }
    })
}

#[tauri::command]
pub fn games_can_run_catalog(flow: tauri::State<'_, IpcFlowState>) -> IpcResponse<Vec<String>> {
    run_normal_command(&flow, handle_games_can_run_catalog)
}

// Testes co-localizados (validação, CRUD via IPC, can-run, importação).
#[cfg(test)]
#[path = "games.test.rs"]
mod tests;
