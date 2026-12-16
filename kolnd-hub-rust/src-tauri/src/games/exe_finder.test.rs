//! Testes co-localizados de `exe_finder` (lógica pura + pasta temporária).

use super::*;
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
            "kolnd-exe-finder-{label}-{}-{nanos}-{unique}",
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

fn write_file(path: &Path, bytes: usize) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("criar pasta");
    }
    fs::write(path, vec![b'M'; bytes]).expect("escrever arquivo");
}

#[test]
fn normalize_for_match_remove_nao_alfanumericos_e_minusculiza() {
    assert_eq!(normalize_for_match("My Game - v2!"), "mygamev2");
    assert_eq!(normalize_for_match("???"), "");
}

#[test]
fn tool_directories_sao_reconhecidas() {
    assert!(is_tool_directory("Tools"));
    assert!(is_tool_directory("Redist"));
    assert!(is_tool_directory("EasyAntiCheat"));
    assert!(is_tool_directory("CommonRedist"));
    assert!(!is_tool_directory("bin"));
    assert!(!is_tool_directory("Game"));
}

#[test]
fn escolhe_exe_com_nome_relacionado_a_pasta() {
    let temp = TempDir::new("nome-relacionado");
    let root = temp.path.join("MyGame");
    write_file(&root.join("MyGame.exe"), 10);
    write_file(&root.join("updater.exe"), 1000);
    let found = find_game_executable(&root).expect("encontrar exe");
    assert_eq!(found, root.join("MyGame.exe"));
}

#[test]
fn sem_relacao_de_nome_escolhe_o_maior_exe_da_raiz() {
    let temp = TempDir::new("maior");
    let root = temp.path.join("Pasta");
    write_file(&root.join("alpha.exe"), 10);
    write_file(&root.join("beta.exe"), 500);
    write_file(&root.join("setup.exe"), 5000);
    write_file(&root.join("UnityCrashHandler64.exe"), 9000);
    write_file(&root.join("unins000.exe"), 10000);
    let found = find_game_executable(&root).expect("encontrar exe");
    assert_eq!(found, root.join("beta.exe"));
}

#[test]
fn ignora_pastas_de_ferramentas_e_instaladores_aninhados() {
    let temp = TempDir::new("exclusoes");
    let root = temp.path.join("Jogo");
    write_file(&root.join("jogo.exe"), 10);
    write_file(&root.join("redist").join("setup.exe"), 9999);
    write_file(&root.join("tools").join("tool.exe"), 9999);
    write_file(&root.join("bin").join("crashhandler.exe"), 9999);
    write_file(&root.join("bin").join("outro.exe"), 9999);
    let found = find_game_executable(&root).expect("encontrar exe");
    // Há exe na raiz: o pool é só a raiz.
    assert_eq!(found, root.join("jogo.exe"));
}

#[test]
fn procura_em_subpasta_quando_nao_ha_exe_na_raiz() {
    let temp = TempDir::new("subpasta");
    // Pasta em profundidade 3 (além do limite 2) não é visitada.
    let deep_root = temp.path.join("Jogo");
    write_file(
        &deep_root
            .join("Binaries")
            .join("Win64")
            .join("deep")
            .join("game.exe"),
        42,
    );
    assert_eq!(find_game_executable(&deep_root), None);

    // Profundidade 2 ainda é visitada.
    let mid_root = temp.path.join("JogoMid");
    write_file(
        &mid_root.join("Binaries").join("Win64").join("game.exe"),
        42,
    );
    let found = find_game_executable(&mid_root).expect("encontrar exe");
    assert_eq!(
        found,
        mid_root.join("Binaries").join("Win64").join("game.exe")
    );

    let shallow_root = temp.path.join("JogoShallow");
    write_file(&shallow_root.join("bin").join("game.exe"), 42);
    let found = find_game_executable(&shallow_root).expect("encontrar exe raso");
    assert_eq!(found, shallow_root.join("bin").join("game.exe"));
}

#[test]
fn pasta_inexistente_devolve_none() {
    let temp = TempDir::new("inexistente");
    assert_eq!(find_game_executable(&temp.path.join("nao-existe")), None);
}

#[test]
fn steam_game_root_from_exe_extrai_a_pasta_do_jogo() {
    let root =
        steam_game_root_from_exe(r"C:\SteamLibrary\steamapps\common\My Game\bin\win64\game.exe");
    assert_eq!(
        root,
        Some(PathBuf::from(r"C:\SteamLibrary\steamapps\common\My Game"))
    );

    let with_slashes = steam_game_root_from_exe("D:/Steam/steamapps/common/Outro/app.exe");
    assert_eq!(
        with_slashes,
        Some(PathBuf::from(r"D:\Steam\steamapps\common\Outro"))
    );
}

#[test]
fn steam_game_root_from_exe_recusa_caminhos_invalidos() {
    assert_eq!(steam_game_root_from_exe(""), None);
    assert_eq!(steam_game_root_from_exe(r"C:\Jogos\game.exe"), None);
    assert_eq!(
        steam_game_root_from_exe(r"C:\Steam\steamapps\common\\game.exe"),
        None
    );
}
