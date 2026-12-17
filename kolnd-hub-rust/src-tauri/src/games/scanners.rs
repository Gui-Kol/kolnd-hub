//! Scanners de importação de jogos: Steam, Epic Games Launcher e Minecraft
//! Launcher.
//!
//! Tudo é **somente leitura** de arquivos/registro locais do PC do usuário:
//! - Steam: `reg query` (HKCU/HKLM) + `steamapps\libraryfolders.vdf` +
//!   `appmanifest_*.acf`;
//! - Epic: manifestos `*.item` em
//!   `%ProgramData%\Epic\EpicGamesLauncher\Data\Manifests`;
//! - Minecraft: os caminhos padrão de instalação do launcher (uma entrada só).
//!
//! Nenhum console externo abre (`CREATE_NO_WINDOW`) e nenhum dado sai da
//! máquina. Os parsers são puros e testados co-localizados; a varredura real
//! vive nas funções `scan_*`, que devolvem jogos descobertos para o módulo
//! `import` persistir na store com deduplicação.

#![allow(dead_code)]

use crate::games::exe_finder::find_game_executable;
use crate::logger;
use crate::store_schema::{GameOrigin, StoredGame};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

pub const STEAM_LABEL: &str = "Steam";
pub const EPIC_LABEL: &str = "Epic Games";
pub const MINECRAFT_LABEL: &str = "Minecraft Launcher";

pub const MINECRAFT_LAUNCHER_ID: &str = "minecraft-launcher";
pub const MINECRAFT_LAUNCHER_NAME: &str = "Minecraft Launcher";

const REG_QUERY_TIMEOUT_HINT: &str = "reg query";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Nomes (minúsculos, substring) que identificam ferramentas, não jogos.
const TOOL_NAME_PATTERNS: [&str; 6] = [
    "proton",
    "steamworks common redistributables",
    "steam linux runtime",
    "steam demo",
    "easy anticheat",
    "easy anti-cheat",
];

/// appIDs utilitários conhecidos (redistribuíveis/runtimes).
const KNOWN_TOOL_APP_IDS: [u64; 8] = [
    228980,  // Steamworks Common Redistributables
    1070560, // Steam Linux Runtime 1.0 (scout)
    1245040, // Steam Linux Runtime 2.0 (soldier)
    1391110, // Steam Linux Runtime / Proton experimental antigo
    1493710, // Proton Experimental
    1586910, // Steam Linux Runtime 3.0 (sniper)
    1628350, // Proton 7.0
    2180100, // Proton Hotfix
];

/// Unidades usuais onde a Microsoft Store instala os jogos (`XboxGames`).
const XBOX_GAMES_DRIVES: [&str; 6] = ["C", "D", "E", "F", "G", "H"];

/// Jogo bruto descoberto por um scanner, antes de virar `StoredGame`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredGame {
    pub id: String,
    pub name: String,
    pub exe_path: String,
    pub origin: GameOrigin,
    pub steam_app_id: Option<u64>,
    /// Nome do arquivo de ícone dentro de `game-icons` (quando o scanner prevê).
    pub icon_file_name: Option<String>,
}

/// Resultado da varredura de uma fonte (parte pura, antes de persistir).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceScan {
    pub source: &'static str,
    pub label: &'static str,
    pub detected: bool,
    pub message: Option<String>,
    pub ignored: u64,
    pub no_exe: u64,
    pub already_in_library: u64,
    pub errors: Vec<String>,
    pub games: Vec<DiscoveredGame>,
}

impl SourceScan {
    fn new(source: &'static str, label: &'static str) -> Self {
        Self {
            source,
            label,
            detected: true,
            message: None,
            ignored: 0,
            no_exe: 0,
            already_in_library: 0,
            errors: Vec::new(),
            games: Vec::new(),
        }
    }

    fn not_detected(mut self, message: impl Into<String>) -> Self {
        self.detected = false;
        self.message = Some(message.into());
        self
    }
}

// ── Execução oculta de processos de leitura ──────────────────────────────

fn hidden_command(program: &str) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Interpreta a saída de `reg query <chave> /v <valor>` e devolve o valor
/// (barras normalizadas para `\`). Puro para teste.
pub fn parse_registry_query_output(output: &str, value_name: &str) -> Option<String> {
    let expected = value_name.to_ascii_lowercase();
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Linha típica: "    SteamPath    REG_SZ    c:/program files (x86)/steam"
        let lower = trimmed.to_ascii_lowercase();
        if !lower.starts_with(&expected) {
            continue;
        }
        let rest = &trimmed[expected.len()..];
        if !rest.starts_with(char::is_whitespace) {
            continue;
        }
        let rest = rest.trim_start();
        let mut parts = rest.splitn(2, char::is_whitespace);
        let kind = parts.next().unwrap_or("").to_ascii_uppercase();
        if !kind.starts_with("REG_") {
            continue;
        }
        let value = parts.next().unwrap_or("").trim();
        if value.is_empty() {
            continue;
        }
        return Some(value.replace('/', "\\"));
    }
    None
}

/// Executa `reg query <key> /v <value_name>` (sem shell, janela oculta) e
/// devolve o valor bruto, ou `None`.
pub fn query_registry_value(key: &str, value_name: &str) -> Option<String> {
    let output = hidden_command("reg")
        .args(["query", key, "/v", value_name])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_registry_query_output(&stdout, value_name)
}

// ── Steam ────────────────────────────────────────────────────────────────

fn is_directory(path: &Path) -> bool {
    fs::metadata(path)
        .map(|metadata| metadata.is_dir())
        .unwrap_or(false)
}

fn is_file(path: &Path) -> bool {
    fs::metadata(path)
        .map(|metadata| metadata.is_file())
        .unwrap_or(false)
}

/// Localiza a raiz da Steam: HKCU → HKLM (WOW6432Node) → caminhos padrão.
pub fn find_steam_root() -> Option<PathBuf> {
    let candidates = [
        query_registry_value("HKCU\\Software\\Valve\\Steam", "SteamPath"),
        query_registry_value("HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam", "InstallPath"),
        Some("C:\\Program Files (x86)\\Steam".to_owned()),
        Some("C:\\Program Files\\Steam".to_owned()),
    ];
    for candidate in candidates.into_iter().flatten() {
        let trimmed = candidate.trim();
        if trimmed.is_empty() {
            continue;
        }
        let path = PathBuf::from(trimmed);
        if is_directory(&path) {
            return Some(path);
        }
    }
    None
}

/// Desescapa o formato VDF (`\\` → `\`).
fn unescape_vdf_path(value: &str) -> String {
    value.replace("\\\\", "\\")
}

fn library_key(path: &str) -> String {
    path.replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

fn looks_like_windows_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    if value.starts_with('/') || value.starts_with("\\\\") {
        return true;
    }
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'\\' | b'/')
}

/// Extrai os tokens entre aspas de uma linha VDF (parser simples e puro).
fn quoted_tokens(line: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut chars = line.chars();
    while let Some(ch) = chars.next() {
        if ch != '"' {
            continue;
        }
        let mut token = String::new();
        for inner in chars.by_ref() {
            if inner == '"' {
                break;
            }
            token.push(inner);
        }
        tokens.push(token);
    }
    tokens
}

/// Extrai os caminhos das bibliotecas declaradas no `libraryfolders.vdf`
/// (formato moderno `"path" "..."` e fallback legado de chaves numéricas).
pub fn parse_library_folders(vdf_content: &str) -> Vec<String> {
    let mut modern: Vec<String> = Vec::new();
    let mut legacy: Vec<String> = Vec::new();
    let mut seen = HashSet::new();

    for line in vdf_content.lines() {
        let tokens = quoted_tokens(line);
        if tokens.len() < 2 {
            continue;
        }
        let key = tokens[0].trim();
        let raw_value = tokens[1].trim();
        if key.eq_ignore_ascii_case("path") {
            let cleaned = unescape_vdf_path(raw_value).replace('/', "\\");
            if cleaned.is_empty() {
                continue;
            }
            let normalized_key = library_key(&cleaned);
            if seen.insert(normalized_key) {
                modern.push(cleaned);
            }
        } else if !key.is_empty() && key.chars().all(|ch| ch.is_ascii_digit()) {
            let cleaned = unescape_vdf_path(raw_value).replace('/', "\\");
            if !cleaned.is_empty() && looks_like_windows_path(&cleaned) {
                legacy.push(cleaned);
            }
        }
    }

    if !modern.is_empty() {
        return modern;
    }

    let mut out = Vec::new();
    let mut legacy_seen = HashSet::new();
    for path in legacy {
        if legacy_seen.insert(library_key(&path)) {
            out.push(path);
        }
    }
    out
}

/// Bibliotecas Steam (raiz + declaradas), deduplicadas e com `steamapps` existente.
pub fn find_steam_libraries(steam_root: &Path) -> Vec<PathBuf> {
    let mut candidates = vec![steam_root.to_path_buf()];
    let vdf_path = steam_root.join("steamapps").join("libraryfolders.vdf");
    match fs::read_to_string(&vdf_path) {
        Ok(content) => {
            for raw in parse_library_folders(&content) {
                candidates.push(PathBuf::from(raw));
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => {
            // Loga só o tipo do erro — nunca o caminho completo do usuário.
            logger::warn(
                "steam",
                &format!("Falha ao ler libraryfolders.vdf: {}", err.kind()),
            );
        }
    }

    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for candidate in candidates {
        let key = library_key(&candidate.to_string_lossy());
        if !seen.insert(key) {
            continue;
        }
        if is_directory(&candidate) && is_directory(&candidate.join("steamapps")) {
            out.push(candidate);
        }
    }
    out
}

/// Manifesto `appmanifest_*.acf` já validado.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SteamAppManifest {
    pub app_id: u64,
    pub name: String,
    pub install_dir: String,
}

/// Extrai appid/name/installdir de um `appmanifest_*.acf`. `None` se inválido.
pub fn parse_app_manifest(acf_content: &str) -> Option<SteamAppManifest> {
    let mut app_id: Option<u64> = None;
    let mut name: Option<String> = None;
    let mut install_dir: Option<String> = None;
    for line in acf_content.lines() {
        let tokens = quoted_tokens(line);
        if tokens.len() < 2 {
            continue;
        }
        let key = tokens[0].trim().to_ascii_lowercase();
        let value = tokens[1].trim();
        match key.as_str() {
            "appid" if app_id.is_none() => {
                if value.is_empty() || !value.chars().all(|ch| ch.is_ascii_digit()) {
                    return None;
                }
                app_id = value.parse::<u64>().ok();
            }
            "name" if name.is_none() && !value.is_empty() => {
                name = Some(value.to_owned());
            }
            "installdir" if install_dir.is_none() && !value.is_empty() => {
                install_dir = Some(value.to_owned());
            }
            _ => {}
        }
    }
    Some(SteamAppManifest {
        app_id: app_id?,
        name: name?,
        install_dir: install_dir?,
    })
}

/// `true` quando a entrada é ferramenta/redistribuível, não um jogo.
pub fn is_tool_entry(name: &str, app_id: u64) -> bool {
    let normalized = name.to_ascii_lowercase();
    if TOOL_NAME_PATTERNS
        .iter()
        .any(|pattern| normalized.contains(pattern))
    {
        return true;
    }
    KNOWN_TOOL_APP_IDS.contains(&app_id)
}

fn is_manifest_file_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let Some(rest) = lower.strip_prefix("appmanifest_") else {
        return false;
    };
    let Some(digits) = rest.strip_suffix(".acf") else {
        return false;
    };
    !digits.is_empty() && digits.chars().all(|ch| ch.is_ascii_digit())
}

/// Hash determinístico FNV-1a em hexadecimal (substitui SHA-1 sem dependência).
pub fn stable_hash_hex(input: &str, take: usize) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in input.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    let text = format!("{hash:016x}");
    text.chars().take(take.min(16)).collect()
}

/// Hash curto (40 bits) de um caminho normalizado em minúsculas.
pub fn exe_path_hash(exe_path: &str) -> String {
    stable_hash_hex(&exe_path.trim().to_ascii_lowercase(), 10)
}

/// Id determinístico da Steam: reimportar o mesmo jogo nunca gera duplicata.
pub fn steam_game_id(app_id: u64, exe_path: &str) -> String {
    format!("steam-{app_id}-{}", exe_path_hash(exe_path))
}

fn existing_game_sets(existing: &[StoredGame]) -> (HashSet<String>, HashSet<String>, HashSet<u64>) {
    let ids = existing.iter().map(|game| game.id.clone()).collect();
    let exes = existing
        .iter()
        .map(|game| game.exe_path.to_ascii_lowercase())
        .collect();
    let steam_ids = existing
        .iter()
        .filter_map(|game| game.steam_app_id)
        .collect();
    (ids, exes, steam_ids)
}

/// Varre a Steam (somente leitura). Nunca lança pânico; falhas viram contadores.
pub fn scan_steam(existing: &[StoredGame]) -> SourceScan {
    let mut scan = SourceScan::new("steam", STEAM_LABEL);
    let Some(steam_root) = find_steam_root() else {
        return scan.not_detected("Steam não detectada. Verifique se ela está instalada.");
    };

    let libraries = find_steam_libraries(&steam_root);
    logger::info(
        "steam",
        &format!("{} biblioteca(s) Steam encontrada(s)", libraries.len()),
    );

    let mut manifests: BTreeMap<u64, (SteamAppManifest, PathBuf)> = BTreeMap::new();
    for library in &libraries {
        let steamapps = library.join("steamapps");
        let entries = match fs::read_dir(&steamapps) {
            Ok(entries) => entries,
            Err(err) => {
                logger::warn(
                    "steam",
                    &format!("Sem acesso a uma pasta steamapps: {}", err.kind()),
                );
                continue;
            }
        };
        let mut manifest_paths: Vec<PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| {
                path.file_name()
                    .map(|name| is_manifest_file_name(&name.to_string_lossy()))
                    .unwrap_or(false)
            })
            .collect();
        manifest_paths.sort();
        for manifest_path in manifest_paths {
            match fs::read_to_string(&manifest_path)
                .ok()
                .and_then(|text| parse_app_manifest(&text))
            {
                Some(parsed) => {
                    manifests
                        .entry(parsed.app_id)
                        .or_insert_with(|| (parsed, library.clone()));
                }
                None => scan.ignored += 1,
            }
        }
    }

    let (mut existing_ids, mut existing_exes, mut existing_steam) = existing_game_sets(existing);
    for (manifest, library) in manifests.values() {
        let SteamAppManifest {
            app_id,
            name,
            install_dir,
        } = manifest;
        if is_tool_entry(name, *app_id) {
            scan.ignored += 1;
            continue;
        }
        if existing_steam.contains(app_id) {
            scan.already_in_library += 1;
            continue;
        }
        let install_path = library.join("steamapps").join("common").join(install_dir);
        let Some(exe_path) = find_game_executable(&install_path) else {
            scan.no_exe += 1;
            continue;
        };
        let exe_text = exe_path.to_string_lossy().into_owned();
        if exe_text.len() > crate::ipc::validation::EXE_PATH_MAX_LENGTH {
            scan.errors
                .push(format!("{name}: caminho do executável muito longo."));
            continue;
        }
        let id = steam_game_id(*app_id, &exe_text);
        let exe_key = exe_text.to_ascii_lowercase();
        if existing_ids.contains(&id) || existing_exes.contains(&exe_key) {
            scan.already_in_library += 1;
            continue;
        }
        existing_ids.insert(id.clone());
        existing_exes.insert(exe_key);
        existing_steam.insert(*app_id);
        scan.games.push(DiscoveredGame {
            id,
            name: name.clone(),
            exe_path: exe_text,
            origin: GameOrigin::Steam,
            steam_app_id: Some(*app_id),
            icon_file_name: Some(format!("steam_{app_id}.png")),
        });
    }
    scan
}

// ── Epic Games ───────────────────────────────────────────────────────────

/// Pasta padrão dos manifestos Epic a partir de `%ProgramData%`.
pub fn epic_manifests_dir_in(program_data: &Path) -> PathBuf {
    program_data
        .join("Epic")
        .join("EpicGamesLauncher")
        .join("Data")
        .join("Manifests")
}

/// `%ProgramData%\Epic\EpicGamesLauncher\Data\Manifests` (fallback `C:\ProgramData`).
pub fn default_epic_manifests_dir() -> PathBuf {
    let program_data = std::env::var_os("ProgramData")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("C:\\ProgramData"));
    epic_manifests_dir_in(&program_data)
}

/// Manifesto Epic já validado — só o que a importação precisa.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EpicManifest {
    pub display_name: String,
    pub install_location: String,
    pub launch_executable: Option<String>,
}

/// Valida o JSON de um manifesto Epic e devolve só os campos usados.
/// `None` para JSON inválido, instalação incompleta, DLC, categoria que não é
/// jogo ou entrada sem nome/pasta de instalação.
pub fn parse_epic_manifest(json_content: &str) -> Option<EpicManifest> {
    let value: serde_json::Value = serde_json::from_str(json_content).ok()?;
    let data = value.as_object()?;
    if data
        .get("bIsIncompleteInstall")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
    {
        return None;
    }
    let display_name = data
        .get("DisplayName")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let install_location = data
        .get("InstallLocation")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if display_name.is_empty() || install_location.is_empty() {
        return None;
    }
    let main_game_app_name = data
        .get("MainGameAppName")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if !main_game_app_name.is_empty() {
        return None;
    }
    if let Some(categories) = data
        .get("AppCategories")
        .and_then(serde_json::Value::as_array)
    {
        if !categories.is_empty() {
            let mut is_game = false;
            for category in categories {
                let text = category.as_str()?;
                if text.trim().eq_ignore_ascii_case("games") {
                    is_game = true;
                }
            }
            if !is_game {
                return None;
            }
        }
    }
    let launch_executable = data
        .get("LaunchExecutable")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned);
    Some(EpicManifest {
        display_name: display_name.to_owned(),
        install_location: install_location.to_owned(),
        launch_executable,
    })
}

fn resolve_epic_executable(manifest: &EpicManifest) -> Option<PathBuf> {
    if let Some(relative) = &manifest.launch_executable {
        let candidate = Path::new(&manifest.install_location).join(relative);
        if is_file(&candidate) {
            return Some(candidate);
        }
    }
    find_game_executable(Path::new(&manifest.install_location))
}

/// Varre os manifestos da Epic (somente leitura). Nunca lança pânico.
pub fn scan_epic(existing: &[StoredGame]) -> SourceScan {
    let mut scan = SourceScan::new("epic", EPIC_LABEL);
    let manifests_dir = default_epic_manifests_dir();
    if !is_directory(&manifests_dir) {
        return scan.not_detected("Epic Games não detectado neste PC.");
    }

    let entries = match fs::read_dir(&manifests_dir) {
        Ok(entries) => entries,
        Err(err) => {
            logger::warn(
                "epic",
                &format!("Sem acesso à pasta de manifestos: {}", err.kind()),
            );
            scan.errors
                .push("Não foi possível ler a pasta de jogos da Epic Games.".to_owned());
            return scan;
        }
    };
    let mut manifest_paths: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("item"))
        })
        .collect();
    manifest_paths.sort();

    let (mut existing_ids, mut existing_exes, _) = existing_game_sets(existing);
    let mut seen_exes: HashSet<String> = HashSet::new();

    for manifest_path in manifest_paths {
        let text = match fs::read_to_string(&manifest_path) {
            Ok(text) => text,
            Err(err) => {
                logger::warn(
                    "epic",
                    &format!("Falha ao ler um manifesto: {}", err.kind()),
                );
                scan.ignored += 1;
                continue;
            }
        };
        let Some(manifest) = parse_epic_manifest(&text) else {
            scan.ignored += 1;
            continue;
        };
        let Some(exe_path) = resolve_epic_executable(&manifest) else {
            scan.no_exe += 1;
            continue;
        };
        let exe_text = exe_path.to_string_lossy().into_owned();
        if exe_text.len() > crate::ipc::validation::EXE_PATH_MAX_LENGTH {
            scan.errors.push(format!(
                "{}: caminho do executável muito longo.",
                manifest.display_name
            ));
            continue;
        }
        let hash = exe_path_hash(&exe_text);
        let id = format!("epic-{hash}");
        let exe_key = exe_text.to_ascii_lowercase();
        if existing_ids.contains(&id)
            || existing_exes.contains(&exe_key)
            || seen_exes.contains(&exe_key)
        {
            scan.already_in_library += 1;
            continue;
        }
        seen_exes.insert(exe_key.clone());
        existing_exes.insert(exe_key);
        existing_ids.insert(id.clone());
        scan.games.push(DiscoveredGame {
            id,
            name: manifest.display_name,
            exe_path: exe_text,
            origin: GameOrigin::Epic,
            steam_app_id: None,
            icon_file_name: Some(format!("epic_{hash}.png")),
        });
    }
    scan
}

// ── Minecraft Launcher ───────────────────────────────────────────────────

/// Variáveis de ambiente usadas na montagem dos candidatos (injetável em teste).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MinecraftLauncherEnv {
    pub program_files_x86: Option<String>,
    pub program_files: Option<String>,
    pub local_app_data: Option<String>,
}

fn push_candidate(seen: &mut HashSet<String>, out: &mut Vec<PathBuf>, candidate: PathBuf) {
    let key = candidate
        .to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase();
    if seen.insert(key) {
        out.push(candidate);
    }
}

/// Candidatos ao executável do launcher, na ordem de preferência.
pub fn minecraft_launcher_candidates(env: &MinecraftLauncherEnv) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let add_under = |seen: &mut HashSet<String>,
                     out: &mut Vec<PathBuf>,
                     base: Option<&String>,
                     parts: &[&str]| {
        let Some(base) = base.map(|text| text.trim()).filter(|text| !text.is_empty()) else {
            return;
        };
        let mut path = PathBuf::from(base);
        for part in parts {
            path.push(part);
        }
        push_candidate(seen, out, path);
    };

    add_under(
        &mut seen,
        &mut out,
        env.program_files_x86.as_ref(),
        &["Minecraft Launcher", "MinecraftLauncher.exe"],
    );
    add_under(
        &mut seen,
        &mut out,
        env.program_files.as_ref(),
        &["Minecraft Launcher", "MinecraftLauncher.exe"],
    );
    add_under(
        &mut seen,
        &mut out,
        env.local_app_data.as_ref(),
        &["Programs", "Minecraft Launcher", "MinecraftLauncher.exe"],
    );
    for drive in XBOX_GAMES_DRIVES {
        push_candidate(
            &mut seen,
            &mut out,
            PathBuf::from(format!(
                "{drive}:\\XboxGames\\Minecraft Launcher\\Content\\Minecraft.exe"
            )),
        );
    }
    add_under(
        &mut seen,
        &mut out,
        env.program_files_x86.as_ref(),
        &["Minecraft", "MinecraftLauncher.exe"],
    );
    out
}

fn current_minecraft_env() -> MinecraftLauncherEnv {
    MinecraftLauncherEnv {
        program_files_x86: std::env::var("ProgramFiles(x86)").ok(),
        program_files: std::env::var("ProgramFiles").ok(),
        local_app_data: std::env::var("LOCALAPPDATA").ok(),
    }
}

/// Procura o launcher do Minecraft. `None` quando não instalado.
pub fn find_minecraft_launcher(env: &MinecraftLauncherEnv) -> Option<PathBuf> {
    minecraft_launcher_candidates(env)
        .into_iter()
        .find(|candidate| is_file(candidate))
}

/// Varre o Minecraft Launcher (uma única entrada). Nunca lança pânico.
pub fn scan_minecraft(existing: &[StoredGame]) -> SourceScan {
    let mut scan = SourceScan::new("minecraft", MINECRAFT_LABEL);
    let Some(exe_path) = find_minecraft_launcher(&current_minecraft_env()) else {
        return scan.not_detected("Minecraft Launcher não detectado neste PC.");
    };
    let exe_text = exe_path.to_string_lossy().into_owned();
    let exe_key = exe_text.to_ascii_lowercase();
    if existing.iter().any(|game| {
        game.id == MINECRAFT_LAUNCHER_ID || game.exe_path.to_ascii_lowercase() == exe_key
    }) {
        scan.already_in_library = 1;
        return scan;
    }
    if exe_text.len() > crate::ipc::validation::EXE_PATH_MAX_LENGTH {
        scan.errors.push(format!(
            "{MINECRAFT_LAUNCHER_NAME}: caminho do executável muito longo."
        ));
        return scan;
    }
    scan.games.push(DiscoveredGame {
        id: MINECRAFT_LAUNCHER_ID.to_owned(),
        name: MINECRAFT_LAUNCHER_NAME.to_owned(),
        exe_path: exe_text,
        origin: GameOrigin::Minecraft,
        steam_app_id: None,
        icon_file_name: Some("minecraft_launcher.png".to_owned()),
    });
    scan
}

// Marker para manter a constante documentada (reg query é sempre via spawn direto).
const _: &str = REG_QUERY_TIMEOUT_HINT;

// Testes co-localizados (parsers puros de VDF/ACF/Epic, candidatos Minecraft).
#[cfg(test)]
#[path = "scanners.test.rs"]
mod tests;
