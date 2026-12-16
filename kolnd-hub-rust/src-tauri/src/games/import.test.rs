//! Testes co-localizados de `import` (fontes sintéticas + persistência).

use super::*;
use crate::games::library;
use crate::games::scanners::DiscoveredGame;
use crate::store::ConfigStore;
use crate::store_schema::{GameOrigin, StoredGame};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "kolnd-import-{label}-{}-{nanos}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("criar pasta temporária");
        Self { path }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn discovered(
    id: &str,
    name: &str,
    exe: &str,
    origin: GameOrigin,
    app_id: Option<u64>,
) -> DiscoveredGame {
    DiscoveredGame {
        id: id.to_owned(),
        name: name.to_owned(),
        exe_path: exe.to_owned(),
        origin,
        steam_app_id: app_id,
        icon_file_name: None,
    }
}

fn scan_with(source: &'static str, label: &'static str, games: Vec<DiscoveredGame>) -> SourceScan {
    SourceScan {
        source,
        label,
        detected: true,
        message: None,
        ignored: 0,
        no_exe: 0,
        already_in_library: 0,
        errors: Vec::new(),
        games,
    }
}

fn fake_steam(_existing: &[StoredGame]) -> SourceScan {
    scan_with(
        "fake-steam",
        "Fake Steam",
        vec![
            discovered(
                "steam-730-hash",
                "Counter-Strike 2",
                r"C:\Steam\steamapps\common\CS2\cs2.exe",
                GameOrigin::Steam,
                Some(730),
            ),
            discovered(
                "steam-10-hash",
                "Jogo Dois",
                r"C:\Steam\steamapps\common\Dois\dois.exe",
                GameOrigin::Steam,
                Some(10),
            ),
        ],
    )
}

fn fake_epic(_existing: &[StoredGame]) -> SourceScan {
    scan_with(
        "fake-epic",
        "Fake Epic",
        vec![discovered(
            "epic-abc",
            "Jogo Epic",
            r"D:\Epic\Jogo\jogo.exe",
            GameOrigin::Epic,
            None,
        )],
    )
}

#[test]
fn selecao_de_fontes_respeita_whitelist() {
    let all = select_sources(SOURCE_ALL).expect("all");
    let ids: Vec<&str> = all.iter().map(|def| def.id).collect();
    assert_eq!(ids, vec!["steam", "epic", "minecraft"]);

    let steam = select_sources(SOURCE_STEAM).expect("steam");
    assert_eq!(steam.len(), 1);
    assert_eq!(steam[0].id, "steam");

    let epic = select_sources(SOURCE_EPIC).expect("epic");
    assert_eq!(epic[0].id, "epic");

    let minecraft = select_sources(SOURCE_MINECRAFT).expect("minecraft");
    assert_eq!(minecraft[0].id, "minecraft");

    assert!(select_sources("origem-desconhecida").is_none());
    assert!(select_sources("").is_none());
}

#[test]
fn importa_jogos_persiste_e_gera_icones_dentro_do_dir() {
    let temp = TempDir::new("ok");
    let store = ConfigStore::at(temp.path.join("config.json"));
    let icons_dir = temp.path.join("game-icons");
    let covers_dir = icons_dir.join("covers");

    let sources = [
        ImportSourceDef {
            id: "fake-steam",
            label: "Fake Steam",
            scan: fake_steam,
        },
        ImportSourceDef {
            id: "fake-epic",
            label: "Fake Epic",
            scan: fake_epic,
        },
    ];
    let report = import_games_from_sources(&store, &icons_dir, &covers_dir, &sources);
    assert!(report.ok);
    assert!(!report.cancelled);
    assert_eq!(report.imported, 3);
    assert_eq!(report.sources.len(), 2);
    assert_eq!(report.sources[0].imported, 2);
    assert_eq!(report.sources[1].imported, 1);
    assert!(report.error.is_none());

    let games = library::get_games(&store);
    assert_eq!(games.len(), 3);
    let cs2 = games
        .iter()
        .find(|game| game.id == "steam-730-hash")
        .expect("cs2 importado");
    assert_eq!(cs2.origin, GameOrigin::Steam);
    assert_eq!(cs2.steam_app_id, Some(730));
    let icon_path = cs2.icon_path.as_ref().expect("ícone gerado");
    assert!(crate::games::icons::resolve_icon_inside_game_icons(icon_path, &icons_dir).is_some());
    assert!(PathBuf::from(icon_path).exists());
}

#[test]
fn reimportar_mesmos_jogos_nao_duplica() {
    let temp = TempDir::new("dedupe");
    let store = ConfigStore::at(temp.path.join("config.json"));
    let icons_dir = temp.path.join("game-icons");
    let covers_dir = icons_dir.join("covers");
    let sources = [ImportSourceDef {
        id: "fake-steam",
        label: "Fake Steam",
        scan: fake_steam,
    }];

    let first = import_games_from_sources(&store, &icons_dir, &covers_dir, &sources);
    assert_eq!(first.imported, 2);
    let second = import_games_from_sources(&store, &icons_dir, &covers_dir, &sources);
    assert_eq!(second.imported, 0);
    assert_eq!(second.sources[0].already_in_library, 2);
    assert_eq!(library::get_games(&store).len(), 2);
}

#[test]
fn relatorio_preserva_contadores_do_scanner() {
    let temp = TempDir::new("counters");
    let store = ConfigStore::at(temp.path.join("config.json"));
    let icons_dir = temp.path.join("game-icons");
    let covers_dir = icons_dir.join("covers");
    fn fake_empty(_existing: &[StoredGame]) -> SourceScan {
        let mut scan = scan_with("fake-empty", "Fake Vazio", Vec::new());
        scan.detected = false;
        scan.message = Some("Launcher não encontrado.".to_owned());
        scan.ignored = 3;
        scan.no_exe = 2;
        scan.already_in_library = 1;
        scan.errors.push("Erro qualquer".to_owned());
        scan
    }
    let report = import_games_from_sources(
        &store,
        &icons_dir,
        &covers_dir,
        &[ImportSourceDef {
            id: "fake-empty",
            label: "Fake Vazio",
            scan: fake_empty,
        }],
    );
    let source = &report.sources[0];
    assert!(!source.detected);
    assert_eq!(source.message.as_deref(), Some("Launcher não encontrado."));
    assert_eq!(source.ignored, 3);
    assert_eq!(source.no_exe, 2);
    assert_eq!(source.already_in_library, 1);
    assert_eq!(source.errors, vec!["Erro qualquer".to_owned()]);
    assert_eq!(report.imported, 0);
}

#[test]
fn trava_de_importacao_impede_busca_simultanea() {
    let state = ImportState::new();
    assert!(!state.is_busy());
    let guard = state.try_begin().expect("primeira busca");
    assert!(state.is_busy());
    assert!(state.try_begin().is_none());
    drop(guard);
    assert!(!state.is_busy());
    assert!(state.try_begin().is_some());
}
