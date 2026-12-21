//! Testes co-localizados das preferências do Chat (Task 22).

use super::*;
use serde_json::json;
use std::sync::atomic::AtomicU32;

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-chat-preferences-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

#[test]
fn defaults_seguros_do_chat() {
    let prefs = ChatPreferencesPayload::default();
    assert_eq!(prefs.last_path, "");
    assert!(prefs.ad_block);
    assert_eq!(
        prefs.whatsapp,
        ChatWhatsAppPrefs {
            enabled: false,
            sound: true,
            muted: false
        }
    );
    let state = ChatPreferencesState::in_memory();
    assert_eq!(state.snapshot(), prefs);
    assert_eq!(state.path(), None);
}

#[test]
fn serializa_preferencias_em_camel_case() {
    let payload = ChatPreferencesPayload {
        last_path: "/rooms/42".to_owned(),
        ad_block: false,
        whatsapp: ChatWhatsAppPrefs {
            enabled: true,
            sound: false,
            muted: true,
        },
    };
    assert_eq!(
        serde_json::to_value(&payload).unwrap(),
        json!({
            "lastPath": "/rooms/42",
            "adBlock": false,
            "whatsapp": { "enabled": true, "sound": false, "muted": true }
        })
    );
}

#[test]
fn normalizacao_tolerante_do_json_persistido() {
    let parsed = parse_chat_preferences_value(&json!({
        "lastPath": "https://golive.nemtudo.me/rooms/7?token=abc#x",
        "adBlock": false,
        "whatsapp": { "enabled": true, "sound": false, "muted": "sim", "extra": 1 },
        "desconhecido": 123
    }));
    assert_eq!(parsed.last_path, "/rooms/7");
    assert!(!parsed.ad_block);
    assert_eq!(
        parsed.whatsapp,
        ChatWhatsAppPrefs {
            enabled: true,
            sound: false,
            muted: false
        }
    );

    // Lixo em todos os campos cai nos defaults seguros (adBlock ligado).
    for raw in [
        json!(null),
        json!("texto"),
        json!([1, 2]),
        json!({
            "lastPath": "/login?state=1",
            "adBlock": "não",
            "whatsapp": { "enabled": "true", "sound": 0, "muted": 1 }
        }),
    ] {
        let parsed = parse_chat_preferences_value(&raw);
        assert_eq!(parsed.last_path, "");
        assert!(parsed.ad_block);
        assert_eq!(parsed.whatsapp, ChatWhatsAppPrefs::default());
    }

    // `sound` só desliga com false explícito; `muted` só liga com true.
    let whatsapp = ChatWhatsAppPrefs::normalized_from_value(Some(&json!({
        "enabled": false,
        "sound": true,
        "muted": true
    })));
    assert_eq!(
        whatsapp,
        ChatWhatsAppPrefs {
            enabled: false,
            sound: true,
            muted: true
        }
    );
}

#[test]
fn caminho_do_arquivo_fica_em_chat_prefs_json() {
    let dir = temp_dir("path");
    let path = prefs_path_in(&dir);
    assert_eq!(path, dir.join("kolnd-hub").join("chat").join("prefs.json"));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn toggle_do_bloqueador_persiste_atomicamente_e_recarrega() {
    let dir = temp_dir("adblock");
    let path = prefs_path_in(&dir);
    let state = ChatPreferencesState::at(&path);
    assert!(state.snapshot().ad_block);

    let updated = state.set_ad_block(false).unwrap();
    assert!(!updated.ad_block);
    assert!(!state.snapshot().ad_block);

    let raw = fs::read_to_string(&path).expect("ler prefs.json");
    let stored: Value = serde_json::from_str(&raw).expect("JSON válido");
    assert_eq!(stored["adBlock"], json!(false));
    assert_eq!(stored["lastPath"], json!(""));
    assert_eq!(
        stored["whatsapp"],
        json!({ "enabled": false, "sound": true, "muted": false })
    );

    let reloaded = ChatPreferencesState::at(&path);
    assert!(!reloaded.snapshot().ad_block);
    assert!(reloaded.set_ad_block(true).unwrap().ad_block);
    assert!(ChatPreferencesState::at(&path).snapshot().ad_block);

    // Nenhum temporário sobrou.
    let leftovers: Vec<_> = fs::read_dir(path.parent().unwrap())
        .unwrap()
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains(".tmp-"))
        .collect();
    assert!(leftovers.is_empty(), "temporários: {leftovers:?}");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn patch_do_whatsapp_altera_so_campos_presentes_e_persiste() {
    let dir = temp_dir("whatsapp");
    let path = prefs_path_in(&dir);
    let state = ChatPreferencesState::at(&path);

    let updated = state
        .set_whatsapp_prefs(ChatWhatsAppPrefsPatch {
            enabled: Some(true),
            ..ChatWhatsAppPrefsPatch::default()
        })
        .unwrap();
    assert_eq!(
        updated.whatsapp,
        ChatWhatsAppPrefs {
            enabled: true,
            sound: true,
            muted: false
        }
    );

    let updated = state
        .set_whatsapp_prefs(ChatWhatsAppPrefsPatch {
            sound: Some(false),
            muted: Some(true),
            ..ChatWhatsAppPrefsPatch::default()
        })
        .unwrap();
    assert_eq!(
        updated.whatsapp,
        ChatWhatsAppPrefs {
            enabled: true,
            sound: false,
            muted: true
        }
    );

    let reloaded = ChatPreferencesState::at(&path);
    assert_eq!(
        reloaded.snapshot().whatsapp,
        ChatWhatsAppPrefs {
            enabled: true,
            sound: false,
            muted: true
        }
    );

    // Patch vazio é recusado sem mexer no arquivo.
    assert!(state
        .set_whatsapp_prefs(ChatWhatsAppPrefsPatch::default())
        .is_err());
    assert_eq!(
        ChatPreferencesState::at(&path).snapshot().whatsapp,
        ChatWhatsAppPrefs {
            enabled: true,
            sound: false,
            muted: true
        }
    );
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn ultimo_caminho_normalizado_e_limpo_sem_query() {
    let dir = temp_dir("lastpath");
    let path = prefs_path_in(&dir);
    let state = ChatPreferencesState::at(&path);

    assert_eq!(state.set_last_path("/login?state=segredo"), None);
    assert_eq!(state.snapshot().last_path, "");

    assert_eq!(
        state.set_last_path("https://golive.nemtudo.me/rooms/42?token=abc#x"),
        Some("/rooms/42".to_owned())
    );
    assert_eq!(state.snapshot().last_path, "/rooms/42");
    assert_eq!(state.set_last_path("/rooms/42"), None);

    let raw = fs::read_to_string(&path).unwrap();
    assert!(!raw.contains("token"));
    assert!(!raw.contains("https://"));
    assert_eq!(
        ChatPreferencesState::at(&path).snapshot().last_path,
        "/rooms/42"
    );

    assert!(state.clear_last_path());
    assert!(!state.clear_last_path());
    assert_eq!(ChatPreferencesState::at(&path).snapshot().last_path, "");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn arquivo_corrompido_cai_nos_defaults_sem_panico() {
    let dir = temp_dir("corrupt");
    let path = prefs_path_in(&dir);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, "{ isto não é json").unwrap();
    let state = ChatPreferencesState::at(&path);
    assert_eq!(state.snapshot(), ChatPreferencesPayload::default());

    fs::write(&path, "[]").unwrap();
    assert_eq!(
        ChatPreferencesState::at(&path).snapshot(),
        ChatPreferencesPayload::default()
    );
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn estado_em_memoria_funciona_sem_arquivo() {
    let state = ChatPreferencesState::in_memory();
    assert!(!state.set_ad_block(false).unwrap().ad_block);
    assert_eq!(state.set_last_path("/groups"), Some("/groups".to_owned()));
    assert!(
        state
            .set_whatsapp_prefs(ChatWhatsAppPrefsPatch {
                muted: Some(true),
                ..ChatWhatsAppPrefsPatch::default()
            })
            .unwrap()
            .whatsapp
            .muted
    );
    assert!(state.clear_last_path());
    assert_eq!(state.snapshot().last_path, "");
}
