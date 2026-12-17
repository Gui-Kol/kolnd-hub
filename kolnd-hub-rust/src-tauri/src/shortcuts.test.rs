//! Testes co-localizados dos atalhos globais (Task 14).

use super::*;
use crate::ipc::validation::ValidationFailure;
use crate::store::ConfigStore;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-shortcuts-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

#[derive(Default)]
struct MockState {
    registered: HashMap<ShortcutAction, String>,
    fail: HashSet<String>,
}

#[derive(Clone, Default)]
struct MockRegistrar {
    state: Arc<Mutex<MockState>>,
}

impl MockRegistrar {
    fn fail_for(&self, accelerator: &str) {
        self.state
            .lock()
            .unwrap()
            .fail
            .insert(accelerator.to_owned());
    }

    fn registered(&self, action: ShortcutAction) -> Option<String> {
        self.state.lock().unwrap().registered.get(&action).cloned()
    }
}

impl ShortcutRegistrar for MockRegistrar {
    fn register(
        &self,
        action: ShortcutAction,
        accelerator: &str,
        _on_press: ShortcutPressHandler,
    ) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        if state.fail.contains(accelerator) || state.registered.values().any(|v| v == accelerator) {
            return Err(SHORTCUT_IN_USE_ERROR.to_owned());
        }
        state.registered.insert(action, accelerator.to_owned());
        Ok(())
    }

    fn unregister(&self, action: ShortcutAction) {
        self.state.lock().unwrap().registered.remove(&action);
    }

    fn is_registered(&self, action: ShortcutAction) -> bool {
        self.state.lock().unwrap().registered.contains_key(&action)
    }
}

fn manager_with_mock(mock: &MockRegistrar) -> ShortcutManager {
    ShortcutManager::new(Box::new(mock.clone()), HashMap::new())
}

#[test]
fn validate_action_value_usa_allowlist() {
    assert_eq!(
        validate_action_value(&json!("hud")).unwrap(),
        ShortcutAction::Hud
    );
    assert_eq!(
        validate_action_value(&json!("bigPicture")).unwrap(),
        ShortcutAction::BigPicture
    );
    assert_eq!(ShortcutAction::ALL.len(), 2);
    assert_eq!(ShortcutAction::NAMES, ["hud", "bigPicture"]);
    assert_eq!(ShortcutAction::Hud.as_str(), "hud");
    assert_eq!(ShortcutAction::BigPicture.as_str(), "bigPicture");
    assert_eq!(ShortcutAction::Hud.label(), "HUD");
    assert_eq!(ShortcutAction::BigPicture.label(), "Big Picture");
    assert_eq!(
        validate_action_value(&json!("focus")).unwrap_err().failure,
        ValidationFailure::NotAllowed
    );
    assert_eq!(
        validate_action_value(&json!("busca")).unwrap_err().failure,
        ValidationFailure::NotAllowed
    );
    assert_eq!(
        validate_action_value(&json!(1)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn parse_shortcut_input_aceita_null_vazio_e_canoniza() {
    assert_eq!(parse_shortcut_input(&json!(null)).unwrap(), None);
    assert_eq!(parse_shortcut_input(&json!("")).unwrap(), None);
    assert_eq!(parse_shortcut_input(&json!("   ")).unwrap(), None);
    assert_eq!(
        parse_shortcut_input(&json!("ctrl+alt+k")).unwrap(),
        Some("Control+Alt+K".to_owned())
    );
    assert_eq!(
        parse_shortcut_input(&json!("Shift+Insert")).unwrap(),
        Some("Shift+Insert".to_owned())
    );
    assert_eq!(
        parse_shortcut_input(&json!("Meta + Shift + F9")).unwrap(),
        Some("Shift+Super+F9".to_owned())
    );
}

#[test]
fn parse_shortcut_input_rejeita_formato_invalido_sem_ecodar_valor() {
    let err = parse_shortcut_input(&json!("sem-modificador")).unwrap_err();
    assert_eq!(err.field, "accelerator");
    assert_eq!(err.failure, ValidationFailure::InvalidFormat);
    assert!(!err.message.contains("sem-modificador"));
    assert_eq!(
        parse_shortcut_input(&json!("Control+Alt+K+J"))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidFormat
    );
    assert_eq!(
        parse_shortcut_input(&json!("Control+Control+K"))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidFormat
    );
    assert_eq!(
        parse_shortcut_input(&json!(42)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        parse_shortcut_input(&json!({})).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn conflito_compara_pela_forma_canonica_e_ignora_a_propria_acao() {
    let current = ShortcutAccelerators {
        hud: Some("Control+Alt+H".to_owned()),
        big_picture: Some("Control+Alt+B".to_owned()),
    };
    assert_eq!(
        find_shortcut_conflict("ctrl+alt+b", &current, ShortcutAction::Hud),
        Some(ShortcutAction::BigPicture)
    );
    assert_eq!(
        find_shortcut_conflict("ctrl+alt+h", &current, ShortcutAction::BigPicture),
        Some(ShortcutAction::Hud)
    );
    assert_eq!(
        find_shortcut_conflict("Control+Alt+H", &current, ShortcutAction::Hud),
        None
    );
    assert_eq!(
        find_shortcut_conflict("Control+Alt+Z", &current, ShortcutAction::Hud),
        None
    );
    assert_eq!(
        conflict_error(ShortcutAction::BigPicture),
        "Este atalho já está em uso por Big Picture."
    );
    assert_eq!(
        conflict_error(ShortcutAction::Hud),
        "Este atalho já está em uso por HUD."
    );
}

#[test]
fn restore_registra_salvos_e_guarda_erro_quando_em_uso() {
    let mock = MockRegistrar::default();
    mock.fail_for("Control+Alt+X");
    let manager = manager_with_mock(&mock);
    manager.restore(ShortcutAccelerators {
        hud: Some("Control+Alt+H".to_owned()),
        big_picture: Some("Control+Alt+X".to_owned()),
    });
    let status = manager.status();
    assert_eq!(status.hud.accelerator.as_deref(), Some("Control+Alt+H"));
    assert!(status.hud.registered);
    assert_eq!(status.hud.error, None);
    assert_eq!(
        status.big_picture.accelerator.as_deref(),
        Some("Control+Alt+X")
    );
    assert!(!status.big_picture.registered);
    assert_eq!(
        status.big_picture.error.as_deref(),
        Some(SHORTCUT_IN_USE_ERROR)
    );
    assert_eq!(
        mock.registered(ShortcutAction::Hud).as_deref(),
        Some("Control+Alt+H")
    );
    assert_eq!(mock.registered(ShortcutAction::BigPicture), None);

    // Restaurar vazio desregistra tudo e limpa o status.
    manager.restore(ShortcutAccelerators::default());
    let cleared = manager.status();
    assert_eq!(cleared.hud.accelerator, None);
    assert!(!cleared.hud.registered);
    assert_eq!(cleared.big_picture.accelerator, None);
    assert!(!cleared.big_picture.registered);
    assert_eq!(mock.registered(ShortcutAction::Hud), None);

    // Serialização camelCase das chaves das ações.
    let value = serde_json::to_value(&status).unwrap();
    assert!(value.get("bigPicture").is_some());
    assert!(value.get("focus").is_none());
    assert_eq!(value["hud"]["accelerator"], json!("Control+Alt+H"));
}

#[test]
fn aplicar_registra_persiste_e_desativar_nao_e_erro() {
    let mock = MockRegistrar::default();
    let manager = manager_with_mock(&mock);
    let persisted = Arc::new(Mutex::new(Vec::<Option<String>>::new()));
    let persisted_for_cb = persisted.clone();
    let result = manager.apply_with(
        ShortcutAction::BigPicture,
        &json!("ctrl+alt+b"),
        move |acc| {
            persisted_for_cb
                .lock()
                .unwrap()
                .push(acc.map(str::to_owned));
            Ok(())
        },
    );
    assert!(result.success);
    assert_eq!(result.error, None);
    assert_eq!(
        result.status.big_picture.accelerator.as_deref(),
        Some("Control+Alt+B")
    );
    assert!(result.status.big_picture.registered);
    assert_eq!(
        mock.registered(ShortcutAction::BigPicture).as_deref(),
        Some("Control+Alt+B")
    );
    assert_eq!(
        *persisted.lock().unwrap(),
        vec![Some("Control+Alt+B".to_owned())]
    );

    // Mesmo atalho de novo: não persiste nem registra de novo.
    let calls = Arc::new(Mutex::new(0usize));
    let calls_cb = calls.clone();
    let same = manager.apply_with(
        ShortcutAction::BigPicture,
        &json!("Control+Alt+B"),
        move |_| {
            *calls_cb.lock().unwrap() += 1;
            Ok(())
        },
    );
    assert!(same.success);
    assert_eq!(*calls.lock().unwrap(), 0);

    // null desativa sem erro e persiste None.
    let persisted_for_disabled = persisted.clone();
    let disabled = manager.apply_with(ShortcutAction::BigPicture, &json!(null), move |acc| {
        persisted_for_disabled
            .lock()
            .unwrap()
            .push(acc.map(str::to_owned));
        Ok(())
    });
    assert!(disabled.success);
    assert_eq!(disabled.error, None);
    assert_eq!(disabled.status.big_picture.accelerator, None);
    assert!(!disabled.status.big_picture.registered);
    assert_eq!(mock.registered(ShortcutAction::BigPicture), None);
    assert_eq!(persisted.lock().unwrap().last().cloned(), Some(None));

    // String vazia também desativa sem erro e não persiste.
    let empty = manager.apply_with(ShortcutAction::BigPicture, &json!("  "), |_| {
        panic!("não deveria persistir quando já desativado")
    });
    assert!(empty.success);
    assert_eq!(empty.status.big_picture.accelerator, None);
    assert!(!empty.status.big_picture.registered);

    // Desativar de novo pelo mesmo caminho não persiste nem falha.
    let empty_again = manager.apply_with(ShortcutAction::BigPicture, &json!("  "), |_| Ok(()));
    assert!(empty_again.success);
}

#[test]
fn entrada_invalida_e_conflito_nao_alteram_estado() {
    let mock = MockRegistrar::default();
    let manager = manager_with_mock(&mock);
    manager.restore(ShortcutAccelerators {
        hud: Some("Control+Alt+H".to_owned()),
        big_picture: None,
    });

    let invalid = manager.apply_with(
        ShortcutAction::BigPicture,
        &json!("sem-modificador"),
        |_| Ok(()),
    );
    assert!(!invalid.success);
    assert_eq!(invalid.error.as_deref(), Some(INVALID_SHORTCUT_ERROR));
    assert_eq!(invalid.status.big_picture.accelerator, None);
    assert_eq!(
        invalid.status.hud.accelerator.as_deref(),
        Some("Control+Alt+H")
    );

    let conflict = manager.apply_with(ShortcutAction::BigPicture, &json!("ctrl+alt+h"), |_| Ok(()));
    assert!(!conflict.success);
    assert_eq!(
        conflict.error.as_deref(),
        Some("Este atalho já está em uso por HUD.")
    );
    assert_eq!(conflict.status.big_picture.accelerator, None);
    assert_eq!(mock.registered(ShortcutAction::BigPicture), None);
}

#[test]
fn falha_de_registro_faz_rollback_do_atalho_anterior() {
    let mock = MockRegistrar::default();
    let manager = manager_with_mock(&mock);
    manager.restore(ShortcutAccelerators {
        hud: None,
        big_picture: Some("Control+Alt+B".to_owned()),
    });
    mock.fail_for("Control+Alt+C");

    let result = manager.apply_with(ShortcutAction::BigPicture, &json!("Control+Alt+C"), |_| {
        Ok(())
    });
    assert!(!result.success);
    assert_eq!(result.error.as_deref(), Some(SHORTCUT_IN_USE_ERROR));
    assert_eq!(
        result.status.big_picture.accelerator.as_deref(),
        Some("Control+Alt+B")
    );
    assert!(result.status.big_picture.registered);
    assert_eq!(
        result.status.big_picture.error.as_deref(),
        Some(SHORTCUT_IN_USE_ERROR)
    );
    assert_eq!(
        mock.registered(ShortcutAction::BigPicture).as_deref(),
        Some("Control+Alt+B")
    );
}

#[test]
fn falha_ao_persistir_desfaz_registro_novo_e_restaura_anterior() {
    let mock = MockRegistrar::default();
    let manager = manager_with_mock(&mock);
    manager.restore(ShortcutAccelerators {
        hud: Some("Control+Alt+H".to_owned()),
        big_picture: None,
    });

    let result = manager.apply_with(ShortcutAction::Hud, &json!("Control+Alt+J"), |_| {
        Err(SAVE_SHORTCUT_ERROR.to_owned())
    });
    assert!(!result.success);
    assert_eq!(result.error.as_deref(), Some(SAVE_SHORTCUT_ERROR));
    assert_eq!(
        result.status.hud.accelerator.as_deref(),
        Some("Control+Alt+H")
    );
    assert!(result.status.hud.registered);
    assert_eq!(result.status.hud.error, None);
    assert_eq!(
        mock.registered(ShortcutAction::Hud).as_deref(),
        Some("Control+Alt+H")
    );

    // Desativar com falha na store também restaura o anterior.
    let disabled = manager.apply_with(ShortcutAction::Hud, &json!(null), |_| {
        Err(SAVE_SHORTCUT_ERROR.to_owned())
    });
    assert!(!disabled.success);
    assert_eq!(
        disabled.status.hud.accelerator.as_deref(),
        Some("Control+Alt+H")
    );
    assert!(disabled.status.hud.registered);
    assert_eq!(
        mock.registered(ShortcutAction::Hud).as_deref(),
        Some("Control+Alt+H")
    );
}

#[test]
fn sem_atalho_anterior_falha_deixa_status_inativo_com_erro() {
    let mock = MockRegistrar::default();
    let manager = manager_with_mock(&mock);
    mock.fail_for("Control+Alt+C");
    let result = manager.apply_with(ShortcutAction::BigPicture, &json!("Control+Alt+C"), |_| {
        Ok(())
    });
    assert!(!result.success);
    assert_eq!(result.status.big_picture.accelerator, None);
    assert!(!result.status.big_picture.registered);
    assert_eq!(
        result.status.big_picture.error.as_deref(),
        Some(SHORTCUT_IN_USE_ERROR)
    );
}

#[test]
fn save_binding_grava_hud_atalhos_e_desativa_na_store() {
    let dir = temp_dir("save");
    let path = dir.join("config.json");
    let store = ConfigStore::at(&path);

    save_binding(&store, ShortcutAction::Hud, Some("Control+Alt+H")).unwrap();
    assert_eq!(
        store.snapshot().hud.shortcut.as_deref(),
        Some("Control+Alt+H")
    );

    save_binding(&store, ShortcutAction::BigPicture, Some("Control+Alt+B")).unwrap();
    assert_eq!(
        store.snapshot().atalhos.big_picture.as_deref(),
        Some("Control+Alt+B")
    );

    // Desativar persiste null/ausente sem erro.
    save_binding(&store, ShortcutAction::Hud, None).unwrap();
    save_binding(&store, ShortcutAction::BigPicture, None).unwrap();
    assert_eq!(store.snapshot().hud.shortcut, None);
    assert_eq!(store.snapshot().atalhos.big_picture, None);

    // Recarrega do disco e confirma o formato JSON.
    let reloaded = ConfigStore::at(&path);
    assert_eq!(reloaded.snapshot().hud.shortcut, None);
    assert_eq!(reloaded.snapshot().atalhos, ShortcutPrefs::default());
    let raw: serde_json::Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(raw["hud"]["shortcut"], serde_json::Value::Null);
    assert_eq!(raw["atalhos"]["bigPicture"], serde_json::Value::Null);
    assert!(raw["atalhos"].get("modoFoco").is_none());
}

#[test]
fn from_config_extrai_os_dois_accelerators() {
    let mut config = Config::default();
    config.hud.shortcut = Some("Control+Alt+H".to_owned());
    config.atalhos.big_picture = Some("Control+Alt+B".to_owned());
    let accelerators = ShortcutAccelerators::from_config(&config);
    assert_eq!(accelerators.hud.as_deref(), Some("Control+Alt+H"));
    assert_eq!(accelerators.big_picture.as_deref(), Some("Control+Alt+B"));
    assert_eq!(accelerators.get(ShortcutAction::Hud), Some("Control+Alt+H"));
    let mut changed = accelerators.clone();
    changed.set(ShortcutAction::BigPicture, Some("Control+Alt+X".to_owned()));
    assert_eq!(changed.big_picture.as_deref(), Some("Control+Alt+X"));
    assert_eq!(ShortcutAction::BigPicture.pref_key(), Some("bigPicture"));
    assert_eq!(ShortcutAction::Hud.pref_key(), None);
}

#[test]
fn ensure_registered_e_unregister_action_mantem_estado_do_registrador() {
    let mock = MockRegistrar::default();
    let manager = manager_with_mock(&mock);
    assert!(!manager.is_action_registered(ShortcutAction::Hud));
    assert!(manager
        .ensure_registered(ShortcutAction::Hud, "lixo")
        .is_err());
    manager
        .ensure_registered(ShortcutAction::Hud, "ctrl+alt+k")
        .unwrap();
    assert!(manager.is_action_registered(ShortcutAction::Hud));
    assert_eq!(
        mock.registered(ShortcutAction::Hud).as_deref(),
        Some("Control+Alt+K")
    );
    // Idempotente quando já está registrado com o mesmo atalho.
    manager
        .ensure_registered(ShortcutAction::Hud, "Control+Alt+K")
        .unwrap();
    manager.unregister_action(ShortcutAction::Hud);
    assert!(!manager.is_action_registered(ShortcutAction::Hud));
    assert!(mock.registered(ShortcutAction::Hud).is_none());

    // Falha em atalho em uso mantém o anterior (rollback).
    manager
        .ensure_registered(ShortcutAction::Hud, "Control+Alt+K")
        .unwrap();
    mock.fail_for("Control+Alt+J");
    assert!(manager
        .ensure_registered(ShortcutAction::Hud, "Control+Alt+J")
        .is_err());
    assert!(manager.is_action_registered(ShortcutAction::Hud));
    assert_eq!(
        mock.registered(ShortcutAction::Hud).as_deref(),
        Some("Control+Alt+K")
    );
}
