use super::*;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

struct FakeClock {
    now: AtomicU64,
}

impl FakeClock {
    fn new(start: u64) -> Self {
        Self {
            now: AtomicU64::new(start),
        }
    }

    fn advance(&self, delta: u64) {
        self.now.fetch_add(delta, Ordering::SeqCst);
    }
}

impl SpeedTestClock for FakeClock {
    fn now_ms(&self) -> u64 {
        self.now.load(Ordering::SeqCst)
    }
}

struct FakeTransport {
    clock: Arc<FakeClock>,
    download_head_ms: u64,
    download_step_ms: u64,
    download_bytes_per_step: u64,
    upload_step_ms: u64,
    upload_bytes_per_step: u64,
    download_error: Option<SpeedTestTransportError>,
    upload_error: Option<SpeedTestTransportError>,
    cancel_after_bytes: Option<(Arc<AtomicBool>, u64)>,
    sent_download: AtomicU64,
    head_pending: AtomicBool,
}

impl FakeTransport {
    fn new(clock: Arc<FakeClock>) -> Self {
        Self {
            clock,
            download_head_ms: 10,
            download_step_ms: 250,
            download_bytes_per_step: 1_000_000,
            upload_step_ms: 250,
            upload_bytes_per_step: 1_000_000,
            download_error: None,
            upload_error: None,
            cancel_after_bytes: None,
            sent_download: AtomicU64::new(0),
            head_pending: AtomicBool::new(true),
        }
    }
}

impl SpeedTestTransport for FakeTransport {
    fn download_block(
        &self,
        url: &str,
        _timeout_ms: u64,
        should_abort: &dyn Fn() -> bool,
        on_head: &mut dyn FnMut(),
        on_bytes: &mut dyn FnMut(u64),
    ) -> Result<SpeedTestBlockOutcome, SpeedTestTransportError> {
        assert!(url.starts_with(SPEED_TEST_DOWNLOAD_URL));
        if should_abort() {
            return Ok(SpeedTestBlockOutcome::Aborted);
        }
        if let Some(error) = self.download_error {
            return Err(error);
        }
        if self.head_pending.swap(false, Ordering::SeqCst) && self.download_head_ms > 0 {
            self.clock.advance(self.download_head_ms);
        }
        on_head();
        if should_abort() {
            return Ok(SpeedTestBlockOutcome::Aborted);
        }
        self.clock.advance(self.download_step_ms);
        on_bytes(self.download_bytes_per_step);
        self.sent_download
            .fetch_add(self.download_bytes_per_step, Ordering::SeqCst);
        if let Some((flag, threshold)) = &self.cancel_after_bytes {
            if self.sent_download.load(Ordering::SeqCst) >= *threshold {
                flag.store(true, Ordering::SeqCst);
            }
        }
        if should_abort() {
            return Ok(SpeedTestBlockOutcome::Aborted);
        }
        Ok(SpeedTestBlockOutcome::Completed)
    }

    fn upload_block(
        &self,
        url: &str,
        body_bytes: u64,
        _timeout_ms: u64,
        should_abort: &dyn Fn() -> bool,
        on_bytes: &mut dyn FnMut(u64),
    ) -> Result<SpeedTestBlockOutcome, SpeedTestTransportError> {
        assert!(url.starts_with(SPEED_TEST_UPLOAD_URL));
        assert_eq!(body_bytes, SPEED_TEST_UPLOAD_CHUNK_BYTES);
        if should_abort() {
            return Ok(SpeedTestBlockOutcome::Aborted);
        }
        if let Some(error) = self.upload_error {
            return Err(error);
        }
        self.clock.advance(self.upload_step_ms);
        on_bytes(self.upload_bytes_per_step);
        if should_abort() {
            return Ok(SpeedTestBlockOutcome::Aborted);
        }
        Ok(SpeedTestBlockOutcome::Completed)
    }
}

fn run_fake(transport: &FakeTransport, cancel: &dyn Fn() -> bool) -> SpeedTestResult {
    let mut progress = Vec::new();
    let _ = &mut progress;
    run_speed_test_with(transport, transport.clock.as_ref(), cancel, &mut |event| {
        progress.push(event)
    })
}

#[test]
fn endpoints_e_urls_seguem_a_allowlist_e_teto() {
    assert!(built_in_endpoints_are_https());
    assert_eq!(
        build_speed_test_url(SpeedTestPhase::Download, 1024),
        Some("https://speed.cloudflare.com/__down?bytes=1024".to_owned())
    );
    assert_eq!(
        build_speed_test_url(SpeedTestPhase::Upload, 2048),
        Some("https://speed.cloudflare.com/__up?bytes=2048".to_owned())
    );
    assert!(build_speed_test_url(SpeedTestPhase::Download, 0).is_none());
    assert!(build_speed_test_url(SpeedTestPhase::Upload, SPEED_TEST_MAX_BYTES + 1).is_none());
    assert!(build_speed_test_url(SpeedTestPhase::Upload, SPEED_TEST_MAX_BYTES).is_some());
}

#[test]
fn calculo_de_mbps_e_percentual_sao_deterministicos() {
    assert_eq!(compute_mbps(1_000_000, 1000), Some(8.0));
    assert_eq!(compute_mbps(500_000, 500), Some(8.0));
    assert_eq!(compute_mbps(0, 1000), None);
    assert_eq!(compute_mbps(1_000_000, 0), None);
    assert_eq!(compute_mbps(123_456, 1000), Some(1.0));
    assert_eq!(compute_percent(0, 1000), 0);
    assert_eq!(compute_percent(500, 1000), 50);
    assert_eq!(compute_percent(5000, 1000), 100);
    assert_eq!(compute_percent(100, 0), 0);
}

#[test]
fn janela_medida_descarta_aquecimento_quando_valido() {
    let raw = RawMeasurement {
        bytes_total: 20_000_000,
        bytes_at_warmup: Some(4_000_000),
        started_ms: 0,
        warmup_ms: Some(1010),
        ended_ms: 5010,
        ttfb_ms: Some(10),
    };
    let window = compute_measured_window(&raw).unwrap();
    assert_eq!(window.bytes, 16_000_000);
    assert_eq!(window.duration_ms, 4000);

    // Sem aquecimento válido usa a fase inteira.
    let full = RawMeasurement {
        bytes_total: 5_000_000,
        bytes_at_warmup: Some(5_000_000),
        started_ms: 100,
        warmup_ms: Some(400),
        ended_ms: 900,
        ttfb_ms: None,
    };
    assert_eq!(
        compute_measured_window(&full),
        Some(MeasuredWindow {
            bytes: 5_000_000,
            duration_ms: 800
        })
    );
    let invalid = RawMeasurement {
        bytes_total: 0,
        bytes_at_warmup: None,
        started_ms: 0,
        warmup_ms: None,
        ended_ms: 100,
        ttfb_ms: None,
    };
    assert!(compute_measured_window(&invalid).is_none());
    let zero_ms = RawMeasurement {
        bytes_total: 100,
        bytes_at_warmup: None,
        started_ms: 100,
        warmup_ms: None,
        ended_ms: 100,
        ttfb_ms: None,
    };
    assert!(compute_measured_window(&zero_ms).is_none());
}

#[test]
fn teste_completo_mede_download_upload_e_latencia() {
    let clock = Arc::new(FakeClock::new(0));
    let transport = FakeTransport::new(Arc::clone(&clock));
    let result = run_fake(&transport, &|| false);
    assert!(result.ok, "resultado: {result:?}");
    assert_eq!(result.cancelled, None);
    assert!(result.at.is_some());
    assert_eq!(result.download_mbps, Some(32.0));
    assert_eq!(result.upload_mbps, Some(32.0));
    assert_eq!(result.download_bytes, 16_000_000);
    assert_eq!(result.upload_bytes, 12_000_000);
    assert_eq!(result.download_ms, Some(4000));
    assert_eq!(result.upload_ms, Some(3000));
    assert_eq!(result.latency_ms, Some(10));
    assert_eq!(result.jitter_ms, None);
    assert!(result.error.is_none());
}

#[test]
fn progresso_emitido_e_monotonico_com_throttle() {
    let clock = Arc::new(FakeClock::new(0));
    let transport = FakeTransport::new(Arc::clone(&clock));
    let mut progress = Vec::new();
    let result = run_speed_test_with(&transport, clock.as_ref(), &|| false, &mut |event| {
        progress.push(event)
    });
    assert!(result.ok);
    let download: Vec<_> = progress
        .iter()
        .filter(|event| event.phase == SpeedTestPhase::Download)
        .collect();
    let upload: Vec<_> = progress
        .iter()
        .filter(|event| event.phase == SpeedTestPhase::Upload)
        .collect();
    assert!(!download.is_empty());
    assert!(!upload.is_empty());
    for list in [&download, &upload] {
        let mut last_bytes = 0;
        for event in list {
            assert!(event.percent <= 100);
            assert!(event.bytes >= last_bytes);
            assert!(event.total_ms > 0);
            last_bytes = event.bytes;
            if let Some(mbps) = event.mbps {
                assert!(mbps >= 0.0);
            }
        }
        assert!(list.last().unwrap().mbps.is_some());
    }
    // Throttle ~200 ms: não emite em cada passo de 250 ms duas vezes.
    assert!(progress.len() < 60, "progresso: {progress:?}");
}

#[test]
fn cancelamento_no_meio_do_download_nada_e_reportado() {
    let clock = Arc::new(FakeClock::new(0));
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let mut transport = FakeTransport::new(Arc::clone(&clock));
    transport.cancel_after_bytes = Some((Arc::clone(&cancel_flag), 2_000_000));
    let flag = Arc::clone(&cancel_flag);
    let result = run_fake(&transport, &move || flag.load(Ordering::SeqCst));
    assert!(!result.ok);
    assert_eq!(result.cancelled, Some(true));
    assert_eq!(result.at, None);
    assert_eq!(result.download_mbps, None);
    assert_eq!(result.upload_mbps, None);
    assert_eq!(result.download_bytes, 0);
    assert_eq!(
        result.error.as_deref(),
        Some("Teste de velocidade cancelado.")
    );
}

#[test]
fn cancelamento_antes_de_comecar_retorna_cancelado() {
    let clock = Arc::new(FakeClock::new(0));
    let transport = FakeTransport::new(Arc::clone(&clock));
    let result = run_fake(&transport, &|| true);
    assert_eq!(result.cancelled, Some(true));
    assert!(!result.ok);
}

#[test]
fn falha_no_download_vira_erro_amigavel_sem_url() {
    let clock = Arc::new(FakeClock::new(0));
    let mut transport = FakeTransport::new(Arc::clone(&clock));
    transport.download_error = Some(SpeedTestTransportError::HttpStatus(503));
    let result = run_fake(&transport, &|| false);
    assert!(!result.ok);
    assert_eq!(result.cancelled, None);
    assert!(result.at.is_some());
    assert_eq!(result.download_mbps, None);
    assert_eq!(result.upload_mbps, None);
    assert_eq!(result.download_bytes, 0);
    let error = result.error.unwrap();
    assert_eq!(
        error,
        "Não foi possível medir o download. Verifique a conexão e tente novamente."
    );
    assert!(!error.contains("cloudflare"));
    assert!(!error.contains("http"));
}

#[test]
fn falha_no_upload_preserva_o_download_medido() {
    let clock = Arc::new(FakeClock::new(0));
    let mut transport = FakeTransport::new(Arc::clone(&clock));
    transport.upload_error = Some(SpeedTestTransportError::Timeout);
    let result = run_fake(&transport, &|| false);
    assert!(!result.ok);
    assert_eq!(result.download_mbps, Some(32.0));
    assert_eq!(result.upload_mbps, None);
    assert_eq!(result.download_bytes, 16_000_000);
    assert_eq!(result.upload_bytes, 0);
    assert_eq!(result.download_ms, Some(4000));
    assert_eq!(result.upload_ms, None);
    assert_eq!(result.latency_ms, Some(10));
    assert_eq!(
        result.error.as_deref(),
        Some("O download foi medido, mas o upload falhou. Verifique a conexão e tente novamente.")
    );
}

#[test]
fn detalhe_seguro_do_transporte_nao_expoe_host() {
    assert_eq!(
        safe_transport_detail(SpeedTestTransportError::Timeout),
        "tempo esgotado"
    );
    assert_eq!(
        safe_transport_detail(SpeedTestTransportError::HttpStatus(429)),
        "HTTP 429"
    );
    assert_eq!(
        safe_transport_detail(SpeedTestTransportError::Network),
        "erro de rede"
    );
}

#[test]
fn estado_do_teste_impede_sobreposicao_e_cancela() {
    let state = Arc::new(SpeedTestState::new());
    assert!(!state.cancel().ok);
    assert!(state.cancel().error.is_some());
    let guard = state.try_begin().expect("primeiro teste");
    assert!(state.is_running());
    assert!(state.try_begin().is_none());
    let cancel = state.cancel();
    assert!(cancel.ok);
    assert!(cancel.error.is_none());
    assert!(state.is_cancel_requested());
    drop(guard);
    assert!(!state.is_running());
    assert!(!state.is_cancel_requested());
    // Depois do término é possível iniciar outro.
    let second = state.try_begin().expect("segundo teste");
    drop(second);
}

#[test]
fn resultados_e_progresso_serializam_em_camel_case() {
    let progress = SpeedTestProgress {
        phase: SpeedTestPhase::Upload,
        bytes: 10,
        total_ms: 4000,
        percent: 25,
        mbps: Some(12.5),
        elapsed_ms: 1000,
    };
    let value = serde_json::to_value(&progress).unwrap();
    assert_eq!(value["phase"], "upload");
    assert_eq!(value["totalMs"], 4000);
    assert_eq!(value["mbps"], 12.5);

    let result = SpeedTestResult {
        ok: true,
        cancelled: None,
        at: Some("2026-12-17T12:00:00.000Z".to_owned()),
        download_mbps: Some(100.0),
        upload_mbps: Some(50.0),
        download_bytes: 1000,
        upload_bytes: 500,
        download_ms: Some(1000),
        upload_ms: Some(1000),
        latency_ms: Some(15),
        jitter_ms: None,
        error: None,
    };
    let value = serde_json::to_value(&result).unwrap();
    assert_eq!(value["ok"], true);
    assert_eq!(value["downloadMbps"], 100.0);
    assert_eq!(value["uploadMbps"], 50.0);
    assert_eq!(value["latencyMs"], 15);
    assert!(value.get("cancelled").is_none());
    assert!(value.get("error").is_none());
    let empty = serde_json::to_value(empty_result()).unwrap();
    assert_eq!(empty["downloadBytes"], 0);
}
