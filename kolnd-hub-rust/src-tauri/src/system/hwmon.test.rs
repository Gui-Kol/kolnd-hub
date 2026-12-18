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

#[test]
fn disco_percentual_deriva_de_livre_e_total() {
    assert_eq!(disk_free_percent_from(None), None);
    assert_eq!(disk_free_percent_from(Some((0, 0))), None);
    let percent = disk_free_percent_from(Some((25, 100))).unwrap();
    assert!((percent - 25.0).abs() < 0.001);
    let clamped = disk_free_percent_from(Some((200, 100))).unwrap();
    assert_eq!(clamped, 100.0);
}

#[test]
fn pawnio_dll_fica_em_program_files_pawnio() {
    let path = pawnio_dll_path(std::path::Path::new("C:\\Program Files"));
    assert_eq!(
        path,
        std::path::Path::new("C:\\Program Files")
            .join("PawnIO")
            .join("PawnIOLib.dll")
    );
}

#[cfg(windows)]
#[test]
fn tabela_mib_if_soma_interfaces_ativas_sem_loopback() {
    // Tabela sintética com 2 linhas de 860 bytes: 1 ativa Ethernet (rx 100, tx 50)
    // e 1 loopback (ignorada).
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&2u32.to_le_bytes());
    let mut row_active = vec![0u8; 860];
    row_active[516..520].copy_from_slice(&6u32.to_le_bytes()); // ifType ethernet
    row_active[544..548].copy_from_slice(&1u32.to_le_bytes()); // oper up
    row_active[552..556].copy_from_slice(&100u32.to_le_bytes());
    row_active[576..580].copy_from_slice(&50u32.to_le_bytes());
    let mut row_loopback = vec![0u8; 860];
    row_loopback[516..520].copy_from_slice(&24u32.to_le_bytes());
    row_loopback[544..548].copy_from_slice(&1u32.to_le_bytes());
    row_loopback[552..556].copy_from_slice(&999u32.to_le_bytes());
    row_loopback[576..580].copy_from_slice(&999u32.to_le_bytes());
    bytes.extend_from_slice(&row_active);
    bytes.extend_from_slice(&row_loopback);
    assert_eq!(parse_if_table_for_test(&bytes), Some((100, 50)));
    assert_eq!(parse_if_table_for_test(&[1, 2]), None);
    assert_eq!(parse_if_table_for_test(&[1, 0, 0, 0]), None);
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
    assert!(snapshot.processes.len() <= 12);
    if let Some(process) = snapshot.processes.first() {
        assert!(process.pid > 0);
        assert!(!process.name.is_empty());
        assert!(process.working_set_bytes > 0);
    }
    if let Some(total) = snapshot.system_disk_total_bytes {
        assert!(total > 0);
        assert!(snapshot.system_disk_free_bytes.unwrap_or(0) <= total);
    }
    if let (Some(rx), Some(tx)) = (snapshot.net_rx_bytes_total, snapshot.net_tx_bytes_total) {
        let _ = (rx, tx);
    }
    if let Some(gpu) = snapshot.gpu_model.as_deref() {
        assert!(
            !crate::system::gpu::is_virtual_gpu_name(gpu),
            "GPU virtual: {gpu}"
        );
        assert!(
            !gpu.contains(" / "),
            "GPU não deve juntar adaptadores: {gpu}"
        );
    }
    if let Some(usage) = snapshot.gpu_usage_percent {
        assert!((0.0..=100.0).contains(&usage));
    }
    // Serialização expõe os campos aditivos da GPU.
    if snapshot.gpu_usage_percent.is_some() {
        let json = serde_json::to_value(&snapshot).unwrap();
        assert!(json.get("gpuUsagePercent").is_some());
    }
}

#[cfg(windows)]
#[test]
fn metricas_leves_do_hud_tem_campos_plausiveis() {
    let metrics = collect_hud_metrics();
    assert!(metrics.ram_used_percent >= 0.0 && metrics.ram_used_percent <= 100.0);
    assert!(metrics.ram_total_bytes > 0);
    if let Some(usage) = metrics.cpu_usage_percent {
        assert!((0.0..=100.0).contains(&usage));
    }
    let value = serde_json::to_value(&metrics).unwrap();
    assert!(value.get("capturedAt").is_none());
    assert!(value.get("cpuUsagePercent").is_some());
    assert!(value.get("ramUsedPercent").is_some());
    if let Some(gpu) = metrics.gpu_model.as_deref() {
        assert!(!crate::system::gpu::is_virtual_gpu_name(gpu));
    }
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
