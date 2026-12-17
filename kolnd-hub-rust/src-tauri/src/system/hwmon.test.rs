use super::*;
use std::sync::mpsc;

#[test]
fn intervalo_e_normalizado_para_passo_de_100ms() {
    assert_eq!(normalize_interval_ms(None), HWMON_INTERVAL_DEFAULT_MS);
    assert_eq!(normalize_interval_ms(Some(0)), HWMON_INTERVAL_MIN_MS);
    assert_eq!(normalize_interval_ms(Some(50)), HWMON_INTERVAL_MIN_MS);
    assert_eq!(normalize_interval_ms(Some(149)), 100);
    assert_eq!(normalize_interval_ms(Some(154)), 200);
    assert_eq!(normalize_interval_ms(Some(999_999)), HWMON_INTERVAL_MAX_MS);
    assert_eq!(normalize_interval_ms(Some(500)), 500);
}

#[test]
fn uso_de_cpu_por_delta_e_limitado() {
    let previous = CpuTimes {
        idle: 1_000,
        kernel: 2_000,
        user: 3_000,
    };
    let half = CpuTimes {
        idle: 1_500,
        kernel: 2_500,
        user: 3_500,
    };
    let usage = cpu_usage_from_delta(previous, half).unwrap();
    assert!((usage - 50.0).abs() < 0.01);
    assert_eq!(cpu_usage_from_delta(previous, previous), None);
    let backwards = CpuTimes {
        idle: 500,
        kernel: 1_000,
        user: 1_000,
    };
    assert_eq!(cpu_usage_from_delta(previous, backwards), None);
    let all_idle = CpuTimes {
        idle: 2_000,
        kernel: 3_000,
        user: 3_000,
    };
    assert_eq!(cpu_usage_from_delta(previous, all_idle), Some(0.0));
}

#[test]
fn drive_do_sistema_termina_com_barra() {
    let path = system_drive_path();
    assert!(path.ends_with('\\'));
    assert!(path.len() >= 3);
}

#[cfg(windows)]
#[test]
fn coleta_amostra_real_com_campos_plausiveis() {
    let snapshot = collect_hwmon_snapshot();
    assert_eq!(snapshot.captured_at.len(), 24);
    assert!(snapshot.ram_used_percent >= 0.0 && snapshot.ram_used_percent <= 100.0);
    assert!(snapshot.ram_total_bytes > 0);
    assert!(snapshot.ram_used_bytes <= snapshot.ram_total_bytes);
    if let Some(cpu) = snapshot.cpu_usage_percent {
        assert!((0.0..=100.0).contains(&cpu));
    }
    if let Some(disk) = snapshot.system_disk_free_percent {
        assert!((0.0..=100.0).contains(&disk));
    }
    let json = serde_json::to_value(&snapshot).unwrap();
    assert!(json.get("capturedAt").is_some());
    assert!(json.get("ramUsedPercent").is_some());
}

#[cfg(windows)]
#[test]
fn stream_emite_e_para() {
    // A primeira coleta inclui `detect_hardware()` (cached após a primeira
    // chamada), que consulta o registro local via `reg query` e pode levar
    // alguns segundos sob carga da suíte em paralelo; o timeout precisa
    // comportar esse custo sem flakiness.
    const FIRST_SAMPLE_TIMEOUT: Duration = Duration::from_secs(30);
    let stream = HwmonStream::new();
    let (tx, rx) = mpsc::channel();
    assert!(stream.start(100, move |snapshot| {
        let _ = tx.send(snapshot);
    }));
    let first = rx.recv_timeout(FIRST_SAMPLE_TIMEOUT).unwrap();
    assert!(first.ram_total_bytes > 0);
    stream.stop();
    assert!(!stream.is_running());
    // Após parar, o canal pode continuar com itens enfileirados, mas a thread
    // já foi juntada e não deve emitir indefinidamente.
    let mut drained = 0;
    while rx.try_recv().is_ok() && drained < 100 {
        drained += 1;
    }
    assert!(drained < 100);
    let _ = rx.recv_timeout(Duration::from_millis(400));
}
