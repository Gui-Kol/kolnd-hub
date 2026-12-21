//! Testes co-localizados do download verificado e do fluxo de instalação.

use super::*;
use crate::updates::hash::sha256_hex;
use crate::updates::signature::{AuthenticodeReport, AuthenticodeStatus};
use crate::updates::state::UpdateState;
use std::cell::{Cell, RefCell};
use std::io::Cursor;
use std::sync::atomic::AtomicU64;
use std::sync::Arc;

const RELEASE_URL: &str = "https://github.com/Gui-Kol/kolnd-hub/releases/tag/v1.5.0";
const SETUP_URL: &str =
    "https://github.com/Gui-Kol/kolnd-hub/releases/download/v1.5.0/Kolnd.Hub.Setup.1.5.0.exe";

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "kolnd-updates-test-{label}-{}-{nanos}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("criar pasta temporária");
        Self { path }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn release_with(installer: Option<ReleaseAsset>) -> ReleaseInfo {
    ReleaseInfo {
        id: 123,
        tag: "v1.5.0".to_owned(),
        name: "Kolnd Hub v1.5.0".to_owned(),
        page_url: RELEASE_URL.to_owned(),
        published_at: None,
        notes: String::new(),
        installer,
    }
}

fn asset(digest: Option<String>, size: u64) -> ReleaseAsset {
    ReleaseAsset {
        name: "Kolnd.Hub.Setup.1.5.0.exe".to_owned(),
        size,
        download_url: SETUP_URL.to_owned(),
        digest,
    }
}

fn digest_for(data: &[u8]) -> String {
    format!("sha256:{}", sha256_hex(data))
}

struct MockBackend<'a> {
    release: Option<ReleaseInfo>,
    fetch_error: Option<String>,
    download_error: Option<String>,
    download_bytes: Vec<u8>,
    signature: AuthenticodeReport,
    digest_ok: bool,
    launch_error: Option<String>,
    cancel_during_download: Option<&'a UpdateState>,
    fetch_calls: Cell<usize>,
    download_calls: Cell<usize>,
    launch_calls: Cell<usize>,
    launched_path: RefCell<Option<PathBuf>>,
}

impl<'a> MockBackend<'a> {
    fn new(release: ReleaseInfo) -> Self {
        let bytes = b"fake-installer-bytes".to_vec();
        Self {
            release: Some(release),
            fetch_error: None,
            download_error: None,
            download_bytes: bytes,
            signature: AuthenticodeReport::new(AuthenticodeStatus::Unsigned),
            digest_ok: true,
            launch_error: None,
            cancel_during_download: None,
            fetch_calls: Cell::new(0),
            download_calls: Cell::new(0),
            launch_calls: Cell::new(0),
            launched_path: RefCell::new(None),
        }
    }
}

impl InstallBackend for MockBackend<'_> {
    fn fetch_release(&self, _release_id: u64) -> Result<Option<ReleaseInfo>, String> {
        self.fetch_calls.set(self.fetch_calls.get() + 1);
        if let Some(error) = &self.fetch_error {
            return Err(error.clone());
        }
        Ok(self.release.clone())
    }

    fn download(
        &self,
        release: &ReleaseInfo,
        asset: &ReleaseAsset,
        dest_dir: &Path,
        _cancel: &AtomicBool,
        progress: &mut dyn FnMut(UpdateProgress),
    ) -> Result<PathBuf, String> {
        self.download_calls.set(self.download_calls.get() + 1);
        progress(UpdateProgress {
            received: 0,
            bytes_total: asset.size,
            percent: 0,
        });
        if let Some(state) = self.cancel_during_download {
            state.cancel();
            return Err(CANCELLED_MESSAGE.to_owned());
        }
        if let Some(error) = &self.download_error {
            return Err(error.clone());
        }
        let path = dest_dir.join(safe_installer_name(&asset.name, &release.tag));
        fs::write(&path, &self.download_bytes).expect("gravar instalador mock");
        progress(UpdateProgress {
            received: self.download_bytes.len() as u64,
            bytes_total: asset.size,
            percent: 100,
        });
        Ok(path)
    }

    fn verify_signature(&self, _file_path: &Path) -> AuthenticodeReport {
        self.signature
    }

    fn verify_digest(&self, _file_path: &Path, _expected_hex: &str) -> bool {
        self.digest_ok
    }

    fn launch_installer(&self, file_path: &Path) -> Result<(), String> {
        self.launch_calls.set(self.launch_calls.get() + 1);
        *self.launched_path.borrow_mut() = Some(file_path.to_owned());
        if let Some(error) = &self.launch_error {
            return Err(error.clone());
        }
        Ok(())
    }
}

fn ready_release() -> ReleaseInfo {
    let data = b"fake-installer-bytes";
    release_with(Some(asset(Some(digest_for(data)), data.len() as u64)))
}

#[test]
fn safe_installer_name_mantem_exe_e_remove_caracteres_perigosos() {
    assert_eq!(
        safe_installer_name("Kolnd Hub Setup 1.5.0.exe", "v1.5.0"),
        "Kolnd Hub Setup 1.5.0.exe"
    );
    let sanitized = safe_installer_name("..\\..\\evil/setup?.exe", "v1.5.0");
    assert!(!sanitized.contains(['/', '\\', '?']));
    assert!(!sanitized.starts_with('.'));
    assert!(sanitized.to_ascii_lowercase().ends_with(".exe"));

    assert_eq!(
        safe_installer_name("Kolnd.Hub.1.0.zip", "v1.5.0"),
        "Kolnd-Hub-Setup-v1.5.0.exe"
    );
    assert_eq!(
        safe_installer_name("pacote", "v1/5?"),
        "Kolnd-Hub-Setup-v1_5_.exe"
    );
    assert_eq!(
        safe_installer_name("pacote", "???"),
        "Kolnd-Hub-Setup-___.exe"
    );
    assert_eq!(
        safe_installer_name("pacote", ""),
        "Kolnd-Hub-Setup-update.exe"
    );
    let long = format!("{}.exe", "a".repeat(300));
    assert_eq!(safe_installer_name(&long, "v1"), "Kolnd-Hub-Setup-v1.exe");
    let fits = format!("{}.exe", "a".repeat(110));
    assert_eq!(safe_installer_name(&fits, "v1"), fits);
}

#[test]
fn estado_controla_reentrancia_e_cancelamento() {
    let state = UpdateState::new();
    assert!(!state.is_installing());
    assert_eq!(
        state.cancel(),
        crate::updates::CancelUpdateResult {
            ok: false,
            cancelled: false
        }
    );

    let session = state.try_begin_install().expect("primeira sessão");
    assert!(state.is_installing());
    assert!(state.try_begin_install().is_none());
    assert_eq!(
        state.cancel(),
        crate::updates::CancelUpdateResult {
            ok: true,
            cancelled: true
        }
    );
    assert!(session.is_cancel_requested());
    assert!(session.cancel_flag().load(Ordering::Acquire));
    drop(session);

    assert!(!state.is_installing());
    assert!(!state.is_cancel_requested());
    assert!(state.try_begin_install().is_some());
}

#[test]
fn progress_percent_limita_em_99_ate_o_fim() {
    assert_eq!(progress_percent(0, 0), 0);
    assert_eq!(progress_percent(50, 100), 50);
    assert_eq!(progress_percent(100, 100), 99);
    assert_eq!(progress_percent(150, 100), 99);
    assert_eq!(progress_percent(1, 3), 33);
}

#[test]
fn copy_and_hash_grava_e_informa_progresso_0_a_100() {
    let temp = TempDir::new("copy-ok");
    let dest = temp.path.join("setup.exe");
    let data = b"conteudo do instalador";
    let digest = digest_for(data);
    let mut reader = Cursor::new(data.to_vec());
    let cancel = AtomicBool::new(false);
    let mut events = Vec::new();
    let expectation = DownloadExpectation {
        expected_digest: &digest,
        expected_size: data.len() as u64,
        bytes_total: data.len() as u64,
    };
    let written = copy_and_hash(&mut reader, &dest, &expectation, &cancel, &mut |progress| {
        events.push(progress)
    })
    .unwrap();
    assert_eq!(written, data.len() as u64);
    assert_eq!(fs::read(&dest).unwrap(), data);
    assert_eq!(events.first().unwrap().percent, 0);
    assert_eq!(events.last().unwrap().percent, 100);
    assert_eq!(events.last().unwrap().received, data.len() as u64);
    assert_eq!(events.last().unwrap().bytes_total, data.len() as u64);
}

#[test]
fn copy_and_hash_recusa_digest_divergente_e_tamanho_incompleto() {
    let temp = TempDir::new("copy-err");
    let dest = temp.path.join("setup.exe");
    let data = b"instalador";
    let cancel = AtomicBool::new(false);

    let wrong = format!("sha256:{}", "a".repeat(64));
    let expectation = DownloadExpectation {
        expected_digest: &wrong,
        expected_size: 0,
        bytes_total: 0,
    };
    let error = copy_and_hash(
        &mut Cursor::new(data.to_vec()),
        &dest,
        &expectation,
        &cancel,
        &mut |_| {},
    )
    .unwrap_err();
    assert!(error.contains("não confere com o SHA-256"));

    let good = digest_for(data);
    let expectation = DownloadExpectation {
        expected_digest: &good,
        expected_size: (data.len() + 5) as u64,
        bytes_total: (data.len() + 5) as u64,
    };
    let error = copy_and_hash(
        &mut Cursor::new(data.to_vec()),
        &dest,
        &expectation,
        &cancel,
        &mut |_| {},
    )
    .unwrap_err();
    assert!(error.contains("incompleto"));

    let malformed = DownloadExpectation {
        expected_digest: "md5:abc",
        expected_size: 0,
        bytes_total: 0,
    };
    assert!(copy_and_hash(
        &mut Cursor::new(data.to_vec()),
        &dest,
        &malformed,
        &cancel,
        &mut |_| {},
    )
    .is_err());
}

struct CancelAfterFirstRead {
    data: Vec<u8>,
    offset: usize,
    cancel: Arc<AtomicBool>,
}

impl Read for CancelAfterFirstRead {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.offset >= self.data.len() {
            return Ok(0);
        }
        let take = 1.min(buf.len());
        buf[..take].copy_from_slice(&self.data[self.offset..self.offset + take]);
        self.offset += take;
        self.cancel.store(true, Ordering::Release);
        Ok(take)
    }
}

#[test]
fn copy_and_hash_cancela_entre_blocos() {
    let temp = TempDir::new("copy-cancel");
    let dest = temp.path.join("setup.exe");
    let data = b"instalador";
    let cancel = Arc::new(AtomicBool::new(false));
    let mut reader = CancelAfterFirstRead {
        data: data.to_vec(),
        offset: 0,
        cancel: cancel.clone(),
    };
    let good = digest_for(data);
    let expectation = DownloadExpectation {
        expected_digest: &good,
        expected_size: data.len() as u64,
        bytes_total: data.len() as u64,
    };
    let error = copy_and_hash(&mut reader, &dest, &expectation, &cancel, &mut |_| {}).unwrap_err();
    assert_eq!(error, CANCELLED_MESSAGE);

    let pre_cancelled = AtomicBool::new(true);
    let mut events = 0usize;
    let error = copy_and_hash(
        &mut Cursor::new(data.to_vec()),
        &dest,
        &expectation,
        &pre_cancelled,
        &mut |_| events += 1,
    )
    .unwrap_err();
    assert_eq!(error, CANCELLED_MESSAGE);
    assert_eq!(events, 0);
}

#[test]
fn download_installer_recusa_sem_hash_cancelado_ou_grande_demais_sem_rede() {
    let temp = TempDir::new("download-guards");
    let cancel = AtomicBool::new(false);
    let release = release_with(Some(asset(None, 10)));
    assert!(download_installer(
        &release,
        release.installer.as_ref().unwrap(),
        &temp.path,
        &cancel,
        &mut |_| {},
    )
    .unwrap_err()
    .contains("SHA-256"));

    let release = release_with(Some(asset(
        Some(format!("sha256:{}", "a".repeat(64))),
        MAX_INSTALLER_BYTES + 1,
    )));
    assert_eq!(
        download_installer(
            &release,
            release.installer.as_ref().unwrap(),
            &temp.path,
            &cancel,
            &mut |_| {},
        )
        .unwrap_err(),
        "O instalador é grande demais."
    );

    let cancelled = AtomicBool::new(true);
    let release = ready_release();
    assert_eq!(
        download_installer(
            &release,
            release.installer.as_ref().unwrap(),
            &temp.path,
            &cancelled,
            &mut |_| {},
        )
        .unwrap_err(),
        CANCELLED_MESSAGE
    );
}

#[test]
fn clean_old_downloads_mantem_arquivo_recente() {
    let temp = TempDir::new("clean");
    let fresh = temp.path.join("recente.exe");
    fs::write(&fresh, b"x").unwrap();
    clean_old_downloads(&temp.path);
    assert!(fresh.exists());
}

#[test]
fn open_installer_recusa_arquivo_ausente() {
    let missing = std::env::temp_dir().join("kolnd-updates-instalador-ausente.exe");
    assert!(open_installer(&missing).is_err());
}

#[test]
fn install_core_recusa_build_nao_empacotado_sem_consultar_rede() {
    let temp = TempDir::new("core-dev");
    let state = UpdateState::new();
    let backend = MockBackend::new(ready_release());
    let result = install_update_core(1, &state, &temp.path, false, &backend, &mut |_| {});
    assert!(!result.ok);
    assert!(result.error.unwrap().contains("app instalado"));
    assert_eq!(backend.fetch_calls.get(), 0);
    assert_eq!(backend.download_calls.get(), 0);
}

#[test]
fn install_core_sem_instalador_ou_sem_hash_nao_baixa() {
    let temp = TempDir::new("core-blockers");
    let state = UpdateState::new();

    let no_installer = MockBackend::new(release_with(None));
    let result = install_update_core(1, &state, &temp.path, true, &no_installer, &mut |_| {});
    assert!(!result.ok);
    assert!(result.error.unwrap().contains("instalador .exe"));
    assert_eq!(no_installer.download_calls.get(), 0);

    let no_hash = MockBackend::new(release_with(Some(asset(None, 10))));
    let result = install_update_core(1, &state, &temp.path, true, &no_hash, &mut |_| {});
    assert!(!result.ok);
    assert_eq!(
        result.action,
        Some(crate::updates::UpdateInstallAction::Page)
    );
    assert_eq!(result.page_url.as_deref(), Some(RELEASE_URL));
    let error = result.error.unwrap();
    assert!(error.contains("SHA-256"));
    assert!(error.contains(RELEASE_URL));
    assert_eq!(no_hash.download_calls.get(), 0);
}

#[test]
fn install_core_release_ausente_e_erro_de_rede_viram_resultado() {
    let temp = TempDir::new("core-fetch");
    let state = UpdateState::new();

    let mut missing = MockBackend::new(ready_release());
    missing.release = None;
    let result = install_update_core(1, &state, &temp.path, true, &missing, &mut |_| {});
    assert!(!result.ok);
    assert!(result.error.unwrap().contains("não está mais disponível"));

    let mut failing = MockBackend::new(ready_release());
    failing.fetch_error = Some("GitHub respondeu HTTP 500.".to_owned());
    let result = install_update_core(1, &state, &temp.path, true, &failing, &mut |_| {});
    assert!(!result.ok);
    assert_eq!(result.error.as_deref(), Some("GitHub respondeu HTTP 500."));
    assert!(!state.is_installing());
}

#[test]
fn install_core_caminho_feliz_com_unsigned_abre_instalador() {
    let temp = TempDir::new("core-ok");
    let state = UpdateState::new();
    let backend = MockBackend::new(ready_release());
    let mut events = Vec::new();
    let result = install_update_core(123, &state, &temp.path, true, &backend, &mut |progress| {
        events.push(progress)
    });
    assert!(result.ok, "erro: {:?}", result.error);
    assert_eq!(
        result.action,
        Some(crate::updates::UpdateInstallAction::Installer)
    );
    assert_eq!(backend.launch_calls.get(), 1);
    let launched = backend.launched_path.borrow();
    let path = launched.as_ref().expect("instalador aberto");
    assert!(path.is_file());
    assert_eq!(path.file_name().unwrap(), "Kolnd.Hub.Setup.1.5.0.exe");
    assert!(!events.is_empty());
    assert!(!state.is_installing());
}

#[test]
fn install_core_aceita_assinatura_valida() {
    let temp = TempDir::new("core-valid");
    let state = UpdateState::new();
    let mut backend = MockBackend::new(ready_release());
    backend.signature = AuthenticodeReport::new(AuthenticodeStatus::Valid);
    let result = install_update_core(123, &state, &temp.path, true, &backend, &mut |_| {});
    assert!(result.ok);
    assert_eq!(backend.launch_calls.get(), 1);
}

#[test]
fn install_core_recusa_assinatura_invalida_ou_ilegivel_e_apaga_arquivo() {
    for status in [AuthenticodeStatus::Invalid, AuthenticodeStatus::Unknown] {
        let temp = TempDir::new("core-sig");
        let state = UpdateState::new();
        let mut backend = MockBackend::new(ready_release());
        backend.signature = AuthenticodeReport::new(status);
        let result = install_update_core(123, &state, &temp.path, true, &backend, &mut |_| {});
        assert!(!result.ok);
        assert!(result
            .error
            .unwrap()
            .contains("assinatura digital inválida"));
        assert_eq!(backend.launch_calls.get(), 0);
        let downloaded = temp.path.join("Kolnd.Hub.Setup.1.5.0.exe");
        assert!(!downloaded.exists(), "arquivo recusado deveria ser apagado");
        assert!(!state.is_installing());
    }
}

#[test]
fn install_core_revalida_hash_antes_de_abrir_e_apaga_se_mudou() {
    let temp = TempDir::new("core-toctou");
    let state = UpdateState::new();
    let mut backend = MockBackend::new(ready_release());
    backend.digest_ok = false;
    let result = install_update_core(123, &state, &temp.path, true, &backend, &mut |_| {});
    assert!(!result.ok);
    assert!(result.error.unwrap().contains("mudou depois do download"));
    assert_eq!(backend.launch_calls.get(), 0);
    assert!(!temp.path.join("Kolnd.Hub.Setup.1.5.0.exe").exists());
}

#[test]
fn install_core_cancelamento_durante_download_devolve_cancelled() {
    let temp = TempDir::new("core-cancel");
    let state = UpdateState::new();
    let mut backend = MockBackend::new(ready_release());
    backend.cancel_during_download = Some(&state);
    let result = install_update_core(123, &state, &temp.path, true, &backend, &mut |_| {});
    assert!(!result.ok);
    assert!(result.cancelled);
    assert_eq!(result.action, None);
    assert_eq!(result.error.as_deref(), Some(CANCELLED_MESSAGE));
    assert_eq!(backend.launch_calls.get(), 0);
    assert!(!state.is_installing());
    assert!(!state.is_cancel_requested());
}

#[test]
fn install_core_recusa_reentrancia_e_erro_de_spawn() {
    let temp = TempDir::new("core-busy");
    let state = UpdateState::new();
    let backend = MockBackend::new(ready_release());
    let _session = state.try_begin_install().expect("sessão externa");
    let result = install_update_core(123, &state, &temp.path, true, &backend, &mut |_| {});
    assert!(!result.ok);
    assert!(result.error.unwrap().contains("já está em andamento"));
    assert_eq!(backend.fetch_calls.get(), 0);
    drop(_session);

    let mut failing_launch = MockBackend::new(ready_release());
    failing_launch.launch_error = Some("Não foi possível abrir o instalador baixado.".to_owned());
    let result = install_update_core(123, &state, &temp.path, true, &failing_launch, &mut |_| {});
    assert!(!result.ok);
    assert_eq!(result.action, None);
    assert!(result.error.unwrap().contains("abrir o instalador"));
}
