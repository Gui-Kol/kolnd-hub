//! Testes co-localizados de `library` (CRUD na store, duplicatas, mídia).

use super::*;
use crate::store::{ConfigKey, ConfigStore};
use crate::store_schema::GameOrigin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    path: std::path::PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "kolnd-library-{label}-{}-{nanos}-{unique}",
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

struct Fixture {
    temp: TempDir,
    store: ConfigStore,
    config_path: std::path::PathBuf,
    icons: std::path::PathBuf,
    covers: std::path::PathBuf,
}

impl Fixture {
    fn new(label: &str) -> Self {
        let temp = TempDir::new(label);
        let config_path = temp.path.join("config.json");
        let store = ConfigStore::at(&config_path);
        let icons = temp.path.join("game-icons");
        let covers = icons.join("covers");
        fs::create_dir_all(&covers).expect("criar pastas de mídia");
        Self {
            temp,
            store,
            config_path,
            icons,
            covers,
        }
    }

    fn new_game(&self, id: &str, name: &str, exe: &str) -> NewGame {
        NewGame {
            id: id.to_owned(),
            name: name.to_owned(),
            exe_path: exe.to_owned(),
            ..Default::default()
        }
    }

    fn icon_file(&self, name: &str) -> (std::path::PathBuf, String) {
        let path = self.icons.join(name);
        fs::write(&path, b"icon-bytes").expect("escrever ícone");
        let text = path.to_string_lossy().into_owned();
        (path, text)
    }

    fn cover_file(&self, name: &str) -> (std::path::PathBuf, String) {
        let path = self.covers.join(name);
        fs::write(&path, b"cover-bytes").expect("escrever capa");
        let text = path.to_string_lossy().into_owned();
        (path, text)
    }
}

fn _keep_temp_referenced(_: &TempDir) {}

#[test]
fn adiciona_persiste_e_recarrega_da_store() {
    let fixture = Fixture::new("add");
    let saved = add_game(
        &fixture.store,
        fixture.new_game("g1", "  Meu Jogo  ", r"C:\Games\g1\game.exe"),
        &fixture.icons,
        &fixture.covers,
    )
    .expect("adicionar jogo");
    assert_eq!(saved.id, "g1");
    assert_eq!(saved.name, "Meu Jogo");
    assert_eq!(saved.origin, GameOrigin::Custom);
    assert!(!saved.added_at.is_empty());
    assert_eq!(get_games(&fixture.store).len(), 1);
    assert_eq!(
        get_game(&fixture.store, " g1 ").map(|g| g.id),
        Some("g1".to_owned())
    );
    assert_eq!(get_game(&fixture.store, "nao-existe"), None);

    let mut value = serde_json::to_value(&saved).expect("serializar");
    value["favorite"] = serde_json::json!(true);
    let _ = value;
    let reloaded = ConfigStore::at(&fixture.config_path);
    let games = reloaded.snapshot().games;
    assert_eq!(games.len(), 1);
    assert_eq!(games[0].name, "Meu Jogo");
    _keep_temp_referenced(&fixture.temp);
}

#[test]
fn recusa_campos_obrigatorios_vazios() {
    let fixture = Fixture::new("invalid");
    let err = add_game(
        &fixture.store,
        fixture.new_game("", "Nome", r"C:\Games\a.exe"),
        &fixture.icons,
        &fixture.covers,
    )
    .expect_err("id vazio");
    assert!(matches!(err, LibraryError::InvalidGame));

    let err = add_game(
        &fixture.store,
        fixture.new_game("g1", "   ", r"C:\Games\a.exe"),
        &fixture.icons,
        &fixture.covers,
    )
    .expect_err("nome vazio");
    assert!(matches!(err, LibraryError::InvalidGame));

    let err = add_game(
        &fixture.store,
        fixture.new_game("g1", "Nome", "  "),
        &fixture.icons,
        &fixture.covers,
    )
    .expect_err("exe vazio");
    assert!(matches!(err, LibraryError::InvalidGame));
}

#[test]
fn deduplica_por_id_steam_e_exe() {
    let fixture = Fixture::new("dups");
    let mut first = fixture.new_game("g1", "Um", r"C:\Games\One\one.exe");
    first.origin = GameOrigin::Steam;
    first.steam_app_id = Some(123);
    add_game(&fixture.store, first, &fixture.icons, &fixture.covers).expect("primeiro");

    let dup_id = fixture.new_game("g1", "Outro", r"C:\Games\Two\two.exe");
    assert!(matches!(
        add_game(&fixture.store, dup_id, &fixture.icons, &fixture.covers),
        Err(LibraryError::DuplicateId)
    ));

    let mut dup_steam = fixture.new_game("g2", "Outro", r"C:\Games\Two\two.exe");
    dup_steam.origin = GameOrigin::Steam;
    dup_steam.steam_app_id = Some(123);
    assert!(matches!(
        add_game(&fixture.store, dup_steam, &fixture.icons, &fixture.covers),
        Err(LibraryError::DuplicateSteam)
    ));

    let dup_exe = fixture.new_game("g3", "Outro", r"c:\games\one\ONE.EXE");
    assert!(matches!(
        add_game(&fixture.store, dup_exe, &fixture.icons, &fixture.covers),
        Err(LibraryError::DuplicateExe)
    ));
    assert_eq!(get_games(&fixture.store).len(), 1);
}

#[test]
fn valida_icone_e_capa_dentro_dos_diretorios_do_app() {
    let fixture = Fixture::new("media-paths");
    let outside = fixture.temp.path.join("fora.png");
    fs::write(&outside, b"x").expect("escrever fora");

    let mut game = fixture.new_game("g1", "Um", r"C:\Games\One\one.exe");
    game.icon_path = Some(outside.to_string_lossy().into_owned());
    assert!(matches!(
        add_game(&fixture.store, game, &fixture.icons, &fixture.covers),
        Err(LibraryError::IconOutsideDir)
    ));

    let mut game = fixture.new_game("g1", "Um", r"C:\Games\One\one.exe");
    game.cover_path = Some(outside.to_string_lossy().into_owned());
    assert!(matches!(
        add_game(&fixture.store, game, &fixture.icons, &fixture.covers),
        Err(LibraryError::CoverOutsideDir)
    ));

    // Capa na pasta de ícones (raiz), não na de capas: recusada.
    let (_, icon_in_root) = fixture.icon_file("cover-wrong.png");
    let mut game = fixture.new_game("g1", "Um", r"C:\Games\One\one.exe");
    game.cover_path = Some(icon_in_root);
    assert!(matches!(
        add_game(&fixture.store, game, &fixture.icons, &fixture.covers),
        Err(LibraryError::CoverOutsideDir)
    ));

    let (_, icon_text) = fixture.icon_file("g1.png");
    let (_, cover_text) = fixture.cover_file("g1.png");
    let mut game = fixture.new_game("g1", "Um", r"C:\Games\One\one.exe");
    game.icon_path = Some(icon_text.clone());
    game.cover_path = Some(cover_text.clone());
    game.icon_origin = Some(IconOrigin::Manual);
    game.collections = Some(vec!["Ação".to_owned(), "RPG".to_owned()]);
    game.favorite = Some(true);
    game.playtime_seconds = Some(3600);
    let saved = add_game(&fixture.store, game, &fixture.icons, &fixture.covers).expect("jogo");
    assert_eq!(saved.icon_path, Some(icon_text));
    assert_eq!(saved.cover_path, Some(cover_text));
    assert_eq!(saved.icon_origin, Some(IconOrigin::Manual));
    assert_eq!(saved.favorite, Some(true));
    assert_eq!(
        saved.collections,
        Some(vec!["Ação".to_owned(), "RPG".to_owned()])
    );
    assert_eq!(saved.playtime_seconds, Some(3600));
    assert_eq!(
        resolved_icon_path(&fixture.icons, saved.icon_path.as_deref()),
        Some(fixture.icons.join("g1.png"))
    );
    assert_eq!(
        resolved_cover_path(&fixture.covers, saved.cover_path.as_deref()),
        Some(fixture.covers.join("g1.png"))
    );
}

#[test]
fn update_altera_campos_permitidos_e_normaliza_colecoes() {
    let fixture = Fixture::new("update");
    add_game(
        &fixture.store,
        fixture.new_game("g1", "Antigo", r"C:\Games\Old\old.exe"),
        &fixture.icons,
        &fixture.covers,
    )
    .expect("adicionar");

    let mut patch = GamePatch {
        name: Some("  Novo  ".to_owned()),
        favorite: Some(true),
        ..Default::default()
    };
    patch.collections = Some(vec![
        "  RPG ".to_owned(),
        "rpg".to_owned(),
        "".to_owned(),
        "x".repeat(30),
        "Ação".to_owned(),
    ]);
    let saved = update_game(&fixture.store, "g1", patch, &fixture.icons, &fixture.covers)
        .expect("atualizar");
    assert_eq!(saved.name, "Novo");
    assert_eq!(saved.favorite, Some(true));
    assert_eq!(
        saved.collections,
        Some(vec!["RPG".to_owned(), "Ação".to_owned()])
    );

    let empty = update_game(
        &fixture.store,
        "g1",
        GamePatch::default(),
        &fixture.icons,
        &fixture.covers,
    )
    .expect("patch vazio devolve atual");
    assert_eq!(empty.name, "Novo");

    assert!(matches!(
        update_game(
            &fixture.store,
            "g1",
            GamePatch {
                name: Some("   ".to_owned()),
                ..Default::default()
            },
            &fixture.icons,
            &fixture.covers
        ),
        Err(LibraryError::InvalidGame)
    ));
    assert!(matches!(
        update_game(
            &fixture.store,
            "desconhecido",
            GamePatch {
                favorite: Some(false),
                ..Default::default()
            },
            &fixture.icons,
            &fixture.covers
        ),
        Err(LibraryError::NotFound)
    ));

    let cleared = update_game(
        &fixture.store,
        "g1",
        GamePatch {
            collections: Some(Vec::new()),
            ..Default::default()
        },
        &fixture.icons,
        &fixture.covers,
    )
    .expect("limpar coleções");
    assert_eq!(cleared.collections, None);
}

#[test]
fn update_recusa_duplicatas_de_exe_e_steam() {
    let fixture = Fixture::new("update-dups");
    let mut one = fixture.new_game("g1", "Um", r"C:\Games\One\one.exe");
    one.steam_app_id = Some(10);
    add_game(&fixture.store, one, &fixture.icons, &fixture.covers).expect("g1");
    let mut two = fixture.new_game("g2", "Dois", r"C:\Games\Two\two.exe");
    two.steam_app_id = Some(20);
    add_game(&fixture.store, two, &fixture.icons, &fixture.covers).expect("g2");

    assert!(matches!(
        update_game(
            &fixture.store,
            "g2",
            GamePatch {
                exe_path: Some(r"C:\GAMES\ONE\ONE.EXE".to_owned()),
                ..Default::default()
            },
            &fixture.icons,
            &fixture.covers
        ),
        Err(LibraryError::DuplicateExe)
    ));
    assert!(matches!(
        update_game(
            &fixture.store,
            "g2",
            GamePatch {
                steam_app_id: Some(Some(10)),
                ..Default::default()
            },
            &fixture.icons,
            &fixture.covers
        ),
        Err(LibraryError::DuplicateSteam)
    ));
    // Reafirmar o próprio steam id não é duplicata.
    let same = update_game(
        &fixture.store,
        "g2",
        GamePatch {
            steam_app_id: Some(Some(20)),
            ..Default::default()
        },
        &fixture.icons,
        &fixture.covers,
    )
    .expect("mesmo steam id");
    assert_eq!(same.steam_app_id, Some(20));
}

#[test]
fn update_troca_apaga_icone_e_capa_gerenciados_antigos() {
    let fixture = Fixture::new("media-swap");
    let (old_icon_path, old_icon) = fixture.icon_file("old.png");
    let (old_cover_path, old_cover) = fixture.cover_file("old.png");
    let (new_icon_path, new_icon) = fixture.icon_file("new.png");
    let (new_cover_path, new_cover) = fixture.cover_file("new.png");

    let mut game = fixture.new_game("g1", "Um", r"C:\Games\One\one.exe");
    game.icon_path = Some(old_icon.clone());
    game.cover_path = Some(old_cover.clone());
    add_game(&fixture.store, game, &fixture.icons, &fixture.covers).expect("g1");

    let saved = update_game(
        &fixture.store,
        "g1",
        GamePatch {
            icon_path: Some(Some(new_icon.clone())),
            cover_path: Some(Some(new_cover.clone())),
            icon_origin: Some(Some(IconOrigin::Manual)),
            ..Default::default()
        },
        &fixture.icons,
        &fixture.covers,
    )
    .expect("trocar mídia");
    assert_eq!(saved.icon_path, Some(new_icon.clone()));
    assert_eq!(saved.cover_path, Some(new_cover.clone()));
    assert_eq!(saved.icon_origin, Some(IconOrigin::Manual));
    assert!(!old_icon_path.exists(), "ícone antigo deve ser apagado");
    assert!(!old_cover_path.exists(), "capa antiga deve ser apagada");
    assert!(new_icon_path.exists());
    assert!(new_cover_path.exists());

    let cleared = update_game(
        &fixture.store,
        "g1",
        GamePatch {
            icon_path: Some(None),
            cover_path: Some(None),
            ..Default::default()
        },
        &fixture.icons,
        &fixture.covers,
    )
    .expect("limpar mídia");
    assert_eq!(cleared.icon_path, None);
    assert_eq!(cleared.cover_path, None);
    assert!(!new_icon_path.exists());
    assert!(!new_cover_path.exists());
}

#[test]
fn remove_apaga_registro_e_midia_gerenciada() {
    let fixture = Fixture::new("remove");
    let (icon_path, icon_text) = fixture.icon_file("g1.png");
    let (cover_path, cover_text) = fixture.cover_file("g1.png");
    let mut game = fixture.new_game("g1", "Um", r"C:\Games\One\one.exe");
    game.icon_path = Some(icon_text);
    game.cover_path = Some(cover_text);
    add_game(&fixture.store, game, &fixture.icons, &fixture.covers).expect("g1");

    let removed =
        remove_game(&fixture.store, "g1", &fixture.icons, &fixture.covers).expect("remover");
    assert_eq!(removed.id, "g1");
    assert!(get_games(&fixture.store).is_empty());
    assert!(!icon_path.exists());
    assert!(!cover_path.exists());
    assert!(matches!(
        remove_game(&fixture.store, "g1", &fixture.icons, &fixture.covers),
        Err(LibraryError::NotFound)
    ));
}

#[test]
fn record_playtime_acumula_total_e_dias() {
    let fixture = Fixture::new("playtime");
    add_game(
        &fixture.store,
        fixture.new_game("g1", "Um", r"C:\Games\One\one.exe"),
        &fixture.icons,
        &fixture.covers,
    )
    .expect("g1");

    let first = record_playtime(&fixture.store, "g1", 90).expect("tempo 1");
    assert_eq!(first.playtime_seconds, Some(90));
    assert!(first.last_played_at.is_some());
    let days = first.playtime_days.as_ref().expect("mapa de dias");
    assert_eq!(days.len(), 1);
    assert_eq!(days.values().next().copied(), Some(90));

    let second = record_playtime(&fixture.store, "g1", 60).expect("tempo 2");
    assert_eq!(second.playtime_seconds, Some(150));
    let days = second.playtime_days.as_ref().expect("mapa de dias");
    assert_eq!(days.values().next().copied(), Some(150));

    assert!(matches!(
        record_playtime(&fixture.store, "nao-existe", 10),
        Err(LibraryError::NotFound)
    ));
}

#[test]
fn mark_last_played_nao_mexe_no_tempo_de_jogo() {
    let fixture = Fixture::new("last-played");
    add_game(
        &fixture.store,
        fixture.new_game("g1", "Um", r"C:\Games\One\one.exe"),
        &fixture.icons,
        &fixture.covers,
    )
    .expect("g1");
    let marked =
        mark_last_played(&fixture.store, "g1", "2026-01-02T03:04:05.000Z").expect("marcar");
    assert_eq!(
        marked.last_played_at,
        Some("2026-01-02T03:04:05.000Z".to_owned())
    );
    assert_eq!(marked.playtime_seconds, None);
    assert!(matches!(
        mark_last_played(&fixture.store, "x", "2026-01-02T03:04:05.000Z"),
        Err(LibraryError::NotFound)
    ));
}

#[test]
fn caminhos_canonicos_de_midia_validam_extensao() {
    let fixture = Fixture::new("canonical");
    assert_eq!(
        icon_target_path(&fixture.icons, "g1", ".png"),
        Some(fixture.icons.join("g1.png"))
    );
    assert_eq!(icon_target_path(&fixture.icons, "g1", ".gif"), None);
    assert_eq!(
        cover_target_path(&fixture.covers, "g1", "JPG"),
        Some(fixture.covers.join("g1.jpg"))
    );
    assert_eq!(cover_target_path(&fixture.covers, "g1", ".svg"), None);
}

#[test]
fn store_games_mantem_formato_ao_persistir() {
    // Confirma que a chave `games` da store continua sendo a fonte da verdade.
    let fixture = Fixture::new("store-key");
    add_game(
        &fixture.store,
        fixture.new_game("g1", "Um", r"C:\Games\One\one.exe"),
        &fixture.icons,
        &fixture.covers,
    )
    .expect("g1");
    let loaded = ConfigStore::at(&fixture.config_path).snapshot();
    assert_eq!(loaded.games.len(), 1);
    let raw: Value = serde_json::to_value(&loaded.games).expect("serializar");
    assert_eq!(
        raw[0]["exePath"],
        serde_json::json!(r"C:\Games\One\one.exe")
    );
    let _ = ConfigKey::Games;
}
