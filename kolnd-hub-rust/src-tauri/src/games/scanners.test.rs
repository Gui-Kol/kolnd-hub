//! Testes co-localizados de `scanners` (parsers puros de VDF/ACF/Epic etc.).

use super::*;
use std::fs;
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
            "kolnd-scanners-{label}-{}-{nanos}-{unique}",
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

#[test]
fn parse_registry_query_extrai_valor_e_normaliza_barras() {
    let output = "\r\nHKEY_CURRENT_USER\\Software\\Valve\\Steam\r\n    SteamPath    REG_SZ    c:/program files (x86)/steam\r\n\r\n";
    assert_eq!(
        parse_registry_query_output(output, "SteamPath"),
        Some(r"c:\program files (x86)\steam".to_owned())
    );
    // Nome de valor parecido não confunde.
    assert_eq!(parse_registry_query_output(output, "SteamExe"), None);
    // Tipo que não é REG_* é ignorado.
    let weird = "    SteamPath    SOMETHING    c:/steam";
    assert_eq!(parse_registry_query_output(weird, "SteamPath"), None);
    // Valor vazio é ignorado.
    let empty = "    SteamPath    REG_SZ    ";
    assert_eq!(parse_registry_query_output(empty, "SteamPath"), None);
}

#[test]
fn parse_registry_query_respeita_maiusculas_do_nome() {
    let output = "    installpath    REG_SZ    D:\\Steam";
    assert_eq!(
        parse_registry_query_output(output, "InstallPath"),
        Some(r"D:\Steam".to_owned())
    );
}

#[test]
fn parse_library_folders_formato_moderno() {
    let vdf = r#"
"libraryfolders"
{
	"0"
	{
		"path"		"C:\\Program Files (x86)\\Steam"
		"label"		""
	}
	"1"
	{
		"path"		"D:\\SteamLibrary"
		"label"		"Games"
	}
	"2"
	{
		"path"		"d:/steamlibrary/"
		"label"		"Duplicada"
	}
}
"#;
    assert_eq!(
        parse_library_folders(vdf),
        vec![
            r"C:\Program Files (x86)\Steam".to_owned(),
            r"D:\SteamLibrary".to_owned()
        ]
    );
}

#[test]
fn parse_library_folders_formato_legado() {
    let vdf = r#"
"LibraryFolders"
{
	"TimeNextStatsReport"		"123456"
	"ContentStatsID"		"-999"
	"1"		"D:\\SteamLibrary"
	"2"		"E:/SteamLibrary"
	"3"		"1"
}
"#;
    assert_eq!(
        parse_library_folders(vdf),
        vec![r"D:\SteamLibrary".to_owned(), r"E:\SteamLibrary".to_owned()]
    );
    let empty = parse_library_folders("sem nada aqui");
    assert!(empty.is_empty());
}

#[test]
fn parse_app_manifest_extrai_campos_obrigatorios() {
    let acf = r#"
"AppState"
{
	"appid"		"730"
	"Universe"		"1"
	"name"		"Counter-Strike 2"
	"StateFlags"		"4"
	"installdir"		"Counter-Strike Global Offensive"
}
"#;
    let parsed = parse_app_manifest(acf).expect("manifesto válido");
    assert_eq!(parsed.app_id, 730);
    assert_eq!(parsed.name, "Counter-Strike 2");
    assert_eq!(parsed.install_dir, "Counter-Strike Global Offensive");

    assert!(parse_app_manifest("sem campos").is_none());
    // appid não numérico invalida o manifesto.
    let bad = r#""appid" "abc" "name" "X" "installdir" "Y""#;
    assert!(parse_app_manifest(bad).is_none());
    // Sem installdir fica inválido.
    let no_dir = r#""appid" "10" "name" "X""#;
    assert!(parse_app_manifest(no_dir).is_none());
}

#[test]
fn is_tool_entry_filtra_ferramentas_e_redistribuiveis() {
    assert!(is_tool_entry("Proton Experimental", 123));
    assert!(is_tool_entry("Steamworks Common Redistributables", 999));
    assert!(is_tool_entry("Steam Linux Runtime 3.0 (sniper)", 888));
    assert!(is_tool_entry("Easy Anti-Cheat", 777));
    assert!(is_tool_entry("Qualquer Coisa", 228980));
    assert!(is_tool_entry("Qualquer Coisa", 1493710));
    assert!(!is_tool_entry("Counter-Strike 2", 730));
    assert!(!is_tool_entry("Cyberpunk 2077", 1091500));
}

#[test]
fn hash_deterministico_e_id_da_steam_estavel() {
    let hash = stable_hash_hex("Teste", 16);
    assert_eq!(hash.len(), 16);
    assert_eq!(hash, stable_hash_hex("Teste", 16));
    assert_eq!(stable_hash_hex("Teste", 8).len(), 8);
    assert_eq!(stable_hash_hex("Teste", 99).len(), 16);

    let a = exe_path_hash(r"C:\Games\A\a.exe");
    let b = exe_path_hash(r" c:\games\a\A.EXE ");
    assert_eq!(a, b);
    assert_eq!(a.len(), 10);
    assert_ne!(a, exe_path_hash(r"C:\Games\B\b.exe"));

    let id = steam_game_id(730, r"C:\Games\CS2\cs2.exe");
    assert!(id.starts_with("steam-730-"));
    assert_eq!(id, steam_game_id(730, r"c:\games\cs2\CS2.EXE"));
}

#[test]
fn parse_epic_manifest_aceita_jogo_instalado() {
    let json = r#"{
        "DisplayName": "Jogo da Epic",
        "InstallLocation": "D:\\EpicGames\\Jogo",
        "LaunchExecutable": "Jogo.exe",
        "MainGameAppName": "",
        "AppCategories": ["games", "public"],
        "bIsIncompleteInstall": false
    }"#;
    let parsed = parse_epic_manifest(json).expect("manifesto epic válido");
    assert_eq!(parsed.display_name, "Jogo da Epic");
    assert_eq!(parsed.install_location, r"D:\EpicGames\Jogo");
    assert_eq!(parsed.launch_executable, Some("Jogo.exe".to_owned()));
}

#[test]
fn parse_epic_manifest_recusa_dlc_incompleto_e_nao_jogo() {
    let base = |extra: &str| {
        format!(
            r#"{{"DisplayName":"X","InstallLocation":"D:\\X"{} }}"#,
            extra
        )
    };
    assert!(parse_epic_manifest(&base("")).is_some());
    assert!(parse_epic_manifest(&base(r#","bIsIncompleteInstall":true"#)).is_none());
    assert!(parse_epic_manifest(&base(r#","MainGameAppName":"Parent""#)).is_none());
    assert!(parse_epic_manifest(&base(r#","AppCategories":["plugins","public"]"#)).is_none());
    assert!(parse_epic_manifest(&base(r#","AppCategories":["games","public"]"#)).is_some());
    assert!(parse_epic_manifest(&base(r#","AppCategories":[]"#)).is_some());
    assert!(parse_epic_manifest(&base(r#","AppCategories":[123]"#)).is_none());
    let empty_launch = base(",\"LaunchExecutable\":\"\"");
    assert!(parse_epic_manifest(&empty_launch)
        .expect("vazio vira None")
        .launch_executable
        .is_none());
    assert!(parse_epic_manifest("{ json inválido").is_none());
    assert!(parse_epic_manifest(r#"{"DisplayName":"","InstallLocation":"D:\\X"}"#).is_none());
    assert!(parse_epic_manifest(r#"{"DisplayName":"X","InstallLocation":""}"#).is_none());
    assert!(parse_epic_manifest("[]").is_none());
}

#[test]
fn epic_manifests_dir_in_usa_program_data() {
    let dir = epic_manifests_dir_in(Path::new(r"C:\ProgramData"));
    assert_eq!(
        dir,
        PathBuf::from(r"C:\ProgramData")
            .join("Epic")
            .join("EpicGamesLauncher")
            .join("Data")
            .join("Manifests")
    );
}

#[test]
fn candidatos_do_minecraft_respeitam_ordem_e_deduplicacao() {
    let env = MinecraftLauncherEnv {
        program_files_x86: Some(r"C:\Program Files (x86)".to_owned()),
        program_files: Some(r"C:\Program Files".to_owned()),
        local_app_data: Some(r"C:\Users\Teste\AppData\Local".to_owned()),
    };
    let candidates = minecraft_launcher_candidates(&env);
    assert_eq!(
        candidates[0],
        PathBuf::from(r"C:\Program Files (x86)")
            .join("Minecraft Launcher")
            .join("MinecraftLauncher.exe")
    );
    assert_eq!(
        candidates[1],
        PathBuf::from(r"C:\Program Files")
            .join("Minecraft Launcher")
            .join("MinecraftLauncher.exe")
    );
    assert_eq!(
        candidates[2],
        PathBuf::from(r"C:\Users\Teste\AppData\Local")
            .join("Programs")
            .join("Minecraft Launcher")
            .join("MinecraftLauncher.exe")
    );
    assert!(candidates.iter().any(
        |path| path == &PathBuf::from(r"C:\XboxGames\Minecraft Launcher\Content\Minecraft.exe")
    ));
    // Sem duplicatas (comparação normalizada).
    let mut keys: Vec<String> = candidates
        .iter()
        .map(|path| path.to_string_lossy().to_ascii_lowercase())
        .collect();
    keys.sort();
    let before = keys.len();
    keys.dedup();
    assert_eq!(keys.len(), before);
    // Último candidato é o fallback de Program Files (x86)\Minecraft.
    assert_eq!(
        candidates.last().map(PathBuf::as_path),
        Some(
            PathBuf::from(r"C:\Program Files (x86)")
                .join("Minecraft")
                .join("MinecraftLauncher.exe")
                .as_path()
        )
    );
}

#[test]
fn find_minecraft_launcher_encontra_arquivo_existente() {
    let temp = TempDir::new("minecraft");
    let base = temp.path.join("pf86");
    let exe = base
        .join("Minecraft Launcher")
        .join("MinecraftLauncher.exe");
    fs::create_dir_all(exe.parent().expect("pai")).expect("criar pasta");
    fs::write(&exe, b"fake").expect("escrever exe");
    let env = MinecraftLauncherEnv {
        program_files_x86: Some(base.to_string_lossy().into_owned()),
        program_files: None,
        local_app_data: None,
    };
    assert_eq!(find_minecraft_launcher(&env), Some(exe));

    // Sem ProgramFiles/LOCALAPPDATA só restam os candidatos XboxGames; como a
    // máquina de teste pode ter o Minecraft da Store instalado, só valida que
    // nenhum caminho fora dos candidatos é devolvido.
    let empty = TempDir::new("minecraft-empty");
    let env = MinecraftLauncherEnv {
        program_files_x86: Some(empty.path.join("nao-existe").to_string_lossy().into_owned()),
        program_files: None,
        local_app_data: None,
    };
    if let Some(found) = find_minecraft_launcher(&env) {
        let lower = found.to_string_lossy().to_ascii_lowercase();
        assert!(
            lower.contains("\\xboxgames\\minecraft launcher\\"),
            "{lower}"
        );
    }
}
