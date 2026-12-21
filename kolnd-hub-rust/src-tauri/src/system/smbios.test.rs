//! Testes do parser SMBIOS (sem depender do firmware da máquina).

use super::*;

fn raw_smbios(structures: &[Vec<u8>]) -> Vec<u8> {
    let mut table = Vec::new();
    for structure in structures {
        table.extend_from_slice(structure);
    }
    // Terminador final da tabela (estrutura tipo 0 + terminador duplo).
    table.extend_from_slice(&[0, 0, 0, 0]);
    let mut out = vec![0u8, 3u8, 0u8, 0u8]; // Used20CallingMethod, Major, Minor, DmiRevision
    out.extend_from_slice(&(table.len() as u32).to_le_bytes());
    out.extend_from_slice(&table);
    out
}

fn with_strings(mut formatted: Vec<u8>, strings: &[&str]) -> Vec<u8> {
    for text in strings {
        formatted.extend_from_slice(text.as_bytes());
        formatted.push(0);
    }
    formatted.push(0);
    formatted
}

fn processor_structure(current_mhz: u16, max_mhz: u16, voltage: u8) -> Vec<u8> {
    let mut formatted = vec![0u8; 0x18];
    formatted[0] = 4;
    formatted[1] = 0x18;
    formatted[0x11] = voltage;
    formatted[0x14..0x16].copy_from_slice(&max_mhz.to_le_bytes());
    formatted[0x16..0x18].copy_from_slice(&current_mhz.to_le_bytes());
    with_strings(formatted, &["CPU0"])
}

fn memory_structure(
    size_mb: u16,
    speed: u16,
    configured_speed: u16,
    configured_mv: u16,
    min_mv: u16,
    max_mv: u16,
) -> Vec<u8> {
    let mut formatted = vec![0u8; 0x28];
    formatted[0] = 17;
    formatted[1] = 0x28;
    formatted[0x0C..0x0E].copy_from_slice(&size_mb.to_le_bytes());
    formatted[0x15..0x17].copy_from_slice(&speed.to_le_bytes());
    formatted[0x20..0x22].copy_from_slice(&configured_speed.to_le_bytes());
    formatted[0x22..0x24].copy_from_slice(&min_mv.to_le_bytes());
    formatted[0x24..0x26].copy_from_slice(&max_mv.to_le_bytes());
    formatted[0x26..0x28].copy_from_slice(&configured_mv.to_le_bytes());
    with_strings(formatted, &["BANK 0"])
}

#[test]
fn assinatura_do_provedor_rsmb_segue_literal_msvc() {
    // Regressão: `GetSystemFirmwareTable('RSMB', ...)` espera 0x52534D42
    // (big-endian de "RSMB"), não o little-endian 0x424D5352.
    assert_eq!(SMBIOS_PROVIDER_RSMB, 0x5253_4D42);
    assert_eq!(SMBIOS_PROVIDER_RSMB.to_be_bytes(), *b"RSMB");
    assert_ne!(SMBIOS_PROVIDER_RSMB, u32::from_le_bytes(*b"RSMB"));
}

#[test]
fn tensao_da_cpu_decodifica_decimos_de_volt() {
    assert_eq!(parse_cpu_voltage_byte(0), None);
    assert_eq!(parse_cpu_voltage_byte(0x80), None);
    // 0x80 | 11 = 1,1 V.
    assert_eq!(parse_cpu_voltage_byte(0x8B), Some(1.1));
    // 0x80 | 16 = 1,6 V.
    assert_eq!(parse_cpu_voltage_byte(0x90), Some(1.6));
    // Codificação legada (5 V) é implausível para CPU.
    assert_eq!(parse_cpu_voltage_byte(0x04), None);
    // Valor acima do plausível é descartado.
    assert_eq!(parse_cpu_voltage_byte(0x80 | 40), None);
}

#[test]
fn parser_le_cpu_e_ram_de_tabela_sintetica() {
    let raw = raw_smbios(&[
        processor_structure(3600, 4600, 0x8B),
        memory_structure(8192, 2133, 3200, 1350, 1200, 1400),
        memory_structure(8192, 2133, 3200, 1350, 1200, 1400),
    ]);
    let info = parse_smbios_raw(&raw);
    assert_eq!(info.cpu_clock_mhz, Some(3600.0));
    assert_eq!(info.cpu_voltage_v, Some(1.1));
    assert_eq!(info.ram_clock_mhz, Some(3200.0));
    assert_eq!(info.ram_voltage_v, Some(1.35));
}

#[test]
fn parser_usa_max_speed_quando_current_speed_ausente() {
    let raw = raw_smbios(&[processor_structure(0, 4200, 0x80)]);
    let info = parse_smbios_raw(&raw);
    assert_eq!(info.cpu_clock_mhz, Some(4200.0));
    assert_eq!(info.cpu_voltage_v, None);
}

#[test]
fn parser_escolhe_modulo_populado_mais_rapido_e_ignora_slot_vazio() {
    let raw = raw_smbios(&[
        // Slot vazio com valores residuais: ignorado.
        memory_structure(0, 4800, 4800, 1100, 0, 0),
        memory_structure(8192, 2666, 2666, 1200, 0, 0),
        memory_structure(8192, 3200, 3200, 0, 1350, 0),
    ]);
    let info = parse_smbios_raw(&raw);
    assert_eq!(info.ram_clock_mhz, Some(3200.0));
    // Módulo mais rápido não informou tensão configurada; usa a mínima dele (1,35 V).
    assert_eq!(info.ram_voltage_v, Some(1.35));
}

#[test]
fn parser_aceita_speed_como_fallback_e_descarta_valores_implausiveis() {
    let raw = raw_smbios(&[
        processor_structure(50, 0, 0x80 | 1),
        memory_structure(8192, 3000, 0, 5000, 0, 0),
    ]);
    let info = parse_smbios_raw(&raw);
    // CPU 50 MHz e 0,1 V são implausíveis.
    assert_eq!(info.cpu_clock_mhz, None);
    assert_eq!(info.cpu_voltage_v, None);
    assert_eq!(info.ram_clock_mhz, Some(3000.0));
    // 5000 mV = 5 V, fora da faixa de RAM.
    assert_eq!(info.ram_voltage_v, None);
}

#[test]
fn parser_tolera_dados_vazios_ou_truncados() {
    assert_eq!(parse_smbios_raw(&[]), SmbiosInfo::default());
    assert_eq!(
        parse_smbios_raw(&[0, 3, 0, 0, 0, 0, 0, 0]),
        SmbiosInfo::default()
    );
    let mut truncated = raw_smbios(&[processor_structure(3600, 3600, 0x8B)]);
    truncated.truncate(12);
    // Cabeçalho válido, tabela menor do que o declarado → default seguro.
    assert_eq!(parse_smbios_raw(&truncated), SmbiosInfo::default());
    // Estrutura com tamanho maior do que a tabela restante não entra em pânico.
    let mut raw = raw_smbios(&[]);
    raw[8] = 4;
    raw[9] = 0x18;
    assert_eq!(parse_smbios_raw(&raw), SmbiosInfo::default());
}

#[cfg(windows)]
#[test]
fn leitura_real_usa_assinatura_correta_e_devolve_tabela() {
    let raw = read_raw_smbios().expect("GetSystemFirmwareTable('RSMB') deve devolver a tabela");
    assert!(raw.len() >= 8, "cabeçalho RawSMBIOSData incompleto");
    let length = u32::from_le_bytes([raw[4], raw[5], raw[6], raw[7]]) as usize;
    assert!(length > 0 && length <= raw.len() - 8);
    let parsed = parse_smbios_raw(&raw);
    let cached = smbios_info();
    assert_eq!(parsed, cached);
}

#[test]
fn leitura_real_do_smbios_nao_quebra() {
    let info = smbios_info();
    if let Some(clock) = info.cpu_clock_mhz {
        assert!((MIN_PLAUSIBLE_CPU_CLOCK_MHZ..=MAX_PLAUSIBLE_CPU_CLOCK_MHZ).contains(&clock));
    }
    if let Some(voltage) = info.cpu_voltage_v {
        assert!((MIN_PLAUSIBLE_CPU_VOLTAGE_V..=MAX_PLAUSIBLE_CPU_VOLTAGE_V).contains(&voltage));
    }
    if let Some(clock) = info.ram_clock_mhz {
        assert!((MIN_PLAUSIBLE_RAM_CLOCK_MHZ..=MAX_PLAUSIBLE_RAM_CLOCK_MHZ).contains(&clock));
    }
    if let Some(voltage) = info.ram_voltage_v {
        assert!((MIN_PLAUSIBLE_RAM_VOLTAGE_V..=MAX_PLAUSIBLE_RAM_VOLTAGE_V).contains(&voltage));
    }
}
