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
    // Campos aditivos do Monitor (energia, bateria, uptime, temperatura/núcleos).
    assert_eq!(
        snapshot.platform_power_estimated_w,
        Some(PLATFORM_ESTIMATED_W)
    );
    if let Some(seconds) = snapshot.uptime_seconds {
        assert!(seconds > 0);
    }
    if let Some(cores) = snapshot.cpu_cores {
        assert!(cores > 0);
    }
    if let Some(watts) = snapshot.cpu_power_estimated_w {
        assert!((0.0..=TDP_MAX_W).contains(&watts));
    }
    if let Some(temp) = snapshot.cpu_temp_c {
        assert!((MIN_PLAUSIBLE_CPU_TEMP_C..=MAX_PLAUSIBLE_CPU_TEMP_C).contains(&temp));
        assert_eq!(
            snapshot.cpu_temp_source.as_deref(),
            Some(CPU_TEMP_SOURCE_ACPI)
        );
    }
    if snapshot.battery_present {
        if let Some(percent) = snapshot.battery_percent {
            assert!((0.0..=100.0).contains(&percent));
        }
    }
    if let Some(watts) = snapshot.gpu_power_w {
        assert!((0.0..=2000.0).contains(&watts));
    }
}

#[test]
fn clock_da_cpu_prefere_smbios_e_cai_para_registro_em_mhz() {
    assert_eq!(hud_cpu_clock_mhz(Some(3400.0), Some(4.2)), Some(3400.0));
    assert_eq!(hud_cpu_clock_mhz(None, Some(3.4)), Some(3400.0));
    assert_eq!(hud_cpu_clock_mhz(Some(0.0), Some(2.55)), Some(2550.0));
    assert_eq!(hud_cpu_clock_mhz(None, None), None);
    assert_eq!(hud_cpu_clock_mhz(None, Some(0.0)), None);
    assert_eq!(hud_cpu_clock_mhz(None, Some(-1.0)), None);
    assert_eq!(hud_cpu_clock_mhz(None, Some(f64::NAN)), None);
    assert_eq!(hud_cpu_clock_mhz(None, Some(0.05)), None);
    assert_eq!(hud_cpu_clock_mhz(None, Some(99.0)), None);
}

#[test]
fn energia_total_so_existe_com_todas_as_parcelas_reais() {
    assert_eq!(sum_measured_energy_watts(None, Some(120.0), None), None);
    assert_eq!(
        sum_measured_energy_watts(Some(65.0), None, Some(30.0)),
        None
    );
    assert_eq!(
        sum_measured_energy_watts(Some(65.0), Some(120.0), None),
        None
    );
    assert_eq!(sum_measured_energy_watts(None, None, None), None);
    assert_eq!(
        sum_measured_energy_watts(Some(65.4), Some(120.2), Some(30.0)),
        Some(215.6)
    );
    assert_eq!(
        sum_measured_energy_watts(Some(-1.0), Some(100.0), Some(30.0)),
        None
    );
}

#[cfg(windows)]
#[test]
fn metricas_do_hud_nao_inventam_energia_e_reaproveitam_gpu() {
    let metrics = collect_hud_metrics();
    // CPU/plataforma não têm medição real sem elevação → None e total None.
    assert_eq!(metrics.cpu_power_w, None);
    assert_eq!(metrics.energy_cpu_w, None);
    assert_eq!(metrics.energy_platform_w, None);
    assert_eq!(metrics.energy_total_w, None);
    // Clock da CPU sempre tem fonte real no Windows (SMBIOS ou registro ~MHz).
    let cpu_clock = metrics
        .cpu_clock_mhz
        .expect("clock da CPU deve existir no Windows");
    assert!((crate::system::smbios::MIN_PLAUSIBLE_CPU_CLOCK_MHZ
        ..=crate::system::smbios::MAX_PLAUSIBLE_CPU_CLOCK_MHZ)
        .contains(&cpu_clock));
    assert!(metrics.cpu_model.is_some());
    // Potência da GPU é a mesma leitura NVML em `gpu.power` e `energy.gpu`.
    assert_eq!(metrics.energy_gpu_w, metrics.gpu_power_w);
    assert_eq!(metrics.cpu_power_w, metrics.energy_cpu_w);
    assert!(metrics.ram_used_percent >= 0.0 && metrics.ram_used_percent <= 100.0);
    if let Some(temp) = metrics.cpu_temp_c {
        assert!((MIN_PLAUSIBLE_CPU_TEMP_C..=MAX_PLAUSIBLE_CPU_TEMP_C).contains(&temp));
    }
    if let Some(clock) = metrics.cpu_clock_mhz {
        assert!((crate::system::smbios::MIN_PLAUSIBLE_CPU_CLOCK_MHZ
            ..=crate::system::smbios::MAX_PLAUSIBLE_CPU_CLOCK_MHZ)
            .contains(&clock));
    }
    if let Some(clock) = metrics.ram_clock_mhz {
        assert!((crate::system::smbios::MIN_PLAUSIBLE_RAM_CLOCK_MHZ
            ..=crate::system::smbios::MAX_PLAUSIBLE_RAM_CLOCK_MHZ)
            .contains(&clock));
    }
    if let Some(voltage) = metrics.ram_voltage_v {
        assert!((crate::system::smbios::MIN_PLAUSIBLE_RAM_VOLTAGE_V
            ..=crate::system::smbios::MAX_PLAUSIBLE_RAM_VOLTAGE_V)
            .contains(&voltage));
    }
    let json = serde_json::to_value(&metrics).unwrap();
    for key in [
        "cpuClockMhz",
        "cpuVoltageV",
        "cpuPowerW",
        "ramClockMhz",
        "ramVoltageV",
        "gpuClockMhz",
        "gpuPowerW",
        "gpuMemClockMhz",
        "gpuFanPercent",
        "gpuFanRpm",
        "energyTotalW",
        "energyCpuW",
        "energyGpuW",
        "energyPlatformW",
    ] {
        assert!(json.get(key).is_some(), "campo ausente no payload: {key}");
    }
}

#[test]
fn bateria_interpreta_flags_e_percentual() {
    let absent = parse_battery_status(1, 128, 255);
    assert!(!absent.present);
    assert_eq!(absent.ac_online, Some(true));
    assert_eq!(absent.percent, None);
    assert_eq!(absent.charging, None);

    let unknown = parse_battery_status(255, 255, 50);
    assert!(!unknown.present);
    assert_eq!(unknown.ac_online, None);

    let charging = parse_battery_status(1, 8, 80);
    assert_eq!(
        charging,
        BatteryStatus {
            present: true,
            percent: Some(80.0),
            charging: Some(true),
            ac_online: Some(true),
        }
    );
    let discharging = parse_battery_status(0, 0, 42);
    assert_eq!(
        discharging,
        BatteryStatus {
            present: true,
            percent: Some(42.0),
            charging: Some(false),
            ac_online: Some(false),
        }
    );
    let unknown_percent = parse_battery_status(1, 8, 255);
    assert_eq!(unknown_percent.percent, None);
    assert_eq!(unknown_percent.charging, Some(true));
}

#[test]
fn potencia_estimada_segue_modelo_fixo() {
    assert_eq!(tdp_class_watts(0), None);
    assert_eq!(tdp_class_watts(2), Some(45.0));
    assert_eq!(tdp_class_watts(8), Some(71.0));
    assert_eq!(tdp_class_watts(64), Some(150.0));

    assert_eq!(estimate_cpu_watts(None, Some(50.0)), None);
    assert_eq!(estimate_cpu_watts(Some(8), None), None);
    assert_eq!(estimate_cpu_watts(Some(8), Some(f64::NAN)), None);
    let half = estimate_cpu_watts(Some(8), Some(50.0)).unwrap();
    let expected = ((71.0 * (0.25 + 0.75 * 0.5_f64.powf(1.2))) * 10.0).round() / 10.0;
    assert_eq!(half, expected);
    assert_eq!(estimate_cpu_watts(Some(8), Some(0.0)), Some(17.8));
    assert_eq!(estimate_cpu_watts(Some(8), Some(150.0)), Some(71.0));

    assert_eq!(
        estimate_total_watts(Some(40.0), Some(25.0), Some(30.0)),
        Some(95.0)
    );
    assert_eq!(estimate_total_watts(Some(40.0), None, Some(30.0)), None);
    assert_eq!(estimate_total_watts(None, Some(25.0), Some(30.0)), None);
    assert_eq!(
        estimate_total_watts(Some(-1.0), Some(25.0), Some(30.0)),
        None
    );
    assert_eq!(
        estimate_total_watts(Some(40.0), Some(f64::NAN), Some(30.0)),
        None
    );
}

#[test]
fn temperatura_acpi_converte_e_escolhe_a_maior_valida() {
    assert_eq!(acpi_tenths_kelvin_to_celsius(0), None);
    assert_eq!(acpi_tenths_kelvin_to_celsius(-5), None);
    assert_eq!(acpi_tenths_kelvin_to_celsius(2731), None);
    assert_eq!(acpi_tenths_kelvin_to_celsius(4000), None);
    assert_eq!(acpi_tenths_kelvin_to_celsius(3182), Some(45.1));
    assert_eq!(acpi_tenths_kelvin_to_celsius(3282), Some(55.1));
    assert_eq!(
        select_cpu_temp_from_acpi(&[3182, 3282], &[3200]),
        Some(55.1)
    );
    assert_eq!(select_cpu_temp_from_acpi(&[], &[]), None);
    assert_eq!(select_cpu_temp_from_acpi(&[2731], &[4000]), None);
    assert_eq!(
        parse_acpi_temp_json(r#"{"acpi":[3182],"thermal":[3282]}"#),
        Some(55.1)
    );
    assert_eq!(parse_acpi_temp_json("aviso\n{\"acpi\":3182}\n"), Some(45.1));
    assert_eq!(
        parse_acpi_temp_json(r#"{"acpi":["3182"],"thermal":[]}"#),
        Some(45.1)
    );
    assert_eq!(parse_acpi_temp_json(r#"{"thermal":[]}"#), None);
    assert_eq!(parse_acpi_temp_json("{}"), None);
    assert_eq!(parse_acpi_temp_json("lixo"), None);
    assert_eq!(parse_acpi_temp_json(""), None);
}

#[test]
fn uptime_e_nucleos_fisicos_sao_calculados() {
    assert_eq!(uptime_seconds_from_ticks(0), 0);
    assert_eq!(uptime_seconds_from_ticks(1_999), 1);
    assert_eq!(uptime_seconds_from_ticks(86_400_000 + 5_500), 86_405);

    let now = Instant::now();
    assert!(cpu_temp_cache_is_fresh(now, now, Duration::from_secs(10)));
    assert!(cpu_temp_cache_is_fresh(
        now,
        now + Duration::from_secs(9),
        Duration::from_secs(10)
    ));
    assert!(!cpu_temp_cache_is_fresh(
        now,
        now + Duration::from_secs(10),
        Duration::from_secs(10)
    ));

    // Buffer sintético de `GetLogicalProcessorInformationEx`: core, cache, core, group.
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&0u32.to_le_bytes());
    bytes.extend_from_slice(&16u32.to_le_bytes());
    bytes.extend_from_slice(&[0u8; 8]);
    bytes.extend_from_slice(&2u32.to_le_bytes());
    bytes.extend_from_slice(&8u32.to_le_bytes());
    bytes.extend_from_slice(&0u32.to_le_bytes());
    bytes.extend_from_slice(&24u32.to_le_bytes());
    bytes.extend_from_slice(&[0u8; 16]);
    bytes.extend_from_slice(&4u32.to_le_bytes());
    bytes.extend_from_slice(&8u32.to_le_bytes());
    assert_eq!(count_processor_cores_from_ex(&bytes), Some(2));
    assert_eq!(count_processor_cores_from_ex(&[]), None);
    assert_eq!(count_processor_cores_from_ex(&[0u8; 8]), None);
    let mut truncated = bytes.clone();
    truncated.truncate(truncated.len() - 3);
    assert_eq!(count_processor_cores_from_ex(&truncated), None);
    let mut one = Vec::new();
    one.extend_from_slice(&0u32.to_le_bytes());
    one.extend_from_slice(&8u32.to_le_bytes());
    assert_eq!(count_processor_cores_from_ex(&one), Some(1));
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
