//! Testes co-localizados de `launch` (erros de domínio e estado rastreado).

use super::*;
use crate::games::library::{add_game, NewGame};
use crate::store_schema::GameOrigin;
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
            "kolnd-launch-{label}-{}-{nanos}-{unique}",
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

fn setup(label: &str) -> (TempDir, ConfigStore, PathBuf, PathBuf) {
    let temp = TempDir::new(label);
    let config_path = temp.path.join("config.json");
    let store = ConfigStore::at(&config_path);
    let icons = temp.path.join("game-icons");
    let covers = icons.join("covers");
    fs::create_dir_all(&covers).expect("criar pastas");
    (temp, store, icons, covers)
}

fn add_game_fixture(
    store: &ConfigStore,
    icons: &std::path::Path,
    covers: &std::path::Path,
    id: &str,
    exe_path: &str,
) {
    let input = NewGame {
        id: id.to_owned(),
        name: format!("Jogo {id}"),
        exe_path: exe_path.to_owned(),
        origin: GameOrigin::Custom,
        ..Default::default()
    };
    add_game(store, input, icons, covers).expect("adicionar jogo de teste");
}

#[test]
fn launch_de_jogo_inexistente_retorna_not_found() {
    let (_temp, store, _icons, _covers) = setup("not-found");
    let running = RunningGames::new();
    let err = running.launch(&store, "nao-existe").expect_err("erro");
    assert!(matches!(err, LaunchError::NotFound));
    assert_eq!(running.tracking_count(), 0);
}

#[test]
fn launch_com_exe_ausente_retorna_exe_missing() {
    let (_temp, store, icons, covers) = setup("exe-missing");
    add_game_fixture(
        &store,
        &icons,
        &covers,
        "g1",
        r"C:\Pasta\Que\Nao\Existe\game.exe",
    );
    let running = RunningGames::new();
    let err = running.launch(&store, "g1").expect_err("erro");
    assert!(matches!(err, LaunchError::ExeMissing));
    assert!(!running.is_running("g1"));
    assert_eq!(running.tracking_count(), 0);
}

#[test]
fn stop_de_jogo_nao_rastreado_e_idempotente() {
    let (_temp, store, _icons, _covers) = setup("stop");
    let running = RunningGames::new();
    let result = running.stop(&store, "g1").expect("ok");
    assert_eq!(result.id, "g1");
    assert!(!result.stopped);
    assert!(!result.killed);
    assert_eq!(result.playtime_seconds, 0);
}

#[test]
fn listagem_e_reap_ficam_vazios_sem_processos() {
    let (_temp, store, _icons, _covers) = setup("empty");
    let running = RunningGames::new();
    running.reap_exited(&store);
    assert!(running.list_running(&store).is_empty());
    assert_eq!(running.tracking_count(), 0);
    assert!(!running.is_running("qualquer"));
}

#[test]
fn resultados_serializam_em_camel_case() {
    let launch = LaunchGameResult {
        id: "g1".to_owned(),
        pid: 42,
        already_running: false,
        started_at: "2026-01-01T00:00:00.000Z".to_owned(),
    };
    let value = serde_json::to_value(&launch).expect("serializar");
    assert_eq!(value["alreadyRunning"], false);
    assert_eq!(value["startedAt"], "2026-01-01T00:00:00.000Z");

    let stop = StopGameResult {
        id: "g1".to_owned(),
        stopped: true,
        killed: true,
        playtime_seconds: 12,
    };
    let value = serde_json::to_value(&stop).expect("serializar");
    assert_eq!(value["playtimeSeconds"], 12);
    assert_eq!(value["killed"], true);
}
