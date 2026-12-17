//! Testes co-localizados da política Authenticode e do mapeamento de status.

use super::*;

#[test]
fn mapeia_status_aceitaveis() {
    assert_eq!(classify_wintrust_code(0), AuthenticodeStatus::Valid);
    assert_eq!(
        classify_wintrust_code(0x800B_0100u32 as i32),
        AuthenticodeStatus::Unsigned
    );
}

#[test]
fn recusa_hash_mismatch_not_trusted_e_status_ilegivel() {
    for code in [
        0x8009_6010u32, // TRUST_E_BAD_DIGEST (HashMismatch)
        0x8009_6004,    // TRUST_E_CERT_SIGNATURE
        0x800B_0109,    // CERT_E_UNTRUSTEDROOT (NotTrusted)
        0x800B_010D,    // CERT_E_UNTRUSTEDTESTROOT
        0x800B_010A,    // CERT_E_CHAINING
        0x800B_0101,    // CERT_E_EXPIRED
        0x800B_010C,    // CERT_E_REVOKED
        0x800B_0004,    // TRUST_E_SUBJECT_NOT_TRUSTED
    ] {
        assert_eq!(
            classify_wintrust_code(code as i32),
            AuthenticodeStatus::Invalid,
            "código {code:#x} deveria ser inválido"
        );
    }
    // Código desconhecido/ilegível vira unknown e é recusado pela política.
    assert_eq!(
        classify_wintrust_code(0x1234_5678),
        AuthenticodeStatus::Unknown
    );
    assert_eq!(
        classify_wintrust_code(0x8007_0002u32 as i32),
        AuthenticodeStatus::Unknown
    );
}

#[test]
fn politica_aceita_valid_e_notsigned_quando_nao_ha_certificado() {
    let valid = AuthenticodeReport::new(AuthenticodeStatus::Valid);
    let unsigned = AuthenticodeReport::new(AuthenticodeStatus::Unsigned);
    let invalid = AuthenticodeReport::new(AuthenticodeStatus::Invalid);
    let unknown = AuthenticodeReport::unknown();

    assert!(is_installer_signature_acceptable(&valid, false));
    assert!(is_installer_signature_acceptable(&unsigned, false));
    assert!(!is_installer_signature_acceptable(&invalid, false));
    assert!(!is_installer_signature_acceptable(&unknown, false));

    // Se o projeto passar a assinar, só Valid passa.
    assert!(is_installer_signature_acceptable(&valid, true));
    assert!(!is_installer_signature_acceptable(&unsigned, true));
    assert!(!is_installer_signature_acceptable(&invalid, true));
    assert!(!is_installer_signature_acceptable(&unknown, true));
}

#[test]
fn arquivo_inexistente_devolve_unknown_sem_panico() {
    let missing = std::env::temp_dir().join("kolnd-updates-assinatura-inexistente.exe");
    let report = verify_installer_signature(&missing);
    #[cfg(windows)]
    assert_eq!(report.status, AuthenticodeStatus::Unknown);
    #[cfg(not(windows))]
    assert_eq!(report.status, AuthenticodeStatus::Unknown);
}

#[test]
#[ignore = "smoke manual: consulta WinVerifyTrust em executável assinado do Windows"]
fn smoke_wintrust_em_executavel_assinado_do_sistema() {
    let candidates = [
        r"C:\Program Files\nodejs\node.exe",
        r"C:\Program Files\Git\cmd\git.exe",
    ];
    let target = candidates
        .iter()
        .map(std::path::Path::new)
        .find(|path| path.is_file())
        .expect("executável assinado conhecido");
    let report = verify_installer_signature(target);
    assert_eq!(report.status, AuthenticodeStatus::Valid);
}

#[test]
fn status_tem_rotulo_estavel_para_log() {
    assert_eq!(AuthenticodeStatus::Valid.as_str(), "valid");
    assert_eq!(AuthenticodeStatus::Unsigned.as_str(), "unsigned");
    assert_eq!(AuthenticodeStatus::Invalid.as_str(), "invalid");
    assert_eq!(AuthenticodeStatus::Unknown.as_str(), "unknown");
}
