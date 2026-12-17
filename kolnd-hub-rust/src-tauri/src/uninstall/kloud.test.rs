//! Testes co-localizados do fluxo do Kloud Games (scripts e classificações
//! puras; nenhum MSI/PowerShell é executado).

use super::*;
use crate::uninstall::detection::{combine_kloud_games_detection, KloudGamesStatus, ServiceStatus};
use std::path::PathBuf;

const TEST_GUID: &str = "{12345678-1234-1234-1234-1234567890AB}";

fn decode_encoded_command(command: &str) -> String {
    let marker = "'-EncodedCommand','";
    let start = command
        .find(marker)
        .map(|index| index + marker.len())
        .expect("comando contém -EncodedCommand");
    let rest = &command[start..];
    let end = rest.find('\'').expect("fim do -EncodedCommand");
    let encoded = &rest[..end];
    let bytes = crate::system::base64_decode(encoded).expect("base64 válido");
    let (chunks, _) = bytes.as_chunks::<2>();
    let units: Vec<u16> = chunks
        .iter()
        .map(|chunk| u16::from_le_bytes(*chunk))
        .collect();
    String::from_utf16(&units).expect("UTF-16LE válido")
}

#[test]
fn looks_like_powershell_blocked_detecta_sem_saida_e_codigo_nao_zero() {
    assert!(looks_like_powershell_blocked(None, ""));
    assert!(looks_like_powershell_blocked(Some(1), "   \n"));
    assert!(!looks_like_powershell_blocked(Some(1), "erro qualquer"));
    assert!(!looks_like_powershell_blocked(Some(0), ""));
    // Códigos conhecidos (ex.: 1603) só viram "bloqueado" quando o mapa deixa
    // como `unknown` — a função pura olha apenas código não-zero + sem saída.
    assert!(looks_like_powershell_blocked(Some(1603), ""));
}

#[test]
fn looks_like_uac_denied_reconhece_texto_pt_en_e_codigo() {
    assert!(looks_like_uac_denied("Operação foi cancelada pelo usuário"));
    assert!(looks_like_uac_denied("A operação foi cancelada"));
    assert!(looks_like_uac_denied("cancelado"));
    assert!(looks_like_uac_denied("The operation was canceled"));
    assert!(looks_like_uac_denied("cancelled"));
    assert!(looks_like_uac_denied("Exit code 1223"));
    assert!(!looks_like_uac_denied("Acesso negado"));
    assert!(!looks_like_uac_denied(""));
}

#[test]
fn msiexec_kind_name_usa_kebab_case() {
    assert_eq!(msiexec_kind_name(MsiexecExitCodeKind::Success), "success");
    assert_eq!(
        msiexec_kind_name(MsiexecExitCodeKind::AlreadyAbsent),
        "already-absent"
    );
    assert_eq!(
        msiexec_kind_name(MsiexecExitCodeKind::NeedsReboot),
        "needs-reboot"
    );
    assert_eq!(
        msiexec_kind_name(MsiexecExitCodeKind::PolicyBlocked),
        "policy-blocked"
    );
    assert_eq!(
        msiexec_kind_name(MsiexecExitCodeKind::UacDenied),
        "uac-denied"
    );
    assert_eq!(
        msiexec_kind_name(MsiexecExitCodeKind::NewerVersion),
        "newer-version"
    );
    assert_eq!(msiexec_kind_name(MsiexecExitCodeKind::Unknown), "unknown");
}

#[test]
fn stop_command_para_servico_e_processos() {
    let script = build_kloud_games_stop_command();
    assert!(script.contains("KLOUD_GAMESsvc"));
    assert!(script.contains("sc.exe stop KLOUD_GAMESsvc"));
    assert!(script.contains("Stop-Service"));
    assert!(script.contains("KLOUD_GAMES"));
    assert!(script.contains("Stop-Process"));
    assert!(script.contains("$svcWasRunning"));
}

#[test]
fn targets_de_limpeza_filtram_instalacao_oficial_e_deduplicam() {
    let install_dirs = vec![
        PathBuf::from("C:\\Program Files\\KLOUD_GAMES\\config"),
        PathBuf::from("C:\\Program Files (x86)\\KLOUD_GAMES\\config"),
        PathBuf::from("C:\\Usuarios\\KLOUD_GAMES\\config"),
    ];
    let per_user = vec![
        PathBuf::from("C:\\Users\\Exemplo\\AppData\\Local\\LizardByte\\KLOUD_GAMES"),
        PathBuf::from("C:\\ProgramData\\KLOUD_GAMES"),
        PathBuf::from("c:\\programdata\\kloud_games"),
    ];
    let targets = kloud_config_cleanup_targets(&install_dirs, &per_user);
    assert_eq!(
        targets,
        vec![
            "C:\\Program Files\\KLOUD_GAMES\\config".to_owned(),
            "C:\\Program Files (x86)\\KLOUD_GAMES\\config".to_owned(),
            "C:\\Users\\Exemplo\\AppData\\Local\\LizardByte\\KLOUD_GAMES".to_owned(),
            "C:\\ProgramData\\KLOUD_GAMES".to_owned(),
        ]
    );
    assert!(!targets.iter().any(|target| target.contains("Usuarios")));
}

#[test]
fn script_de_limpeza_inclui_stop_opcional_e_escapa_aspas() {
    let per_user = vec![PathBuf::from(
        "C:\\Users\\O'Brien\\AppData\\Local\\LizardByte\\KLOUD_GAMES",
    )];
    let without_stop = build_kloud_games_config_cleanup_script(false, &[], &per_user);
    assert!(!without_stop.contains("Stop-Service"));
    assert!(without_stop.contains("O''Brien"));
    assert!(without_stop.contains("Remove-Item -LiteralPath $t -Recurse -Force"));
    assert!(without_stop.contains("$targets = @("));

    let with_stop = build_kloud_games_config_cleanup_script(true, &[], &per_user);
    assert!(with_stop.contains("Stop-Service"));
    assert!(with_stop.contains("KLOUD_GAMESsvc"));

    let empty = build_kloud_games_config_cleanup_script(false, &[], &[]);
    assert!(empty.contains("$targets = @()"));
    assert!(!empty.contains("$targets = @('"));
}

#[test]
fn inner_script_executa_msiexec_silencioso_e_limpa_apenas_no_sucesso() {
    let install_dirs = vec![PathBuf::from("C:\\Program Files\\KLOUD_GAMES\\config")];
    let per_user = vec![PathBuf::from("C:\\ProgramData\\KLOUD_GAMES")];
    let script = build_kloud_games_uninstall_inner_script(TEST_GUID, &install_dirs, &per_user);
    assert!(script.contains("Start-Process msiexec.exe"));
    assert!(script.contains(&format!("'\"{TEST_GUID}\"'")));
    assert!(script.contains("'/x'"));
    assert!(script.contains("'/qn'"));
    assert!(script.contains("'/norestart'"));
    assert!(script.contains("$p.ExitCode -eq 3010"));
    assert!(script.contains("$p.ExitCode -eq 1641"));
    assert!(script.contains("$p.ExitCode -eq 1605"));
    assert!(script.contains("$p.ExitCode -eq 1612"));
    assert!(script.contains("Start-Service -Name 'KLOUD_GAMESsvc'"));
    assert!(script.contains("Remove-Item -LiteralPath $t -Recurse -Force"));
    assert!(script.contains("exit $p.ExitCode"));
    assert!(script.contains("C:\\Program Files\\KLOUD_GAMES\\config"));
    assert!(script.contains("C:\\ProgramData\\KLOUD_GAMES"));
}

#[test]
fn comando_elevado_usa_verb_runas_e_encoded_command_sem_ps1() {
    let install_dirs = vec![PathBuf::from("C:\\Program Files\\KLOUD_GAMES\\config")];
    let per_user = vec![PathBuf::from("C:\\ProgramData\\KLOUD_GAMES")];
    let command = build_kloud_games_uninstall_elevated_command(TEST_GUID, &install_dirs, &per_user);
    assert!(command.contains("-Verb RunAs"));
    assert!(command.contains("-Wait"));
    assert!(command.contains("-PassThru"));
    assert!(command.contains("-EncodedCommand"));
    assert!(!command.contains(".ps1"));
    assert!(command.contains("exit $p.ExitCode"));

    let decoded = decode_encoded_command(&command);
    assert!(decoded.contains("Start-Process msiexec.exe"));
    assert!(decoded.contains(TEST_GUID));
    assert!(decoded.contains("'/qn'"));
    assert!(decoded.contains("'/norestart'"));
    assert!(decoded.contains("KLOUD_GAMESsvc"));
}

#[test]
fn descricoes_e_kind_parcial_correspondem_ao_contrato() {
    assert!(describe_partial_kind(Some(KloudGamesPartialKind::Exe)).contains("arquivos"));
    assert!(describe_partial_kind(Some(KloudGamesPartialKind::Registry)).contains("registro"));
    assert!(describe_partial_kind(Some(KloudGamesPartialKind::Service)).contains("serviço"));
    assert!(describe_partial_kind(None).contains("parcial"));

    let detection = combine_kloud_games_detection(None, None, ServiceStatus::Missing);
    assert_eq!(detection.status, KloudGamesStatus::Missing);
    assert_eq!(partial_kind_of(&detection), None);
}
