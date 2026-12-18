// Testes dos handlers IPC do Big Picture: preferências na store temporária
// (patch parcial, persistência, validação sem efeito colateral), status e
// bloqueio durante desinstalação destrutiva.

use super::*;
use crate::big_picture::{BigPictureState, BigPictureStatus, ERR_SAVE_PREFS};
use crate::ipc::IpcFlowState;
use crate::store::ConfigStore;
use crate::store_schema::BigPicturePrefs;
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-bigpicture-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

fn temp_store(name: &str) -> (PathBuf, ConfigStore) {
    let dir = temp_dir(name);
    let path = dir.join("config.json");
    let store = ConfigStore::at(&path);
    (dir, store)
}

#[test]
fn get_prefs_devolve_defaults() {
    let (_dir, store) = temp_store("defaults");
    let response = handle_get_prefs(&store);
    assert!(response.success);
    assert_eq!(response.data, Some(BigPicturePrefs::default()));
    assert!(response.error.is_none());
}

#[test]
fn set_prefs_aplica_patch_parcial_e_persiste_em_disco() {
    let (dir, store) = temp_store("persist");
    let path = dir.join("config.json");

    let response = handle_set_prefs(&store, &json!({ "sounds": false }));
    assert!(response.success, "{response:?}");
    let prefs = response.data.expect("prefs aplicadas");
    assert!(!prefs.sounds);
    assert_eq!(prefs.monitor_id, None);
    assert_eq!(prefs.hud_button, Some(11));

    let response = handle_set_prefs(&store, &json!({ "monitorId": "-12345", "hudButton": 4 }));
    assert!(response.success);
    let prefs = response.data.unwrap();
    assert_eq!(prefs.monitor_id.as_deref(), Some("-12345"));
    assert_eq!(prefs.hud_button, Some(4));
    assert!(!prefs.sounds);

    // Reler do mesmo arquivo confirma a persistência e o merge parcial.
    let reopened = ConfigStore::at(&path);
    assert_eq!(
        reopened.snapshot().big_picture,
        BigPicturePrefs {
            monitor_id: Some("-12345".to_owned()),
            hud_button: Some(4),
            sounds: false,
        }
    );
    assert_eq!(
        handle_get_prefs(&reopened).data,
        Some(reopened.snapshot().big_picture)
    );

    // `null` desliga campos anuláveis sem afetar os demais.
    let response = handle_set_prefs(&store, &json!({ "hudButton": null, "monitorId": null }));
    assert!(response.success);
    let prefs = response.data.unwrap();
    assert_eq!(prefs.monitor_id, None);
    assert_eq!(prefs.hud_button, None);
    assert!(!prefs.sounds);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn set_prefs_invalidas_falham_sem_alterar_a_store() {
    let (_dir, store) = temp_store("invalid");
    let before = store.snapshot().big_picture;

    for patch in [
        json!("texto"),
        json!(null),
        json!({ "desconhecido": true }),
        json!({ "sounds": "sim" }),
        json!({ "hudButton": 99 }),
        json!({ "hudButton": 1.5 }),
        json!({ "monitorId": "abc" }),
        json!({ "sounds": false, "hudButton": 20 }),
    ] {
        let response = handle_set_prefs(&store, &patch);
        assert!(!response.success, "patch deveria falhar: {patch}");
        let error = response.error.expect("erro estruturado");
        assert!(matches!(
            error.code,
            IpcErrorCode::InvalidArgument | IpcErrorCode::NotAllowed
        ));
        assert!(!error.message.is_empty());
        assert!(response.data.is_none());
    }
    assert_eq!(store.snapshot().big_picture, before);
}

#[test]
fn set_prefs_sem_arquivo_devolve_erro_amigavel() {
    // Store em memória (sem caminho) não consegue gravar.
    let store = ConfigStore::in_memory();
    let response = handle_set_prefs(&store, &json!({ "sounds": false }));
    assert!(!response.success);
    let error = response.error.unwrap();
    assert_eq!(error.code, IpcErrorCode::InvalidArgument);
    assert_eq!(error.message, ERR_SAVE_PREFS);
}

#[test]
fn status_do_estado_e_inicialmente_inativo() {
    let state = BigPictureState::new();
    let response = handle_status(&state);
    assert!(response.success);
    assert_eq!(
        response.data,
        Some(BigPictureStatus {
            active: false,
            monitor_id: None,
        })
    );
    assert!(!state.is_active());
    assert!(!state.clear_if_active());
}

#[test]
fn flow_error_bloqueia_quando_desinstalacao_destrutiva_esta_ativa() {
    let flow = IpcFlowState::new();
    assert!(flow_error(&flow).is_none());
    let guard = flow.try_begin_destructive().unwrap();
    let error = flow_error(&flow).expect("bloqueado durante desinstalação");
    assert_eq!(error.code, IpcErrorCode::Locked);
    assert!(!error.message.is_empty());
    drop(guard);
    assert!(flow_error(&flow).is_none());
}

#[test]
fn campos_do_patch_documentados_batem_com_o_validador() {
    assert_eq!(prefs_patch_fields(), &["monitorId", "hudButton", "sounds"]);
}

#[test]
fn run_big_picture_task_executa_fora_da_thread_chamadora() {
    let caller = std::thread::current().id();
    let worker = tauri::async_runtime::block_on(run_big_picture_task(|| {
        IpcResponse::ok(std::thread::current().id())
    }))
    .data
    .expect("id da thread de trabalho");
    assert_ne!(
        worker, caller,
        "o trabalho do Big Picture não pode rodar na thread do handler IPC"
    );
}

#[test]
fn run_big_picture_task_mantem_o_executor_async_livre_durante_trabalho_bloqueante() {
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;
    use std::time::Duration;

    tauri::async_runtime::block_on(async {
        let ticks = Arc::new(AtomicUsize::new(0));
        let ticks_task = Arc::clone(&ticks);
        let ticker = tauri::async_runtime::spawn(async move {
            for _ in 0..20 {
                let _ = tauri::async_runtime::spawn_blocking(|| {
                    std::thread::sleep(Duration::from_millis(5))
                })
                .await;
                ticks_task.fetch_add(1, Ordering::SeqCst);
            }
        });
        let _ = run_big_picture_task(|| {
            std::thread::sleep(Duration::from_millis(80));
            IpcResponse::ok(())
        })
        .await;
        assert!(
            ticks.load(Ordering::SeqCst) > 0,
            "o runtime async deve continuar despachando enquanto o Big Picture espera"
        );
        let _ = ticker.await;
    });
}

#[test]
fn run_big_picture_task_propaga_resposta_de_sucesso() {
    let response = tauri::async_runtime::block_on(run_big_picture_task(|| {
        IpcResponse::ok(BigPictureStatus {
            active: true,
            monitor_id: Some("-456".to_owned()),
        })
    }));
    assert!(response.success);
    assert_eq!(
        response.data,
        Some(BigPictureStatus {
            active: true,
            monitor_id: Some("-456".to_owned()),
        })
    );
    assert!(response.error.is_none());
}
