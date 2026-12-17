//! Verificação Authenticode do instalador baixado.
//!
//! Usa `WinVerifyTrust` (wintrust.dll) direto via FFI, sem spawnar PowerShell:
//! é a API nativa que o `Get-AuthenticodeSignature` do Windows usa por baixo e
//! evita custo de processo num PC fraco. A consulta roda com
//! `WTD_CACHE_ONLY_URL_RETRIEVAL` e `WTD_REVOKE_NONE`: nenhum pedido de
//! rede/CRL sai da máquina durante a verificação (a única saída externa do
//! Hub continua sendo o GET na API do GitHub).
//!
//! Política (mesma do Electron, decisão 2.4): o projeto hoje não assina código,
//! então `Valid` e `NotSigned` (unsigned) são aceitos; `HashMismatch`,
//! `NotTrusted` e qualquer status desconhecido/ilegível são recusados
//! (fail-closed). Com `REQUIRE_SIGNED_INSTALLER=true` (se houver certificado),
//! só `Valid` passa.

#![allow(dead_code)]

use std::path::Path;

/// Resultado normalizado da assinatura do instalador.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthenticodeStatus {
    /// Assinatura íntegra e confiável (`S_OK`).
    Valid,
    /// Executável sem assinatura (`TRUST_E_NOSIGNATURE`).
    Unsigned,
    /// Assinatura presente mas recusável (`HashMismatch`, `NotTrusted`, …).
    Invalid,
    /// Saída ilegível/status desconhecido ou falha ao consultar: fail-closed.
    Unknown,
}

impl AuthenticodeStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Valid => "valid",
            Self::Unsigned => "unsigned",
            Self::Invalid => "invalid",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AuthenticodeReport {
    pub status: AuthenticodeStatus,
}

impl AuthenticodeReport {
    pub const fn new(status: AuthenticodeStatus) -> Self {
        Self { status }
    }

    pub const fn unknown() -> Self {
        Self::new(AuthenticodeStatus::Unknown)
    }
}

/// Traduz o HRESULT do `WinVerifyTrust` para o status normalizado.
pub fn classify_wintrust_code(code: i32) -> AuthenticodeStatus {
    match code as u32 {
        0x0000_0000 => AuthenticodeStatus::Valid,
        0x800B_0100 => AuthenticodeStatus::Unsigned, // TRUST_E_NOSIGNATURE
        // HashMismatch / assinatura quebrada / raiz ou cadeia não confiável.
        0x8009_6010 // TRUST_E_BAD_DIGEST
        | 0x8009_6004 // TRUST_E_CERT_SIGNATURE
        | 0x8009_0006 // NTE_BAD_SIGNATURE
        | 0x800B_0101 // CERT_E_EXPIRED
        | 0x800B_010A // CERT_E_CHAINING
        | 0x800B_010C // CERT_E_REVOKED
        | 0x800B_0110 // CERT_E_WRONG_USAGE
        | 0x800B_0111 // TRUST_E_EXPLICIT_DISTRUST
        | 0x800B_0109 // CERT_E_UNTRUSTEDROOT
        | 0x800B_010D // CERT_E_UNTRUSTEDTESTROOT
        | 0x800B_0004 // TRUST_E_SUBJECT_NOT_TRUSTED
        | 0x8009_2026 // CRYPT_E_SECURITY_SETTINGS
        => AuthenticodeStatus::Invalid,
        // Qualquer outro código é ilegível/ambíguo: nunca aceitar.
        _ => AuthenticodeStatus::Unknown,
    }
}

/// Política de assinatura: aceita `Valid` e, quando o projeto não assina,
/// `Unsigned` (`NotSigned`). Recusa `Invalid` e `Unknown`.
pub fn is_installer_signature_acceptable(
    report: &AuthenticodeReport,
    require_signed: bool,
) -> bool {
    match report.status {
        AuthenticodeStatus::Valid => true,
        AuthenticodeStatus::Unsigned => !require_signed,
        AuthenticodeStatus::Invalid | AuthenticodeStatus::Unknown => false,
    }
}

#[cfg(windows)]
mod platform {
    use super::{classify_wintrust_code, AuthenticodeReport};
    use std::ffi::{c_void, OsStr};
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr;

    #[repr(C)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    /// `WINTRUST_ACTION_GENERIC_VERIFY_V2` `{00AAC56B-CD44-11d0-8CC2-00C04FC295EE}`.
    const WINTRUST_ACTION_GENERIC_VERIFY_V2: Guid = Guid {
        data1: 0x00aa_c56b,
        data2: 0xcd44,
        data3: 0x11d0,
        data4: [0x8c, 0xc2, 0x00, 0xc0, 0x4f, 0xc2, 0x95, 0xee],
    };

    #[repr(C)]
    struct WinTrustFileInfo {
        cb_struct: u32,
        file_path: *const u16,
        h_file: *mut c_void,
        known_subject: *mut Guid,
    }

    #[repr(C)]
    struct WinTrustData {
        cb_struct: u32,
        policy_callback_data: *mut c_void,
        sip_client_data: *mut c_void,
        ui_choice: u32,
        revocation_checks: u32,
        union_choice: u32,
        // União `pFile`/`pCatalog`/…: todos são ponteiros.
        union_ptr: *mut c_void,
        state_action: u32,
        state_data: *mut c_void,
        url_reference: *const u16,
        prov_flags: u32,
        ui_context: u32,
        signature_settings: *mut c_void,
    }

    const WTD_UI_NONE: u32 = 2;
    const WTD_REVOKE_NONE: u32 = 0;
    const WTD_CHOICE_FILE: u32 = 1;
    const WTD_STATEACTION_VERIFY: u32 = 1;
    const WTD_STATEACTION_CLOSE: u32 = 2;
    /// `WTD_CACHE_ONLY_URL_RETRIEVAL`: não buscar CRL/OCSP na rede.
    const WTD_CACHE_ONLY_URL_RETRIEVAL: u32 = 0x0000_1000;

    #[link(name = "wintrust")]
    unsafe extern "system" {
        fn WinVerifyTrust(hwnd: *mut c_void, action_id: *mut Guid, data: *mut c_void) -> i32;
    }

    pub fn verify_file_signature(path: &Path) -> AuthenticodeReport {
        if !path.is_file() {
            return AuthenticodeReport::unknown();
        }
        let wide_path: Vec<u16> = OsStr::new(path)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let mut file_info = WinTrustFileInfo {
            cb_struct: size_of::<WinTrustFileInfo>() as u32,
            file_path: wide_path.as_ptr(),
            h_file: ptr::null_mut(),
            known_subject: ptr::null_mut(),
        };
        let mut data = WinTrustData {
            cb_struct: size_of::<WinTrustData>() as u32,
            policy_callback_data: ptr::null_mut(),
            sip_client_data: ptr::null_mut(),
            ui_choice: WTD_UI_NONE,
            revocation_checks: WTD_REVOKE_NONE,
            union_choice: WTD_CHOICE_FILE,
            union_ptr: (&mut file_info as *mut WinTrustFileInfo).cast::<c_void>(),
            state_action: WTD_STATEACTION_VERIFY,
            state_data: ptr::null_mut(),
            url_reference: ptr::null(),
            prov_flags: WTD_CACHE_ONLY_URL_RETRIEVAL,
            ui_context: 0,
            signature_settings: ptr::null_mut(),
        };
        let mut action = Guid {
            data1: WINTRUST_ACTION_GENERIC_VERIFY_V2.data1,
            data2: WINTRUST_ACTION_GENERIC_VERIFY_V2.data2,
            data3: WINTRUST_ACTION_GENERIC_VERIFY_V2.data3,
            data4: WINTRUST_ACTION_GENERIC_VERIFY_V2.data4,
        };

        // SAFETY: as estruturas vivem durante a chamada, os ponteiros apontam
        // para buffers válidos terminados em NUL e o estado é fechado abaixo
        // com WTD_STATEACTION_CLOSE mesmo em caso de recusa.
        let code = unsafe {
            WinVerifyTrust(
                ptr::null_mut(),
                &mut action,
                (&mut data as *mut WinTrustData).cast::<c_void>(),
            )
        };
        data.state_action = WTD_STATEACTION_CLOSE;
        unsafe {
            WinVerifyTrust(
                ptr::null_mut(),
                &mut action,
                (&mut data as *mut WinTrustData).cast::<c_void>(),
            );
        }

        AuthenticodeReport::new(classify_wintrust_code(code))
    }
}

/// Consulta a assinatura Authenticode do arquivo; nunca lança (unknown em falha).
pub fn verify_installer_signature(file_path: &Path) -> AuthenticodeReport {
    #[cfg(windows)]
    {
        platform::verify_file_signature(file_path)
    }
    #[cfg(not(windows))]
    {
        let _ = file_path;
        AuthenticodeReport::unknown()
    }
}

// Testes co-localizados (mapeamento de HRESULT e política de aceitação).
#[cfg(test)]
#[path = "signature.test.rs"]
mod tests;
