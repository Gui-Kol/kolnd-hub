//! Verificação local "I CAN RUN?": compara os requisitos do jogo (informados
//! pelo usuário ou de um catálogo local embutido) com o hardware do PC (CPU,
//! GPU e RAM).
//!
//! Nada é consultado na internet nem enviado para fora da máquina: o hardware
//! vem de APIs/registro locais do Windows (best-effort) e a avaliação é uma
//! função pura testável co-localizada. Quando um dado do PC não pode ser
//! detectado, o check correspondente fica `unknown` — nunca reprova por falta
//! de informação.

#![allow(dead_code)]

use crate::games::compatibilidade::{
    self, CompatibilidadeHardware, CompatibilityResult, JogoRequisitos,
};
use crate::games::scanners::query_registry_value;
use crate::store_schema::StoredGame;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

/// Conjunto de requisitos de um tier (mínimo ou recomendado). Todos os campos
/// são opcionais; ausente = não avaliado.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct RequirementSet {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_cores: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_ghz: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ram_mb: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_vram_mb: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_name_contains: Option<String>,
}

impl RequirementSet {
    pub fn is_empty(&self) -> bool {
        self.cpu_cores.is_none()
            && self.cpu_ghz.is_none()
            && self.ram_mb.is_none()
            && self.gpu_vram_mb.is_none()
            && self.gpu_name_contains.is_none()
    }
}

/// Requisitos do jogo (mínimos + recomendados opcionais).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct GameRequirements {
    pub minimum: RequirementSet,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recommended: Option<RequirementSet>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

/// Hardware local detectado (best-effort; campos ausentes = não detectado).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HardwareInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_cores: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_ghz: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_vram_mb: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ram_mb: Option<u64>,
}

/// Status de um check individual.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CheckStatus {
    Pass,
    Fail,
    Unknown,
}

/// Veredito final da compatibilidade.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CanRunVerdict {
    /// Atende também aos requisitos recomendados.
    Recommended,
    /// Atende aos mínimos (ou só há requisitos mínimos).
    Minimum,
    /// Falha algum requisito mínimo.
    Unsupported,
    /// Faltam dados para avaliar.
    Unknown,
}

/// De onde vieram os requisitos usados na avaliação.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RequirementSource {
    Custom,
    Catalog,
    Generic,
    /// Busca por nome sem correspondência na base local (sem estimativa).
    None,
}

/// Resultado de um check de requisito.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequirementCheck {
    pub field: &'static str,
    pub label: &'static str,
    pub required: String,
    pub detected: String,
    pub status: CheckStatus,
}

/// Resultado completo de "I CAN RUN?" (serializado para o renderer).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanRunResult {
    pub verdict: CanRunVerdict,
    pub source: RequirementSource,
    pub summary: String,
    pub requirements: GameRequirements,
    pub hardware: HardwareInfo,
    pub minimum_checks: Vec<RequirementCheck>,
    pub recommended_checks: Vec<RequirementCheck>,
    /// Avaliação no formato do Electron (tiers, nível, gargalo, tabela de
    /// componentes). Presente para jogos do catálogo/genérico; ausente para
    /// requisitos personalizados e buscas sem dados.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compatibility: Option<CompatibilityResult>,
}

fn format_ghz(value: f64) -> String {
    let rounded = (value * 100.0).round() / 100.0;
    format!("{rounded} GHz")
}

fn format_cores(value: u32) -> String {
    if value == 1 {
        "1 núcleo".to_owned()
    } else {
        format!("{value} núcleos")
    }
}

fn format_mb(value: u64) -> String {
    format!("{value} MB")
}

fn unknown_detected() -> String {
    "Não detectado".to_owned()
}

/// Avalia um conjunto de requisitos contra o hardware (função pura).
pub fn evaluate_requirement_set(
    set: &RequirementSet,
    hardware: &HardwareInfo,
) -> Vec<RequirementCheck> {
    let mut checks = Vec::new();

    if let Some(required) = set.cpu_cores {
        let (status, detected) = match hardware.cpu_cores {
            Some(actual) if actual >= required => (CheckStatus::Pass, format_cores(actual)),
            Some(actual) => (CheckStatus::Fail, format_cores(actual)),
            None => (CheckStatus::Unknown, unknown_detected()),
        };
        checks.push(RequirementCheck {
            field: "cpuCores",
            label: "Processador (núcleos)",
            required: format_cores(required),
            detected,
            status,
        });
    }

    if let Some(required) = set.cpu_ghz {
        let (status, detected) = match hardware.cpu_ghz {
            Some(actual) if actual + 0.001 >= required => (CheckStatus::Pass, format_ghz(actual)),
            Some(actual) => (CheckStatus::Fail, format_ghz(actual)),
            None => (CheckStatus::Unknown, unknown_detected()),
        };
        checks.push(RequirementCheck {
            field: "cpuGhz",
            label: "Processador (frequência)",
            required: format_ghz(required),
            detected,
            status,
        });
    }

    if let Some(required) = set.ram_mb {
        let (status, detected) = match hardware.ram_mb {
            Some(actual) if actual >= required => (CheckStatus::Pass, format_mb(actual)),
            Some(actual) => (CheckStatus::Fail, format_mb(actual)),
            None => (CheckStatus::Unknown, unknown_detected()),
        };
        checks.push(RequirementCheck {
            field: "ramMb",
            label: "Memória RAM",
            required: format_mb(required),
            detected,
            status,
        });
    }

    if let Some(required) = set.gpu_vram_mb {
        let (status, detected) = match hardware.gpu_vram_mb {
            Some(actual) if actual >= required => (CheckStatus::Pass, format_mb(actual)),
            Some(actual) => (CheckStatus::Fail, format_mb(actual)),
            None => (CheckStatus::Unknown, unknown_detected()),
        };
        checks.push(RequirementCheck {
            field: "gpuVramMb",
            label: "Placa de vídeo (VRAM)",
            required: format_mb(required),
            detected,
            status,
        });
    }

    if let Some(required_raw) = &set.gpu_name_contains {
        let required = required_raw.trim();
        if !required.is_empty() {
            let (status, detected) = match &hardware.gpu_name {
                Some(actual) if !actual.trim().is_empty() => {
                    let matched = actual
                        .to_ascii_lowercase()
                        .contains(&required.to_ascii_lowercase());
                    (
                        if matched {
                            CheckStatus::Pass
                        } else {
                            CheckStatus::Fail
                        },
                        actual.clone(),
                    )
                }
                _ => (CheckStatus::Unknown, unknown_detected()),
            };
            checks.push(RequirementCheck {
                field: "gpuNameContains",
                label: "Placa de vídeo (modelo)",
                required: format!("contém: {required}"),
                detected,
                status,
            });
        }
    }

    checks
}

fn has_fail(checks: &[RequirementCheck]) -> bool {
    checks.iter().any(|check| check.status == CheckStatus::Fail)
}

fn has_unknown(checks: &[RequirementCheck]) -> bool {
    checks
        .iter()
        .any(|check| check.status == CheckStatus::Unknown)
}

fn all_unknown(checks: &[RequirementCheck]) -> bool {
    !checks.is_empty()
        && checks
            .iter()
            .all(|check| check.status == CheckStatus::Unknown)
}

/// Avalia o jogo contra o hardware, devolvendo veredito, checks e resumo pt-BR.
pub fn evaluate_can_run(
    requirements: &GameRequirements,
    hardware: &HardwareInfo,
) -> (
    CanRunVerdict,
    String,
    Vec<RequirementCheck>,
    Vec<RequirementCheck>,
) {
    let minimum_checks = evaluate_requirement_set(&requirements.minimum, hardware);
    let recommended_checks = requirements
        .recommended
        .as_ref()
        .map(|set| evaluate_requirement_set(set, hardware))
        .unwrap_or_default();
    let has_min = !requirements.minimum.is_empty();
    let has_rec = requirements
        .recommended
        .as_ref()
        .is_some_and(|set| !set.is_empty());

    let verdict = if has_fail(&minimum_checks) {
        CanRunVerdict::Unsupported
    } else if (!has_min && !has_rec)
        || (all_unknown(&minimum_checks)
            && !recommended_checks
                .iter()
                .any(|check| check.status == CheckStatus::Pass))
    {
        CanRunVerdict::Unknown
    } else if has_rec {
        if has_fail(&recommended_checks) || has_unknown(&recommended_checks) {
            CanRunVerdict::Minimum
        } else {
            CanRunVerdict::Recommended
        }
    } else {
        CanRunVerdict::Minimum
    };

    let summary = match verdict {
        CanRunVerdict::Recommended => "Seu PC atende aos requisitos recomendados.".to_owned(),
        CanRunVerdict::Minimum => {
            if has_rec {
                "Seu PC atende aos requisitos mínimos, mas não confirma os recomendados.".to_owned()
            } else {
                "Seu PC atende aos requisitos mínimos.".to_owned()
            }
        }
        CanRunVerdict::Unsupported => {
            "Seu PC não atende aos requisitos mínimos deste jogo.".to_owned()
        }
        CanRunVerdict::Unknown => {
            "Não há dados suficientes para avaliar este jogo com segurança.".to_owned()
        }
    };

    (verdict, summary, minimum_checks, recommended_checks)
}

fn requirement_set_from_entry(set: &compatibilidade::RequisitosJogo) -> RequirementSet {
    RequirementSet {
        cpu_cores: Some(set.cpu.cores),
        cpu_ghz: None,
        ram_mb: Some((set.ram_gb * 1024.0).round() as u64),
        gpu_vram_mb: Some((set.gpu.vram_gb * 1024.0).round() as u64),
        gpu_name_contains: None,
    }
}

/// Converte uma entrada da base local de compatibilidade no formato legado de
/// requisitos (usado pelas tabelas de checks e pelo avaliador concreto).
pub fn requirements_from_catalog_entry(game: &JogoRequisitos) -> GameRequirements {
    GameRequirements {
        minimum: requirement_set_from_entry(&game.minimo),
        recommended: Some(requirement_set_from_entry(&game.recomendado)),
        notes: Some("Requisitos aproximados da base local do Hub.".to_owned()),
    }
}

/// Catálogo local de requisitos conhecidos (sem rede), portado da base do
/// Electron (`jogosRequisitos.ts`). Títulos não listados caem nos genéricos.
pub fn catalog_requirements(game_name: &str) -> Option<GameRequirements> {
    compatibilidade::find_catalog_game_for_title(game_name).map(requirements_from_catalog_entry)
}

/// Converte o hardware detectado no formato de compatibilidade (tiers).
pub fn compatibility_hardware(
    hardware: &HardwareInfo,
    storage_free_gb: Option<f64>,
) -> CompatibilidadeHardware {
    CompatibilidadeHardware {
        cpu_model: hardware.cpu_name.clone(),
        cpu_cores: hardware.cpu_cores,
        gpu_model: hardware.gpu_name.clone(),
        vram_gb: hardware.gpu_vram_mb.map(|mb| mb as f64 / 1024.0),
        ram_gb: hardware.ram_mb.map(|mb| mb as f64 / 1024.0),
        storage_gb: storage_free_gb,
    }
}

/// Requisitos genéricos usados quando o jogo não está no catálogo e o usuário
/// não informou um payload customizado.
pub fn generic_requirements() -> GameRequirements {
    GameRequirements {
        minimum: RequirementSet {
            cpu_cores: Some(4),
            cpu_ghz: Some(2.5),
            ram_mb: Some(8192),
            gpu_vram_mb: Some(2048),
            gpu_name_contains: None,
        },
        recommended: Some(RequirementSet {
            cpu_cores: Some(6),
            cpu_ghz: Some(3.2),
            ram_mb: Some(16384),
            gpu_vram_mb: Some(6144),
            gpu_name_contains: None,
        }),
        notes: Some("Estimativa genérica; ajuste os requisitos se conhecer o jogo.".to_owned()),
    }
}

/// Resolve os requisitos efetivos: customizado do payload > catálogo local >
/// estimativa genérica.
pub fn resolve_requirements(
    game: &StoredGame,
    custom: Option<GameRequirements>,
) -> (GameRequirements, RequirementSource) {
    if let Some(custom) = custom {
        return (custom, RequirementSource::Custom);
    }
    if let Some(found) = catalog_requirements(&game.name) {
        return (found, RequirementSource::Catalog);
    }
    (generic_requirements(), RequirementSource::Generic)
}

/// Monta o resultado completo de "I CAN RUN?" a partir dos requisitos e do PC.
pub fn build_can_run_result(
    requirements: GameRequirements,
    source: RequirementSource,
    hardware: HardwareInfo,
) -> CanRunResult {
    build_can_run_result_with_compatibility(requirements, source, hardware, None)
}

fn verdict_from_compatibility(compatibility: &CompatibilityResult) -> CanRunVerdict {
    match compatibility.level {
        compatibilidade::CompatibilityLevel::NaoRoda => CanRunVerdict::Unsupported,
        compatibilidade::CompatibilityLevel::Minimo => CanRunVerdict::Minimum,
        compatibilidade::CompatibilityLevel::Recomendado
        | compatibilidade::CompatibilityLevel::Ultra => CanRunVerdict::Recommended,
    }
}

fn summary_from_compatibility(
    compatibility: &CompatibilityResult,
    has_recommended: bool,
) -> String {
    match compatibility.level {
        compatibilidade::CompatibilityLevel::NaoRoda => {
            "Seu PC não atende aos requisitos mínimos deste jogo.".to_owned()
        }
        compatibilidade::CompatibilityLevel::Minimo => {
            if compatibility.indeterminate {
                "Seu PC atende aos requisitos mínimos, mas faltam dados de hardware para confirmar os recomendados.".to_owned()
            } else if has_recommended {
                "Seu PC atende aos requisitos mínimos, mas não confirma os recomendados.".to_owned()
            } else {
                "Seu PC atende aos requisitos mínimos.".to_owned()
            }
        }
        compatibilidade::CompatibilityLevel::Recomendado
        | compatibilidade::CompatibilityLevel::Ultra => {
            "Seu PC atende aos requisitos recomendados.".to_owned()
        }
    }
}

/// Igual a `build_can_run_result`, incluindo a avaliação por tiers (Electron).
/// Quando a compatibilidade está presente, o veredito e o resumo seguem o
/// nível por tiers (o mesmo exibido no modal), mantendo os checks concretos.
pub fn build_can_run_result_with_compatibility(
    requirements: GameRequirements,
    source: RequirementSource,
    hardware: HardwareInfo,
    compatibility: Option<CompatibilityResult>,
) -> CanRunResult {
    let (mut verdict, mut summary, minimum_checks, recommended_checks) =
        evaluate_can_run(&requirements, &hardware);
    if let Some(compatibility) = &compatibility {
        verdict = verdict_from_compatibility(compatibility);
        summary = summary_from_compatibility(compatibility, !recommended_checks.is_empty());
    }
    CanRunResult {
        verdict,
        source,
        summary,
        requirements,
        hardware,
        minimum_checks,
        recommended_checks,
        compatibility,
    }
}

/// Resultado de um jogo encontrado na base local (catálogo do Electron).
pub fn build_catalog_can_run(
    game: &JogoRequisitos,
    hardware: &HardwareInfo,
    storage_free_gb: Option<f64>,
) -> CanRunResult {
    let requirements = requirements_from_catalog_entry(game);
    let compatibility = compatibilidade::evaluate_compatibility(
        game,
        &compatibility_hardware(hardware, storage_free_gb),
    );
    build_can_run_result_with_compatibility(
        requirements,
        RequirementSource::Catalog,
        hardware.clone(),
        Some(compatibility),
    )
}

/// Resultado do fallback genérico (jogo fora do catálogo, requisitos estimados).
pub fn build_generic_can_run(
    hardware: &HardwareInfo,
    storage_free_gb: Option<f64>,
) -> CanRunResult {
    let game = compatibilidade::generic_game();
    let compatibility = compatibilidade::evaluate_compatibility(
        &game,
        &compatibility_hardware(hardware, storage_free_gb),
    );
    build_can_run_result_with_compatibility(
        generic_requirements(),
        RequirementSource::Generic,
        hardware.clone(),
        Some(compatibility),
    )
}

/// Resultado de busca por nome sem correspondência na base local: nunca
/// inventa requisitos (mesmo comportamento de "Sem dados para este jogo" do
/// Electron).
pub fn build_no_data_can_run(hardware: &HardwareInfo) -> CanRunResult {
    CanRunResult {
        verdict: CanRunVerdict::Unknown,
        source: RequirementSource::None,
        summary: "Sem dados para este jogo na base local do Hub.".to_owned(),
        requirements: GameRequirements::default(),
        hardware: hardware.clone(),
        minimum_checks: Vec::new(),
        recommended_checks: Vec::new(),
        compatibility: None,
    }
}

// ── Detecção local de hardware (best-effort, somente leitura) ────────────

#[cfg(windows)]
mod win_memory {
    #[repr(C)]
    struct MemoryStatusEx {
        length: u32,
        memory_load: u32,
        total_phys: u64,
        avail_phys: u64,
        total_page_file: u64,
        avail_page_file: u64,
        total_virtual: u64,
        avail_virtual: u64,
        avail_extended_virtual: u64,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalMemoryStatusEx(buffer: *mut MemoryStatusEx) -> i32;
    }

    pub fn total_ram_mb() -> Option<u64> {
        let mut status = MemoryStatusEx {
            length: std::mem::size_of::<MemoryStatusEx>() as u32,
            memory_load: 0,
            total_phys: 0,
            avail_phys: 1024,
            total_page_file: 0,
            avail_page_file: 0,
            total_virtual: 0,
            avail_virtual: 0,
            avail_extended_virtual: 0,
        };
        // SAFETY: `status` é uma struct #[repr(C)] válida com `length` preenchido
        // e permanece vivo durante a chamada; a API só escreve nos campos.
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
        if ok == 0 || status.total_phys == 0 {
            return None;
        }
        Some(status.total_phys / (1024 * 1024))
    }
}

#[cfg(windows)]
mod win_disk {
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDiskFreeSpaceExW(
            directory_name: *const u16,
            free_bytes_available: *mut u64,
            total_number_of_bytes: *mut u64,
            total_number_of_free_bytes: *mut u64,
        ) -> i32;
    }

    pub fn available_bytes(path: &Path) -> Option<u64> {
        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut available: u64 = 0;
        let mut total: u64 = 0;
        let mut free: u64 = 0;
        // SAFETY: `wide` termina em NUL e os ponteiros de saída estão vivos
        // durante a chamada; a API só escreve neles.
        let ok =
            unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut available, &mut total, &mut free) };
        if ok == 0 || total == 0 {
            return None;
        }
        Some(available)
    }
}

/// Converte bytes em GB (mesma unidade de `storageGb` do Electron).
pub fn bytes_to_gb(bytes: u64) -> f64 {
    bytes as f64 / (1024.0 * 1024.0 * 1024.0)
}

/// Espaço livre (GB) do volume do sistema (`%SystemDrive%\`), best-effort.
/// Usado pela linha de armazenamento do "I CAN RUN?".
pub fn detect_storage_free_gb() -> Option<f64> {
    let drive = std::env::var("SystemDrive")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "C:".to_owned());
    let path = format!("{drive}\\");
    #[cfg(windows)]
    let bytes = win_disk::available_bytes(std::path::Path::new(&path));
    #[cfg(not(windows))]
    let bytes: Option<u64> = {
        let _ = path;
        None
    };
    bytes.map(bytes_to_gb)
}

/// Converte um valor hexadecimal (`0x...`) ou decimal vindo do registro.
pub fn parse_registry_u64(text: &str) -> Option<u64> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        u64::from_str_radix(hex, 16).ok()
    } else {
        trimmed.parse::<u64>().ok()
    }
}

fn detect_cpu_name() -> Option<String> {
    let from_registry = query_registry_value(
        "HKLM\\HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0",
        "ProcessorNameString",
    )
    .map(|value| value.trim().to_owned())
    .filter(|value| !value.is_empty());
    if from_registry.is_some() {
        return from_registry;
    }
    std::env::var("PROCESSOR_IDENTIFIER")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn detect_cpu_ghz() -> Option<f64> {
    let raw = query_registry_value(
        "HKLM\\HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0",
        "~MHz",
    )?;
    let mhz = parse_registry_u64(&raw)?;
    if mhz == 0 {
        return None;
    }
    Some(((mhz as f64) / 1000.0 * 100.0).round() / 100.0)
}

fn detect_gpus() -> (Option<String>, Option<u64>) {
    let mut names: Vec<String> = Vec::new();
    let mut max_vram_mb: Option<u64> = None;
    for index in 0..4u32 {
        let key = format!(
            "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{{4d36e968-e325-11ce-bfc1-08002be10318}}\\{index:04}"
        );
        let Some(name) = query_registry_value(&key, "DriverDesc")
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
        else {
            continue;
        };
        if !names
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(&name))
        {
            names.push(name);
        }
        if let Some(raw) = query_registry_value(&key, "HardwareInformation.qwMemorySize") {
            if let Some(bytes) = parse_registry_u64(&raw) {
                if bytes > 0 {
                    let mb = bytes / (1024 * 1024);
                    if mb > 0 {
                        max_vram_mb = Some(max_vram_mb.map_or(mb, |current| current.max(mb)));
                    }
                }
            }
        }
    }
    let joined = if names.is_empty() {
        None
    } else {
        Some(names.join(" / "))
    };
    (joined, max_vram_mb)
}

fn detect_logical_cores() -> Option<u32> {
    std::thread::available_parallelism()
        .ok()
        .and_then(|count| u32::try_from(count.get()).ok())
}

/// Lê o hardware local (RAM via API do Windows, CPU/GPU via registro local).
fn probe_hardware() -> HardwareInfo {
    #[cfg(windows)]
    let ram_mb = win_memory::total_ram_mb();
    #[cfg(not(windows))]
    let ram_mb: Option<u64> = None;

    let (gpu_name, gpu_vram_mb) = detect_gpus();
    HardwareInfo {
        cpu_name: detect_cpu_name(),
        cpu_cores: detect_logical_cores(),
        cpu_ghz: detect_cpu_ghz(),
        gpu_name,
        gpu_vram_mb,
        ram_mb,
    }
}

/// Hardware local em cache (detectado uma vez por execução do app).
pub fn detect_hardware() -> HardwareInfo {
    static HARDWARE: OnceLock<HardwareInfo> = OnceLock::new();
    HARDWARE.get_or_init(probe_hardware).clone()
}

// Testes co-localizados (avaliação pura, catálogo, parse de registro).
#[cfg(test)]
#[path = "can_run.test.rs"]
mod tests;
