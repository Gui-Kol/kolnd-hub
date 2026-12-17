//! Testes co-localizados do modo foco (Task 14).

use super::*;
use crate::store::ConfigStore;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-focus-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

#[test]
fn estado_inicial_e_gate_de_notificacao() {
    let state = FocusModeState::new(FocusModeConfig {
        ativo: false,
        sair_no_fim_do_jogo: true,
    });
    assert_eq!(
        state.status(),
        FocusModeConfig {
            ativo: false,
            sair_no_fim_do_jogo: true
        }
    );
    assert!(!state.is_active());
    assert!(!state.should_suppress_hub_notification());
    assert!(!should_suppress_hub_notification(false));
    assert!(should_suppress_hub_notification(true));
}

#[test]
fn apply_active_atualiza_estado_persiste_e_publica() {
    let state = FocusModeState::new(FocusModeConfig::default());
    let persisted = Mutex::new(Vec::<FocusModeConfig>::new());
    let published = Mutex::new(Vec::<FocusModeConfig>::new());
    let next = apply_active_with(
        &state,
        true,
        |config| {
            persisted.lock().unwrap().push(config.clone());
            Ok(())
        },
        |config| published.lock().unwrap().push(config.clone()),
    );
    assert!(next.ativo);
    assert_eq!(state.status(), next);
    assert!(state.is_active());
    assert!(state.should_suppress_hub_notification());
    assert_eq!(
        persisted.lock().unwrap().as_slice(),
        std::slice::from_ref(&next)
    );
    assert_eq!(published.lock().unwrap().as_slice(), &[next]);
}

#[test]
fn falha_ao_persistir_mantem_estado_na_sessao_e_publica() {
    let state = FocusModeState::new(FocusModeConfig::default());
    let published = Mutex::new(Vec::<FocusModeConfig>::new());
    let next = apply_active_with(
        &state,
        true,
        |_| Err("disco cheio".to_owned()),
        |config| published.lock().unwrap().push(config.clone()),
    );
    assert!(next.ativo);
    assert!(state.is_active());
    assert_eq!(published.lock().unwrap().len(), 1);

    let exited = apply_auto_exit_with(&state, false, |_| Err("disco cheio".to_owned()), |_| {});
    assert!(!exited.sair_no_fim_do_jogo);
    assert_eq!(state.status(), exited);
}

#[test]
fn persistencia_grava_modo_foco_na_store_e_recarrega() {
    let dir = temp_dir("store");
    let path = dir.join("config.json");
    let store = ConfigStore::at(&path);
    let state = FocusModeState::new(FocusModeConfig::default());

    // Chamada direta ao núcleo com a persistência real (sem AppHandle).
    let next = apply_active_with(
        &state,
        true,
        |config| {
            let value = serde_json::to_value(config).unwrap();
            store
                .set_key(ConfigKey::ModoFoco, &value)
                .map(|_| ())
                .map_err(|err| err.to_string())
        },
        |_| {},
    );
    assert!(next.ativo);
    assert!(store.snapshot().modo_foco.ativo);
    assert!(store.snapshot().modo_foco.sair_no_fim_do_jogo);

    // Auto-saída desligada também persiste.
    let next = apply_auto_exit_with(
        &state,
        false,
        |config| {
            let value = serde_json::to_value(config).unwrap();
            store
                .set_key(ConfigKey::ModoFoco, &value)
                .map(|_| ())
                .map_err(|err| err.to_string())
        },
        |_| {},
    );
    assert!(!next.sair_no_fim_do_jogo);
    assert!(!store.snapshot().modo_foco.sair_no_fim_do_jogo);

    // Recarregar do disco preserva o estado.
    let reloaded = ConfigStore::at(&path);
    assert_eq!(
        reloaded.snapshot().modo_foco,
        FocusModeConfig {
            ativo: true,
            sair_no_fim_do_jogo: false
        }
    );

    // JSON da chave usa camelCase (`sairNoFimDoJogo`).
    let raw: serde_json::Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(raw["modoFoco"]["ativo"], true);
    assert_eq!(raw["modoFoco"]["sairNoFimDoJogo"], false);
}
