//! Testes co-localizados da persistência do Organizador (`organizador.json`).

use super::*;
use crate::organizador::default_organizer_state;
use crate::organizador::FrenteKind;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};

static TEST_DIR_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let unique = TEST_DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "kolnd-organizador-{label}-{}-{unique}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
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
fn caminho_do_arquivo_fica_em_kolnd_hub() {
    let path = organizador_path_in(Path::new("C:\\AppData"));
    assert_eq!(
        path,
        Path::new("C:\\AppData")
            .join("kolnd-hub")
            .join("organizador.json")
    );
    let default = default_organizer_path();
    if let Some(appdata) = std::env::var_os("APPDATA") {
        assert_eq!(
            default,
            Some(
                Path::new(&appdata)
                    .join("kolnd-hub")
                    .join("organizador.json")
            )
        );
    }
}

#[test]
fn arquivo_ausente_ou_corrompido_usa_estado_padrao() {
    let dir = TempDir::new("load");
    let missing = dir.path.join("organizador.json");
    assert_eq!(load_organizer_state(&missing), default_organizer_state());

    fs::write(&missing, "{ nao e json").expect("gravar corrompido");
    assert_eq!(load_organizer_state(&missing), default_organizer_state());

    fs::write(&missing, "null").expect("gravar null");
    assert_eq!(load_organizer_state(&missing), default_organizer_state());
}

#[test]
fn leitura_normaliza_snapshot_parcial() {
    let dir = TempDir::new("partial");
    let path = dir.path.join("organizador.json");
    fs::write(
        &path,
        serde_json::to_string(&json!({
            "frentes": [
                { "id": "frente-x", "nome": "Frente X", "kind": "trabalho", "ativa": true }
            ],
            "tarefas": [
                { "id": "task-1", "titulo": "  Válida ", "frenteId": "frente-x", "lista": "backlog" },
                { "id": "task-2", "titulo": "Órfã", "frenteId": "frente-ausente" }
            ],
            "marcos": "lixo"
        }))
        .expect("json"),
    )
    .expect("gravar");
    let state = load_organizer_state(&path);
    assert_eq!(state.frentes.len(), 1);
    assert_eq!(state.tarefas.len(), 1);
    assert_eq!(state.tarefas[0].titulo, "Válida");
    assert_eq!(state.tarefas[0].id, "task-1");
    assert!(state.marcos.is_empty());
}

#[test]
fn escrita_atomica_cria_pasta_e_faz_roundtrip() {
    let dir = TempDir::new("write");
    let path = dir.path.join("nested").join("organizador.json");
    let mut state = default_organizer_state();
    state.frentes[0].nome = "Frente salva".to_owned();
    write_organizer_state_atomic(&path, &state).expect("gravar");
    assert!(path.exists());
    let raw = fs::read_to_string(&path).expect("ler");
    assert!(raw.ends_with('\n'));
    let loaded = load_organizer_state(&path);
    assert_eq!(loaded, state);
    let entries: Vec<_> = fs::read_dir(path.parent().expect("pai"))
        .expect("listar")
        .filter_map(Result::ok)
        .collect();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].file_name(), "organizador.json");
}

#[test]
fn escrita_atomica_substitui_arquivo_existente() {
    let dir = TempDir::new("replace");
    let path = dir.path.join("organizador.json");
    fs::write(&path, "conteudo antigo").expect("gravar antigo");
    let state = default_organizer_state();
    write_organizer_state_atomic(&path, &state).expect("substituir");
    assert_eq!(load_organizer_state(&path), state);
    let raw = fs::read_to_string(&path).expect("ler");
    assert!(raw.contains("\"frentes\""));
    assert!(!raw.contains("conteudo antigo"));
}

#[test]
fn escrita_atomica_devolve_erro_sem_panico_quando_pasta_e_arquivo() {
    let dir = TempDir::new("error");
    let blocking_file = dir.path.join("bloqueio");
    fs::write(&blocking_file, "x").expect("criar arquivo");
    let path = blocking_file.join("organizador.json");
    let error = write_organizer_state_atomic(&path, &default_organizer_state()).unwrap_err();
    assert!(matches!(error, OrganizerStoreError::Io(_)));
    assert_eq!(error.to_string(), "Não foi possível salvar o Organizador.");
}

#[test]
fn store_em_memoria_le_padrao_e_recusa_escrita() {
    let store = OrganizerStore::in_memory();
    assert!(store.path().is_none());
    assert_eq!(store.get(), default_organizer_state());
    let error = store.set(&default_organizer_state()).unwrap_err();
    assert!(matches!(error, OrganizerStoreError::Unavailable));
    assert_eq!(error.to_string(), "Store persistente indisponível.");
}

#[test]
fn store_em_arquivo_normaliza_ao_gravar_e_atualiza_memoria() {
    let dir = TempDir::new("store");
    let path = dir.path.join("organizador.json");
    let store = OrganizerStore::at(&path);
    assert_eq!(store.path(), Some(path.as_path()));
    assert_eq!(store.snapshot().frentes.len(), 4);

    let mut state = default_organizer_state();
    state.frentes.push(crate::organizador::OrganizerFrente {
        id: " frente-nova ".to_owned(),
        nome: "  Nova  ".to_owned(),
        kind: FrenteKind::Projeto,
        ativa: true,
        wip_limit: Some(2),
        cor: Some("#112233".to_owned()),
    });
    store.set(&state).expect("gravar");
    let snapshot = store.snapshot();
    let nova = snapshot
        .frentes
        .iter()
        .find(|frente| frente.id == "frente-nova")
        .expect("frente normalizada");
    assert_eq!(nova.nome, "Nova");
    assert_eq!(load_organizer_state(&path), snapshot);
}

#[test]
fn store_existente_carrega_estado_do_disco() {
    let dir = TempDir::new("reopen");
    let path = dir.path.join("organizador.json");
    let mut state = default_organizer_state();
    state.frentes.clear();
    write_organizer_state_atomic(&path, &state).expect("gravar");
    let store = OrganizerStore::at(&path);
    assert!(store.snapshot().frentes.is_empty());
}
