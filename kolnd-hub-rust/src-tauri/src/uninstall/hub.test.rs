//! Testes co-localizados do fluxo do Hub (validação de args, passos e
//! serialização do resultado; nenhum desinstalador é executado).

use super::*;
use crate::ipc::validation::ValidationFailure;
use serde_json::json;

const TEST_GUID: &str = "{12345678-1234-1234-1234-1234567890AB}";

#[test]
fn validate_args_exige_confirmacao_e_aceita_defaults_seguros() {
    let minimal = validate_hub_uninstall_args(&json!({ "confirmation": "kolnd hub" })).unwrap();
    assert_eq!(minimal, HubUninstallArgs::default());
    assert!(!minimal.wipe_user_data);
    assert_eq!(minimal.backup_path, None);

    let full = validate_hub_uninstall_args(&json!({
        "confirmation": "  KOLND HUB  ",
        "wipeUserData": true,
        "backupPath": "  C:\\Backups\\Kolnd  "
    }))
    .unwrap();
    assert!(full.wipe_user_data);
    assert_eq!(full.backup_path.as_deref(), Some("C:\\Backups\\Kolnd"));

    let empty_backup = validate_hub_uninstall_args(&json!({
        "confirmation": "Kolnd Hub",
        "backupPath": "   "
    }))
    .unwrap();
    assert_eq!(empty_backup.backup_path, None);
    let null_backup = validate_hub_uninstall_args(&json!({
        "confirmation": "Kolnd Hub",
        "backupPath": null
    }))
    .unwrap();
    assert_eq!(null_backup.backup_path, None);
}

#[test]
fn validate_args_rejeita_invalidos_sem_ecoa_valor_cru() {
    let wrong = validate_hub_uninstall_args(&json!({
        "confirmation": "segredo-123",
        "wipeUserData": true
    }))
    .unwrap_err();
    assert_eq!(wrong.field, "confirmation");
    assert_eq!(wrong.failure, ValidationFailure::InvalidFormat);
    assert!(!wrong.message.contains("segredo-123"));
    assert!(wrong.message.contains("Kolnd Hub"));

    assert_eq!(
        validate_hub_uninstall_args(&json!({})).unwrap_err().failure,
        ValidationFailure::MissingField
    );
    assert_eq!(
        validate_hub_uninstall_args(&json!({ "confirmation": "Kolnd Hub", "extra": 1 }))
            .unwrap_err()
            .failure,
        ValidationFailure::UnknownField
    );
    assert_eq!(
        validate_hub_uninstall_args(&json!({ "confirmation": 1 }))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        validate_hub_uninstall_args(&json!({
            "confirmation": "Kolnd Hub",
            "wipeUserData": "sim"
        }))
        .unwrap_err()
        .failure,
        ValidationFailure::InvalidType
    );
    // Campo legado de outro fluxo (Kloud) não é mais aceito.
    assert_eq!(
        validate_hub_uninstall_args(&json!({
            "confirmation": "Kolnd Hub",
            "skipKloud": true
        }))
        .unwrap_err()
        .failure,
        ValidationFailure::UnknownField
    );
    assert_eq!(
        validate_hub_uninstall_args(&json!({
            "confirmation": "Kolnd Hub",
            "backupPath": 42
        }))
        .unwrap_err()
        .failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        validate_hub_uninstall_args(&json!({
            "confirmation": "Kolnd Hub",
            "backupPath": "C:\\a\nb"
        }))
        .unwrap_err()
        .failure,
        ValidationFailure::InvalidFormat
    );
    let long_path = format!("C:\\{}", "a".repeat(1100));
    assert_eq!(
        validate_hub_uninstall_args(&json!({
            "confirmation": "Kolnd Hub",
            "backupPath": long_path
        }))
        .unwrap_err()
        .failure,
        ValidationFailure::TooLong
    );
    assert_eq!(
        validate_hub_uninstall_args(&json!(null))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn passos_do_fluxo_do_hub_nao_incluem_etapa_de_terceiros() {
    assert_eq!(HUB_UNINSTALL_STEPS, ["backup", "spawn", "wipe", "done"]);
    assert_eq!(
        HUB_UNINSTALL_ALLOWED_KEYS,
        ["confirmation", "wipeUserData", "backupPath"]
    );
    assert_eq!(HUB_UNINSTALL_REQUIRED_KEYS, ["confirmation"]);
}

#[test]
fn comando_msi_do_hub_usa_runas_e_instalacao_silenciosa() {
    let command = build_hub_msi_uninstall_command(TEST_GUID);
    assert!(command.contains("-Verb RunAs"));
    assert!(command.contains("msiexec.exe"));
    assert!(command.contains("'/x'"));
    assert!(command.contains(&format!("'\"{TEST_GUID}\"'")));
    assert!(command.contains("'/qn'"));
    assert!(command.contains("'/norestart'"));
    assert!(command.contains("exit $p.ExitCode"));
}

#[test]
fn spawn_hub_uninstaller_valida_alvo_antes_de_executar() {
    let missing = spawn_hub_uninstaller(&HubUninstallTarget::Exe(
        "C:\\pasta-que-nao-existe\\Uninstall.exe".to_owned(),
    ))
    .unwrap_err();
    assert!(missing.contains("não encontrado"));

    let invalid_msi =
        spawn_hub_uninstaller(&HubUninstallTarget::Msi("{curto}".to_owned())).unwrap_err();
    assert!(invalid_msi.contains("inválido"));
}

#[test]
fn outcome_serializa_campos_opcionais_e_omite_falsos() {
    let default = serde_json::to_value(HubUninstallOutcome::default()).unwrap();
    assert_eq!(default, json!({ "success": false }));

    let success = HubUninstallOutcome {
        success: true,
        spawned: true,
        stage: Some("spawn".to_owned()),
        wipe_errors: Some(vec!["config.json: acesso negado".to_owned()]),
        ..HubUninstallOutcome::default()
    };
    assert_eq!(
        serde_json::to_value(&success).unwrap(),
        json!({
            "success": true,
            "spawned": true,
            "stage": "spawn",
            "wipeErrors": ["config.json: acesso negado"]
        })
    );

    let failure = HubUninstallOutcome {
        success: false,
        error: Some("Desinstalador não encontrado".to_owned()),
        stage: Some("spawn".to_owned()),
        log_path: Some("C:\\logs\\uninstall.log".to_owned()),
        ..HubUninstallOutcome::default()
    };
    assert_eq!(
        serde_json::to_value(&failure).unwrap(),
        json!({
            "success": false,
            "error": "Desinstalador não encontrado",
            "stage": "spawn",
            "logPath": "C:\\logs\\uninstall.log"
        })
    );
}
