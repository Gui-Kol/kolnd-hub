use super::*;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "kolnd-telemetry-test-{tag}-{}-{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self { path }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

const API_KEY: &str = "abcdEFGH1234567890abcdEFGH1234567890+/=";

#[test]
fn uuid_v4_gerado_e_valido_e_normalizado() {
    for _ in 0..8 {
        let generated = generate_uuid_v4();
        assert!(is_uuid_v4(&generated), "uuid gerado inválido: {generated}");
        assert_eq!(generated.len(), 36);
    }
    assert!(is_uuid_v4("123E4567-E89B-42D3-A456-426614174000"));
    assert!(!is_uuid_v4("123e4567-e89b-12d3-a456-426614174000"));
    assert!(!is_uuid_v4("123e4567-e89b-42d3-c456-426614174000"));
    assert!(!is_uuid_v4("123e4567-e89b-42d3-a456-42661417400"));
    assert!(!is_uuid_v4("123e4567e89b42d3a4564266141740000000"));
}

#[test]
fn endpoint_aceita_apenas_script_google_com_https() {
    let ok = "https://script.google.com/macros/s/AbCdEfGhIj123456/exec";
    assert_eq!(normalize_endpoint(ok).as_deref(), Some(ok));
    assert_eq!(
        normalize_endpoint("  HTTPS://SCRIPT.GOOGLE.COM/macros/s/AbCdEfGhIj123456/exec?x=1 ")
            .as_deref(),
        Some("https://script.google.com/macros/s/AbCdEfGhIj123456/exec?x=1")
    );

    for invalid in [
        "",
        "http://script.google.com/macros/s/AbCdEfGhIj123456/exec",
        "https://script.google.com.evil.com/macros/s/AbCdEfGhIj123456/exec",
        "https://user@script.google.com/macros/s/AbCdEfGhIj123456/exec",
        "https://script.google.com:443/macros/s/AbCdEfGhIj123456/exec",
        "https://script.google.com/macros/s/AbCdEfGhIj123456/exec#hash",
        "https://script.google.com/macros/s/curto/exec",
        "https://script.google.com/macros/s/AbCdEfGhIj123456/exec/extra",
        "https://script.google.com/macros/s/AbCdEfGh Ij123456/exec",
        "https://script.google.com/macros/s/AbCdEfGhIj.123456/exec",
    ] {
        assert!(normalize_endpoint(invalid).is_none(), "aceitou: {invalid}");
    }
    let long = format!(
        "https://script.google.com/macros/s/{}/exec",
        "a".repeat(TELEMETRY_ENDPOINT_MAX_LENGTH)
    );
    assert!(normalize_endpoint(&long).is_none());
}

#[test]
fn api_key_exige_tamanho_e_alfabeto() {
    assert_eq!(
        normalize_api_key(&format!("  {API_KEY}  ")).as_deref(),
        Some(API_KEY)
    );
    assert!(normalize_api_key("curta").is_none());
    assert!(normalize_api_key(&"a".repeat(257)).is_none());
    assert!(normalize_api_key(&format!("{}!", "a".repeat(31))).is_none());
    assert!(normalize_api_key(&format!("{} espaço", "a".repeat(40))).is_none());
    assert!(normalize_api_key(&"a".repeat(32)).is_some());
    assert!(normalize_api_key(&"a".repeat(256)).is_some());
}

#[test]
fn timestamp_strict_iso_normaliza_milissegundos() {
    assert_eq!(
        normalize_iso_timestamp("2026-12-18T12:34:56Z").as_deref(),
        Some("2026-12-18T12:34:56.000Z")
    );
    assert_eq!(
        normalize_iso_timestamp("2026-12-18T12:34:56.5Z").as_deref(),
        Some("2026-12-18T12:34:56.500Z")
    );
    assert_eq!(
        normalize_iso_timestamp("2026-12-18T12:34:56.01Z").as_deref(),
        Some("2026-12-18T12:34:56.010Z")
    );
    assert_eq!(
        normalize_iso_timestamp("2026-12-18T12:34:56.123Z").as_deref(),
        Some("2026-12-18T12:34:56.123Z")
    );

    for invalid in [
        "",
        "2026-12-18 12:34:56Z",
        "2026-12-18T12:34:56",
        "2026-12-18T12:34:56z",
        "2026-12-18T12:34:56+00:00",
        "2026-12-18T12:34:56.1234Z",
        "2026-12-18T12:34:56.Z",
        "2026-13-18T12:34:56.000Z",
        "2026-12-32T12:34:56.000Z",
        "2026-12-18T24:00:00.000Z",
        "2026-12-18T12:34:56.000Zx",
    ] {
        assert!(
            normalize_iso_timestamp(invalid).is_none(),
            "aceitou: {invalid}"
        );
    }
}

#[test]
fn preferencias_so_ligam_com_endpoint_chave_e_instalacao() {
    let id = "123e4567-e89b-42d3-a456-426614174000";
    let endpoint = "https://script.google.com/macros/s/AbCdEfGhIj123456/exec";
    let complete = normalize_preferences_parts(true, endpoint, API_KEY, id);
    assert!(complete.enabled);
    assert_eq!(complete.endpoint, endpoint);
    assert_eq!(complete.api_key, API_KEY);
    assert_eq!(complete.installation_id, id);

    assert!(!normalize_preferences_parts(true, endpoint, API_KEY, "").enabled);
    assert!(!normalize_preferences_parts(true, "", API_KEY, id).enabled);
    assert!(!normalize_preferences_parts(true, endpoint, "", id).enabled);
    let upper_id = normalize_preferences_parts(true, endpoint, API_KEY, &id.to_uppercase());
    assert_eq!(upper_id.installation_id, id);

    let tolerant = normalize_preferences_value(&json!({
        "enabled": true,
        "endpoint": "http://invalido",
        "apiKey": "curta",
        "installationId": "nope"
    }));
    assert_eq!(tolerant, TelemetryPreferences::default());
    assert_eq!(
        normalize_preferences_value(&json!("texto")),
        TelemetryPreferences::default()
    );
}

#[test]
fn visao_publica_nunca_expoe_api_key() {
    let prefs = normalize_preferences_parts(
        true,
        "https://script.google.com/macros/s/AbCdEfGhIj123456/exec",
        API_KEY,
        "123e4567-e89b-42d3-a456-426614174000",
    );
    let public = prefs.public_view();
    let serialized = serde_json::to_string(&public).unwrap();
    assert!(!serialized.contains(API_KEY));
    assert!(!serialized.contains("apiKey"));
    assert!(serialized.contains("installationId"));
}

#[test]
fn patch_funde_e_detecta_mudanca_de_destino() {
    let current = normalize_preferences_parts(
        true,
        "https://script.google.com/macros/s/AbCdEfGhIj123456/exec",
        API_KEY,
        "123e4567-e89b-42d3-a456-426614174000",
    );
    let toggled = merge_preferences_patch(
        &current,
        &TelemetryPrefsPatch {
            enabled: Some(false),
            endpoint: None,
            api_key: None,
        },
    );
    assert!(!toggled.enabled);
    assert!(!destination_changed(&current, &toggled));

    let new_key = merge_preferences_patch(
        &current,
        &TelemetryPrefsPatch {
            enabled: None,
            endpoint: None,
            api_key: Some("z".repeat(40)),
        },
    );
    assert!(destination_changed(&current, &new_key));

    let cleared_endpoint = merge_preferences_patch(
        &current,
        &TelemetryPrefsPatch {
            enabled: None,
            endpoint: Some("https://script.google.com/macros/s/OutroToken12345/exec".to_owned()),
            api_key: None,
        },
    );
    assert!(destination_changed(&current, &cleared_endpoint));
    assert!(cleared_endpoint.enabled);
}

#[test]
fn store_persiste_atomicamente_e_le_tolerante() {
    let dir = TempDir::new("store");
    let path = telemetry_file_path_in(&dir.path);
    assert!(path.ends_with("kolnd-hub/telemetry.json"));

    let store = TelemetryPreferencesStore::at(&path);
    assert!(store.ensure_installation_id());
    assert!(!store.ensure_installation_id());
    let id = store.snapshot().installation_id;
    assert!(is_uuid_v4(&id));

    let saved = store
        .set(TelemetryPreferences {
            enabled: true,
            endpoint: "https://script.google.com/macros/s/AbCdEfGhIj123456/exec".to_owned(),
            api_key: API_KEY.to_owned(),
            installation_id: id.clone(),
        })
        .unwrap();
    assert!(saved.enabled);
    assert!(path.exists());

    let reloaded = TelemetryPreferencesStore::at(&path);
    assert_eq!(reloaded.snapshot(), saved);
    assert!(reloaded.path().is_some());

    fs::write(&path, "{ nao e json").unwrap();
    assert_eq!(load_preferences(&path), TelemetryPreferences::default());
    assert_eq!(
        load_preferences(&dir.path.join("ausente.json")),
        TelemetryPreferences::default()
    );
}

#[test]
fn store_sem_disco_fica_em_memoria_e_falha_de_escrita_nao_altera_estado() {
    let memory = TelemetryPreferencesStore::in_memory();
    assert!(memory.path().is_none());
    assert!(memory.snapshot().installation_id.is_empty());
    let updated = memory
        .set(TelemetryPreferences {
            enabled: false,
            endpoint: String::new(),
            api_key: API_KEY.to_owned(),
            installation_id: String::new(),
        })
        .unwrap();
    assert_eq!(updated.api_key, API_KEY);

    let dir = TempDir::new("blocked");
    let blocker = dir.path.join("arquivo");
    fs::write(&blocker, "x").unwrap();
    let blocked_path = blocker.join("telemetry.json");
    let store = TelemetryPreferencesStore::at(&blocked_path);
    let before = store.snapshot();
    let error = store
        .set(TelemetryPreferences {
            enabled: false,
            endpoint: String::new(),
            api_key: API_KEY.to_owned(),
            installation_id: "123e4567-e89b-42d3-a456-426614174000".to_owned(),
        })
        .unwrap_err();
    assert_eq!(error, MSG_SAVE_PREFERENCES_FAILED);
    assert_eq!(store.snapshot(), before);
}
