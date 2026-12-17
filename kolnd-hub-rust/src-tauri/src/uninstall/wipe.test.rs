//! Testes co-localizados do wipe de pastas (item a item, trava de nome).

use super::*;
use crate::uninstall::{ProgressSink, ProgressStatus, UninstallProgress, WipeProgressSpec};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-wipe-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

#[derive(Default)]
struct RecordingSink {
    progress: Vec<UninstallProgress>,
    logs: Vec<String>,
}

impl ProgressSink for RecordingSink {
    fn progress(&mut self, event: UninstallProgress) {
        self.progress.push(event);
    }

    fn log(&mut self, line: &str) {
        self.logs.push(line.to_owned());
    }
}

#[test]
fn wipe_folder_ignora_pasta_ausente_sem_erro() {
    let base = temp_dir("ausente");
    let target = base.join("kolnd-hub");
    let mut sink = RecordingSink::default();
    let result = wipe_folder(&target, &["kolnd-hub"], &mut sink, "[wipe]", None);
    assert!(result.inventory.is_empty());
    assert!(result.deleted.is_empty());
    assert!(result.errors.is_empty());
    assert!(sink.logs.iter().any(|line| line.contains("não existe")));
}

#[test]
fn wipe_folder_recusa_nome_inesperado_sem_tocar_no_disco() {
    let base = temp_dir("basename");
    let target = base.join("pasta-errada");
    fs::create_dir_all(&target).unwrap();
    fs::write(target.join("arquivo.txt"), "conteudo").unwrap();
    let mut sink = RecordingSink::default();
    let result = wipe_folder(&target, &["kolnd-hub"], &mut sink, "[wipe]", None);
    assert_eq!(result.errors.len(), 1);
    assert!(result.errors[0]
        .error
        .contains("Recusando apagar pasta inesperada"));
    assert!(result.inventory.is_empty());
    assert!(result.deleted.is_empty());
    assert!(target.join("arquivo.txt").exists());
}

#[test]
fn wipe_folder_apaga_itens_aninhados_somente_leitura_e_emite_progresso() {
    let base = temp_dir("completo");
    let target = base.join("kolnd-hub");
    fs::create_dir_all(target.join("logs")).unwrap();
    fs::write(target.join("config.json"), "{}").unwrap();
    fs::write(target.join("logs").join("a.log"), "log").unwrap();
    let readonly = target.join("somente-leitura.txt");
    fs::write(&readonly, "x").unwrap();
    let mut permissions = fs::metadata(&readonly).unwrap().permissions();
    permissions.set_readonly(true);
    fs::set_permissions(&readonly, permissions).unwrap();

    let mut sink = RecordingSink::default();
    let result = wipe_folder(
        &target,
        &["kolnd-hub"],
        &mut sink,
        "[wipe]",
        Some(WipeProgressSpec {
            step_id: "wipe",
            start: 90,
            end: 98,
        }),
    );
    assert!(result.errors.is_empty(), "{:?}", result.errors);
    assert_eq!(result.inventory.len(), 3);
    assert_eq!(result.deleted.len(), 3);
    assert!(!target.exists());
    assert_eq!(sink.progress.len(), 3);
    assert!(sink.progress.iter().all(|evt| evt.step_id == "wipe"));
    assert_eq!(
        sink.progress.first().unwrap().status,
        ProgressStatus::Running
    );
    assert!(sink
        .progress
        .iter()
        .all(|evt| evt.progress >= 90 && evt.progress <= 98));
    assert!(sink
        .progress
        .windows(2)
        .all(|pair| pair[0].progress <= pair[1].progress));
    assert!(sink.logs.iter().any(|line| line.contains("Inventário")));
    assert!(sink.logs.iter().any(|line| line.contains("Apagado")));
}

#[test]
fn wipe_kolnd_hub_e_absolem_usam_os_nomes_esperados() {
    let base = temp_dir("especificos");
    let hub = base.join("kolnd-hub");
    fs::create_dir_all(&hub).unwrap();
    fs::write(hub.join("config.json"), "{}").unwrap();
    let absolem = base.join("absolem");
    fs::create_dir_all(&absolem).unwrap();
    fs::write(absolem.join("memory.sqlite"), "db").unwrap();

    let mut sink = RecordingSink::default();
    let hub_result = wipe_kolnd_hub_user_data(&hub, &mut sink, None);
    assert!(hub_result.errors.is_empty());
    assert!(!hub.exists());
    let absolem_result = wipe_absolem_data(&absolem, &mut sink);
    assert!(absolem_result.errors.is_empty());
    assert!(!absolem.exists());
}
