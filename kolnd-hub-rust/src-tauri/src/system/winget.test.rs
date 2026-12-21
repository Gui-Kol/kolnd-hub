use super::*;
use serde_json::json;

const SAMPLE: &str = "\r\nName                                       Id                                      Version      Available    Source\r\n--------------------------------------------------------------------------------------------------------------\r\n7-Zip                                      7zip.7zip                               23.01        24.09        winget\r\nMozilla Firefox                            Mozilla.Firefox                         120.0.1      121.0        winget\r\n\r\n2 upgrades available.\r\n";

#[test]
fn parse_upgrade_table_le_colunas() {
    let items = parse_upgrade_table(SAMPLE).unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(
        items[0],
        WingetUpgrade {
            name: "7-Zip".to_owned(),
            id: "7zip.7zip".to_owned(),
            current_version: "23.01".to_owned(),
            available_version: "24.09".to_owned(),
        }
    );
    assert_eq!(items[1].id, "Mozilla.Firefox");
    assert_eq!(items[1].available_version, "121.0");
}

#[test]
fn parse_upgrade_table_sem_atualizacoes_devolve_lista_vazia() {
    let text = "Name   Id   Version   Available   Source\r\n--------------------------------------------\r\nNo installed package found matching input criteria.\r\n";
    let items = parse_upgrade_table(text).unwrap();
    assert!(items.is_empty());
}

#[test]
fn parse_upgrade_table_sem_tabela_vira_erro() {
    assert!(parse_upgrade_table("saida qualquer\nsem tabela").is_err());
    assert!(parse_upgrade_table("").is_err());
}

#[test]
fn strip_ansi_remove_cores_e_progresso() {
    let raw = "\u{1b}[32m7-Zip\u{1b}[0m liberado 25,5%\r\u{1b}[2K 75 %  concluido";
    let clean = strip_ansi(raw);
    assert!(clean.contains("7-Zip liberado"));
    assert!(!clean.contains('\u{1b}'));
    assert_eq!(parse_progress_percent(raw), Some(75));
    assert_eq!(parse_progress_percent("nada de progresso"), None);
    assert_eq!(parse_progress_percent("150%"), Some(100));
    assert_eq!(parse_progress_percent(""), None);
}

#[test]
fn last_lines_limita_linhas_e_caracteres() {
    let text = "a\nb\nc\nd";
    assert_eq!(last_lines(text, 2), "c\nd");
    let huge = "x".repeat(5000);
    assert_eq!(last_lines(&huge, 5).chars().count(), UPGRADE_LOG_MAX_CHARS);
}

#[test]
fn winget_id_rule_valida_allowlist() {
    let rule = WingetIdRule;
    assert_eq!(
        rule.validate(&json!("Microsoft.VisualStudioCode")).unwrap(),
        "Microsoft.VisualStudioCode"
    );
    assert_eq!(rule.validate(&json!("7zip.7zip")).unwrap(), "7zip.7zip");
    assert_eq!(
        rule.validate(&json!("  Gyan.FFmpeg  ")).unwrap(),
        "Gyan.FFmpeg"
    );
    assert!(rule.validate(&json!("")).is_err());
    assert!(rule.validate(&json!(null)).is_err());
    assert!(rule.validate(&json!("app; calc")).is_err());
    assert!(rule.validate(&json!("a&b")).is_err());
    assert!(rule.validate(&json!("x".repeat(129))).is_err());
    assert!(rule.validate(&json!("nome.com/barra")).is_err());
}

#[test]
fn validate_upgrade_payload_exige_objeto_com_apenas_id() {
    assert_eq!(
        validate_upgrade_payload(&json!({ "id": "7zip.7zip" })).unwrap(),
        "7zip.7zip"
    );
    assert!(validate_upgrade_payload(&json!({})).is_err());
    assert!(validate_upgrade_payload(&json!({ "id": "7zip.7zip", "extra": 1 })).is_err());
    assert!(validate_upgrade_payload(&json!([1, 2])).is_err());
    assert!(validate_upgrade_payload(&json!({ "id": "id com espaco" })).is_err());
}

#[test]
fn cancelar_sem_upgrade_em_andamento_devolve_erro() {
    let state = WingetState::new();
    let result = cancel_upgrade(&state);
    assert!(!result.ok);
    assert!(result.error.is_some());
}

#[test]
fn upgrade_one_recusa_reentrancia() {
    let state = WingetState::new();
    state.running.store(true, Ordering::Release);
    let result = upgrade_one(&state, "7zip.7zip");
    assert!(!result.ok);
    assert_eq!(
        result.error.as_deref(),
        Some("Já existe uma atualização em andamento.")
    );
}

const SAMPLE_PT_BR: &str = "\r\nNome                                ID                         Versão               Disponível           Origem\r\n---------------------------------------------------------------------------------------------------------------\r\nAntigravity 2.39.0                  Google.Antigravity         2.39.0               2.41.1               winget\r\nCPUID CPU-Z 3.02                    CPUID.CPU-Z                3.02                 3.02.1               winget\r\nDocker Desktop                      Docker.DockerDesktop       4.97.0               4.103.0              winget\r\n\r\n16 atualizações disponíveis.\r\n1 pacotes têm números de versão que não podem ser determinados. Use --include-unknown para ver todos os resultados.\r\n";

#[test]
fn parse_upgrade_table_aceita_cabecalho_pt_br_real() {
    let items = parse_upgrade_table(SAMPLE_PT_BR).unwrap();
    assert_eq!(items.len(), 3);
    assert_eq!(
        items[0],
        WingetUpgrade {
            name: "Antigravity 2.39.0".to_owned(),
            id: "Google.Antigravity".to_owned(),
            current_version: "2.39.0".to_owned(),
            available_version: "2.41.1".to_owned(),
        }
    );
    assert_eq!(items[1].id, "CPUID.CPU-Z");
    assert_eq!(items[1].available_version, "3.02.1");
    assert_eq!(items[2].id, "Docker.DockerDesktop");
    assert_eq!(items[2].current_version, "4.97.0");
    assert_eq!(items[2].available_version, "4.103.0");
}

#[test]
fn parse_upgrade_table_aceita_cabecalho_pt_br_com_ansi_e_sem_acento() {
    let header = format!(
        "\u{1b}[?25l{:<36}{:<27}{:<21}{:<21}{}",
        "Nome", "ID", "Versao", "Disponivel", "Origem"
    );
    let row = format!(
        "{:<36}{:<27}{:<21}{:<21}{}",
        "App", "Vendor.App", "1.0", "2.0", "winget"
    );
    let text = format!("{header}\r\n---\r\n{row}\r\n");
    let items = parse_upgrade_table(&text).unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].id, "Vendor.App");
    assert_eq!(items[0].available_version, "2.0");
}

#[test]
fn parse_upgrade_table_reconhece_sem_atualizacoes_em_pt_br_e_en() {
    for text in [
        "Nenhuma atualização disponível encontrada.\r\n",
        "Nenhuma atualizacao aplicavel.\r\n",
        "Não há atualizações disponíveis.\r\n",
        "0 atualizações disponíveis.\r\n",
        "No updates available.\r\n",
        "No installed package found matching input criteria.\r\n",
    ] {
        let items = parse_upgrade_table(text).unwrap_or_else(|err| panic!("{text}: {err}"));
        assert!(items.is_empty(), "esperava lista vazia para {text}");
    }
}

#[test]
fn parse_upgrade_table_saida_degenerada_com_accept_vira_erro() {
    let degenerate = "Vários pacotes instalados encontraram critérios de entrada correspondentes. Refine a entrada.\r\nNome                                                        ID\r\n--------------------------------------------\r\nKolnd Hub                                                   ARP\\User\\X64\\Kolnd Hub\r\nEspecifique um pacote usando --id <ID> --exact --source <SOURCE>.\r\n";
    assert!(is_degenerate_list_output(degenerate));
    assert!(parse_upgrade_table(degenerate).is_err());
    assert!(is_degenerate_list_output(
        "Multiple installed packages found matching input criteria. Please refine the input."
    ));
    assert!(!is_degenerate_list_output(SAMPLE_PT_BR));
}

#[test]
fn parse_upgrade_table_ignora_linhas_de_rodape_e_vazias() {
    let header = format!(
        "{:<8}{:<12}{:<9}{:<12}{}",
        "Name", "Id", "Version", "Available", "Source"
    );
    let row = format!(
        "{:<8}{:<12}{:<9}{:<12}{}",
        "App", "Vendor.App", "1.0", "2.0", "winget"
    );
    let text = format!("{header}\r\n---\r\n\r\n{row}\r\n1 upgrades available.\r\n");
    let items = parse_upgrade_table(&text).unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].name, "App");
}
