//! Testes co-localizados do histórico em disco do Kolnd-IA (Task 24).

use super::*;
use crate::kolnd_ia::bridge::{KolndIaLogEntry, KolndIaLogLevel};
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

fn unique_temp_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "kolnd-ia-history-test-{}-{}-{}",
        std::process::id(),
        tag,
        nanos
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário de teste");
    dir
}

fn entry(level: KolndIaLogLevel, message: &str) -> KolndIaLogEntry {
    KolndIaLogEntry {
        timestamp: "2026-12-16T12:00:00.000Z".to_owned(),
        level,
        message: message.to_owned(),
    }
}

fn history_files_in(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| {
                    path.file_name()
                        .and_then(|name| name.to_str())
                        .is_some_and(is_history_file_name)
                })
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    files
}

#[test]
fn diretorio_e_caminho_do_arquivo_diario() {
    let root = Path::new(r"C:\Users\Teste\AppData\Roaming");
    let dir = history_dir_in(root);
    assert_eq!(dir, root.join("kolnd-hub").join("kolnd-ia").join("logs"));
    let file = history_file_path(&dir, "2026-12-16");
    assert_eq!(
        file.file_name().and_then(|name| name.to_str()),
        Some("kolnd-ia-2026-12-16.log")
    );
    assert_eq!(
        default_history_dir().map(|path| path.ends_with("logs")),
        std::env::var_os("APPDATA").map(|_| true)
    );
}

#[test]
fn nomes_de_arquivo_do_historico_sao_reconhecidos_com_seguranca() {
    assert!(is_history_file_name("kolnd-ia-2026-12-16.log"));
    assert!(is_history_file_name("kolnd-ia-2026-12-16.1.log"));
    assert!(is_history_file_name("kolnd-ia-2026-12-16.12.log"));
    assert!(!is_history_file_name("kolnd-ia-2026-12-16.txt"));
    assert!(!is_history_file_name("kolnd-ia-2026-13-40.log"));
    assert!(!is_history_file_name("kolnd-ia-2026-12-16.x.log"));
    assert!(!is_history_file_name("kolnd-ia-2026-12-16..log"));
    assert!(!is_history_file_name("usage-2026-12-16.jsonl"));
    assert!(!is_history_file_name("outro.log"));
}

#[test]
fn formatacao_de_sistema_e_saida_sanitiza_ansi_e_controles() {
    let line = format_system_history_line(&entry(
        KolndIaLogLevel::Warn,
        "Aviso\ncom quebra\te controle\u{0007}",
    ));
    assert_eq!(
        line,
        "[2026-12-16T12:00:00.000Z] [WARN] [kolnd-ia] Aviso com quebra e controle"
    );

    let line = format_system_history_line(&entry(KolndIaLogLevel::Error, "falhou"));
    assert!(line.contains("[ERROR]"));
    let line = format_system_history_line(&entry(KolndIaLogLevel::Info, "ok"));
    assert!(line.contains("[INFO]"));

    assert_eq!(
        sanitize_output_text("\u{1b}[31mvermelho\u{1b}[0m\r\nlinha 2"),
        "vermelho  linha 2"
    );
    assert_eq!(
        sanitize_output_text("antes\u{1b}]0;titulo\u{0007}depois"),
        "antesdepois"
    );
    assert_eq!(sanitize_output_text("\u{1b}[2J\u{1b}[H"), "");
    assert_eq!(sanitize_output_text("   \r\n\t  "), "");

    assert_eq!(
        format_output_history_line("2026-12-16T12:00:01.000Z", "olá\u{1b}[0m mundo"),
        Some("[2026-12-16T12:00:01.000Z] [OUTPUT] [kolnd-ia] olá mundo".to_owned())
    );
    assert_eq!(
        format_output_history_line("2026-12-16T12:00:01.000Z", "\u{1b}[0m"),
        None
    );
}

#[test]
fn sanitizacao_limita_tamanho_e_preserva_utf8() {
    let long = "á".repeat(HISTORY_MAX_OUTPUT_CHARS + 10);
    let clean = sanitize_output_text(&long);
    assert_eq!(clean.chars().count(), HISTORY_MAX_OUTPUT_CHARS);
    assert!(clean.ends_with('…'));
    assert!(std::str::from_utf8(clean.as_bytes()).is_ok());
}

#[test]
fn anexa_linhas_e_separa_por_dia_local() {
    let root = unique_temp_dir("dia");
    let dir = root.join("logs");

    append_history_line_in(&dir, "2026-12-16", "[INFO] primeiro", 1_000, 2).unwrap();
    append_history_line_in(&dir, "2026-12-16", "[INFO] segundo", 1_000, 2).unwrap();
    append_history_line_in(&dir, "2026-12-17", "[INFO] outro dia", 1_000, 2).unwrap();

    let day_one = history_file_path(&dir, "2026-12-16");
    let day_two = history_file_path(&dir, "2026-12-17");
    let content_one = fs::read_to_string(&day_one).unwrap();
    assert_eq!(content_one, "[INFO] primeiro\n[INFO] segundo\n");
    let content_two = fs::read_to_string(&day_two).unwrap();
    assert_eq!(content_two, "[INFO] outro dia\n");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn rejeita_chave_de_dia_invalida_sem_criar_caminho() {
    let root = unique_temp_dir("invalido");
    let dir = root.join("logs");
    let err = append_history_line_in(&dir, "../../fora", "x", 1_000, 2).unwrap_err();
    assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
    assert!(!dir.exists());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn rotacao_por_tamanho_mantem_backups_e_descarta_o_mais_antigo() {
    let root = unique_temp_dir("rotacao");
    let dir = root.join("logs");
    let day = "2026-12-16";
    // Cada linha "X12345678" = 9 bytes + '\n' = 10 bytes; máximo 10 bytes.
    let line_a = "A12345678";
    let line_b = "B12345678";
    let line_c = "C12345678";
    let line_d = "D12345678";

    for line in [line_a, line_b, line_c, line_d] {
        append_history_line_in(&dir, day, line, 10, 2).unwrap();
    }

    let active = history_file_path(&dir, day);
    let backup_one = dir.join("kolnd-ia-2026-12-16.1.log");
    let backup_two = dir.join("kolnd-ia-2026-12-16.2.log");
    assert_eq!(fs::read_to_string(&active).unwrap(), format!("{line_d}\n"));
    assert_eq!(
        fs::read_to_string(&backup_one).unwrap(),
        format!("{line_c}\n")
    );
    assert_eq!(
        fs::read_to_string(&backup_two).unwrap(),
        format!("{line_b}\n")
    );
    // A linha mais antiga (A) foi descartada (keep = 2).
    assert!(!fs::read_to_string(&backup_two).unwrap().contains(line_a));

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn rotacao_com_keep_zero_descarta_o_arquivo_antigo() {
    let root = unique_temp_dir("keep-zero");
    let dir = root.join("logs");
    let day = "2026-12-16";
    append_history_line_in(&dir, day, "PRIMEIRA", 5, 0).unwrap();
    append_history_line_in(&dir, day, "SEGUNDA", 5, 0).unwrap();
    let active = history_file_path(&dir, day);
    assert_eq!(fs::read_to_string(&active).unwrap(), "SEGUNDA\n");
    assert!(!dir.join("kolnd-ia-2026-12-16.1.log").exists());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn registro_assincrono_grava_logs_de_sistema_e_saida_apos_flush() {
    let root = unique_temp_dir("assincrono");
    let dir = root.join("logs");
    let history = KolndIaHistory::with_config(Some(dir.clone()), 1_000, 2, 10);

    history.record_system(&entry(KolndIaLogLevel::Info, "Iniciando terminal."));
    history.record_output("Windows PowerShell\r\n\u{1b}[32mpronto\u{1b}[0m");
    history.record_output("\u{1b}[0m"); // só escape: ignorado
    history.flush();

    let files = history_files_in(&dir);
    assert_eq!(files.len(), 1, "arquivo diário único: {files:?}");
    let content = fs::read_to_string(&files[0]).unwrap();
    assert!(content.contains("[INFO] [kolnd-ia] Iniciando terminal."));
    assert!(content.contains("[OUTPUT] [kolnd-ia] Windows PowerShell  pronto"));
    assert!(!content.contains('\u{1b}'));

    let recent = history.recent();
    assert_eq!(recent.len(), 2);
    assert_eq!(recent[0].kind, HistoryRecordKind::System);
    assert_eq!(recent[0].level, Some(KolndIaLogLevel::Info));
    assert_eq!(recent[1].kind, HistoryRecordKind::Output);
    assert_eq!(recent[1].level, None);
    assert_eq!(recent[1].message, "Windows PowerShell  pronto");

    // A fila assíncrona continua utilizável depois do flush.
    history.record_output("segunda linha");
    history.flush();
    let content = fs::read_to_string(&files[0]).unwrap();
    assert!(content.contains("[OUTPUT] [kolnd-ia] segunda linha"));

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn ring_buffer_em_memoria_mantem_apenas_as_entradas_recentes() {
    let history = KolndIaHistory::with_config(None, 1_000, 2, 2);
    history.record_system(&entry(KolndIaLogLevel::Info, "um"));
    history.record_system(&entry(KolndIaLogLevel::Info, "dois"));
    history.record_output("três");
    // Histórico sem diretório não faz I/O e flush é no-op.
    history.flush();

    assert_eq!(history.dir(), None);
    assert_eq!(history.ring_len(), 2);
    let recent = history.recent();
    let messages: Vec<&str> = recent
        .iter()
        .map(|record| record.message.as_str())
        .collect();
    assert_eq!(messages, vec!["dois", "três"]);
}

#[test]
fn falha_de_disco_nao_panica_e_mantem_o_ring() {
    let root = unique_temp_dir("falha");
    // Um caminho de arquivo comum no lugar do diretório força erro de I/O.
    let blocker = root.join("bloqueado");
    fs::write(&blocker, b"nao sou diretorio").unwrap();
    let history = KolndIaHistory::with_config(Some(blocker), 1_000, 2, 10);
    history.record_system(&entry(KolndIaLogLevel::Info, "ainda registrado"));
    history.record_output("saida");
    history.flush();
    assert_eq!(history.ring_len(), 2);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn history_record_serializa_em_camel_case() {
    let system = HistoryRecord {
        timestamp: "2026-12-16T12:00:00.000Z".to_owned(),
        kind: HistoryRecordKind::System,
        level: Some(KolndIaLogLevel::Warn),
        message: "aviso".to_owned(),
    };
    assert_eq!(
        serde_json::to_value(&system).unwrap(),
        serde_json::json!({
            "timestamp": "2026-12-16T12:00:00.000Z",
            "kind": "system",
            "level": "warn",
            "message": "aviso"
        })
    );
    let output = HistoryRecord {
        timestamp: "2026-12-16T12:00:01.000Z".to_owned(),
        kind: HistoryRecordKind::Output,
        level: None,
        message: "saida".to_owned(),
    };
    let value = serde_json::to_value(&output).unwrap();
    assert_eq!(value["kind"], "output");
    assert!(value.get("level").is_none());
}
