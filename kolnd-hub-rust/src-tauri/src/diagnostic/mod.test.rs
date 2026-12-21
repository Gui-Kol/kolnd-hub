use super::*;
use crate::store_schema::Config;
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
            "kolnd-diagnostic-test-{tag}-{}-{seq}",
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

#[test]
fn redact_secrets_mascara_rotulos_e_preserva_prefixo() {
    let text = "token=abc123 password: 'duas palavras' apiKey: \"segredo\" authorization: Bearer abc.def.ghi chave: 12345678 senha: curta";
    let redacted = redact_secrets(text);
    assert!(!redacted.contains("abc123"));
    assert!(!redacted.contains("duas palavras"));
    assert!(!redacted.contains("segredo"));
    assert!(!redacted.contains("abc.def.ghi"));
    assert!(!redacted.contains("12345678"));
    assert!(!redacted.contains("curta"));
    assert!(redacted.contains("token=[redigido]"));
    assert!(redacted.contains("password: [redigido]"));
    assert!(redacted.contains("apiKey: [redigido]"));
    assert!(redacted.contains("authorization: Bearer [redigido]"));
    assert!(redacted.contains("chave: [redigido]"));
    assert!(redacted.contains("senha: [redigido]"));
    // Idempotente: redigir de novo não altera o marcador.
    assert_eq!(redact_secrets(&redacted), redacted);
}

#[test]
fn redact_secrets_ignora_texto_sem_padrao_e_nao_panica() {
    assert_eq!(redact_secrets(""), "");
    let plain = "linha normal sem segredo; tokenization ok, meu token sem valor";
    assert_eq!(redact_secrets(plain), plain);
    let unicode = "ação 😀 token=secreto";
    let redacted = redact_secrets(unicode);
    assert!(redacted.contains("ação 😀"));
    assert!(!redacted.contains("secreto"));
    assert!(redacted.ends_with("[redigido]"));
}

#[test]
fn read_tail_le_apenas_o_final_e_tolera_ausentes() {
    let dir = TempDir::new("tail");
    let missing = dir.path.join("ausente.log");
    assert_eq!(read_tail(&missing, 10, 1024), "");
    assert_eq!(read_tail(&dir.path, 10, 1024), "");

    let file = dir.path.join("app.log");
    fs::write(&file, "linha1\r\nlinha2\nlinha3\nlinha4").unwrap();
    assert_eq!(read_tail(&file, 2, 1024), "linha3\nlinha4");
    assert_eq!(
        read_tail(&file, 10, 1024),
        "linha1\r\nlinha2\nlinha3\nlinha4"
    );
    assert_eq!(read_tail(&file, 0, 1024), "");

    // Início no meio de uma linha: o fragmento inicial é descartado.
    fs::write(&file, "0123456789\nabc\ndef").unwrap();
    assert_eq!(read_tail(&file, 10, 9), "abc\ndef");

    fs::write(&file, "").unwrap();
    assert_eq!(read_tail(&file, 10, 1024), "");
}

#[test]
fn log_section_trata_ausente_vazio_e_conteudo() {
    let dir = TempDir::new("section");
    let missing = dir.path.join("nao-existe.log");
    let section = log_section_from_path("kolnd-hub.log", Some(&missing));
    assert_eq!(section.label, "kolnd-hub.log");
    assert_eq!(section.tail, LogTail::Missing);

    let section = log_section_from_path("kolnd-hub.log", None);
    assert_eq!(section.tail, LogTail::Missing);

    let empty = dir.path.join("vazio.log");
    fs::write(&empty, "").unwrap();
    let section = log_section_from_path("vazio.log", Some(&empty));
    assert_eq!(section.tail, LogTail::Empty);

    let file = dir.path.join("cheio.log");
    fs::write(&file, "a\nb\nc\n").unwrap();
    let section = log_section_from_path("cheio.log", Some(&file));
    assert_eq!(section.tail, LogTail::Lines("a\nb\nc".to_owned()));
}

#[test]
fn store_summary_mostra_apenas_contagens_e_quebras() {
    let config = Config::from_value(&json!({
        "apps": [
            { "id": "app-1", "command": "C:\\Segredo\\app.exe", "category": "dev" },
            { "id": "app-2", "command": "x", "category": "custom-tools" }
        ],
        "sections": [{ "id": "custom-1", "name": "Ferramentas", "icon": "layers" }],
        "startupImportance": {
            "app-1": "critico",
            "app-2": "recomendado",
            "app-3": "opcional",
            "app-4": "inutil"
        },
        "games": [
            {
                "id": "g1",
                "name": "Jogo Muito Secreto",
                "exePath": "C:\\Games\\Secreto.exe",
                "origin": "custom",
                "addedAt": "2026-12-16T00:00:00.000Z"
            }
        ]
    }));
    let lines = collect_store_summary(&config);
    let text = lines.join("\n");
    assert!(text.contains("Apps configurados: 2"));
    assert!(text.contains("Jogos na biblioteca: 1"));
    assert!(text.contains("Seções personalizadas: 1"));
    assert!(text.contains("Importâncias configuradas: 4"));
    assert!(text.contains("critico: 1, recomendado: 1, opcional: 1, inutil: 1"));
    assert!(!text.contains("Segredo"));
    assert!(!text.contains("Secreto"));
    assert!(!text.contains("app-1"));

    let empty = collect_store_summary(&Config::default());
    let text = empty.join("\n");
    assert!(text.contains("Importâncias configuradas: 0"));
    assert!(!text.contains("critico:"));
}

#[test]
fn system_info_nao_expande_caminhos_pessoais() {
    let lines = collect_system_info("1.5.0", "10.0.22631", "x86_64");
    let text = lines.join("\n");
    assert!(text.contains("Versão do app: 1.5.0"));
    assert!(text.contains("Windows: 10.0.22631"));
    assert!(text.contains("Arquitetura: x86_64"));
    assert!(text.contains("%APPDATA%\\kolnd-hub"));
    assert!(text.contains("Backend: Tauri 2"));
}

#[test]
fn render_report_inclui_secoes_logs_e_redige_segredos() {
    let sections = vec![
        LogSection {
            label: "kolnd-hub.log".to_owned(),
            tail: LogTail::Lines("linha ok\ntoken: SEGREDO-123".to_owned()),
        },
        LogSection {
            label: "absolem.log".to_owned(),
            tail: LogTail::Missing,
        },
        LogSection {
            label: "vazio.log".to_owned(),
            tail: LogTail::Empty,
        },
    ];
    let report = render_report(
        "1.5.0",
        "2026-12-18T12:00:00.000Z",
        &["Versão do app: 1.5.0".to_owned()],
        &["Apps configurados: 0".to_owned()],
        &sections,
    );
    assert!(report.starts_with("Kolnd Hub 1.5.0 — Diagnóstico"));
    assert!(report.contains("Gerado em: 2026-12-18T12:00:00.000Z"));
    assert!(report.contains("## Sistema"));
    assert!(report.contains("## Store (contagens e metadados)"));
    assert!(report.contains("## Logs (últimas 200 linhas)"));
    assert!(report.contains("### kolnd-hub.log"));
    assert!(report.contains("linha ok"));
    assert!(report.contains("token: [redigido]"));
    assert!(!report.contains("SEGREDO-123"));
    assert!(report.contains("(absolem.log ausente)"));
    assert!(report.contains("(arquivo vazio)"));
    assert!(report.contains("## Aviso"));
    assert!(report.contains("Revise antes de colar em um ticket público."));
}

#[test]
fn build_diagnostic_report_de_producao_monta_relatorio_completo() {
    let report = build_diagnostic_report(&Config::default());
    assert!(report.contains(env!("CARGO_PKG_VERSION")));
    assert!(report.contains("## Sistema"));
    assert!(report.contains("Windows:"));
    assert!(report.contains("Apps configurados: 0"));
    assert!(report.contains("## Logs (últimas 200 linhas)"));
    assert!(report.contains("### kolnd-hub.log"));
    assert!(report.contains("### absolem.log"));
    assert!(report.contains("## Aviso"));
}

#[test]
fn windows_version_e_logs_padrao_nao_panicam() {
    let version = windows_version_string();
    assert!(!version.is_empty());
    let paths = default_log_paths();
    assert_eq!(paths.len(), 2);
    assert_eq!(paths[0].0, HUB_LOG_FILE);
    let sections = default_log_sections();
    assert_eq!(sections.len(), 2);
}
