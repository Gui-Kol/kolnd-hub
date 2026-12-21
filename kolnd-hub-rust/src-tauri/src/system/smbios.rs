//! Leitura de informações estáticas de hardware pela tabela SMBIOS do firmware
//! (`GetSystemFirmwareTable('RSMB')`), sem elevação, sem WMI/PowerShell e com
//! cache por processo.
//!
//! Usada pelo HUD para clock/tensão da CPU (SMBIOS Tipo 4) e clock/tensão da
//! RAM (SMBIOS Tipo 17). O SMBIOS reporta valores nominais/configurados (não é
//! um sensor dinâmico); qualquer campo ausente ou implausível vira `None` e o
//! overlay mostra "N/D" — nunca inventamos número.
//!
//! Unidades:
//! - clock da CPU: MHz (SMBIOS Tipo 4 `Current Speed`/`Max Speed`);
//! - tensão da CPU: V (byte de tensão codificado em décimos de volt);
//! - clock da RAM: o campo `Speed`/`Configured Memory Speed` do Tipo 17 é
//!   reportado pelo SMBIOS em MT/s (DDR); o Windows (Gerenciador de Tarefas,
//!   WMI `ConfiguredClockSpeed`) exibe esse número como MHz, então mantemos a
//!   mesma convenção prática do sistema (ex.: DDR4-3200 → 3200 MHz);
//! - tensão da RAM: V (SMBIOS Tipo 17 `Configured Voltage` em mV).

#![allow(dead_code)]

use std::sync::OnceLock;

/// Faixa plausível para clock nominal da CPU (MHz).
pub const MIN_PLAUSIBLE_CPU_CLOCK_MHZ: f64 = 200.0;
pub const MAX_PLAUSIBLE_CPU_CLOCK_MHZ: f64 = 8000.0;
/// Faixa plausível para tensão da CPU (V).
pub const MIN_PLAUSIBLE_CPU_VOLTAGE_V: f64 = 0.3;
pub const MAX_PLAUSIBLE_CPU_VOLTAGE_V: f64 = 2.5;
/// Faixa plausível para clock da RAM (MHz, convenção do sistema).
pub const MIN_PLAUSIBLE_RAM_CLOCK_MHZ: f64 = 200.0;
pub const MAX_PLAUSIBLE_RAM_CLOCK_MHZ: f64 = 12000.0;
/// Faixa plausível para tensão da RAM (V).
pub const MIN_PLAUSIBLE_RAM_VOLTAGE_V: f64 = 0.5;
pub const MAX_PLAUSIBLE_RAM_VOLTAGE_V: f64 = 2.5;

const SMBIOS_STRUCTURE_PROCESSOR: u8 = 4;
const SMBIOS_STRUCTURE_MEMORY_DEVICE: u8 = 17;
const MAX_SMBIOS_TABLE_BYTES: usize = 8 * 1024 * 1024;
/// Assinatura do provedor de firmware usada por `GetSystemFirmwareTable`.
/// O Windows espera o literal MSVC `'RSMB'` = 0x52534D42 (big-endian dos
/// bytes `"RSMB"`), diferente de `u32::from_le_bytes(*b"RSMB")` (0x424D5352),
/// que faz a API retornar 0/erro 1.
pub const SMBIOS_PROVIDER_RSMB: u32 = u32::from_be_bytes(*b"RSMB");

/// Dados estáticos de clock/tensão lidos do SMBIOS (todos opcionais).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct SmbiosInfo {
    pub cpu_clock_mhz: Option<f64>,
    pub cpu_voltage_v: Option<f64>,
    pub ram_clock_mhz: Option<f64>,
    pub ram_voltage_v: Option<f64>,
}

fn u16_at(bytes: &[u8], offset: usize) -> Option<u16> {
    if offset + 2 > bytes.len() {
        return None;
    }
    Some(u16::from_le_bytes([bytes[offset], bytes[offset + 1]]))
}

fn u32_at(bytes: &[u8], offset: usize) -> Option<u32> {
    if offset + 4 > bytes.len() {
        return None;
    }
    Some(u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ]))
}

/// Clock em MHz plausível (arredondado a inteiro).
pub fn plausible_clock_mhz(value: u16, min: f64, max: f64) -> Option<f64> {
    let mhz = f64::from(value);
    (mhz >= min && mhz <= max).then_some(mhz.round())
}

/// Tensão plausível em volts, arredondada a 0,01 V.
pub fn plausible_voltage_v(value: f64, min: f64, max: f64) -> Option<f64> {
    if !value.is_finite() || value < min || value > max {
        return None;
    }
    Some((value * 100.0).round() / 100.0)
}

/// Decodifica o byte `Voltage` do SMBIOS Tipo 4.
/// Bit 7 ligado → valor em décimos de volt; caso contrário é a codificação
/// legada (5 V / 3,3 V / 2,9 V), que é implausível para CPU e cai em `None`.
pub fn parse_cpu_voltage_byte(raw: u8) -> Option<f64> {
    if raw == 0 {
        return None;
    }
    if raw & 0x80 != 0 {
        let tenths = raw & 0x7F;
        if tenths == 0 {
            return None;
        }
        return plausible_voltage_v(
            f64::from(tenths) / 10.0,
            MIN_PLAUSIBLE_CPU_VOLTAGE_V,
            MAX_PLAUSIBLE_CPU_VOLTAGE_V,
        );
    }
    // Codificação legada (bits 2..0): 5 V, 3,3 V ou 2,9 V — fora da faixa de CPU.
    None
}

fn parse_processor_structure(formatted: &[u8]) -> (Option<f64>, Option<f64>) {
    if formatted.len() < 0x18 {
        return (None, None);
    }
    let voltage = parse_cpu_voltage_byte(formatted[0x11]);
    let max_speed = u16_at(formatted, 0x14).and_then(|value| {
        plausible_clock_mhz(
            value,
            MIN_PLAUSIBLE_CPU_CLOCK_MHZ,
            MAX_PLAUSIBLE_CPU_CLOCK_MHZ,
        )
    });
    let current_speed = u16_at(formatted, 0x16).and_then(|value| {
        plausible_clock_mhz(
            value,
            MIN_PLAUSIBLE_CPU_CLOCK_MHZ,
            MAX_PLAUSIBLE_CPU_CLOCK_MHZ,
        )
    });
    (current_speed.or(max_speed), voltage)
}

struct MemoryDeviceFacts {
    clock_mhz: Option<f64>,
    voltage_v: Option<f64>,
}

fn parse_memory_device(formatted: &[u8]) -> Option<MemoryDeviceFacts> {
    // Precisa ao menos de Speed (0x15..0x17).
    if formatted.len() < 0x17 {
        return None;
    }
    let size_mb = u16_at(formatted, 0x0C).unwrap_or(0);
    let extended_size = u32_at(formatted, 0x1C).unwrap_or(0);
    if size_mb == 0 && extended_size == 0 {
        // Slot vazio: não contribui para clock/tensão da RAM instalada.
        return None;
    }
    let speed = u16_at(formatted, 0x15).unwrap_or(0);
    let configured_speed = u16_at(formatted, 0x20).unwrap_or(0);
    let raw_clock = if configured_speed > 0 {
        configured_speed
    } else {
        speed
    };
    let clock_mhz = plausible_clock_mhz(
        raw_clock,
        MIN_PLAUSIBLE_RAM_CLOCK_MHZ,
        MAX_PLAUSIBLE_RAM_CLOCK_MHZ,
    );
    let configured_mv = u16_at(formatted, 0x26).unwrap_or(0);
    let min_mv = u16_at(formatted, 0x22).unwrap_or(0);
    let max_mv = u16_at(formatted, 0x24).unwrap_or(0);
    let mut voltage_v = None;
    for millivolts in [configured_mv, min_mv, max_mv] {
        if millivolts == 0 {
            continue;
        }
        let candidate = plausible_voltage_v(
            f64::from(millivolts) / 1000.0,
            MIN_PLAUSIBLE_RAM_VOLTAGE_V,
            MAX_PLAUSIBLE_RAM_VOLTAGE_V,
        );
        if candidate.is_some() {
            voltage_v = candidate;
            break;
        }
    }
    Some(MemoryDeviceFacts {
        clock_mhz,
        voltage_v,
    })
}

/// Parser puro da tabela SMBIOS bruta (`RawSMBIOSData`).
pub fn parse_smbios_raw(bytes: &[u8]) -> SmbiosInfo {
    let mut info = SmbiosInfo::default();
    if bytes.len() < 8 {
        return info;
    }
    let table_length = u32_at(bytes, 4).unwrap_or(0) as usize;
    if table_length == 0 || table_length > bytes.len().saturating_sub(8) {
        return info;
    }
    let table = &bytes[8..8 + table_length];
    let mut offset = 0usize;
    let mut best_ram_clock: Option<f64> = None;
    let mut best_ram_voltage: Option<f64> = None;
    let mut first_ram_voltage: Option<f64> = None;
    while offset + 4 <= table.len() {
        let structure_type = table[offset];
        let formatted_len = table[offset + 1] as usize;
        if formatted_len < 4 || offset + formatted_len > table.len() {
            break;
        }
        let formatted = &table[offset..offset + formatted_len];
        // Avança para depois do terminador duplo do conjunto de strings.
        let strings_start = offset + formatted_len;
        let mut end = strings_start;
        let mut found_end = false;
        while end + 1 < table.len() {
            if table[end] == 0 && table[end + 1] == 0 {
                end += 2;
                found_end = true;
                break;
            }
            end += 1;
        }
        let next_offset = if found_end { end } else { table.len() };
        match structure_type {
            SMBIOS_STRUCTURE_PROCESSOR => {
                let (clock, voltage) = parse_processor_structure(formatted);
                if info.cpu_clock_mhz.is_none() {
                    info.cpu_clock_mhz = clock;
                }
                if info.cpu_voltage_v.is_none() {
                    info.cpu_voltage_v = voltage;
                }
            }
            SMBIOS_STRUCTURE_MEMORY_DEVICE => {
                if let Some(facts) = parse_memory_device(formatted) {
                    if first_ram_voltage.is_none() {
                        first_ram_voltage = facts.voltage_v;
                    }
                    if let Some(clock) = facts.clock_mhz {
                        if best_ram_clock.is_none_or(|value| clock > value) {
                            best_ram_clock = Some(clock);
                            best_ram_voltage = facts.voltage_v;
                        }
                    }
                }
            }
            _ => {}
        }
        if next_offset <= offset {
            break;
        }
        offset = next_offset;
    }
    info.ram_clock_mhz = best_ram_clock;
    info.ram_voltage_v = best_ram_voltage.or(first_ram_voltage);
    info
}

#[cfg(windows)]
fn read_raw_smbios() -> Option<Vec<u8>> {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetSystemFirmwareTable(
            firmware_table_signature: u32,
            firmware_table_id: u32,
            buffer: *mut u8,
            buffer_size: u32,
        ) -> u32;
    }
    let signature = SMBIOS_PROVIDER_RSMB;
    // SAFETY: buffer nulo com tamanho 0 só consulta o tamanho necessário.
    let required = unsafe { GetSystemFirmwareTable(signature, 0, std::ptr::null_mut(), 0) };
    if required == 0 || required as usize > MAX_SMBIOS_TABLE_BYTES {
        return None;
    }
    let mut buffer = vec![0u8; required as usize];
    // SAFETY: buffer tem `required` bytes e fica vivo durante a chamada.
    let written = unsafe { GetSystemFirmwareTable(signature, 0, buffer.as_mut_ptr(), required) };
    if written == 0 || written as usize > buffer.len() {
        return None;
    }
    buffer.truncate(written as usize);
    Some(buffer)
}

#[cfg(not(windows))]
fn read_raw_smbios() -> Option<Vec<u8>> {
    None
}

/// Informações SMBIOS cacheadas uma vez por processo (leitura barata e estável).
pub fn smbios_info() -> SmbiosInfo {
    static CACHE: OnceLock<SmbiosInfo> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            read_raw_smbios()
                .map(|raw| parse_smbios_raw(&raw))
                .unwrap_or_default()
        })
        .clone()
}

// Testes co-localizados (parser SMBIOS puro + leitura real best-effort).
#[cfg(test)]
#[path = "smbios.test.rs"]
mod tests;
