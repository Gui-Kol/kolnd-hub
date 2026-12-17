//! Testes co-localizados do módulo de desinstalação (tipos, confirmação e log).

use super::*;
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-uninstall-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

#[test]
fn confirmacao_ignora_caixa_e_espacos_nas_pontas() {
    assert!(matches_confirmation_phrase("KLOUD_GAMES", "KLOUD_GAMES"));
    assert!(matches_confirmation_phrase("kloud_games", "KLOUD_GAMES"));
    assert!(matches_confirmation_phrase(
        "  KlOuD_GaMeS  ",
        "KLOUD_GAMES"
    ));
    assert!(matches_confirmation_phrase("kolnd hub", "Kolnd Hub"));
    assert!(matches_confirmation_phrase("  KOLND HUB ", "Kolnd Hub"));
    assert!(!matches_confirmation_phrase("Kolnd", "Kolnd Hub"));
    assert!(!matches_confirmation_phrase("KLOUD_GAMES", "Kolnd Hub"));
    assert!(!matches_confirmation_phrase("", "Kolnd Hub"));
}

#[test]
fn validate_confirmation_phrase_nao_ecoa_valor_cru() {
    assert!(validate_confirmation_phrase(
        &json!("KLOUD_GAMES"),
        "confirmation",
        KLOUD_CONFIRMATION_PHRASE
    )
    .is_ok());
    let error = validate_confirmation_phrase(
        &json!("segredo-123"),
        "confirmation",
        HUB_CONFIRMATION_PHRASE,
    )
    .unwrap_err();
    assert_eq!(error.field, "confirmation");
    assert_eq!(error.failure, ValidationFailure::InvalidFormat);
    assert!(error.message.contains("Kolnd Hub"));
    assert!(!error.message.contains("segredo-123"));

    let type_error =
        validate_confirmation_phrase(&json!(42), "confirmation", "Kolnd Hub").unwrap_err();
    assert_eq!(type_error.failure, ValidationFailure::InvalidType);
    assert_eq!(
        validate_confirmation_phrase(&Value::Null, "confirmation", "Kolnd Hub")
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn progresso_serializa_no_contrato_camel_case_e_limita_100() {
    let event = UninstallProgress::new(
        "kloud",
        ProgressStatus::Running,
        140,
        Some("Desinstalando…"),
    );
    assert_eq!(event.progress, 100);
    assert_eq!(
        serde_json::to_value(&event).unwrap(),
        json!({
            "stepId": "kloud",
            "status": "running",
            "progress": 100,
            "message": "Desinstalando…"
        })
    );
    let done = UninstallProgress::new("done", ProgressStatus::Done, 100, None);
    assert_eq!(
        serde_json::to_value(&done).unwrap(),
        json!({ "stepId": "done", "status": "done", "progress": 100 })
    );
    assert_eq!(
        serde_json::to_value(ProgressStatus::Error).unwrap(),
        json!("error")
    );
}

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
fn emit_progress_envia_evento_normalizado_ao_sink() {
    let mut sink = RecordingSink {
        progress: Vec::new(),
        logs: Vec::new(),
    };
    emit_progress(
        &mut sink,
        "spawn",
        ProgressStatus::Error,
        250,
        Some("falhou"),
    );
    sink.log("linha");
    assert_eq!(sink.progress.len(), 1);
    assert_eq!(sink.progress[0].step_id, "spawn");
    assert_eq!(sink.progress[0].progress, 100);
    assert_eq!(sink.progress[0].status, ProgressStatus::Error);
    assert_eq!(sink.progress[0].message.as_deref(), Some("falhou"));
    assert_eq!(sink.logs, vec!["linha".to_owned()]);
}

#[test]
fn caminhos_de_dados_e_logs_ficam_em_appdata() {
    let appdata = Path::new("C:\\Users\\Exemplo\\AppData\\Roaming");
    assert_eq!(kolnd_hub_data_dir_in(appdata), appdata.join("kolnd-hub"));
    assert_eq!(absolem_data_dir_in(appdata), appdata.join("absolem"));
    assert_eq!(
        hub_logs_dir_in(appdata),
        appdata.join("kolnd-hub").join("logs")
    );
    assert_eq!(
        kloud_uninstall_log_path_in(appdata),
        appdata
            .join("kolnd-hub")
            .join("logs")
            .join(KLOUD_UNINSTALL_LOG_FILE)
    );
}

#[test]
fn append_uninstall_log_cria_pasta_e_acrescenta_linhas() {
    let dir = temp_dir("log");
    let path = dir
        .join("kolnd-hub")
        .join("logs")
        .join("kloud-games-uninstall.log");
    assert!(!path.exists());
    assert!(append_uninstall_log_in(&path, "primeira linha"));
    assert!(append_uninstall_log_in(&path, "segunda linha"));
    let content = fs::read_to_string(&path).unwrap();
    assert!(content.contains("primeira linha"));
    assert!(content.contains("segunda linha"));
    assert_eq!(content.lines().count(), 2);
    assert!(content.lines().all(|line| line.starts_with('[')));
}

#[test]
fn erros_de_wipe_formatam_item_e_motivo() {
    let error = HubWipeItemError {
        item: "config.json".to_owned(),
        error: "acesso negado".to_owned(),
    };
    assert_eq!(error.to_string(), "config.json: acesso negado");
    let result = HubWipeResult {
        inventory: vec!["a".to_owned()],
        deleted: vec!["a".to_owned()],
        errors: Vec::new(),
    };
    assert_eq!(
        serde_json::to_value(&result).unwrap(),
        json!({ "inventory": ["a"], "deleted": ["a"], "errors": [] })
    );
}
