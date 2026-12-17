//! Teste de velocidade da conexão (Meu PC → Rede/DNS).
//!
//! Só roda por ação explícita do usuário; nunca em background e nada é salvo em
//! disco. A abordagem espelha o main do Electron (`kolnd-hub/src/main/speedTest.ts`):
//!
//! - endpoints neutros da Cloudflare Speed, sem cookies/credenciais:
//!   `https://speed.cloudflare.com/__down?bytes=N` (GET anônimo) e
//!   `https://speed.cloudflare.com/__up?bytes=N` (POST anônimo);
//! - cada fase roda por tempo (~5 s download, ~4 s upload), repetindo blocos
//!   pela mesma conexão (keep-alive do WinHTTP) até fechar a janela, com teto
//!   de bytes e teto total de 20 s;
//! - o primeiro ~20% do tempo é descartado (aquecimento/TCP ramp);
//! - Mbps = bytes * 8 / segundos / 1.000.000, arredondado a 1 casa;
//! - latência = TTFB do download (cabeçalhos da primeira resposta);
//! - progresso sai por evento `system:speedtest-progress` com throttle ~200 ms;
//! - um teste por vez, cancelável (`system_speedtest_cancel`).
//!
//! Privacidade: a URL/host/IP nunca são logados nem devolvidos; logs só citam
//! a fase, Mbps/bytes/duração e o motivo classificado do erro. O cliente HTTP
//! é o WinHTTP nativo (FFI, sem dependências novas) e só aceita HTTPS.

#![allow(dead_code)]

use crate::logger;
use crate::updates::release::parse_https_url;
use serde::{Deserialize, Serialize};
use std::cell::Cell;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

/// Evento de progresso emitido para a janela (`system:speedtest-progress`).
pub const SPEEDTEST_PROGRESS_EVENT: &str = "system:speedtest-progress";
const SCOPE: &str = "speed-test";

/// Endpoints públicos de throughput (bytes anônimos, sem cookies).
pub const SPEED_TEST_DOWNLOAD_URL: &str = "https://speed.cloudflare.com/__down";
pub const SPEED_TEST_UPLOAD_URL: &str = "https://speed.cloudflare.com/__up";
/// Blocos moderados: cada requisição pede alguns MB e a fase repete blocos
/// até fechar a janela de tempo (limitada também pelo teto de bytes).
pub const SPEED_TEST_DOWNLOAD_CHUNK_BYTES: u64 = 10 * 1024 * 1024;
pub const SPEED_TEST_UPLOAD_CHUNK_BYTES: u64 = 5 * 1024 * 1024;
pub const SPEED_TEST_DOWNLOAD_MAX_MS: u64 = 5_000;
pub const SPEED_TEST_UPLOAD_MAX_MS: u64 = 4_000;
pub const SPEED_TEST_DOWNLOAD_MAX_BYTES: u64 = 200 * 1024 * 1024;
pub const SPEED_TEST_UPLOAD_MAX_BYTES: u64 = 100 * 1024 * 1024;
/// Teto defensivo de bytes aceito ao montar a URL de um bloco (64 MB).
pub const SPEED_TEST_MAX_BYTES: u64 = 64 * 1024 * 1024;
pub const SPEED_TEST_WARMUP_FRACTION: f64 = 0.2;
pub const SPEED_TEST_TOTAL_TIMEOUT_MS: u64 = 20_000;
pub const SPEED_TEST_PROGRESS_THROTTLE_MS: u64 = 200;
pub const MAX_BLOCKS_PER_PHASE: u32 = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SpeedTestPhase {
    Download,
    Upload,
}

impl SpeedTestPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Download => "download",
            Self::Upload => "upload",
        }
    }
}

/// Evento `system:speedtest-progress` enviado pelo backend durante a medição.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedTestProgress {
    pub phase: SpeedTestPhase,
    pub bytes: u64,
    pub total_ms: u64,
    pub percent: u32,
    pub mbps: Option<f64>,
    pub elapsed_ms: u64,
}

/// Resultado final de `system_speedtest_start`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedTestResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    pub at: Option<String>,
    pub download_mbps: Option<f64>,
    pub upload_mbps: Option<f64>,
    pub download_bytes: u64,
    pub upload_bytes: u64,
    pub download_ms: Option<u64>,
    pub upload_ms: Option<u64>,
    pub latency_ms: Option<u64>,
    pub jitter_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Resposta de `system_speedtest_cancel`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedTestCancelResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

// ── Lógica pura (testada em `speedtest.test.rs`) ──────────────────────────

/// Monta a URL do endpoint neutro. Fase inválida ou bytes fora de (0, 64 MB]
/// devolvem `None` — nada de URL arbitrária vinda de fora.
pub fn build_speed_test_url(phase: SpeedTestPhase, bytes: u64) -> Option<String> {
    if bytes == 0 || bytes > SPEED_TEST_MAX_BYTES {
        return None;
    }
    let base = match phase {
        SpeedTestPhase::Download => SPEED_TEST_DOWNLOAD_URL,
        SpeedTestPhase::Upload => SPEED_TEST_UPLOAD_URL,
    };
    Some(format!("{base}?bytes={bytes}"))
}

/// Mbps a partir de bytes e milissegundos, arredondado a 1 casa. Entrada
/// zerada/inválida devolve `None` — nunca um número inventado.
pub fn compute_mbps(bytes: u64, duration_ms: u64) -> Option<f64> {
    if bytes == 0 || duration_ms == 0 {
        return None;
    }
    let mbps = (bytes as f64 * 8.0) / (duration_ms as f64 / 1000.0) / 1_000_000.0;
    if !mbps.is_finite() || mbps <= 0.0 {
        return None;
    }
    Some((mbps * 10.0).round() / 10.0)
}

/// Percentual inteiro de 0 a 100 (clamp); 0 quando a meta é inválida.
pub fn compute_percent(elapsed_ms: u64, total_ms: u64) -> u32 {
    if total_ms == 0 {
        return 0;
    }
    let value = (elapsed_ms as f64 / total_ms as f64) * 100.0;
    value.round().clamp(0.0, 100.0) as u32
}

/// Medição bruta de uma fase (antes de recortar o aquecimento).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RawMeasurement {
    pub bytes_total: u64,
    pub bytes_at_warmup: Option<u64>,
    pub started_ms: u64,
    pub warmup_ms: Option<u64>,
    pub ended_ms: u64,
    pub ttfb_ms: Option<u64>,
}

/// Janela efetivamente medida (bytes e duração), já sem o aquecimento.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MeasuredWindow {
    pub bytes: u64,
    pub duration_ms: u64,
}

/// Recorta a janela medida descartando o trecho de aquecimento quando a fase
/// passou dele; caso contrário usa a fase inteira.
pub fn compute_measured_window(raw: &RawMeasurement) -> Option<MeasuredWindow> {
    if raw.bytes_total == 0 || raw.ended_ms <= raw.started_ms {
        return None;
    }
    if let (Some(bytes_at_warmup), Some(warmup_ms)) = (raw.bytes_at_warmup, raw.warmup_ms) {
        if bytes_at_warmup > 0
            && bytes_at_warmup < raw.bytes_total
            && warmup_ms >= raw.started_ms
            && raw.ended_ms > warmup_ms
        {
            return Some(MeasuredWindow {
                bytes: raw.bytes_total - bytes_at_warmup,
                duration_ms: raw.ended_ms - warmup_ms,
            });
        }
    }
    Some(MeasuredWindow {
        bytes: raw.bytes_total,
        duration_ms: raw.ended_ms - raw.started_ms,
    })
}

pub fn empty_result() -> SpeedTestResult {
    SpeedTestResult {
        ok: false,
        cancelled: None,
        at: None,
        download_mbps: None,
        upload_mbps: None,
        download_bytes: 0,
        upload_bytes: 0,
        download_ms: None,
        upload_ms: None,
        latency_ms: None,
        jitter_ms: None,
        error: None,
    }
}

fn failed_result(error: &str) -> SpeedTestResult {
    SpeedTestResult {
        at: Some(crate::system::now_iso()),
        error: Some(error.to_owned()),
        ..empty_result()
    }
}

fn cancelled_result() -> SpeedTestResult {
    SpeedTestResult {
        cancelled: Some(true),
        error: Some("Teste de velocidade cancelado.".to_owned()),
        ..empty_result()
    }
}

fn partial_upload_failure(
    download_mbps: f64,
    download_window: MeasuredWindow,
    latency_ms: Option<u64>,
    error: &str,
) -> SpeedTestResult {
    SpeedTestResult {
        ok: false,
        cancelled: None,
        at: Some(crate::system::now_iso()),
        download_mbps: Some(download_mbps),
        upload_mbps: None,
        download_bytes: download_window.bytes,
        upload_bytes: 0,
        download_ms: Some(download_window.duration_ms),
        upload_ms: None,
        latency_ms,
        jitter_ms: None,
        error: Some(error.to_owned()),
    }
}

// ── Transporte e relógio injetáveis (testes sem rede real) ────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpeedTestTransportError {
    Timeout,
    HttpStatus(u16),
    Network,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpeedTestBlockOutcome {
    Completed,
    Aborted,
}

/// Cliente de transferência de um bloco. A implementação real usa WinHTTP;
/// testes injetam um transporte fake com relógio fake.
pub trait SpeedTestTransport {
    fn download_block(
        &self,
        url: &str,
        timeout_ms: u64,
        should_abort: &dyn Fn() -> bool,
        on_head: &mut dyn FnMut(),
        on_bytes: &mut dyn FnMut(u64),
    ) -> Result<SpeedTestBlockOutcome, SpeedTestTransportError>;

    fn upload_block(
        &self,
        url: &str,
        body_bytes: u64,
        timeout_ms: u64,
        should_abort: &dyn Fn() -> bool,
        on_bytes: &mut dyn FnMut(u64),
    ) -> Result<SpeedTestBlockOutcome, SpeedTestTransportError>;
}

/// Relógio monotônico em milissegundos (injetável nos testes).
pub trait SpeedTestClock {
    fn now_ms(&self) -> u64;
}

pub struct RealSpeedTestClock {
    started: Instant,
}

impl RealSpeedTestClock {
    pub fn new() -> Self {
        Self {
            started: Instant::now(),
        }
    }
}

impl Default for RealSpeedTestClock {
    fn default() -> Self {
        Self::new()
    }
}

impl SpeedTestClock for RealSpeedTestClock {
    fn now_ms(&self) -> u64 {
        let millis = self.started.elapsed().as_millis();
        u64::try_from(millis).unwrap_or(u64::MAX)
    }
}

// ── Orquestração pura das fases ───────────────────────────────────────────

#[derive(Debug, Clone, Copy)]
struct PhaseConfig {
    phase: SpeedTestPhase,
    duration_ms: u64,
    chunk_bytes: u64,
    max_bytes: u64,
}

enum PhaseFailure {
    Cancelled,
    Failed(SpeedTestTransportError),
}

#[allow(clippy::too_many_arguments)]
fn emit_phase_progress(
    on_progress: &mut dyn FnMut(SpeedTestProgress),
    config: PhaseConfig,
    total_bytes: u64,
    bytes_at_warmup: Option<u64>,
    warmup_ms: Option<u64>,
    started_ms: u64,
    now_ms: u64,
) {
    let raw = RawMeasurement {
        bytes_total: total_bytes,
        bytes_at_warmup,
        started_ms,
        warmup_ms,
        ended_ms: now_ms,
        ttfb_ms: None,
    };
    let window = compute_measured_window(&raw);
    let mbps = window.and_then(|window| compute_mbps(window.bytes, window.duration_ms));
    on_progress(SpeedTestProgress {
        phase: config.phase,
        bytes: total_bytes,
        total_ms: config.duration_ms.max(1),
        percent: compute_percent(now_ms.saturating_sub(started_ms), config.duration_ms),
        mbps,
        elapsed_ms: now_ms.saturating_sub(started_ms),
    });
}

fn execute_phase(
    transport: &dyn SpeedTestTransport,
    clock: &dyn SpeedTestClock,
    cancel: &dyn Fn() -> bool,
    on_progress: &mut dyn FnMut(SpeedTestProgress),
    config: PhaseConfig,
) -> Result<RawMeasurement, PhaseFailure> {
    let started_ms = clock.now_ms();
    let duration_ms = config.duration_ms.max(1);
    let deadline = started_ms.saturating_add(duration_ms);
    let warmup_span = ((duration_ms as f64) * SPEED_TEST_WARMUP_FRACTION).floor() as u64;
    let warmup_deadline = started_ms.saturating_add(warmup_span.max(1));
    let total = Cell::new(0u64);
    let bytes_at_warmup = Cell::new(None::<u64>);
    let warmup_at = Cell::new(None::<u64>);
    let ttfb_ms = Cell::new(None::<u64>);
    let last_emit = Cell::new(started_ms);
    let mut blocks = 0u32;

    loop {
        if cancel() {
            return Err(PhaseFailure::Cancelled);
        }
        let now = clock.now_ms();
        if now >= deadline || total.get() >= config.max_bytes || blocks >= MAX_BLOCKS_PER_PHASE {
            break;
        }
        let Some(url) = build_speed_test_url(config.phase, config.chunk_bytes) else {
            return Err(PhaseFailure::Failed(SpeedTestTransportError::Network));
        };
        blocks += 1;
        let request_timeout_ms = deadline.saturating_sub(now).clamp(1, 5_000);
        let before_block = total.get();
        let block_outcome = {
            let should_abort =
                || cancel() || clock.now_ms() >= deadline || total.get() >= config.max_bytes;
            let mut on_bytes = |bytes: u64| {
                if bytes == 0 {
                    return;
                }
                let updated = total.get().saturating_add(bytes);
                total.set(updated);
                let agora = clock.now_ms();
                if bytes_at_warmup.get().is_none() && agora >= warmup_deadline {
                    bytes_at_warmup.set(Some(updated));
                    warmup_at.set(Some(agora));
                }
                if agora.saturating_sub(last_emit.get()) >= SPEED_TEST_PROGRESS_THROTTLE_MS {
                    last_emit.set(agora);
                    emit_phase_progress(
                        on_progress,
                        config,
                        updated,
                        bytes_at_warmup.get(),
                        warmup_at.get(),
                        started_ms,
                        agora,
                    );
                }
            };
            match config.phase {
                SpeedTestPhase::Download => {
                    let mut on_head = || {
                        if ttfb_ms.get().is_none() {
                            ttfb_ms.set(Some(clock.now_ms().saturating_sub(started_ms)));
                        }
                    };
                    transport.download_block(
                        &url,
                        request_timeout_ms,
                        &should_abort,
                        &mut on_head,
                        &mut on_bytes,
                    )
                }
                SpeedTestPhase::Upload => transport.upload_block(
                    &url,
                    config.chunk_bytes,
                    request_timeout_ms,
                    &should_abort,
                    &mut on_bytes,
                ),
            }
        };
        if cancel() {
            return Err(PhaseFailure::Cancelled);
        }
        match block_outcome {
            Ok(SpeedTestBlockOutcome::Completed) => {
                if total.get() == before_block {
                    // Bloco concluído sem bytes: não adianta repetir.
                    return Err(PhaseFailure::Failed(SpeedTestTransportError::Network));
                }
            }
            Ok(SpeedTestBlockOutcome::Aborted) => break,
            Err(error) => {
                if total.get() > 0 {
                    // Já há bytes medidos: entrega o que foi possível medir.
                    break;
                }
                return Err(PhaseFailure::Failed(error));
            }
        }
    }
    if cancel() {
        return Err(PhaseFailure::Cancelled);
    }
    let ended_ms = clock.now_ms();
    emit_phase_progress(
        on_progress,
        config,
        total.get(),
        bytes_at_warmup.get(),
        warmup_at.get(),
        started_ms,
        ended_ms,
    );
    Ok(RawMeasurement {
        bytes_total: total.get(),
        bytes_at_warmup: bytes_at_warmup.get(),
        started_ms,
        warmup_ms: warmup_at.get(),
        ended_ms,
        ttfb_ms: ttfb_ms.get(),
    })
}

fn safe_transport_detail(error: SpeedTestTransportError) -> String {
    match error {
        SpeedTestTransportError::Timeout => "tempo esgotado".to_owned(),
        SpeedTestTransportError::HttpStatus(status) => format!("HTTP {status}"),
        SpeedTestTransportError::Network => "erro de rede".to_owned(),
    }
}

fn log_phase_failure(phase: SpeedTestPhase, error: SpeedTestTransportError) {
    logger::warn(
        SCOPE,
        &format!(
            "falha ao medir {}: {}",
            phase.as_str(),
            safe_transport_detail(error)
        ),
    );
}

/// Executa o teste completo (download + upload) com transporte, relógio e
/// callback de progresso injetados. Nunca entra em pânico nem acessa rede
/// além do transporte recebido.
pub fn run_speed_test_with(
    transport: &dyn SpeedTestTransport,
    clock: &dyn SpeedTestClock,
    cancel: &dyn Fn() -> bool,
    on_progress: &mut dyn FnMut(SpeedTestProgress),
) -> SpeedTestResult {
    let inicio = clock.now_ms();
    let total_deadline = inicio.saturating_add(SPEED_TEST_TOTAL_TIMEOUT_MS);

    if cancel() {
        logger::info(SCOPE, "teste cancelado pelo usuário");
        return cancelled_result();
    }

    let restante_download = total_deadline.saturating_sub(clock.now_ms());
    if restante_download == 0 {
        return failed_result(
            "O teste de velocidade demorou mais de 20 segundos e foi interrompido.",
        );
    }
    let download_config = PhaseConfig {
        phase: SpeedTestPhase::Download,
        duration_ms: SPEED_TEST_DOWNLOAD_MAX_MS.min(restante_download).max(1),
        chunk_bytes: SPEED_TEST_DOWNLOAD_CHUNK_BYTES,
        max_bytes: SPEED_TEST_DOWNLOAD_MAX_BYTES,
    };
    let download = match execute_phase(transport, clock, cancel, on_progress, download_config) {
        Ok(raw) => raw,
        Err(PhaseFailure::Cancelled) => {
            logger::info(SCOPE, "teste cancelado pelo usuário");
            return cancelled_result();
        }
        Err(PhaseFailure::Failed(error)) => {
            log_phase_failure(SpeedTestPhase::Download, error);
            return failed_result(
                "Não foi possível medir o download. Verifique a conexão e tente novamente.",
            );
        }
    };
    let Some(janela_download) = compute_measured_window(&download) else {
        return failed_result(
            "O download não transferiu bytes suficientes. Verifique a conexão e tente novamente.",
        );
    };
    let Some(download_mbps) = compute_mbps(janela_download.bytes, janela_download.duration_ms)
    else {
        return failed_result(
            "O download não transferiu bytes suficientes. Verifique a conexão e tente novamente.",
        );
    };
    if cancel() {
        logger::info(SCOPE, "teste cancelado pelo usuário");
        return cancelled_result();
    }

    let restante_upload = total_deadline.saturating_sub(clock.now_ms());
    if restante_upload == 0 {
        logger::warn(
            SCOPE,
            "download medido, mas tempo total encerrou antes do upload",
        );
        return partial_upload_failure(
            download_mbps,
            janela_download,
            download.ttfb_ms,
            "O tempo total do teste acabou antes do upload. O download foi medido.",
        );
    }
    let upload_config = PhaseConfig {
        phase: SpeedTestPhase::Upload,
        duration_ms: SPEED_TEST_UPLOAD_MAX_MS.min(restante_upload).max(1),
        chunk_bytes: SPEED_TEST_UPLOAD_CHUNK_BYTES,
        max_bytes: SPEED_TEST_UPLOAD_MAX_BYTES,
    };
    let upload = match execute_phase(transport, clock, cancel, on_progress, upload_config) {
        Ok(raw) => raw,
        Err(PhaseFailure::Cancelled) => {
            logger::info(SCOPE, "teste cancelado pelo usuário");
            return cancelled_result();
        }
        Err(PhaseFailure::Failed(error)) => {
            log_phase_failure(SpeedTestPhase::Upload, error);
            return partial_upload_failure(
                download_mbps,
                janela_download,
                download.ttfb_ms,
                "O download foi medido, mas o upload falhou. Verifique a conexão e tente novamente.",
            );
        }
    };
    let Some(janela_upload) = compute_measured_window(&upload) else {
        return partial_upload_failure(
            download_mbps,
            janela_download,
            download.ttfb_ms,
            "O download foi medido, mas o upload não transferiu bytes suficientes.",
        );
    };
    let Some(upload_mbps) = compute_mbps(janela_upload.bytes, janela_upload.duration_ms) else {
        return partial_upload_failure(
            download_mbps,
            janela_download,
            download.ttfb_ms,
            "O download foi medido, mas o upload não transferiu bytes suficientes.",
        );
    };

    logger::info(
        SCOPE,
        &format!(
            "teste concluído: download {download_mbps} Mbps ({} bytes em {} ms), upload {upload_mbps} Mbps ({} bytes em {} ms)",
            janela_download.bytes, janela_download.duration_ms, janela_upload.bytes, janela_upload.duration_ms
        ),
    );
    SpeedTestResult {
        ok: true,
        cancelled: None,
        at: Some(crate::system::now_iso()),
        download_mbps: Some(download_mbps),
        upload_mbps: Some(upload_mbps),
        download_bytes: janela_download.bytes,
        upload_bytes: janela_upload.bytes,
        download_ms: Some(janela_download.duration_ms),
        upload_ms: Some(janela_upload.duration_ms),
        latency_ms: download.ttfb_ms,
        jitter_ms: None,
        error: None,
    }
}

// ── Estado do teste (um por vez, cancelável) ──────────────────────────────

#[derive(Debug, Default)]
pub struct SpeedTestState {
    running: AtomicBool,
    cancel_requested: AtomicBool,
}

/// Guarda RAII: libera o estado do teste mesmo em caminho de erro.
pub struct SpeedTestRunGuard {
    state: Arc<SpeedTestState>,
}

impl Drop for SpeedTestRunGuard {
    fn drop(&mut self) {
        self.state.cancel_requested.store(false, Ordering::Release);
        self.state.running.store(false, Ordering::Release);
    }
}

impl SpeedTestState {
    pub fn new() -> Self {
        Self::default()
    }

    /// Reserva o teste; `None` quando já existe outro em andamento.
    pub fn try_begin(self: &Arc<Self>) -> Option<SpeedTestRunGuard> {
        if self
            .running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return None;
        }
        self.cancel_requested.store(false, Ordering::Release);
        Some(SpeedTestRunGuard {
            state: Arc::clone(self),
        })
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::Acquire)
    }

    pub fn is_cancel_requested(&self) -> bool {
        self.cancel_requested.load(Ordering::Acquire)
    }

    /// Pede o cancelamento do teste em andamento (não faz nada se não houver).
    pub fn cancel(&self) -> SpeedTestCancelResult {
        if !self.is_running() {
            return SpeedTestCancelResult {
                ok: false,
                error: Some("Nenhum teste de velocidade em andamento.".to_owned()),
            };
        }
        self.cancel_requested.store(true, Ordering::Release);
        SpeedTestCancelResult {
            ok: true,
            error: None,
        }
    }
}

// ── Transporte real (WinHTTP nativo, sem dependências novas) ──────────────

pub struct RealSpeedTestTransport {
    #[cfg(windows)]
    inner: platform::TransportInner,
    #[cfg(not(windows))]
    _private: (),
}

impl RealSpeedTestTransport {
    pub fn new() -> Self {
        Self {
            #[cfg(windows)]
            inner: platform::TransportInner::default(),
            #[cfg(not(windows))]
            _private: (),
        }
    }
}

impl Default for RealSpeedTestTransport {
    fn default() -> Self {
        Self::new()
    }
}

impl SpeedTestTransport for RealSpeedTestTransport {
    fn download_block(
        &self,
        url: &str,
        timeout_ms: u64,
        should_abort: &dyn Fn() -> bool,
        on_head: &mut dyn FnMut(),
        on_bytes: &mut dyn FnMut(u64),
    ) -> Result<SpeedTestBlockOutcome, SpeedTestTransportError> {
        #[cfg(windows)]
        {
            self.inner
                .download_block(url, timeout_ms, should_abort, on_head, on_bytes)
        }
        #[cfg(not(windows))]
        {
            let _ = (url, timeout_ms, should_abort, on_head, on_bytes);
            Err(SpeedTestTransportError::Network)
        }
    }

    fn upload_block(
        &self,
        url: &str,
        body_bytes: u64,
        timeout_ms: u64,
        should_abort: &dyn Fn() -> bool,
        on_bytes: &mut dyn FnMut(u64),
    ) -> Result<SpeedTestBlockOutcome, SpeedTestTransportError> {
        #[cfg(windows)]
        {
            self.inner
                .upload_block(url, body_bytes, timeout_ms, should_abort, on_bytes)
        }
        #[cfg(not(windows))]
        {
            let _ = (url, body_bytes, timeout_ms, should_abort, on_bytes);
            Err(SpeedTestTransportError::Network)
        }
    }
}

/// Executa o teste real (Cloudflare Speed via WinHTTP) com progresso emitido
/// pelo callback recebido.
pub fn run_speed_test(
    cancel: &dyn Fn() -> bool,
    on_progress: &mut dyn FnMut(SpeedTestProgress),
) -> SpeedTestResult {
    let transport = RealSpeedTestTransport::new();
    let clock = RealSpeedTestClock::new();
    run_speed_test_with(&transport, &clock, cancel, on_progress)
}

/// O cliente só aceita as URLs HTTPS montadas pelo próprio backend; confirma
/// que a constante pública continua sendo um alvo válido para o parser.
pub fn built_in_endpoints_are_https() -> bool {
    parse_https_url(SPEED_TEST_DOWNLOAD_URL).is_some()
        && parse_https_url(SPEED_TEST_UPLOAD_URL).is_some()
}

#[cfg(windows)]
mod platform {
    use super::{SpeedTestBlockOutcome, SpeedTestTransportError};
    use crate::updates::release::{parse_https_url, HttpsUrl};
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::io;
    use std::ptr;

    type WinHandle = *mut c_void;

    const USER_AGENT: &str = "Kolnd-Hub-SpeedTest";
    const WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY: u32 = 4;
    const WINHTTP_FLAG_SECURE: u32 = 0x0080_0000;
    const WINHTTP_OPTION_REDIRECT_POLICY: u32 = 88;
    const WINHTTP_OPTION_REDIRECT_POLICY_NEVER: u32 = 0;
    const WINHTTP_QUERY_STATUS_CODE: u32 = 19;
    const WINHTTP_QUERY_FLAG_NUMBER: u32 = 0x2000_0000;
    const ERROR_WINHTTP_TIMEOUT: u32 = 12_002;
    const READ_BUFFER_BYTES: usize = 32 * 1024;
    const WRITE_CHUNK_BYTES: usize = 64 * 1024;
    const MAX_RESPONSE_DRAIN_BYTES: usize = 64 * 1024;

    #[link(name = "winhttp")]
    unsafe extern "system" {
        fn WinHttpOpen(
            agent: *const u16,
            access_type: u32,
            proxy_name: *const u16,
            proxy_bypass: *const u16,
            flags: u32,
        ) -> WinHandle;
        fn WinHttpConnect(
            session: WinHandle,
            server_name: *const u16,
            server_port: u16,
            reserved: u32,
        ) -> WinHandle;
        fn WinHttpOpenRequest(
            connect: WinHandle,
            verb: *const u16,
            object_name: *const u16,
            version: *const u16,
            referrer: *const u16,
            accept_types: *const *const u16,
            flags: u32,
        ) -> WinHandle;
        fn WinHttpSetOption(
            handle: WinHandle,
            option: u32,
            buffer: *const c_void,
            buffer_length: u32,
        ) -> i32;
        fn WinHttpSetTimeouts(
            handle: WinHandle,
            resolve_timeout: i32,
            connect_timeout: i32,
            send_timeout: i32,
            receive_timeout: i32,
        ) -> i32;
        fn WinHttpSendRequest(
            request: WinHandle,
            headers: *const u16,
            headers_length: u32,
            optional: *const c_void,
            optional_length: u32,
            total_length: u32,
            context: usize,
        ) -> i32;
        fn WinHttpWriteData(
            request: WinHandle,
            buffer: *const c_void,
            bytes_to_write: u32,
            bytes_written: *mut u32,
        ) -> i32;
        fn WinHttpReceiveResponse(request: WinHandle, reserved: *mut c_void) -> i32;
        fn WinHttpQueryHeaders(
            request: WinHandle,
            info_level: u32,
            name: *const u16,
            buffer: *mut c_void,
            buffer_length: *mut u32,
            index: *mut u32,
        ) -> i32;
        fn WinHttpReadData(
            request: WinHandle,
            buffer: *mut c_void,
            bytes_to_read: u32,
            bytes_read: *mut u32,
        ) -> i32;
        fn WinHttpCloseHandle(handle: WinHandle) -> i32;
    }

    fn to_wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn map_win_error() -> SpeedTestTransportError {
        let code = io::Error::last_os_error().raw_os_error().unwrap_or(0) as u32;
        if code == ERROR_WINHTTP_TIMEOUT {
            SpeedTestTransportError::Timeout
        } else {
            SpeedTestTransportError::Network
        }
    }

    struct Handle(WinHandle);

    impl Handle {
        fn from_raw(raw: WinHandle) -> Result<Self, SpeedTestTransportError> {
            if raw.is_null() {
                Err(map_win_error())
            } else {
                Ok(Self(raw))
            }
        }
    }

    impl Drop for Handle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: o handle veio de uma API WinHTTP e é fechado uma única vez.
                unsafe {
                    WinHttpCloseHandle(self.0);
                }
            }
        }
    }

    /// Conexão persistente (sessão + connect do WinHTTP). A ordem de drop fecha
    /// o connect antes da sessão.
    struct Connection {
        connect: Handle,
        session: Handle,
    }

    impl Connection {
        fn open(host: &str, port: u16) -> Result<Self, SpeedTestTransportError> {
            let agent = to_wide(USER_AGENT);
            // SAFETY: agent termina em NUL e permanece vivo durante a chamada.
            let session_raw = unsafe {
                WinHttpOpen(
                    agent.as_ptr(),
                    WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                    ptr::null(),
                    ptr::null(),
                    0,
                )
            };
            let session = Handle::from_raw(session_raw)?;
            let host_wide = to_wide(host);
            // SAFETY: host termina em NUL; o handle de sessão está vivo.
            let connect_raw = unsafe { WinHttpConnect(session.0, host_wide.as_ptr(), port, 0) };
            let connect = Handle::from_raw(connect_raw)?;
            Ok(Self { connect, session })
        }

        fn set_timeouts(&self, timeout_ms: u64) -> Result<(), SpeedTestTransportError> {
            let timeout = i32::try_from(timeout_ms.clamp(1, 60_000)).unwrap_or(5_000);
            // SAFETY: handle de sessão válido.
            let ok =
                unsafe { WinHttpSetTimeouts(self.session.0, timeout, timeout, timeout, timeout) };
            if ok == 0 {
                return Err(map_win_error());
            }
            Ok(())
        }
    }

    fn open_request(
        connection: &Connection,
        verb: &str,
        path_and_query: &str,
    ) -> Result<Handle, SpeedTestTransportError> {
        let verb_wide = to_wide(verb);
        let object_wide = to_wide(path_and_query);
        // SAFETY: verb/objeto terminam em NUL; o connect permanece vivo.
        let request_raw = unsafe {
            WinHttpOpenRequest(
                connection.connect.0,
                verb_wide.as_ptr(),
                object_wide.as_ptr(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                WINHTTP_FLAG_SECURE,
            )
        };
        let request = Handle::from_raw(request_raw)?;
        // Redirecionamentos não são seguidos (endpoint fixo do backend).
        let policy: u32 = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
        // SAFETY: option aponta para u32 vivo durante a chamada.
        let ok = unsafe {
            WinHttpSetOption(
                request.0,
                WINHTTP_OPTION_REDIRECT_POLICY,
                (&policy as *const u32).cast::<c_void>(),
                std::mem::size_of::<u32>() as u32,
            )
        };
        if ok == 0 {
            return Err(map_win_error());
        }
        Ok(request)
    }

    fn query_status(request: WinHandle) -> Result<u16, SpeedTestTransportError> {
        let mut status: u32 = 0;
        let mut length = std::mem::size_of::<u32>() as u32;
        // SAFETY: buffer aponta para u32 vivo; `WINHTTP_QUERY_FLAG_NUMBER` pede número.
        let ok = unsafe {
            WinHttpQueryHeaders(
                request,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                ptr::null(),
                (&mut status as *mut u32).cast::<c_void>(),
                &mut length,
                ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(map_win_error());
        }
        Ok(u16::try_from(status).unwrap_or(0))
    }

    fn download_request(
        connection: &Connection,
        path_and_query: &str,
        timeout_ms: u64,
        should_abort: &dyn Fn() -> bool,
        on_head: &mut dyn FnMut(),
        on_bytes: &mut dyn FnMut(u64),
    ) -> Result<SpeedTestBlockOutcome, SpeedTestTransportError> {
        connection.set_timeouts(timeout_ms)?;
        let request = open_request(connection, "GET", path_and_query)?;
        let headers = to_wide("Accept: */*\r\nUser-Agent: Kolnd-Hub-SpeedTest\r\n");
        // SAFETY: cabeçalhos terminam em NUL; GET sem corpo.
        let sent = unsafe {
            WinHttpSendRequest(request.0, headers.as_ptr(), u32::MAX, ptr::null(), 0, 0, 0)
        };
        if sent == 0 {
            return Err(map_win_error());
        }
        // SAFETY: requisição válida e viva.
        if unsafe { WinHttpReceiveResponse(request.0, ptr::null_mut()) } == 0 {
            return Err(map_win_error());
        }
        let status = query_status(request.0)?;
        if !(200..300).contains(&status) {
            return Err(SpeedTestTransportError::HttpStatus(status));
        }
        on_head();
        let mut buffer = [0u8; READ_BUFFER_BYTES];
        loop {
            if should_abort() {
                return Ok(SpeedTestBlockOutcome::Aborted);
            }
            let mut read: u32 = 0;
            // SAFETY: buffer tem READ_BUFFER_BYTES bytes e `read` aponta para u32 vivo.
            let ok = unsafe {
                WinHttpReadData(
                    request.0,
                    buffer.as_mut_ptr().cast::<c_void>(),
                    buffer.len() as u32,
                    &mut read,
                )
            };
            if ok == 0 {
                if should_abort() {
                    return Ok(SpeedTestBlockOutcome::Aborted);
                }
                return Err(map_win_error());
            }
            if read == 0 {
                return Ok(SpeedTestBlockOutcome::Completed);
            }
            on_bytes(u64::from(read));
        }
    }

    fn upload_request(
        connection: &Connection,
        path_and_query: &str,
        body_bytes: u64,
        timeout_ms: u64,
        should_abort: &dyn Fn() -> bool,
        on_bytes: &mut dyn FnMut(u64),
    ) -> Result<SpeedTestBlockOutcome, SpeedTestTransportError> {
        let total_length =
            u32::try_from(body_bytes).map_err(|_| SpeedTestTransportError::Network)?;
        connection.set_timeouts(timeout_ms)?;
        let request = open_request(connection, "POST", path_and_query)?;
        let headers = to_wide(
            "Accept: */*\r\nContent-Type: application/octet-stream\r\nUser-Agent: Kolnd-Hub-SpeedTest\r\n",
        );
        // SAFETY: cabeçalhos terminam em NUL; o corpo é enviado depois via WriteData.
        let sent = unsafe {
            WinHttpSendRequest(
                request.0,
                headers.as_ptr(),
                u32::MAX,
                ptr::null(),
                0,
                total_length,
                0,
            )
        };
        if sent == 0 {
            return Err(map_win_error());
        }
        let buffer = [0u8; WRITE_CHUNK_BYTES];
        let mut written_total = 0u64;
        while written_total < body_bytes {
            if should_abort() {
                return Ok(SpeedTestBlockOutcome::Aborted);
            }
            let remaining = body_bytes - written_total;
            let chunk = remaining.min(buffer.len() as u64) as u32;
            let mut written: u32 = 0;
            // SAFETY: buffer tem `chunk` bytes válidos e `written` aponta para u32 vivo.
            let ok = unsafe {
                WinHttpWriteData(
                    request.0,
                    buffer.as_ptr().cast::<c_void>(),
                    chunk,
                    &mut written,
                )
            };
            if ok == 0 {
                if should_abort() {
                    return Ok(SpeedTestBlockOutcome::Aborted);
                }
                return Err(map_win_error());
            }
            if written == 0 {
                return Err(SpeedTestTransportError::Network);
            }
            let written = written.min(chunk);
            written_total = written_total.saturating_add(u64::from(written));
            on_bytes(u64::from(written));
        }
        if should_abort() {
            return Ok(SpeedTestBlockOutcome::Aborted);
        }
        // SAFETY: requisição válida e viva.
        if unsafe { WinHttpReceiveResponse(request.0, ptr::null_mut()) } == 0 {
            if should_abort() {
                return Ok(SpeedTestBlockOutcome::Aborted);
            }
            return Err(map_win_error());
        }
        let status = query_status(request.0)?;
        if !(200..300).contains(&status) {
            return Err(SpeedTestTransportError::HttpStatus(status));
        }
        // Drena o corpo pequeno da resposta para liberar a conexão keep-alive.
        let mut buffer = [0u8; 1024];
        let mut drained = 0usize;
        while drained < MAX_RESPONSE_DRAIN_BYTES {
            if should_abort() {
                break;
            }
            let mut read: u32 = 0;
            // SAFETY: buffer válido e `read` aponta para u32 vivo.
            let ok = unsafe {
                WinHttpReadData(
                    request.0,
                    buffer.as_mut_ptr().cast::<c_void>(),
                    buffer.len() as u32,
                    &mut read,
                )
            };
            if ok == 0 || read == 0 {
                break;
            }
            drained += read as usize;
        }
        if should_abort() {
            return Ok(SpeedTestBlockOutcome::Aborted);
        }
        Ok(SpeedTestBlockOutcome::Completed)
    }

    #[derive(Default)]
    pub(super) struct TransportInner {
        connection: RefCell<Option<Connection>>,
    }

    impl TransportInner {
        fn ensure_connection(
            &self,
            parsed: &HttpsUrl,
            timeout_ms: u64,
        ) -> Result<(), SpeedTestTransportError> {
            let has_connection = self.connection.borrow().is_some();
            if has_connection {
                return Ok(());
            }
            let connection = Connection::open(&parsed.host, parsed.port)?;
            connection.set_timeouts(timeout_ms)?;
            *self.connection.borrow_mut() = Some(connection);
            Ok(())
        }

        pub(super) fn download_block(
            &self,
            url: &str,
            timeout_ms: u64,
            should_abort: &dyn Fn() -> bool,
            on_head: &mut dyn FnMut(),
            on_bytes: &mut dyn FnMut(u64),
        ) -> Result<SpeedTestBlockOutcome, SpeedTestTransportError> {
            let parsed = parse_https_url(url).ok_or(SpeedTestTransportError::Network)?;
            self.ensure_connection(&parsed, timeout_ms)?;
            let outcome = {
                let slot = self.connection.borrow();
                let connection = slot.as_ref().ok_or(SpeedTestTransportError::Network)?;
                download_request(
                    connection,
                    &parsed.path_and_query,
                    timeout_ms,
                    should_abort,
                    on_head,
                    on_bytes,
                )
            };
            if outcome.is_err() {
                self.connection.borrow_mut().take();
            }
            outcome
        }

        pub(super) fn upload_block(
            &self,
            url: &str,
            body_bytes: u64,
            timeout_ms: u64,
            should_abort: &dyn Fn() -> bool,
            on_bytes: &mut dyn FnMut(u64),
        ) -> Result<SpeedTestBlockOutcome, SpeedTestTransportError> {
            let parsed = parse_https_url(url).ok_or(SpeedTestTransportError::Network)?;
            self.ensure_connection(&parsed, timeout_ms)?;
            let outcome = {
                let slot = self.connection.borrow();
                let connection = slot.as_ref().ok_or(SpeedTestTransportError::Network)?;
                upload_request(
                    connection,
                    &parsed.path_and_query,
                    body_bytes,
                    timeout_ms,
                    should_abort,
                    on_bytes,
                )
            };
            if outcome.is_err() {
                self.connection.borrow_mut().take();
            }
            outcome
        }
    }
}

#[cfg(test)]
#[path = "speedtest.test.rs"]
mod tests;
