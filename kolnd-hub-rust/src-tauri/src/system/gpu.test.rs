//! Testes da detecção/seleção de GPU e da leitura NVML (sem depender do hardware).

use super::*;

fn entry(name: &str, mb: Option<u64>) -> GpuEntry {
    GpuEntry {
        name: name.to_owned(),
        memory_bytes: mb.map(|value| value * MIB),
    }
}

#[test]
fn adaptadores_virtuais_sao_reconhecidos_e_descartados() {
    assert!(is_virtual_gpu_name("Parsec Virtual Display Adapter"));
    assert!(is_virtual_gpu_name("Microsoft Basic Display Adapter"));
    assert!(is_virtual_gpu_name("Microsoft Basic Render Driver"));
    assert!(is_virtual_gpu_name("Meta Quest Link"));
    assert!(is_virtual_gpu_name("IddSampleDriver"));
    assert!(is_virtual_gpu_name("Remote Display Adapter"));
    assert!(!is_virtual_gpu_name("NVIDIA GeForce RTX 5060 Ti"));
    assert!(!is_virtual_gpu_name("AMD Radeon RX 7800 XT"));
    assert!(!is_virtual_gpu_name("Intel(R) UHD Graphics 770"));
    // "meta" só é virtual como palavra isolada (não "Metadata").
    assert!(!is_virtual_gpu_name("Metadata Graphics"));
}

#[test]
fn selecao_ignora_parsec_e_prefere_discreta_por_fabricante() {
    let entries = vec![
        entry("Parsec Virtual Display Adapter", None),
        entry("AMD Radeon(TM) Graphics", Some(512)),
        entry("NVIDIA GeForce RTX 5060 Ti", Some(8151)),
    ];
    let primary = select_primary_gpu(&entries).expect("GPU principal");
    assert_eq!(primary.name, "NVIDIA GeForce RTX 5060 Ti");
    assert_eq!(bytes_to_mib(primary.memory_bytes.unwrap()), 8151);

    let amd_vs_intel = vec![
        entry("Intel(R) UHD Graphics 770", Some(128)),
        entry("AMD Radeon RX 7800 XT", Some(16384)),
    ];
    assert_eq!(
        select_primary_gpu(&amd_vs_intel).unwrap().name,
        "AMD Radeon RX 7800 XT"
    );

    // Só virtuais → nenhuma GPU real.
    let virtual_only = vec![
        entry("Parsec Virtual Display Adapter", None),
        entry("Microsoft Basic Display Adapter", None),
    ];
    assert_eq!(select_primary_gpu(&virtual_only), None);
    assert_eq!(select_primary_gpu(&[]), None);
    assert_eq!(select_primary_gpu(&[entry("  ", Some(1024))]), None);
}

#[test]
fn rank_de_fabricante_segue_a_ordem_do_electron() {
    assert_eq!(gpu_vendor_rank("NVIDIA GeForce RTX 5060 Ti"), 0);
    assert_eq!(gpu_vendor_rank("AMD Radeon RX 7800 XT"), 1);
    assert_eq!(gpu_vendor_rank("Intel(R) Arc(TM) A770"), 2);
    assert_eq!(gpu_vendor_rank("Display Adapter Genérico"), 3);
}

#[test]
fn registro_le_driver_desc_e_vram_confiavel() {
    let entries = read_registry_gpus_with(|key, value| {
        let is_zero = key.ends_with("\\0000");
        let is_one = key.ends_with("\\0001");
        match (is_zero, is_one, value) {
            (true, _, "DriverDesc") => Some("  NVIDIA GeForce RTX 5060 Ti  ".to_owned()),
            (true, _, "HardwareInformation.qwMemorySize") => Some("8546942976".to_owned()),
            (true, _, _) => None,
            (_, true, "DriverDesc") => Some("Parsec Virtual Display Adapter".to_owned()),
            (_, true, "HardwareInformation.qwMemorySize") => Some("0".to_owned()),
            _ => None,
        }
    });
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].name, "NVIDIA GeForce RTX 5060 Ti");
    assert_eq!(entries[0].memory_bytes, Some(8546942976));
    assert_eq!(entries[1].memory_bytes, None);

    // Duplicado atualiza com a maior VRAM; valores implausíveis são ignorados.
    let duplicate = read_registry_gpus_with(|key, value| match (key.ends_with("\\0000"), value) {
        (true, "DriverDesc") => Some("AMD Radeon RX 7800 XT".to_owned()),
        (true, "HardwareInformation.qwMemorySize") => Some("0x100000000".to_owned()),
        (false, "DriverDesc") if key.ends_with("\\0001") => {
            Some("amd radeon rx 7800 xt".to_owned())
        }
        (false, "HardwareInformation.qwMemorySize") if key.ends_with("\\0001") => {
            Some("17179869184".to_owned())
        }
        _ => None,
    });
    assert_eq!(duplicate.len(), 1);
    assert_eq!(duplicate[0].memory_bytes, Some(17179869184));
}

#[test]
fn bytes_em_mib_arredondam() {
    assert_eq!(bytes_to_mib(8 * 1024 * MIB), 8192);
    assert_eq!(bytes_to_mib(8546942976), 8151);
}

#[test]
fn potencia_nvml_em_mw_vira_watts_plausiveis() {
    assert_eq!(nvml_power_mw_to_watts(0), Some(0.0));
    assert_eq!(nvml_power_mw_to_watts(26_540), Some(26.5));
    assert_eq!(nvml_power_mw_to_watts(150_000), Some(150.0));
    assert_eq!(
        nvml_power_mw_to_watts(MAX_PLAUSIBLE_GPU_POWER_MW),
        Some(2000.0)
    );
    assert_eq!(nvml_power_mw_to_watts(MAX_PLAUSIBLE_GPU_POWER_MW + 1), None);
}

#[test]
fn clocks_e_ventoinha_nvml_validam_plausibilidade() {
    assert_eq!(nvml_clock_mhz(0), None);
    assert_eq!(nvml_clock_mhz(99), None);
    assert_eq!(nvml_clock_mhz(100), Some(100.0));
    assert_eq!(nvml_clock_mhz(2_775), Some(2_775.0));
    assert_eq!(nvml_clock_mhz(6_000), Some(6_000.0));
    assert_eq!(nvml_clock_mhz(6_001), None);
    assert_eq!(nvml_fan_rpm(0), Some(0));
    assert_eq!(nvml_fan_rpm(1_500), Some(1_500));
    assert_eq!(
        nvml_fan_rpm(MAX_PLAUSIBLE_FAN_RPM),
        Some(MAX_PLAUSIBLE_FAN_RPM)
    );
    assert_eq!(nvml_fan_rpm(MAX_PLAUSIBLE_FAN_RPM + 1), None);
}

#[test]
fn leitura_real_da_gpu_nao_quebra_e_nao_mostra_virtual() {
    let reading = read_gpu();
    if let Some(model) = reading.model.as_deref() {
        assert!(!is_virtual_gpu_name(model), "modelo virtual: {model}");
    }
    if let Some(usage) = reading.usage_percent {
        assert!((0.0..=100.0).contains(&usage));
    }
    if let (Some(used), Some(total)) = (reading.vram_used_mb, reading.vram_total_mb) {
        assert!(total > 0);
        let _ = used;
    }
    if let Some(clock) = reading.clock_mhz {
        assert!((MIN_PLAUSIBLE_GPU_CLOCK_MHZ..=MAX_PLAUSIBLE_GPU_CLOCK_MHZ).contains(&clock));
    }
    if let Some(clock) = reading.mem_clock_mhz {
        assert!((MIN_PLAUSIBLE_GPU_CLOCK_MHZ..=MAX_PLAUSIBLE_GPU_CLOCK_MHZ).contains(&clock));
    }
    if let Some(rpm) = reading.fan_rpm {
        assert!(rpm <= MAX_PLAUSIBLE_FAN_RPM);
    }
}
