//! Identificação confiável da GPU principal e leitura de uso via NVML.
//!
//! Por que este módulo existe: o monitor não pode mostrar o primeiro adaptador
//! de vídeo do registro (que pode ser um adaptador virtual, como o Parsec) nem
//! juntar todos os nomes com " / ". A seleção segue o critério do Electron
//! (`gpuInfo.ts`): descarta adaptadores virtuais/software e prefere GPU
//! discreta (NVIDIA > AMD > Intel > outros), mantendo a ordem original no
//! empate. A VRAM total vem de `HardwareInformation.qwMemorySize` (QWORD, sem o
//! teto de 4 GiB do `AdapterRAM`).
//!
//! O uso da GPU (%) e a memória em uso vêm da NVML (`nvml.dll`, instalada com
//! o driver NVIDIA em `%SystemRoot%\System32`), carregada dinamicamente por
//! `LoadLibraryW`/`GetProcAddress` — sem elevação, sem shell e sem dependências
//! novas. Sem NVML (ou sem driver compatível), os campos de uso ficam `None` e
//! a UI mostra "Indisponível" em vez de inventar número. Nada sai da máquina.

#![allow(dead_code)]

use std::sync::OnceLock;

const MIB: u64 = 1024 * 1024;
/// Teto de sanidade para VRAM (nenhuma GPU de consumidor chega perto).
const MAX_PLAUSIBLE_VRAM_BYTES: u64 = 128 * 1024 * 1024 * MIB;
/// VRAM menor que isso é ruído de registro.
const MIN_PLAUSIBLE_VRAM_BYTES: u64 = 16 * MIB;
const GPU_CLASS_KEY: &str =
    "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}";
const MAX_REGISTRY_ADAPTERS: u32 = 8;

/// Entrada de adaptador de vídeo lida do registro.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GpuEntry {
    pub name: String,
    pub memory_bytes: Option<u64>,
}

/// Identidade estável da GPU principal (modelo e VRAM total em MiB).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct GpuIdentity {
    pub model: Option<String>,
    pub vram_total_mb: Option<u64>,
}

/// Leitura completa da GPU para o monitor (uso pode ser `None`).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct GpuReading {
    pub model: Option<String>,
    pub vram_total_mb: Option<u64>,
    pub usage_percent: Option<f64>,
    pub vram_used_mb: Option<u64>,
    pub temp_c: Option<f64>,
    pub fan_percent: Option<f64>,
    /// Potência medida pela NVML (`nvmlDeviceGetPowerUsage` em mW → W).
    pub power_watts: Option<f64>,
    /// Clock gráfico atual medido pela NVML (`nvmlDeviceGetClockInfo`), em MHz.
    pub clock_mhz: Option<f64>,
    /// Clock da memória (VRAM) medido pela NVML, em MHz.
    pub mem_clock_mhz: Option<f64>,
    /// Rotação da ventoinha em RPM (quando o driver expõe a leitura).
    pub fan_rpm: Option<u32>,
}

/// Métricas lidas da NVML (quando disponível).
#[derive(Debug, Clone, PartialEq)]
pub struct NvmlMetrics {
    pub name: Option<String>,
    pub usage_percent: Option<f64>,
    pub vram_used_mb: Option<u64>,
    pub vram_total_mb: Option<u64>,
    pub temp_c: Option<f64>,
    pub fan_percent: Option<f64>,
    pub power_watts: Option<f64>,
    pub clock_mhz: Option<f64>,
    pub mem_clock_mhz: Option<f64>,
    pub fan_rpm: Option<u32>,
}

/// Teto de sanidade para a potência da GPU (2 kW cobre qualquer placa de
/// consumidor; acima disso a leitura é ruído do driver).
pub const MAX_PLAUSIBLE_GPU_POWER_MW: u32 = 2_000_000;
/// Faixa plausível para clocks reportados pela NVML (MHz).
pub const MIN_PLAUSIBLE_GPU_CLOCK_MHZ: f64 = 100.0;
pub const MAX_PLAUSIBLE_GPU_CLOCK_MHZ: f64 = 6_000.0;
/// Teto de sanidade para rotação de ventoinha reportada pelo driver (RPM).
pub const MAX_PLAUSIBLE_FAN_RPM: u32 = 20_000;

/// Converte um clock NVML (MHz) validando plausibilidade.
pub fn nvml_clock_mhz(value: u32) -> Option<f64> {
    let mhz = f64::from(value);
    if !(MIN_PLAUSIBLE_GPU_CLOCK_MHZ..=MAX_PLAUSIBLE_GPU_CLOCK_MHZ).contains(&mhz) {
        return None;
    }
    Some(mhz.round())
}

/// Valida a rotação de ventoinha (RPM) reportada pela NVML.
pub fn nvml_fan_rpm(value: u32) -> Option<u32> {
    (value <= MAX_PLAUSIBLE_FAN_RPM).then_some(value)
}

/// Converte a leitura da NVML (mW) em watts arredondados a 0,1 W.
pub fn nvml_power_mw_to_watts(milliwatts: u32) -> Option<f64> {
    if milliwatts > MAX_PLAUSIBLE_GPU_POWER_MW {
        return None;
    }
    Some(((f64::from(milliwatts) / 1000.0) * 10.0).round() / 10.0)
}

/// `true` para adaptadores que não são uma GPU real (mesma lista do Electron).
pub fn is_virtual_gpu_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if [
        "parsec",
        "basic display",
        "basic render",
        "remote",
        "virtual",
        "indirect",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
    {
        return true;
    }
    lower
        .split(|ch: char| !ch.is_ascii_alphanumeric())
        .any(|token| token == "meta" || token == "idd" || token.starts_with("iddsample"))
}

/// Prioridade de fabricante (menor vence): discreta primeiro, outros por último.
pub fn gpu_vendor_rank(name: &str) -> u8 {
    let lower = name.to_ascii_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|needle| lower.contains(needle));
    if has(&["nvidia", "geforce", "rtx", "gtx", "quadro", "tesla"]) {
        0
    } else if has(&["amd", "radeon", "firepro", "instinct"]) {
        1
    } else if has(&["intel", "iris", "uhd", "arc"]) {
        2
    } else {
        3
    }
}

/// Escolhe o adaptador principal: nunca virtual, discreta preferida, empate
/// mantém a ordem original.
pub fn select_primary_gpu(entries: &[GpuEntry]) -> Option<GpuEntry> {
    entries
        .iter()
        .filter(|entry| {
            let name = entry.name.trim();
            !name.is_empty() && !is_virtual_gpu_name(name)
        })
        .min_by_key(|entry| gpu_vendor_rank(&entry.name))
        .cloned()
}

fn plausible_vram(bytes: u64) -> Option<u64> {
    if (MIN_PLAUSIBLE_VRAM_BYTES..=MAX_PLAUSIBLE_VRAM_BYTES).contains(&bytes) {
        Some(bytes)
    } else {
        None
    }
}

/// Converte bytes em MiB arredondados (ex.: 8.546.942.976 → 8151).
pub fn bytes_to_mib(bytes: u64) -> u64 {
    ((bytes as f64) / (MIB as f64)).round() as u64
}

/// Lê os adaptadores do registro usando uma consulta injetável (testes puros).
pub fn read_registry_gpus_with<F>(mut query: F) -> Vec<GpuEntry>
where
    F: FnMut(&str, &str) -> Option<String>,
{
    let mut entries: Vec<GpuEntry> = Vec::new();
    for index in 0..MAX_REGISTRY_ADAPTERS {
        let key = format!("{GPU_CLASS_KEY}\\{index:04}");
        let Some(name) = query(&key, "DriverDesc")
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
        else {
            continue;
        };
        let memory = query(&key, "HardwareInformation.qwMemorySize")
            .and_then(|raw| crate::games::can_run::parse_registry_u64(&raw))
            .and_then(plausible_vram);
        if let Some(existing) = entries
            .iter_mut()
            .find(|entry| entry.name.eq_ignore_ascii_case(&name))
        {
            existing.memory_bytes = match (existing.memory_bytes, memory) {
                (Some(left), Some(right)) => Some(left.max(right)),
                (None, Some(right)) => Some(right),
                (left, _) => left,
            };
            continue;
        }
        entries.push(GpuEntry {
            name,
            memory_bytes: memory,
        });
    }
    entries
}

/// Consulta real do registro (best-effort; nunca panica).
pub fn read_registry_gpus() -> Vec<GpuEntry> {
    read_registry_gpus_with(|key, value_name| {
        crate::games::scanners::query_registry_value(key, value_name)
    })
}

/// Identidade da GPU principal (cacheada uma vez por processo).
pub fn primary_gpu_identity() -> GpuIdentity {
    static IDENTITY: OnceLock<GpuIdentity> = OnceLock::new();
    IDENTITY
        .get_or_init(|| {
            let entries = read_registry_gpus();
            match select_primary_gpu(&entries) {
                Some(primary) => GpuIdentity {
                    vram_total_mb: primary.memory_bytes.map(bytes_to_mib),
                    model: Some(primary.name),
                },
                None => GpuIdentity::default(),
            }
        })
        .clone()
}

/// Leitura completa da GPU: identidade do registro + uso NVML (se disponível).
pub fn read_gpu() -> GpuReading {
    let identity = primary_gpu_identity();
    let nvml = sample_nvml_metrics();
    GpuReading {
        model: identity
            .model
            .or_else(|| nvml.as_ref().and_then(|metrics| metrics.name.clone())),
        vram_total_mb: identity
            .vram_total_mb
            .or_else(|| nvml.as_ref().and_then(|metrics| metrics.vram_total_mb)),
        usage_percent: nvml.as_ref().and_then(|metrics| metrics.usage_percent),
        vram_used_mb: nvml.as_ref().and_then(|metrics| metrics.vram_used_mb),
        temp_c: nvml.as_ref().and_then(|metrics| metrics.temp_c),
        fan_percent: nvml.as_ref().and_then(|metrics| metrics.fan_percent),
        power_watts: nvml.as_ref().and_then(|metrics| metrics.power_watts),
        clock_mhz: nvml.as_ref().and_then(|metrics| metrics.clock_mhz),
        mem_clock_mhz: nvml.as_ref().and_then(|metrics| metrics.mem_clock_mhz),
        fan_rpm: nvml.as_ref().and_then(|metrics| metrics.fan_rpm),
    }
}

/// Amostra NVML; `None` quando a biblioteca/driver não está disponível.
pub fn sample_nvml_metrics() -> Option<NvmlMetrics> {
    #[cfg(windows)]
    {
        nvml::sample()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[cfg(windows)]
mod nvml {
    use super::NvmlMetrics;
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::sync::{Mutex, OnceLock};

    #[repr(C)]
    #[derive(Default)]
    struct NvmlUtilization {
        gpu: u32,
        memory: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct NvmlMemory {
        total: u64,
        free: u64,
        used: u64,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LoadLibraryW(lp_lib_file_name: *const u16) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, proc_name: *const i8) -> *const c_void;
        fn FreeLibrary(module: *mut c_void) -> i32;
    }

    type InitFn = unsafe extern "C" fn() -> i32;
    type CountFn = unsafe extern "C" fn(*mut u32) -> i32;
    type HandleFn = unsafe extern "C" fn(u32, *mut *mut c_void) -> i32;
    type UtilFn = unsafe extern "C" fn(*mut c_void, *mut NvmlUtilization) -> i32;
    type MemFn = unsafe extern "C" fn(*mut c_void, *mut NvmlMemory) -> i32;
    type TempFn = unsafe extern "C" fn(*mut c_void, u32, *mut u32) -> i32;
    type PowerFn = unsafe extern "C" fn(*mut c_void, *mut u32) -> i32;
    type FanFn = unsafe extern "C" fn(*mut c_void, *mut u32) -> i32;
    type FanRpmFn = unsafe extern "C" fn(*mut c_void, *mut u32) -> i32;
    type ClockFn = unsafe extern "C" fn(*mut c_void, u32, *mut u32) -> i32;
    type NameFn = unsafe extern "C" fn(*mut c_void, *mut u8, u32) -> i32;

    /// `nvmlClockType_t`: gráfico e memória (VRAM).
    const NVML_CLOCK_GRAPHICS: u32 = 0;
    const NVML_CLOCK_MEM: u32 = 2;

    struct NvmlApi {
        device: *mut c_void,
        util: UtilFn,
        mem: MemFn,
        temp: Option<TempFn>,
        power: Option<PowerFn>,
        fan: Option<FanFn>,
        fan_rpm: Option<FanRpmFn>,
        clock: Option<ClockFn>,
        name: Option<NameFn>,
    }

    // SAFETY: o handle do módulo e o device da NVML são usados somente sob o
    // Mutex do estado estático; chamadas são serializadas.
    unsafe impl Send for NvmlApi {}

    static API: OnceLock<Mutex<Option<NvmlApi>>> = OnceLock::new();

    fn wide(text: &str) -> Vec<u16> {
        std::ffi::OsStr::new(text)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn load_module() -> *mut c_void {
        let mut candidates: Vec<Vec<u16>> = Vec::new();
        if let Some(root) = std::env::var_os("SystemRoot") {
            let root = root.to_string_lossy().into_owned();
            let path = Path::new(&root)
                .join("System32")
                .join("nvml.dll")
                .to_string_lossy()
                .into_owned();
            candidates.push(wide(&path));
        }
        candidates.push(wide("nvml.dll"));
        for candidate in candidates {
            // SAFETY: `candidate` termina em NUL e permanece vivo na chamada.
            let module = unsafe { LoadLibraryW(candidate.as_ptr()) };
            if !module.is_null() {
                return module;
            }
        }
        std::ptr::null_mut()
    }

    macro_rules! resolve_symbol {
        ($module:expr, $ty:ty, $name:expr) => {{
            let mut bytes: Vec<i8> = $name.as_bytes().iter().map(|byte| *byte as i8).collect();
            bytes.push(0);
            // SAFETY: `bytes` termina em NUL e o ponteiro devolvido é
            // convertido somente quando o símbolo existe.
            let address = unsafe { GetProcAddress($module, bytes.as_ptr()) };
            if address.is_null() {
                None
            } else {
                Some(unsafe { std::mem::transmute::<*const c_void, $ty>(address) })
            }
        }};
    }

    fn load_api() -> Option<NvmlApi> {
        let module = load_module();
        if module.is_null() {
            return None;
        }
        // SAFETY: símbolos conferidos por nome e usados com as assinaturas da
        // NVML (`nvml.h`); qualquer ausência faz o FreeLibrary e retorna None.
        let loaded = (|| -> Option<NvmlApi> {
            let init: InitFn = resolve_symbol!(module, InitFn, "nvmlInit_v2")?;
            let shutdown = resolve_symbol!(module, unsafe extern "C" fn() -> i32, "nvmlShutdown")?;
            let count: CountFn = resolve_symbol!(module, CountFn, "nvmlDeviceGetCount_v2")?;
            let handle: HandleFn =
                resolve_symbol!(module, HandleFn, "nvmlDeviceGetHandleByIndex_v2")?;
            let util: UtilFn = resolve_symbol!(module, UtilFn, "nvmlDeviceGetUtilizationRates")?;
            let mem: MemFn = resolve_symbol!(module, MemFn, "nvmlDeviceGetMemoryInfo")?;
            let temp: Option<TempFn> = resolve_symbol!(module, TempFn, "nvmlDeviceGetTemperature");
            let power: Option<PowerFn> =
                resolve_symbol!(module, PowerFn, "nvmlDeviceGetPowerUsage");
            let fan: Option<FanFn> = resolve_symbol!(module, FanFn, "nvmlDeviceGetFanSpeed");
            let fan_rpm: Option<FanRpmFn> =
                resolve_symbol!(module, FanRpmFn, "nvmlDeviceGetFanSpeedRPM");
            let clock: Option<ClockFn> = resolve_symbol!(module, ClockFn, "nvmlDeviceGetClockInfo");
            let name: Option<NameFn> = resolve_symbol!(module, NameFn, "nvmlDeviceGetName");
            // SAFETY: `init` foi resolvido acima; retorno 0 = sucesso.
            if unsafe { init() } != 0 {
                return None;
            }
            let mut device_count = 0u32;
            // SAFETY: ponteiro de saída válido.
            if unsafe { count(&mut device_count) } != 0 || device_count == 0 {
                // SAFETY: `init` teve sucesso.
                unsafe { shutdown() };
                return None;
            }
            // Em máquinas com mais de uma GPU, usa a de maior VRAM (discreta).
            let mut best: Option<(*mut c_void, u64)> = None;
            for index in 0..device_count.min(16) {
                let mut device: *mut c_void = std::ptr::null_mut();
                // SAFETY: índice válido e ponteiro de saída vivo.
                if unsafe { handle(index, &mut device) } != 0 || device.is_null() {
                    continue;
                }
                let mut memory = NvmlMemory::default();
                // SAFETY: `device` é um handle NVML válido.
                let memory_total = if unsafe { mem(device, &mut memory) } == 0 {
                    memory.total
                } else {
                    0
                };
                if best.is_none_or(|(_, best_total)| memory_total > best_total) {
                    best = Some((device, memory_total));
                }
            }
            let Some((device, _)) = best else {
                unsafe { shutdown() };
                return None;
            };
            Some(NvmlApi {
                device,
                util,
                mem,
                temp,
                power,
                fan,
                fan_rpm,
                clock,
                name,
            })
        })();
        if loaded.is_none() {
            // SAFETY: módulo carregado por esta função e não usado.
            unsafe { FreeLibrary(module) };
        }
        loaded
    }

    fn with_api<R>(task: impl FnOnce(&NvmlApi) -> R) -> Option<R> {
        let state = API.get_or_init(|| Mutex::new(None));
        let Ok(mut guard) = state.lock() else {
            return None;
        };
        if guard.is_none() {
            *guard = load_api();
        }
        let api = guard.as_ref()?;
        Some(task(api))
    }

    fn read_name(api: &NvmlApi) -> Option<String> {
        let name = api.name?;
        let mut buffer = [0u8; 128];
        // SAFETY: buffer vivo com tamanho em bytes; a API escreve string NUL.
        let code = unsafe { name(api.device, buffer.as_mut_ptr(), buffer.len() as u32) };
        if code != 0 {
            return None;
        }
        let end = buffer
            .iter()
            .position(|byte| *byte == 0)
            .unwrap_or(buffer.len());
        let text = String::from_utf8_lossy(&buffer[..end]).trim().to_owned();
        if text.is_empty() {
            None
        } else {
            Some(text)
        }
    }

    fn sample_once(api: &NvmlApi) -> NvmlMetrics {
        let mut utilization = NvmlUtilization::default();
        // SAFETY: handle e struct válidos.
        let usage = if unsafe { (api.util)(api.device, &mut utilization) } == 0 {
            Some(f64::from(utilization.gpu.min(100)))
        } else {
            None
        };
        let mut memory = NvmlMemory::default();
        let (vram_used_mb, vram_total_mb) =
            if unsafe { (api.mem)(api.device, &mut memory) } == 0 && memory.total > 0 {
                (
                    Some(memory.used / (1024 * 1024)),
                    Some(super::bytes_to_mib(memory.total)),
                )
            } else {
                (None, None)
            };
        let temp_c = api.temp.and_then(|read| {
            let mut value = 0u32;
            // NVML_TEMPERATURE_GPU = 0.
            if unsafe { read(api.device, 0, &mut value) } == 0 && value > 0 && value < 150 {
                Some(f64::from(value))
            } else {
                None
            }
        });
        let fan_percent = api.fan.and_then(|read| {
            let mut value = 0u32;
            if unsafe { read(api.device, &mut value) } == 0 && value <= 100 {
                Some(f64::from(value))
            } else {
                None
            }
        });
        let power_watts = api.power.and_then(|read| {
            let mut milliwatts = 0u32;
            if unsafe { read(api.device, &mut milliwatts) } == 0 {
                super::nvml_power_mw_to_watts(milliwatts)
            } else {
                None
            }
        });
        let read_clock = |clock_type: u32| -> Option<f64> {
            let read = api.clock?;
            let mut value = 0u32;
            // SAFETY: handle e ponteiro de saída válidos.
            if unsafe { read(api.device, clock_type, &mut value) } == 0 {
                super::nvml_clock_mhz(value)
            } else {
                None
            }
        };
        let fan_rpm = api.fan_rpm.and_then(|read| {
            let mut value = 0u32;
            // SAFETY: handle e ponteiro de saída válidos.
            if unsafe { read(api.device, &mut value) } == 0 {
                super::nvml_fan_rpm(value)
            } else {
                None
            }
        });
        NvmlMetrics {
            name: read_name(api),
            usage_percent: usage,
            vram_used_mb,
            vram_total_mb,
            temp_c,
            fan_percent,
            power_watts,
            clock_mhz: read_clock(NVML_CLOCK_GRAPHICS),
            mem_clock_mhz: read_clock(NVML_CLOCK_MEM),
            fan_rpm,
        }
    }

    pub fn sample() -> Option<NvmlMetrics> {
        with_api(sample_once)
    }
}

#[cfg(test)]
#[path = "gpu.test.rs"]
mod tests;
