//! Testes co-localizados do logger: lógica pura de redação, rotação, formatação e escrita.
//! Não dependem de `%APPDATA%` nem da thread global de escrita.

use super::*;
use std::sync::atomic::{AtomicU32, Ordering};

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-logger-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

#[test]
fn formata_linha_no_padrao_iso_nivel_escopo_mensagem() {
    let now = UNIX_EPOCH + Duration::from_millis(1_794_573_296_789);
    let line = format_log_line(LogLevel::Info, "games", "Jogo iniciado", now);
    // 1_794_573_296.789 s = 2026-11-13T12:34:56.789Z (verificado pela suíte).
    assert_eq!(
        line,
        "[2026-11-13T12:34:56.789Z] [INFO] [games] Jogo iniciado"
    );
}

#[test]
fn formato_de_epoch_e_zero() {
    assert_eq!(
        format_log_line(LogLevel::Debug, "boot", "inicio", UNIX_EPOCH),
        "[1970-01-01T00:00:00.000Z] [DEBUG] [boot] inicio"
    );
}

#[test]
fn coloca_nivel_em_maiusculas() {
    assert!(format_log_line(LogLevel::Warn, "store", "aviso", UNIX_EPOCH).contains("[WARN]"));
    assert!(format_log_line(LogLevel::Error, "store", "falha", UNIX_EPOCH).contains("[ERROR]"));
    assert!(format_log_line(LogLevel::Debug, "store", "dbg", UNIX_EPOCH).contains("[DEBUG]"));
}

#[test]
fn nivel_minimo_padrao_e_info_e_debug_so_por_env() {
    assert_eq!(min_level_from_raw(None), LogLevel::Info);
    assert_eq!(min_level_from_raw(Some("")), LogLevel::Info);
    assert_eq!(min_level_from_raw(Some("invalido")), LogLevel::Info);
    assert_eq!(min_level_from_raw(Some("debug")), LogLevel::Debug);
    assert_eq!(min_level_from_raw(Some(" DEBUG ")), LogLevel::Debug);
    assert_eq!(min_level_from_raw(Some("warn")), LogLevel::Warn);
    assert_eq!(min_level_from_raw(Some("error")), LogLevel::Error);
}

#[test]
fn caminho_padrao_usa_appdata_kolnd_hub_logs() {
    let appdata = Path::new(r"C:\Users\exemplo\AppData\Roaming");
    assert_eq!(
        log_path_in(appdata),
        PathBuf::from(r"C:\Users\exemplo\AppData\Roaming")
            .join("kolnd-hub")
            .join("logs")
            .join("kolnd-hub.log")
    );
}

#[test]
fn nao_rotaciona_abaixo_do_limite() {
    let dir = temp_dir("rotate-below");
    let log_path = dir.join("kolnd-hub.log");
    fs::write(&log_path, "x".repeat(99)).unwrap();
    rotate_if_needed(&log_path, 100, 2);
    assert_eq!(fs::read_to_string(&log_path).unwrap(), "x".repeat(99));
    assert_eq!(fs::metadata(&log_path).unwrap().len(), 99);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rotaciona_exatamente_no_limite() {
    let dir = temp_dir("rotate-exact");
    let log_path = dir.join("kolnd-hub.log");
    fs::write(&log_path, "y".repeat(100)).unwrap();
    rotate_if_needed(&log_path, 100, 2);
    assert!(!log_path.exists());
    assert_eq!(
        fs::read_to_string(dir.join("kolnd-hub.1.log")).unwrap(),
        "y".repeat(100)
    );
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn mantem_no_maximo_tres_arquivos_e_descarta_o_mais_antigo() {
    let dir = temp_dir("rotate-max");
    let log_path = dir.join("kolnd-hub.log");
    fs::write(&log_path, "atual").unwrap();
    fs::write(dir.join("kolnd-hub.1.log"), "anterior-1").unwrap();
    fs::write(dir.join("kolnd-hub.2.log"), "anterior-2").unwrap();
    rotate_if_needed(&log_path, 1, 2);
    assert_eq!(
        fs::read_to_string(dir.join("kolnd-hub.1.log")).unwrap(),
        "atual"
    );
    assert_eq!(
        fs::read_to_string(dir.join("kolnd-hub.2.log")).unwrap(),
        "anterior-1"
    );
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rotacoes_sucessivas_mantem_no_maximo_tres_arquivos() {
    let dir = temp_dir("rotate-successive");
    let log_path = dir.join("kolnd-hub.log");
    for i in 0..5 {
        fs::write(&log_path, format!("conteudo-{i}")).unwrap();
        rotate_if_needed(&log_path, 1, 2);
    }
    let count = fs::read_dir(&dir).unwrap().count();
    assert!(count <= 3, "esperava <= 3 arquivos, achei {count}");
    assert_eq!(
        fs::read_to_string(dir.join("kolnd-hub.1.log")).unwrap(),
        "conteudo-4"
    );
    assert_eq!(
        fs::read_to_string(dir.join("kolnd-hub.2.log")).unwrap(),
        "conteudo-3"
    );
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn ignora_arquivo_de_log_inexistente() {
    let dir = temp_dir("rotate-missing");
    rotate_if_needed(&dir.join("nao-existe.log"), 0, 2);
    assert!(!dir.join("nao-existe.log").exists());
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn redacao_nao_mascara_nada_em_debug() {
    assert_eq!(
        redact_for_level(LogLevel::Debug, r#"command="a.exe /p x""#),
        r#"command="a.exe /p x""#
    );
    assert_eq!(
        redact_for_level(LogLevel::Debug, "token=abc123"),
        "token=abc123"
    );
}

#[test]
fn redacao_mascara_command_e_argv_em_info() {
    let masked = redact_for_level(LogLevel::Info, r#"launch command="foo.exe --x 1" fim"#);
    assert!(!masked.contains("foo.exe"));
    assert!(masked.contains("[redigido]"));
    let masked = redact_for_level(LogLevel::Info, r#"argv=["a.exe","--y"] ok"#);
    assert!(!masked.contains("a.exe"));
    assert!(masked.replace("[redigido]", "").contains(" ok"));
    // Mesmo comportamento da regex do Electron: token sem aspas para no primeiro espaço.
    let masked = redact_for_level(LogLevel::Warn, "cmd=bar.exe /silent");
    assert_eq!(masked, "cmd=[redigido] /silent");
}

#[test]
fn redacao_mascara_segredos_key_value_em_warn() {
    assert_eq!(
        redact_for_level(LogLevel::Warn, "falhou token=abc123 aqui"),
        "falhou token=[redigido] aqui"
    );
    assert_eq!(
        redact_for_level(LogLevel::Info, "api_key: \"segredo\" ok"),
        "api_key: [redigido] ok"
    );
    assert_eq!(
        redact_for_level(LogLevel::Error, "password = hunter2"),
        "password = [redigido]"
    );
    assert_eq!(
        redact_for_level(LogLevel::Info, "senha='minha-senha'"),
        "senha=[redigido]"
    );
}

#[test]
fn redacao_preserva_mensagens_comuns_sem_comandos() {
    let msg = r"Jogo iniciado: Rafa (C:\Games\rafa.exe)";
    assert_eq!(redact_for_level(LogLevel::Info, msg), msg);
    let msg = "Nada sensivel aqui: 42 itens carregados";
    assert_eq!(redact_for_level(LogLevel::Info, msg), msg);
}

#[test]
fn redacao_preserva_texto_com_acentos_e_utf8() {
    let msg = "ação concluída: config=ok — segredo token=xyz ação";
    let masked = redact_for_level(LogLevel::Info, msg);
    assert!(masked.contains("ação concluída"));
    assert!(masked.contains("ação"));
    assert!(!masked.contains("xyz"));
}

#[test]
fn append_line_cria_pasta_e_grava_linha() {
    let dir = temp_dir("append-ok");
    let log_path = dir.join("logs").join("kolnd-hub.log");
    append_line(&log_path, "linha 1", DEFAULT_MAX_BYTES, DEFAULT_KEEP).unwrap();
    append_line(&log_path, "linha 2", DEFAULT_MAX_BYTES, DEFAULT_KEEP).unwrap();
    assert_eq!(fs::read_to_string(&log_path).unwrap(), "linha 1\nlinha 2\n");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn append_line_rotaciona_antes_de_gravar() {
    let dir = temp_dir("append-rotate");
    let log_path = dir.join("kolnd-hub.log");
    fs::write(&log_path, "a".repeat(10)).unwrap();
    append_line(&log_path, "nova", 10, 2).unwrap();
    assert_eq!(fs::read_to_string(&log_path).unwrap(), "nova\n");
    assert_eq!(
        fs::read_to_string(dir.join("kolnd-hub.1.log")).unwrap(),
        "a".repeat(10)
    );
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn falha_de_disco_retorna_erro_sem_panico() {
    // Um ARQUIVO no meio do caminho força `create_dir_all` a falhar.
    let dir = temp_dir("append-fail");
    let blocker = dir.join("bloco");
    fs::write(&blocker, "nao e pasta").unwrap();
    let log_path = blocker.join("sub").join("kolnd-hub.log");
    let result = append_line(&log_path, "linha", DEFAULT_MAX_BYTES, DEFAULT_KEEP);
    assert!(result.is_err());
    let _ = fs::remove_dir_all(&dir);
}
