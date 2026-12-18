//! Testes co-localizados dos handlers IPC da biblioteca de jogos.

use super::*;
use crate::games::icons::{
    decode_base64, encode_base64, ensure_generated_icon, generated_icon_svg, write_managed_icon,
};
use crate::games::scanners::SourceScan;
use crate::store_schema::now_iso8601_utc;
use serde_json::json;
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
            "kolnd-ipc-games-{label}-{}-{nanos}-{unique}",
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
    dirs: GameDirs,
}

impl Fixture {
    fn new(label: &str) -> Self {
        let temp = TempDir::new(label);
        let store = ConfigStore::at(temp.path.join("config.json"));
        let dirs = GameDirs::new(temp.path.join("game-icons"));
        fs::create_dir_all(&dirs.covers_dir).expect("criar capas");
        Self { temp, store, dirs }
    }

    fn add_game(&self, id: &str, name: &str) -> StoredGame {
        let response = handle_games_add(
            &self.store,
            &self.dirs,
            &json!({
                "id": id,
                "name": name,
                "exePath": format!(r"C:\Games\{id}\game.exe"),
            }),
        );
        assert!(response.success, "add falhou: {:?}", response.error);
        response.data.expect("jogo adicionado")
    }
}

const PNG_BYTES: [u8; 12] = [
    0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D,
];

fn png_data_url() -> String {
    format!("data:image/png;base64,{}", encode_base64(&PNG_BYTES))
}

fn hardware() -> HardwareInfo {
    HardwareInfo {
        cpu_name: Some("AMD Ryzen 7 5700X 8-Core Processor".to_owned()),
        cpu_cores: Some(8),
        cpu_ghz: Some(4.0),
        gpu_name: Some("NVIDIA GeForce RTX 4060".to_owned()),
        gpu_vram_mb: Some(8192),
        ram_mb: Some(32768),
    }
}

#[test]
fn get_lista_jogos_da_store() {
    let fixture = Fixture::new("get");
    assert!(handle_games_get(&fixture.store)
        .data
        .expect("lista")
        .is_empty());
    fixture.add_game("g1", "Um");
    let response = handle_games_get(&fixture.store);
    assert!(response.success);
    let games = response.data.expect("lista");
    assert_eq!(games.len(), 1);
    assert_eq!(games[0].id, "g1");
}

#[test]
fn add_valida_campos_e_gera_id_custom() {
    let fixture = Fixture::new("add-valid");
    let response = handle_games_add(
        &fixture.store,
        &fixture.dirs,
        &json!({
            "name": "  Meu Jogo  ",
            "exePath": r"C:\Games\Meu\jogo.exe",
            "favorite": true,
            "collections": ["RPG", "  ação ", "rpg"],
            "playtimeSeconds": 120,
        }),
    );
    assert!(response.success, "{:?}", response.error);
    let saved = response.data.expect("jogo");
    assert!(saved.id.starts_with("custom-"));
    assert_eq!(saved.id.len(), "custom-".len() + 10);
    assert_eq!(saved.name, "Meu Jogo");
    assert_eq!(saved.origin, GameOrigin::Custom);
    assert_eq!(saved.favorite, Some(true));
    assert_eq!(
        saved.collections,
        Some(vec!["RPG".to_owned(), "ação".to_owned()])
    );
    assert_eq!(saved.playtime_seconds, Some(120));
    assert!(!saved.added_at.is_empty());

    // Steam com appid e origem explícitos.
    let response = handle_games_add(
        &fixture.store,
        &fixture.dirs,
        &json!({
            "id": "steam-730-abc",
            "name": "CS2",
            "exePath": r"C:\Steam\CS2\cs2.exe",
            "origin": "steam",
            "steamAppId": 730,
        }),
    );
    assert!(response.success, "{:?}", response.error);
    let steam_game = response.data.expect("steam");
    assert_eq!(steam_game.origin, GameOrigin::Steam);
    assert_eq!(steam_game.steam_app_id, Some(730));
    let _ = &fixture.temp;
}

#[test]
fn add_rejeita_tipos_tamanhos_e_campos_desconhecidos() {
    let fixture = Fixture::new("add-invalid");
    let cases = [
        json!("nao-e-objeto"),
        json!({ "name": "X" }),
        json!({ "exePath": r"C:\a.exe" }),
        json!({ "name": "", "exePath": r"C:\a.exe" }),
        json!({ "name": "x".repeat(GAME_NAME_MAX_LENGTH + 1), "exePath": r"C:\a.exe" }),
        json!({ "name": "X", "exePath": "" }),
        json!({ "name": "X", "exePath": "x".repeat(EXE_PATH_MAX_LENGTH + 1) }),
        json!({ "name": "X", "exePath": r"C:\a.exe", "extra": 1 }),
        json!({ "name": "X", "exePath": r"C:\a.exe", "id": 5 }),
        json!({ "name": "X", "exePath": r"C:\a.exe", "favorite": "sim" }),
        json!({ "name": "X", "exePath": r"C:\a.exe", "origin": "gog" }),
        json!({ "name": "X", "exePath": r"C:\a.exe", "steamAppId": -1 }),
        json!({ "name": "X", "exePath": r"C:\a.exe", "playtimeSeconds": 1.5 }),
        json!({ "name": "X", "exePath": r"C:\a.exe", "collections": "RPG" }),
        json!({ "name": "X", "exePath": r"C:\a.exe", "collections": [""] }),
        json!({ "name": "X", "exePath": r"C:\a.exe", "collections": ["x".repeat(25)] }),
        json!({ "name": "X", "exePath": r"C:\a.exe", "collections": vec!["a"; 9] }),
    ];
    for case in cases {
        let response = handle_games_add(&fixture.store, &fixture.dirs, &case);
        assert!(!response.success, "deveria recusar: {case}");
        assert!(response.error.is_some());
    }
    assert!(handle_games_get(&fixture.store)
        .data
        .expect("lista")
        .is_empty());
}

#[test]
fn add_rejeita_icone_e_capa_fora_do_diretorio_do_app() {
    let fixture = Fixture::new("add-outside");
    let outside = fixture.temp.path.join("fora.png");
    fs::write(&outside, PNG_BYTES).expect("escrever fora");
    let outside_text = outside.to_string_lossy().into_owned();

    let icon_response = handle_games_add(
        &fixture.store,
        &fixture.dirs,
        &json!({
            "id": "g1",
            "name": "Um",
            "exePath": r"C:\Games\Um\um.exe",
            "iconPath": outside_text,
        }),
    );
    assert!(!icon_response.success);
    assert_eq!(
        icon_response.error.expect("erro").code,
        IpcErrorCode::NotAllowed
    );

    let cover_response = handle_games_add(
        &fixture.store,
        &fixture.dirs,
        &json!({
            "id": "g1",
            "name": "Um",
            "exePath": r"C:\Games\Um\um.exe",
            "coverPath": outside.to_string_lossy(),
        }),
    );
    assert!(!cover_response.success);
    assert_eq!(
        cover_response.error.expect("erro").code,
        IpcErrorCode::NotAllowed
    );
}

#[test]
fn add_aceita_icone_dentro_da_pasta_de_icones() {
    let fixture = Fixture::new("add-icon");
    let icon = write_managed_icon(&fixture.dirs.icons_dir, "g1", ".png", &PNG_BYTES)
        .expect("gravar ícone");
    let response = handle_games_add(
        &fixture.store,
        &fixture.dirs,
        &json!({
            "id": "g1",
            "name": "Um",
            "exePath": r"C:\Games\Um\um.exe",
            "iconPath": icon.to_string_lossy(),
        }),
    );
    assert!(response.success, "{:?}", response.error);
    assert_eq!(
        response.data.expect("jogo").icon_path,
        Some(icon.to_string_lossy().into_owned())
    );
}

#[test]
fn update_favorita_renomeia_e_valida_patch() {
    let fixture = Fixture::new("update");
    fixture.add_game("g1", "Um");

    let response = handle_games_update(
        &fixture.store,
        &fixture.dirs,
        &json!("g1"),
        &json!({
            "favorite": true,
            "name": "Um Renomeado",
            "collections": ["Ação", "Indie"],
        }),
    );
    assert!(response.success, "{:?}", response.error);
    let saved = response.data.expect("jogo");
    assert_eq!(saved.name, "Um Renomeado");
    assert_eq!(saved.favorite, Some(true));
    assert_eq!(
        saved.collections,
        Some(vec!["Ação".to_owned(), "Indie".to_owned()])
    );

    // Patch vazio é aceito e não altera nada.
    let same = handle_games_update(&fixture.store, &fixture.dirs, &json!("g1"), &json!({}));
    assert!(same.success);
    assert_eq!(same.data.expect("jogo").name, "Um Renomeado");

    // Rejeições de validação.
    for patch in [
        json!({ "desconhecido": true }),
        json!({ "name": "" }),
        json!({ "favorite": 1 }),
        json!({ "lastPlayedAt": "nao-e-data" }),
        json!({ "iconPath": r"C:\fora.png" }),
        json!({ "steamAppId": "730" }),
        json!("nao-e-objeto"),
    ] {
        let response = handle_games_update(&fixture.store, &fixture.dirs, &json!("g1"), &patch);
        assert!(!response.success, "deveria recusar patch: {patch}");
    }

    // Id inválido e jogo inexistente.
    assert!(!handle_games_update(&fixture.store, &fixture.dirs, &json!(""), &json!({})).success);
    let missing = handle_games_update(
        &fixture.store,
        &fixture.dirs,
        &json!("nao-existe"),
        &json!({}),
    );
    assert!(!missing.success);
    assert_eq!(
        missing.error.expect("erro").code,
        IpcErrorCode::InvalidArgument
    );
}

#[test]
fn update_aceita_last_played_at_e_limpar_icone() {
    let fixture = Fixture::new("update-null");
    fixture.add_game("g1", "Um");
    let stamp = "2026-02-03T04:05:06.000Z";
    let response = handle_games_update(
        &fixture.store,
        &fixture.dirs,
        &json!("g1"),
        &json!({ "lastPlayedAt": stamp, "iconPath": null, "coverPath": null }),
    );
    assert!(response.success, "{:?}", response.error);
    let saved = response.data.expect("jogo");
    assert_eq!(saved.last_played_at.as_deref(), Some(stamp));
    assert_eq!(saved.icon_path, None);
    assert_eq!(saved.cover_path, None);
    let _ = now_iso8601_utc();
}

#[test]
fn remove_jogo_existente_e_inexistente() {
    let fixture = Fixture::new("remove");
    fixture.add_game("g1", "Um");
    let removed = handle_games_remove(&fixture.store, &fixture.dirs, &json!("g1"));
    assert!(removed.success);
    assert_eq!(removed.data.expect("removido").id, "g1");
    let again = handle_games_remove(&fixture.store, &fixture.dirs, &json!("g1"));
    assert!(!again.success);
    assert!(!handle_games_remove(&fixture.store, &fixture.dirs, &json!(123)).success);
}

#[test]
fn get_icon_e_cover_devolvem_data_url_dentro_do_diretorio() {
    let fixture = Fixture::new("get-media");
    fixture.add_game("g1", "Um");

    let icon_url = png_data_url();
    let response = handle_games_set_icon(
        &fixture.store,
        &fixture.dirs,
        &json!("g1"),
        &json!(icon_url),
    );
    assert!(response.success, "{:?}", response.error);
    let saved = response.data.expect("jogo");
    assert!(saved.icon_path.is_some());
    assert_eq!(saved.icon_origin, Some(IconOrigin::Manual));

    let icon = handle_games_get_icon(&fixture.store, &fixture.dirs, &json!("g1"));
    assert!(icon.success);
    assert_eq!(icon.data.expect("ícone"), Some(icon_url.clone()));

    let cover = handle_games_set_cover(
        &fixture.store,
        &fixture.dirs,
        &json!("g1"),
        &json!(icon_url),
    );
    assert!(cover.success, "{:?}", cover.error);
    let cover_data = handle_games_get_cover(&fixture.store, &fixture.dirs, &json!("g1"));
    assert!(cover_data.success);
    assert_eq!(cover_data.data.expect("capa"), Some(icon_url));
    assert!(fixture.dirs.covers_dir.join("g1.png").exists());

    // Id desconhecido vira None (não é erro), id inválido é recusado.
    let unknown = handle_games_get_cover(&fixture.store, &fixture.dirs, &json!("outro"));
    assert!(unknown.success);
    assert_eq!(unknown.data.expect("capa"), None);
    assert!(!handle_games_get_icon(&fixture.store, &fixture.dirs, &json!("")).success);
}

#[cfg(windows)]
fn real_exe_for_icon_test() -> Option<PathBuf> {
    let root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    [
        root.join("System32").join("notepad.exe"),
        root.join("System32").join("cmd.exe"),
        root.join("explorer.exe"),
        root.join("System32").join("calc.exe"),
    ]
    .into_iter()
    .find(|path| path.is_file())
}

#[cfg(windows)]
#[test]
fn add_extrai_icone_do_exe_real_e_get_icon_devolve_png() {
    let Some(exe) = real_exe_for_icon_test() else {
        panic!("nenhum executável real do Windows encontrado para o teste");
    };
    let fixture = Fixture::new("add-real-icon");
    let response = handle_games_add(
        &fixture.store,
        &fixture.dirs,
        &json!({
            "id": "app-notepad",
            "name": "Bloco de Notas",
            "exePath": exe.to_string_lossy(),
        }),
    );
    assert!(response.success, "{:?}", response.error);
    let saved = response.data.expect("jogo adicionado");
    assert_eq!(saved.icon_origin, Some(IconOrigin::Derived));
    let icon_path = saved.icon_path.clone().expect("iconPath extraído do exe");
    assert!(icon_path.to_ascii_lowercase().ends_with(".png"));
    assert!(resolve_icon_inside_game_icons(&icon_path, &fixture.dirs.icons_dir).is_some());
    let bytes = fs::read(&icon_path).expect("ler PNG extraído");
    assert!(bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]));

    let icon = handle_games_get_icon(&fixture.store, &fixture.dirs, &json!("app-notepad"));
    assert!(icon.success);
    let url = icon.data.expect("data URL").expect("ícone PNG");
    let payload = url
        .strip_prefix("data:image/png;base64,")
        .expect("data URL PNG");
    assert_eq!(decode_base64(payload).expect("base64 válido"), bytes);
}

#[cfg(windows)]
#[test]
fn get_icon_troca_svg_gerado_pelo_icone_real_do_exe() {
    let Some(exe) = real_exe_for_icon_test() else {
        panic!("nenhum executável real do Windows encontrado para o teste");
    };
    let fixture = Fixture::new("swap-generated-icon");
    let generated =
        ensure_generated_icon(&fixture.dirs.icons_dir, "g1", "Jogo").expect("SVG gerado");
    let input = NewGame {
        id: "g1".to_owned(),
        name: "Jogo".to_owned(),
        exe_path: exe.to_string_lossy().into_owned(),
        icon_path: Some(generated.to_string_lossy().into_owned()),
        cover_path: None,
        icon_origin: Some(IconOrigin::Generated),
        origin: GameOrigin::Custom,
        steam_app_id: None,
        added_at: None,
        favorite: None,
        collections: None,
        playtime_seconds: None,
    };
    library::add_game(
        &fixture.store,
        input,
        &fixture.dirs.icons_dir,
        &fixture.dirs.covers_dir,
    )
    .expect("adicionar jogo com SVG gerado");

    let icon = handle_games_get_icon(&fixture.store, &fixture.dirs, &json!("g1"));
    assert!(icon.success);
    let url = icon.data.expect("data URL").expect("ícone");
    assert!(url.starts_with("data:image/png;base64,"));

    let saved = library::get_game(&fixture.store, "g1").expect("jogo salvo");
    assert_eq!(saved.icon_origin, Some(IconOrigin::Derived));
    let icon_path = saved.icon_path.expect("iconPath PNG");
    assert!(icon_path.to_ascii_lowercase().ends_with(".png"));
    assert!(PathBuf::from(&icon_path).exists());
    assert!(!generated.exists(), "SVG gerado antigo deve ser removido");
}

#[cfg(windows)]
#[test]
fn get_icon_reextrai_png_128_antigo_para_256() {
    let Some(exe) = real_exe_for_icon_test() else {
        panic!("nenhum executável real do Windows encontrado para o teste");
    };
    let fixture = Fixture::new("upgrade-legacy-icon");
    let legacy_png = crate::chat::sources::encode_png_rgba(128, 128, &vec![0u8; 128 * 128 * 4])
        .expect("PNG 128");
    let legacy_path = write_managed_icon(&fixture.dirs.icons_dir, "g1", ".png", &legacy_png)
        .expect("gravar PNG 128 antigo");
    let input = NewGame {
        id: "g1".to_owned(),
        name: "Jogo Antigo".to_owned(),
        exe_path: exe.to_string_lossy().into_owned(),
        icon_path: Some(legacy_path.to_string_lossy().into_owned()),
        cover_path: None,
        icon_origin: Some(IconOrigin::Derived),
        origin: GameOrigin::Custom,
        steam_app_id: None,
        added_at: None,
        favorite: None,
        collections: None,
        playtime_seconds: None,
    };
    library::add_game(
        &fixture.store,
        input,
        &fixture.dirs.icons_dir,
        &fixture.dirs.covers_dir,
    )
    .expect("adicionar jogo com ícone 128");

    let icon = handle_games_get_icon(&fixture.store, &fixture.dirs, &json!("g1"));
    assert!(icon.success);
    let url = icon.data.expect("data URL").expect("ícone PNG");
    let payload = url
        .strip_prefix("data:image/png;base64,")
        .expect("data URL PNG");
    let bytes = decode_base64(payload).expect("base64 válido");
    assert_eq!(
        crate::games::icons::png_dimensions(&bytes),
        Some((256, 256))
    );

    let saved = library::get_game(&fixture.store, "g1").expect("jogo salvo");
    assert_eq!(saved.icon_origin, Some(IconOrigin::Derived));
    let upgraded = fs::read(legacy_path).expect("ler PNG atualizado");
    assert_eq!(
        crate::games::icons::png_dimensions(&upgraded),
        Some((256, 256))
    );
}

#[test]
fn icone_manual_nao_e_reextraido_mesmo_em_resolucao_menor() {
    let fixture = Fixture::new("manual-icon-kept");
    fixture.add_game("g1", "Manual");
    let legacy_png = crate::chat::sources::encode_png_rgba(128, 128, &vec![0u8; 128 * 128 * 4])
        .expect("PNG 128");
    let url = format!("data:image/png;base64,{}", encode_base64(&legacy_png));
    let saved = handle_games_set_icon(&fixture.store, &fixture.dirs, &json!("g1"), &json!(url));
    assert!(saved.success);
    let saved = saved.data.expect("jogo");
    assert_eq!(saved.icon_origin, Some(IconOrigin::Manual));
    let icon = handle_games_get_icon(&fixture.store, &fixture.dirs, &json!("g1"));
    assert!(icon.success);
    assert_eq!(icon.data.expect("ícone"), Some(url));
}

#[test]
fn get_icon_gera_svg_quando_exe_nao_existe() {
    let fixture = Fixture::new("generated-fallback");
    let input = NewGame {
        id: "sumido".to_owned(),
        name: "Jogo Sumido".to_owned(),
        exe_path: r"C:\Games\NaoExiste\jogo.exe".to_owned(),
        icon_path: None,
        cover_path: None,
        icon_origin: None,
        origin: GameOrigin::Custom,
        steam_app_id: None,
        added_at: None,
        favorite: None,
        collections: None,
        playtime_seconds: None,
    };
    library::add_game(
        &fixture.store,
        input,
        &fixture.dirs.icons_dir,
        &fixture.dirs.covers_dir,
    )
    .expect("adicionar jogo sem ícone");

    let icon = handle_games_get_icon(&fixture.store, &fixture.dirs, &json!("sumido"));
    assert!(icon.success);
    let url = icon.data.expect("data URL").expect("SVG de iniciais");
    assert!(url.starts_with("data:image/svg+xml;base64,"));
    let svg_bytes = decode_base64(url.trim_start_matches("data:image/svg+xml;base64,"))
        .expect("SVG base64 válido");
    let svg = String::from_utf8(svg_bytes).expect("SVG UTF-8");
    assert!(svg.starts_with("<svg "));
    assert_eq!(svg, generated_icon_svg("Jogo Sumido", "sumido"));

    let saved = library::get_game(&fixture.store, "sumido").expect("jogo salvo");
    assert_eq!(saved.icon_origin, Some(IconOrigin::Generated));
    let icon_path = saved.icon_path.expect("SVG persistido");
    assert!(icon_path.to_ascii_lowercase().ends_with(".svg"));
    assert!(PathBuf::from(&icon_path).exists());
}

#[test]
fn set_icon_e_cover_recusam_imagem_invalida() {
    let fixture = Fixture::new("set-media-invalid");
    fixture.add_game("g1", "Um");

    for data_url in [
        json!(123),
        json!("data:image/svg+xml;base64,PHN2Zy8+"),
        json!("data:image/png;base64,AAAA"),
        json!("data:image/png;base64,"),
        json!(format!("data:image/png;base64,{}", "A".repeat(9_000_000))),
    ] {
        let icon = handle_games_set_icon(&fixture.store, &fixture.dirs, &json!("g1"), &data_url);
        assert!(!icon.success, "ícone deveria recusar");
        let cover = handle_games_set_cover(&fixture.store, &fixture.dirs, &json!("g1"), &data_url);
        assert!(!cover.success, "capa deveria recusar");
    }
    let missing = handle_games_set_icon(
        &fixture.store,
        &fixture.dirs,
        &json!("nao-existe"),
        &json!(png_data_url()),
    );
    assert!(!missing.success);
}

#[test]
fn set_icon_troca_apaga_arquivo_anterior_gerado() {
    let fixture = Fixture::new("set-icon-swap");
    let generated = crate::games::icons::ensure_generated_icon(&fixture.dirs.icons_dir, "g1", "Um")
        .expect("ícone gerado");
    let svg = generated_icon_svg("Um", "g1");
    assert!(fs::read_to_string(&generated).expect("ler svg") == svg);
    let response = handle_games_add(
        &fixture.store,
        &fixture.dirs,
        &json!({
            "id": "g1",
            "name": "Um",
            "exePath": r"C:\Games\Um\um.exe",
            "iconPath": generated.to_string_lossy(),
        }),
    );
    assert!(response.success);
    let swapped = handle_games_set_icon(
        &fixture.store,
        &fixture.dirs,
        &json!("g1"),
        &json!(png_data_url()),
    );
    assert!(swapped.success, "{:?}", swapped.error);
    assert!(!generated.exists(), "ícone antigo deve sair após salvar");
    assert!(fixture.dirs.icons_dir.join("g1.png").exists());
}

#[test]
fn launch_e_stop_validam_argumentos_e_erros() {
    let fixture = Fixture::new("launch");
    let running = RunningGames::new();
    let missing = handle_games_launch(&fixture.store, &running, &json!("nao-existe"));
    assert!(!missing.success);
    assert!(!handle_games_launch(&fixture.store, &running, &json!("")).success);

    fixture.add_game("g1", "Um");
    let absent_exe = handle_games_launch(&fixture.store, &running, &json!("g1"));
    assert!(!absent_exe.success);
    assert!(absent_exe
        .error
        .expect("erro")
        .message
        .contains("Executável"));

    let stop = handle_games_stop(&fixture.store, &running, &json!("g1"));
    assert!(stop.success);
    let result = stop.data.expect("stop");
    assert!(!result.stopped);
    assert_eq!(result.playtime_seconds, 0);
    assert!(!handle_games_stop(&fixture.store, &running, &json!("")).success);

    let running_list = handle_games_running(&fixture.store, &running);
    assert!(running_list.success);
    assert!(running_list.data.expect("lista").is_empty());
}

#[test]
fn collections_lista_distintas_ordenadas() {
    let fixture = Fixture::new("collections");
    fixture.add_game("g1", "Um");
    handle_games_update(
        &fixture.store,
        &fixture.dirs,
        &json!("g1"),
        &json!({ "collections": ["RPG", "Ação"] }),
    );
    fixture.add_game("g2", "Dois");
    handle_games_update(
        &fixture.store,
        &fixture.dirs,
        &json!("g2"),
        &json!({ "collections": ["rpg", "Indie"] }),
    );
    let response = handle_games_collections(&fixture.store);
    assert!(response.success);
    assert_eq!(
        response.data.expect("coleções"),
        vec!["Ação".to_owned(), "Indie".to_owned(), "RPG".to_owned()]
    );
}

#[test]
fn can_run_usa_catalogo_generico_e_customizado() {
    let fixture = Fixture::new("can-run");
    fixture.add_game("g1", "Minecraft Launcher");
    let response =
        handle_games_can_run_with_hardware(&fixture.store, &json!("g1"), None, &hardware());
    assert!(response.success, "{:?}", response.error);
    let result = response.data.expect("resultado");
    assert_eq!(
        result.source,
        crate::games::can_run::RequirementSource::Catalog
    );
    assert_eq!(
        result.verdict,
        crate::games::can_run::CanRunVerdict::Recommended
    );

    let custom = json!({
        "minimum": { "ramMb": 65536, "cpuCores": 4 },
        "recommended": { "gpuVramMb": 16384, "gpuNameContains": "RTX" },
        "notes": "Requisitos do usuário"
    });
    let response = handle_games_can_run_with_hardware(
        &fixture.store,
        &json!("g1"),
        Some(&custom),
        &hardware(),
    );
    assert!(response.success, "{:?}", response.error);
    let result = response.data.expect("resultado");
    assert_eq!(
        result.source,
        crate::games::can_run::RequirementSource::Custom
    );
    assert_eq!(
        result.verdict,
        crate::games::can_run::CanRunVerdict::Unsupported
    );
    assert_eq!(
        result.requirements.notes.as_deref(),
        Some("Requisitos do usuário")
    );

    // Jogo fora do catálogo e sem custom cai no genérico.
    fixture.add_game("g2", "Jogo Desconhecido");
    let generic =
        handle_games_can_run_with_hardware(&fixture.store, &json!("g2"), None, &hardware());
    assert_eq!(
        generic.data.expect("resultado").source,
        crate::games::can_run::RequirementSource::Generic
    );

    // Requisitos inválidos são recusados.
    for bad in [
        json!({}),
        json!({ "minimum": "x" }),
        json!({ "minimum": { "ramMb": 0 } }),
        json!({ "minimum": { "cpuGhz": 99 } }),
        json!({ "minimum": { "desconhecido": 1 } }),
        json!({ "minimum": {}, "recommended": { "gpuNameContains": "" } }),
        json!({ "minimum": {}, "notes": "x".repeat(GAME_NOTES_MAX_LENGTH + 1) }),
    ] {
        let response = handle_games_can_run_with_hardware(
            &fixture.store,
            &json!("g1"),
            Some(&bad),
            &hardware(),
        );
        assert!(!response.success, "deveria recusar: {bad}");
    }
    let missing =
        handle_games_can_run_with_hardware(&fixture.store, &json!("x"), None, &hardware());
    assert!(!missing.success);
}

#[test]
fn can_run_por_id_inclui_compatibilidade_e_armazenamento() {
    let fixture = Fixture::new("can-run-compat");
    fixture.add_game("g1", "Cyberpunk 2077");
    let response = handle_games_can_run_with_hardware_and_storage(
        &fixture.store,
        &json!("g1"),
        None,
        &hardware(),
        Some(200.0),
    );
    assert!(response.success, "{:?}", response.error);
    let result = response.data.expect("resultado");
    let compatibility = result.compatibility.as_ref().expect("compatibilidade");
    assert_eq!(
        compatibility.level,
        crate::games::compatibilidade::CompatibilityLevel::Minimo
    );
    assert_eq!(
        compatibility.bottleneck,
        Some(crate::games::compatibilidade::CompatibilityComponentId::Gpu)
    );
    assert_eq!(compatibility.components.len(), 5);
    assert_eq!(compatibility.components[4].actual, "200 GB");

    // Sem armazenamento informado, a linha fica "Não verificado" e não bloqueia.
    let no_storage =
        handle_games_can_run_with_hardware(&fixture.store, &json!("g1"), None, &hardware());
    let result = no_storage.data.expect("resultado");
    let compatibility = result.compatibility.as_ref().expect("compatibilidade");
    assert_eq!(compatibility.components[4].actual, "Não verificado");
}

#[test]
fn can_run_por_nome_usa_base_local_e_devolve_sem_dados() {
    let response = handle_games_can_run_by_name_with_hardware(
        &json!("Cyberpunk 2077"),
        None,
        &hardware(),
        Some(200.0),
    );
    assert!(response.success, "{:?}", response.error);
    let result = response.data.expect("resultado");
    assert_eq!(
        result.source,
        crate::games::can_run::RequirementSource::Catalog
    );
    assert_eq!(
        result.verdict,
        crate::games::can_run::CanRunVerdict::Minimum
    );
    let compatibility = result.compatibility.expect("compatibilidade");
    assert_eq!(compatibility.components.len(), 5);

    // Alias também encontra o jogo no catálogo.
    let alias =
        handle_games_can_run_by_name_with_hardware(&json!("RDR2"), None, &hardware(), Some(200.0));
    assert_eq!(
        alias.data.expect("alias").source,
        crate::games::can_run::RequirementSource::Catalog
    );

    // Nome fora da base: nunca inventa requisitos.
    let unknown = handle_games_can_run_by_name_with_hardware(
        &json!("Jogo Que Nao Existe"),
        None,
        &hardware(),
        Some(200.0),
    );
    assert!(unknown.success);
    let unknown = unknown.data.expect("sem dados");
    assert_eq!(
        unknown.source,
        crate::games::can_run::RequirementSource::None
    );
    assert_eq!(
        unknown.verdict,
        crate::games::can_run::CanRunVerdict::Unknown
    );
    assert!(unknown.compatibility.is_none());
    assert!(unknown.minimum_checks.is_empty());

    // Requisitos personalizados seguem o caminho Custom.
    let custom = handle_games_can_run_by_name_with_hardware(
        &json!("Cyberpunk 2077"),
        Some(&json!({ "minimum": { "ramMb": 65536 } })),
        &hardware(),
        Some(200.0),
    );
    let custom = custom.data.expect("custom");
    assert_eq!(
        custom.source,
        crate::games::can_run::RequirementSource::Custom
    );
    assert!(custom.compatibility.is_none());

    // Nome inválido é recusado.
    for bad in [
        json!(""),
        json!("   "),
        json!(123),
        json!("x".repeat(GAME_NAME_MAX_LENGTH + 1)),
    ] {
        let response =
            handle_games_can_run_by_name_with_hardware(&bad, None, &hardware(), Some(200.0));
        assert!(!response.success, "deveria recusar: {bad}");
    }
}

#[test]
fn can_run_catalogo_lista_nomes_da_base_local() {
    let response = handle_games_can_run_catalog();
    assert!(response.success);
    let names = response.data.expect("nomes");
    assert_eq!(names.len(), 22);
    assert!(names.iter().any(|name| name == "Cyberpunk 2077"));
    assert!(names.iter().any(|name| name == "Minecraft"));
}

fn fake_source_scan(_existing: &[StoredGame]) -> SourceScan {
    SourceScan {
        source: "fake",
        label: "Fake",
        detected: true,
        message: None,
        ignored: 0,
        no_exe: 0,
        already_in_library: 0,
        errors: Vec::new(),
        games: vec![crate::games::scanners::DiscoveredGame {
            id: "fake-1".to_owned(),
            name: "Jogo Fake".to_owned(),
            exe_path: r"C:\Fake\fake.exe".to_owned(),
            origin: GameOrigin::Epic,
            steam_app_id: None,
            icon_file_name: None,
        }],
    }
}

#[test]
fn import_state_aceita_whitelist_e_impede_reentrancia() {
    let fixture = Fixture::new("import");
    let state = ImportState::new();

    for bad in [json!("origem"), json!(""), json!(1), json!(null)] {
        let response = handle_games_import_source(&fixture.store, &fixture.dirs, &state, &bad);
        assert!(!response.success, "deveria recusar: {bad}");
    }

    // Fonte customizada direta (bypass do select) confirma o fluxo de relatório.
    let guard = state.try_begin().expect("trava livre");
    let busy = handle_games_import_all(&fixture.store, &fixture.dirs, &state);
    assert!(!busy.success);
    assert_eq!(busy.error.expect("erro").code, IpcErrorCode::Busy);
    drop(guard);

    // A fonte "all" roda os scanners reais (somente leitura) sem pânico e
    // devolve um relatório com as três fontes; não valida o conteúdo do PC.
    let report = handle_games_import_all(&fixture.store, &fixture.dirs, &state);
    assert!(report.success, "{:?}", report.error);
    let report = report.data.expect("relatório");
    assert!(report.ok);
    assert_eq!(report.sources.len(), 3);
    assert_eq!(
        report
            .sources
            .iter()
            .map(|s| s.source.as_str())
            .collect::<Vec<_>>(),
        vec!["steam", "epic", "minecraft"]
    );
    // Importação força a criação da pasta de ícones no padrão.
    let _ = &fixture.temp;
    let _ = fake_source_scan;
}
