//! Download verificado, verificação de assinatura/hash e abertura do instalador.
//!
//! Fluxo de `updates:install` (mesmo do `installUpdate` do Electron):
//! 1. reconsulta a release pelo ID e exige `.exe` + `digest` SHA-256 publicado;
//! 2. baixa para `%TEMP%\kolnd-hub-updates` em streaming, emitindo progresso;
//! 3. confere o SHA-256 durante o download (arquivo divergente é apagado);
//! 4. consulta a assinatura Authenticode (política em `signature.rs`);
//! 5. recalcula o SHA-256 do arquivo em disco imediatamente antes do spawn;
//! 6. abre o instalador; o chamador encerra o Hub para liberar os arquivos.
//!
//! O núcleo (`install_update_core`) recebe um `InstallBackend`, o que permite
//! testar todos os caminhos (cancelamento, sem hash, assinatura recusada, hash
//! trocado) sem rede nem executar nenhum binário.

#![allow(dead_code)]

use crate::logger;
use crate::updates::hash::{normalize_expected_digest, verify_file_digest, Sha256};
use crate::updates::http;
use crate::updates::release::{ReleaseAsset, ReleaseInfo, MAX_INSTALLER_BYTES};
use crate::updates::signature::{
    is_installer_signature_acceptable, verify_installer_signature, AuthenticodeReport,
    AuthenticodeStatus,
};
use crate::updates::state::UpdateState;
use crate::updates::{UpdateInstallResult, UpdateProgress};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime};

pub const UPDATE_DIR_NAME: &str = "kolnd-hub-updates";
pub const CANCELLED_MESSAGE: &str = "Download da atualização cancelado.";

/// Hoje o projeto **não assina código**: em 18/11/2026 o usuário decidiu não
/// gerar custo com certificado, e o instalador atual é `NotSigned`. Por isso
/// `false`: `Valid` e `NotSigned` passam; qualquer assinatura quebrada
/// (`HashMismatch`, `NotTrusted`, …) ou status desconhecido é recusado.
/// Virar `true` exige certificado de assinatura de código (decisão 2.4/Task 26):
/// a partir daí só `Valid` passa e instalador sem assinatura é recusado.
pub const REQUIRE_SIGNED_INSTALLER: bool = false;

const MAX_REDIRECTS: u8 = 5;
const DOWNLOAD_IDLE_TIMEOUT_MS: u32 = 60_000;
const OLD_DOWNLOAD_AGE: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);
const ERROR_WINHTTP_TIMEOUT: i32 = 12_002;

/// Pasta própria do download (`%TEMP%\kolnd-hub-updates`).
pub fn default_update_dir() -> PathBuf {
    std::env::temp_dir().join(UPDATE_DIR_NAME)
}

/// Sanitiza o nome do arquivo do instalador (sem separadores/caracteres
/// inválidos do Windows, sem pontos iniciais e limitado a 120 chars). Nomes
/// sem `.exe` caem para `Kolnd-Hub-Setup-<tag>.exe`.
pub fn safe_installer_name(name: &str, tag: &str) -> String {
    let sanitized: String = name
        .chars()
        .map(|ch| {
            if matches!(ch, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let trimmed = sanitized
        .trim_start_matches('.')
        .chars()
        .take(120)
        .collect::<String>();
    if trimmed.to_ascii_lowercase().ends_with(".exe") && trimmed.len() > 4 {
        return trimmed;
    }
    let suffix: String = tag
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
                ch
            } else {
                '_'
            }
        })
        .take(40)
        .collect();
    let suffix = if suffix.is_empty() {
        "update".to_owned()
    } else {
        suffix
    };
    format!("Kolnd-Hub-Setup-{suffix}.exe")
}

/// Remove downloads antigos da pasta própria (sem tocar em nada fora dela).
pub fn clean_old_downloads(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let Ok(modified) = metadata.modified() else {
            continue;
        };
        if now
            .duration_since(modified)
            .map(|age| age > OLD_DOWNLOAD_AGE)
            .unwrap_or(false)
        {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Parâmetros da cópia + hash de um download.
#[derive(Debug, Clone, Copy)]
pub struct DownloadExpectation<'a> {
    /// Digest publicado (`sha256:<hex>`, ou só hex).
    pub expected_digest: &'a str,
    /// Tamanho informado pelo GitHub (0 = desconhecido, não confere tamanho).
    pub expected_size: u64,
    /// Total usado na barra de progresso (asset ou `Content-Length`; 0 = indeterminado).
    pub bytes_total: u64,
}

fn progress_percent(received: u64, total: u64) -> u8 {
    if total == 0 {
        return 0;
    }
    let capped = received.min(total);
    ((capped.saturating_mul(100) / total).min(99)) as u8
}

fn read_failure_message(error: &std::io::Error) -> String {
    if error.raw_os_error() == Some(ERROR_WINHTTP_TIMEOUT) {
        "O download do instalador parou de responder.".to_owned()
    } else {
        "Falha ao baixar o instalador. Tente novamente.".to_owned()
    }
}

/// Copia `reader` para `dest_path` calculando SHA-256 em streaming, com
/// progresso limitado a ~4 eventos/s e cancelamento cooperativo. Em qualquer
/// erro o chamador apaga o arquivo parcial.
pub fn copy_and_hash<R: Read>(
    reader: &mut R,
    dest_path: &Path,
    expectation: &DownloadExpectation<'_>,
    cancel: &AtomicBool,
    on_progress: &mut dyn FnMut(UpdateProgress),
) -> Result<u64, String> {
    let Some(expected) = normalize_expected_digest(expectation.expected_digest) else {
        return Err("A release não publicou o hash SHA-256 do instalador.".to_owned());
    };
    if cancel.load(Ordering::Acquire) {
        return Err(CANCELLED_MESSAGE.to_owned());
    }
    let mut output = File::create(dest_path)
        .map_err(|_| "Não foi possível salvar o instalador baixado.".to_owned())?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    let mut received: u64 = 0;
    let mut last_sent = Instant::now();

    on_progress(UpdateProgress {
        received: 0,
        bytes_total: expectation.bytes_total,
        percent: 0,
    });

    loop {
        if cancel.load(Ordering::Acquire) {
            return Err(CANCELLED_MESSAGE.to_owned());
        }
        let read = match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) => return Err(read_failure_message(&error)),
        };
        received = received.saturating_add(read as u64);
        if received > MAX_INSTALLER_BYTES {
            return Err("O instalador passou do limite de tamanho.".to_owned());
        }
        output
            .write_all(&buffer[..read])
            .map_err(|_| "Não foi possível salvar o instalador baixado.".to_owned())?;
        hasher.update(&buffer[..read]);

        if last_sent.elapsed() >= PROGRESS_INTERVAL {
            last_sent = Instant::now();
            on_progress(UpdateProgress {
                received,
                bytes_total: expectation.bytes_total,
                percent: progress_percent(received, expectation.bytes_total),
            });
        }
    }

    output
        .flush()
        .map_err(|_| "Não foi possível salvar o instalador baixado.".to_owned())?;
    drop(output);

    if expectation.expected_size > 0 && received != expectation.expected_size {
        return Err("O download do instalador ficou incompleto. Tente novamente.".to_owned());
    }
    if cancel.load(Ordering::Acquire) {
        return Err(CANCELLED_MESSAGE.to_owned());
    }
    let digest = crate::updates::hash::hex_lower(&hasher.finalize());
    if digest != expected {
        return Err(
            "O instalador baixado não confere com o SHA-256 publicado. Download abortado."
                .to_owned(),
        );
    }

    on_progress(UpdateProgress {
        received,
        bytes_total: if expectation.bytes_total > 0 {
            expectation.bytes_total
        } else {
            received
        },
        percent: 100,
    });
    Ok(received)
}

/// Baixa o instalador para `dest_dir` com progresso e conferência de
/// tamanho/SHA-256. Devolve o caminho local do arquivo verificado.
pub fn download_installer(
    release: &ReleaseInfo,
    asset: &ReleaseAsset,
    dest_dir: &Path,
    cancel: &AtomicBool,
    on_progress: &mut dyn FnMut(UpdateProgress),
) -> Result<PathBuf, String> {
    if cancel.load(Ordering::Acquire) {
        return Err(CANCELLED_MESSAGE.to_owned());
    }
    let Some(expected_digest) = asset.digest.as_deref() else {
        // Defesa em profundidade: `install_update_core` já recusa antes de
        // baixar, mas um download sem hash nunca pode "passar" por engano.
        return Err("A release não publicou o hash SHA-256 do instalador.".to_owned());
    };
    if asset.size > MAX_INSTALLER_BYTES {
        return Err("O instalador é grande demais.".to_owned());
    }

    fs::create_dir_all(dest_dir)
        .map_err(|_| "Não foi possível preparar a pasta de atualização.".to_owned())?;
    clean_old_downloads(dest_dir);

    let file_path = dest_dir.join(safe_installer_name(&asset.name, &release.tag));
    let _ = fs::remove_file(&file_path);

    let mut response =
        http::open_download(&asset.download_url, MAX_REDIRECTS, DOWNLOAD_IDLE_TIMEOUT_MS)?;
    let total = if asset.size > 0 {
        asset.size
    } else {
        response.content_length.unwrap_or(0)
    };
    let expectation = DownloadExpectation {
        expected_digest,
        expected_size: asset.size,
        bytes_total: total,
    };
    match copy_and_hash(
        &mut response.reader,
        &file_path,
        &expectation,
        cancel,
        on_progress,
    ) {
        Ok(_) => Ok(file_path),
        Err(error) => {
            let _ = fs::remove_file(&file_path);
            Err(error)
        }
    }
}

/// Abre o instalador baixado como processo independente (o Hub fecha em
/// seguida para liberar os arquivos; o NSIS per-user instala por cima).
pub fn open_installer(file_path: &Path) -> Result<(), String> {
    if !file_path.is_file() {
        return Err("O instalador baixado não está mais disponível.".to_owned());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        let mut command = Command::new(file_path);
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS);
        if let Some(parent) = file_path.parent() {
            command.current_dir(parent);
        }
        command
            .spawn()
            .map(|_| ())
            .map_err(|_| "Não foi possível abrir o instalador baixado.".to_owned())
    }
    #[cfg(not(windows))]
    {
        Err("O instalador só pode ser aberto no Windows.".to_owned())
    }
}

/// Núcleo da instalação com backend injetável (rede/hash/assinatura/spawn).
pub fn install_update_core(
    release_id: u64,
    state: &UpdateState,
    temp_dir: &Path,
    packaged: bool,
    backend: &dyn InstallBackend,
    progress: &mut dyn FnMut(UpdateProgress),
) -> UpdateInstallResult {
    if !packaged {
        return UpdateInstallResult::error(
            "A atualização automática só funciona no app instalado. Use a página do release.",
        );
    }
    let Some(session) = state.try_begin_install() else {
        return UpdateInstallResult::error("Uma atualização já está em andamento.");
    };

    let release = match backend.fetch_release(release_id) {
        Ok(Some(release)) => release,
        Ok(None) => {
            return UpdateInstallResult::error("A release não está mais disponível no GitHub.");
        }
        Err(message) => {
            logger::warn("updates", &format!("falha ao atualizar: {message}"));
            return UpdateInstallResult::error(message);
        }
    };
    if session.is_cancel_requested() {
        logger::info("updates", "download da atualização cancelado pelo usuário");
        return UpdateInstallResult::cancelled();
    }

    let Some(asset) = release.installer.as_ref() else {
        return UpdateInstallResult::error("A release não tem um instalador .exe anexado.");
    };
    let Some(expected_hex) = asset.digest_hex().map(str::to_owned) else {
        // Sem o hash publicado não há como provar que o `.exe` é o do GitHub —
        // melhor mandar o usuário para a página do que executar às cegas.
        let message = format!(
            "A release não publicou o hash SHA-256 do instalador; baixe e execute pela página do release: {}",
            release.page_url
        );
        return UpdateInstallResult::page_only(&release.page_url, message);
    };

    logger::info(
        "updates",
        &format!("baixando {} (release {})", asset.name, release.tag),
    );
    let file_path =
        match backend.download(&release, asset, temp_dir, session.cancel_flag(), progress) {
            Ok(path) => path,
            Err(message) => {
                if session.is_cancel_requested() || message == CANCELLED_MESSAGE {
                    logger::info("updates", "download da atualização cancelado pelo usuário");
                    return UpdateInstallResult::cancelled();
                }
                logger::warn("updates", &format!("falha ao atualizar: {message}"));
                return UpdateInstallResult::error(message);
            }
        };

    // Download conferido pelo SHA-256; falta garantir que o binário tem uma
    // assinatura aceitável ANTES de executar (o hash é conferido de novo
    // imediatamente antes do spawn, contra troca do arquivo em disco).
    let signature = backend.verify_signature(&file_path);
    let signature_accepted =
        is_installer_signature_acceptable(&signature, REQUIRE_SIGNED_INSTALLER);
    if !signature_accepted {
        let _ = fs::remove_file(&file_path);
        logger::warn(
            "updates",
            &format!(
                "assinatura do instalador recusada: {}",
                signature.status.as_str()
            ),
        );
        return UpdateInstallResult::error(
            "O instalador baixado tem assinatura digital inválida ou não pôde ser verificada. Por segurança, a atualização foi cancelada — baixe pela página do release.",
        );
    }
    if signature.status == AuthenticodeStatus::Unsigned {
        logger::info(
            "updates",
            "instalador sem assinatura digital (NotSigned); aceito porque o projeto não assina código",
        );
    }

    // TOCTOU: o hash foi conferido durante o download, mas o arquivo em disco
    // pode ter sido trocado desde então. Recalcular IMEDIATAMENTE antes do
    // spawn fecha a janela entre "conferido" e "executado".
    if !backend.verify_digest(&file_path, &expected_hex) {
        let _ = fs::remove_file(&file_path);
        logger::warn(
            "updates",
            &format!(
                "SHA-256 do instalador não confere antes da execução (release {}); arquivo apagado",
                release.tag
            ),
        );
        return UpdateInstallResult::error(
            "O instalador mudou depois do download e não confere mais com o hash publicado. Por segurança, a atualização foi cancelada — baixe pela página do release.",
        );
    }

    if let Err(message) = backend.launch_installer(&file_path) {
        logger::warn("updates", &format!("falha ao atualizar: {message}"));
        return UpdateInstallResult::error(message);
    }
    logger::info(
        "updates",
        &format!(
            "instalador da release {} aberto; encerrando o Hub",
            release.tag
        ),
    );
    UpdateInstallResult::installer()
}

/// Operações externas usadas pelo núcleo; o backend real usa WinHTTP,
/// WinTrust e `Command::spawn`; os testes usam um mock em memória.
pub trait InstallBackend {
    fn fetch_release(&self, release_id: u64) -> Result<Option<ReleaseInfo>, String>;

    fn download(
        &self,
        release: &ReleaseInfo,
        asset: &ReleaseAsset,
        dest_dir: &Path,
        cancel: &AtomicBool,
        progress: &mut dyn FnMut(UpdateProgress),
    ) -> Result<PathBuf, String>;

    fn verify_signature(&self, file_path: &Path) -> AuthenticodeReport;

    fn verify_digest(&self, file_path: &Path, expected_hex: &str) -> bool;

    fn launch_installer(&self, file_path: &Path) -> Result<(), String>;
}

/// Backend de produção.
#[derive(Debug, Default)]
pub struct RealBackend;

impl InstallBackend for RealBackend {
    fn fetch_release(&self, release_id: u64) -> Result<Option<ReleaseInfo>, String> {
        crate::updates::fetch_release(release_id)
    }

    fn download(
        &self,
        release: &ReleaseInfo,
        asset: &ReleaseAsset,
        dest_dir: &Path,
        cancel: &AtomicBool,
        progress: &mut dyn FnMut(UpdateProgress),
    ) -> Result<PathBuf, String> {
        download_installer(release, asset, dest_dir, cancel, progress)
    }

    fn verify_signature(&self, file_path: &Path) -> AuthenticodeReport {
        verify_installer_signature(file_path)
    }

    fn verify_digest(&self, file_path: &Path, expected_hex: &str) -> bool {
        verify_file_digest(file_path, expected_hex)
    }

    fn launch_installer(&self, file_path: &Path) -> Result<(), String> {
        open_installer(file_path)
    }
}

// Testes co-localizados (estado, nome seguro, cópia/hash/progresso/cancelamento e fluxo mockado).
#[cfg(test)]
#[path = "install.test.rs"]
mod tests;
