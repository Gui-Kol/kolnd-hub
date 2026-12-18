//! Relatório de hardware exportável (TXT/JSON) — contrato puro e sanitizado.
//!
//! Espelha `kolnd-hub/src/shared/hardwareReport.ts` do Electron: o relatório
//! é uma WHITELIST de campos conhecidos (versão do Hub, CPU, placa-mãe/BIOS,
//! RAM, GPU, discos, benchmark e saúde do Windows). Nada de logs, comandos,
//! URLs, nomes de jogos, caminhos do usuário, hostname, usuário, IP, MAC,
//! e-mail, GUID ou chaves.
//!
//! Duas camadas de redação no texto final: `redact_secrets` (do diagnóstico)
//! e `redact_personal_data` (dados pessoais conhecidos + padrões). O
//! benchmark do Rust difere do Electron (entradas `cpu`/`gpu` com `score` e
//! `threads`), então o relatório exporta esses campos honestamente em vez de
//! inventar `single`/`multi`/perfis.
//!
//! A coleta só lê fontes locais (hardware detectado, saúde básica dos discos
//! sem UAC, histórico do benchmark e último resultado do DISM/SFC), com
//! timeout por coletor; falha vira seção "indisponível" e nunca derruba a
//! exportação.

#![allow(dead_code)]

use crate::diagnostic::redact_secrets;
use crate::games::can_run::HardwareInfo;
use crate::system::benchmark::BenchmarkEntry;
use crate::system::saude::discos::{
    SaudeDisco, SaudeDiscoNivel, SaudeDiscoTipo, SaudeDiscoValor, SaudeDiscosSnapshot,
};
use crate::system::saude::windows::SaudeWindowsLastResult;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

/// Aviso obrigatório no topo do TXT e no campo `aviso` do JSON.
pub const HARDWARE_REPORT_NOTICE: &str = "Relatório sanitizado: dados pessoais (nome do PC, usuário, caminhos, IP, MAC, e-mail, GUID e chaves) foram removidos. Nada foi enviado para fora deste PC.";
/// Timeout de cada coletor (hardware/discos), igual ao Electron.
pub const HARDWARE_REPORT_TIMEOUT_MS: u64 = 12_000;
/// Quantidade máxima de entradas de benchmark no relatório.
pub const BENCHMARK_HISTORY_LIMIT: usize = 5;
/// Motivo de BIOS indisponível (Rust não coleta BIOS nesta versão).
pub const BIOS_MOTIVO: &str = "não disponível nesta versão";

const REDACTED: &str = "[redigido]";
const PATH_REDACTED: &str = "[caminho-pessoal]";
const EMAIL_REDACTED: &str = "[email-redigido]";
const IP_REDACTED: &str = "[ip-redigido]";
const MAC_REDACTED: &str = "[mac-redigido]";
const GUID_REDACTED: &str = "[guid-redigido]";

/// Formato aceito pelo IPC (`'txt'`/`'json'`; ausente/`null` → TXT).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HardwareReportFormat {
    Txt,
    Json,
}

impl HardwareReportFormat {
    pub fn parse(value: Option<&Value>) -> Option<Self> {
        match value {
            None | Some(Value::Null) => Some(Self::Txt),
            Some(Value::String(text)) if text == "txt" => Some(Self::Txt),
            Some(Value::String(text)) if text == "json" => Some(Self::Json),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Txt => "txt",
            Self::Json => "json",
        }
    }

    pub const fn extension(self) -> &'static str {
        self.as_str()
    }

    pub const fn filter_label(self) -> &'static str {
        match self {
            Self::Txt => "Texto",
            Self::Json => "JSON",
        }
    }

    pub const fn upper_label(self) -> &'static str {
        match self {
            Self::Txt => "TXT",
            Self::Json => "JSON",
        }
    }
}

/// Nome sugerido sem nome de usuário: `kolnd-hub-hardware-AAAA-MM-DD.ext`.
pub fn hardware_report_file_name(date_key: &str, format: HardwareReportFormat) -> String {
    format!("kolnd-hub-hardware-{date_key}.{}", format.extension())
}

/// Volume sem rótulo: letra e percentual livre bastam (rótulo é dado pessoal).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReportVolume {
    pub letra: Option<String>,
    pub livre_percent: Option<f64>,
}

/// Disco físico sem número de série/DeviceId.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReportDisk {
    pub nome: String,
    pub tipo: String,
    pub saude: String,
    pub tamanho_bytes: Option<u64>,
    pub desgaste: Option<f64>,
    pub horas_ligado: Option<u64>,
    pub temperatura_c: Option<f64>,
    pub motivos: Vec<String>,
    pub volumes: Vec<HardwareReportVolume>,
}

/// Entrada de benchmark (modelo do backend Rust: cpu/gpu + score/threads).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReportBenchmarkEntry {
    pub at: String,
    pub kind: String,
    pub score: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub threads: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReportWindowsHealth {
    pub status: String,
    pub stage: String,
    pub at: String,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReportHub {
    pub versao: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReportCpu {
    pub modelo: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReportBoard {
    pub modelo: Option<String>,
    pub bios: Option<String>,
    pub bios_motivo: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReportRam {
    pub descricao: Option<String>,
    pub instalada_gb: Option<f64>,
    pub velocidade_mhz: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReportGpu {
    pub modelo: Option<String>,
    pub vendor: Option<String>,
    pub vram_total_mb: Option<u64>,
    pub driver_version: Option<String>,
    pub driver_date: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReportDisks {
    pub disponivel: bool,
    pub motivo: Option<String>,
    pub itens: Vec<HardwareReportDisk>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReportBenchmark {
    pub total: usize,
    pub ultimas: Vec<HardwareReportBenchmarkEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReportHealth {
    pub windows: Option<HardwareReportWindowsHealth>,
}

/// Objeto whitelist exportado (aviso primeiro para o JSON).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareReportData {
    pub aviso: String,
    pub gerado_em: String,
    pub hub: HardwareReportHub,
    pub hw_disponivel: bool,
    pub hw_motivo: Option<String>,
    pub cpu: HardwareReportCpu,
    pub placa_mae: HardwareReportBoard,
    pub ram: HardwareReportRam,
    pub gpu: HardwareReportGpu,
    pub discos: HardwareReportDisks,
    pub benchmark: HardwareReportBenchmark,
    pub saude: HardwareReportHealth,
}

/// Resultado do IPC `hardware-report:export` (sem caminho vindo do renderer).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HardwareReportExportResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub canceled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl HardwareReportExportResult {
    pub fn succeeded(path: String) -> Self {
        Self {
            success: true,
            path: Some(path),
            canceled: None,
            error: None,
        }
    }

    pub fn canceled() -> Self {
        Self {
            success: false,
            path: None,
            canceled: Some(true),
            error: None,
        }
    }

    pub fn failed(message: impl Into<String>) -> Self {
        Self {
            success: false,
            path: None,
            canceled: None,
            error: Some(message.into()),
        }
    }
}

// ── Coleta e mapeamento ──────────────────────────────────────────────────

fn spawn_collect<T, F>(task: F) -> mpsc::Receiver<T>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(task());
    });
    rx
}

fn recv_until<T>(rx: &mpsc::Receiver<T>, deadline: Instant) -> Result<T, String> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    match rx.recv_timeout(remaining) {
        Ok(value) => Ok(value),
        Err(RecvTimeoutError::Timeout) => Err("tempo esgotado".to_owned()),
        Err(RecvTimeoutError::Disconnected) => Err("indisponível".to_owned()),
    }
}

/// Texto honesto para um campo indisponível; UAC ganha mensagem fixa.
pub fn missing_reason(motivo: Option<&str>) -> String {
    let trimmed = motivo.unwrap_or("").trim();
    if trimmed.is_empty() {
        return "não disponível".to_owned();
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("administrador") || lower.contains("admin") {
        return "não disponível (requer administrador)".to_owned();
    }
    format!("não disponível ({trimmed})")
}

fn read_number<T: Copy>(field: &SaudeDiscoValor<T>, motivos: &mut Vec<String>) -> Option<T> {
    match field.valor {
        Some(value) => Some(value),
        None => {
            let reason = missing_reason(field.motivo.as_deref());
            if !motivos.contains(&reason) {
                motivos.push(reason);
            }
            None
        }
    }
}

fn tipo_label(tipo: SaudeDiscoTipo) -> String {
    match tipo {
        SaudeDiscoTipo::Ssd => "ssd",
        SaudeDiscoTipo::Hdd => "hdd",
        SaudeDiscoTipo::Nvme => "nvme",
        SaudeDiscoTipo::Desconhecido => "desconhecido",
    }
    .to_owned()
}

fn saude_label(nivel: SaudeDiscoNivel) -> String {
    match nivel {
        SaudeDiscoNivel::Ok => "ok",
        SaudeDiscoNivel::Atencao => "atencao",
        SaudeDiscoNivel::Critico => "critico",
        SaudeDiscoNivel::Desconhecido => "desconhecido",
    }
    .to_owned()
}

pub fn map_disk(disk: &SaudeDisco) -> HardwareReportDisk {
    let mut motivos: Vec<String> = Vec::new();
    let tamanho_bytes = read_number(&disk.tamanho_bytes, &mut motivos);
    let desgaste = read_number(&disk.desgaste, &mut motivos);
    let horas_ligado = read_number(&disk.horas_ligado, &mut motivos);
    let temperatura_c = read_number(&disk.temperatura_c, &mut motivos);
    let mut volumes = Vec::with_capacity(disk.volumes.len());
    for volume in &disk.volumes {
        if volume.livre_percent.valor.is_none() {
            let reason = missing_reason(volume.livre_percent.motivo.as_deref());
            if !motivos.contains(&reason) {
                motivos.push(reason);
            }
        }
        volumes.push(HardwareReportVolume {
            letra: volume.letra.clone(),
            livre_percent: volume.livre_percent.valor,
        });
    }
    HardwareReportDisk {
        nome: disk.nome.clone(),
        tipo: tipo_label(disk.tipo),
        saude: saude_label(disk.saude),
        tamanho_bytes,
        desgaste,
        horas_ligado,
        temperatura_c,
        motivos,
        volumes,
    }
}

pub fn vendor_from_gpu_name(name: &str) -> Option<String> {
    let lower = name.to_ascii_lowercase();
    let vendor = if lower.contains("nvidia")
        || lower.contains("geforce")
        || lower.contains("rtx")
        || lower.contains("gtx")
    {
        "nvidia"
    } else if lower.contains("amd") || lower.contains("radeon") {
        "amd"
    } else if lower.contains("intel") {
        "intel"
    } else {
        "other"
    };
    Some(vendor.to_owned())
}

fn gpu_section(info: Option<&HardwareInfo>) -> HardwareReportGpu {
    match info {
        Some(hardware) => HardwareReportGpu {
            vendor: hardware.gpu_name.as_deref().and_then(vendor_from_gpu_name),
            modelo: hardware.gpu_name.clone(),
            vram_total_mb: hardware.gpu_vram_mb,
            driver_version: None,
            driver_date: None,
        },
        None => HardwareReportGpu {
            modelo: None,
            vendor: None,
            vram_total_mb: None,
            driver_version: None,
            driver_date: None,
        },
    }
}

fn ram_section(info: Option<&HardwareInfo>) -> HardwareReportRam {
    let instalada_gb = info.and_then(|hardware| {
        hardware
            .ram_mb
            .map(|mb| ((mb as f64 / 1024.0) * 10.0).round() / 10.0)
    });
    HardwareReportRam {
        descricao: None,
        instalada_gb,
        velocidade_mhz: None,
    }
}

pub fn build_report_data(
    version: &str,
    generated_at: &str,
    hardware: Result<HardwareInfo, String>,
    disks: Result<SaudeDiscosSnapshot, String>,
    benchmark_entries: &[BenchmarkEntry],
    windows: Option<&SaudeWindowsLastResult>,
) -> HardwareReportData {
    let (hw_disponivel, hw_motivo, snapshot) = match &hardware {
        Ok(info) => (true, None, Some(info)),
        Err(motivo) => (false, Some(motivo.clone()), None),
    };
    let cpu = HardwareReportCpu {
        modelo: snapshot.and_then(|info| info.cpu_name.clone()),
    };
    let placa_mae = HardwareReportBoard {
        modelo: None,
        bios: None,
        bios_motivo: Some(BIOS_MOTIVO.to_owned()),
    };
    let discos = match disks {
        Ok(snapshot) => {
            let disponivel = snapshot.supported && snapshot.error.is_none();
            let motivo = if disponivel {
                None
            } else {
                Some(
                    snapshot
                        .error
                        .clone()
                        .unwrap_or_else(|| "disponível apenas no Windows".to_owned()),
                )
            };
            let itens = if disponivel {
                snapshot.disks.iter().map(map_disk).collect()
            } else {
                Vec::new()
            };
            HardwareReportDisks {
                disponivel,
                motivo,
                itens,
            }
        }
        Err(motivo) => HardwareReportDisks {
            disponivel: false,
            motivo: Some(format!("não disponível ({motivo})")),
            itens: Vec::new(),
        },
    };
    let ultimas: Vec<HardwareReportBenchmarkEntry> = benchmark_entries
        .iter()
        .take(BENCHMARK_HISTORY_LIMIT)
        .map(|entry| HardwareReportBenchmarkEntry {
            at: entry.captured_at.clone(),
            kind: entry.kind.clone(),
            score: entry.score,
            threads: entry.threads,
        })
        .collect();
    let saude_windows = windows.map(|last| HardwareReportWindowsHealth {
        status: last.status.as_str().to_owned(),
        stage: last.stage.as_str().to_owned(),
        at: last.at.clone(),
        summary: last.summary.clone(),
    });
    HardwareReportData {
        aviso: HARDWARE_REPORT_NOTICE.to_owned(),
        gerado_em: generated_at.to_owned(),
        hub: HardwareReportHub {
            versao: version.to_owned(),
        },
        hw_disponivel,
        hw_motivo,
        cpu,
        placa_mae,
        ram: ram_section(snapshot),
        gpu: gpu_section(snapshot),
        discos,
        benchmark: HardwareReportBenchmark {
            total: benchmark_entries.len(),
            ultimas,
        },
        saude: HardwareReportHealth {
            windows: saude_windows,
        },
    }
}

/// Coleta com timeout por coletor (hardware e discos em paralelo) e
/// mapeamento puro. As closures são injetáveis nos testes (nunca executam
/// coleta real/winget/PowerShell).
pub fn collect_hardware_report_data_with<H, D, B, W>(
    version: &str,
    generated_at: &str,
    hardware: H,
    disks: D,
    benchmark: B,
    windows: W,
    timeout_ms: u64,
) -> HardwareReportData
where
    H: FnOnce() -> HardwareInfo + Send + 'static,
    D: FnOnce() -> SaudeDiscosSnapshot + Send + 'static,
    B: FnOnce() -> Vec<BenchmarkEntry>,
    W: FnOnce() -> Option<SaudeWindowsLastResult>,
{
    let hardware_rx = spawn_collect(hardware);
    let disks_rx = spawn_collect(disks);
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let hardware_result = recv_until(&hardware_rx, deadline);
    let disks_result = recv_until(&disks_rx, deadline);
    let benchmark_entries = benchmark();
    let windows_result = windows();
    build_report_data(
        version,
        generated_at,
        hardware_result,
        disks_result,
        &benchmark_entries,
        windows_result.as_ref(),
    )
}

// ── Renderização ─────────────────────────────────────────────────────────

fn text_or(value: Option<&str>, fallback: &str) -> String {
    match value {
        Some(text) if !text.trim().is_empty() => text.to_owned(),
        _ => fallback.to_owned(),
    }
}

fn format_number(value: f64) -> String {
    if !value.is_finite() {
        return "não disponível".to_owned();
    }
    if value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{}", value as i64)
    } else {
        format!("{value}")
    }
}

fn number_or(value: Option<f64>, suffix: &str) -> String {
    match value {
        Some(value) if value.is_finite() => format!("{}{}", format_number(value), suffix),
        _ => "não disponível".to_owned(),
    }
}

fn integer_or(value: Option<u64>, suffix: &str) -> String {
    match value {
        Some(value) => format!("{value}{suffix}"),
        None => "não disponível".to_owned(),
    }
}

pub fn format_bytes(value: Option<u64>) -> String {
    let Some(bytes) = value else {
        return "não disponível".to_owned();
    };
    let gb = bytes as f64 / 1024.0_f64.powi(3);
    if gb >= 1.0 {
        return format!("{gb:.1} GB");
    }
    let mb = bytes as f64 / 1024.0_f64.powi(2);
    if mb >= 1.0 {
        return format!("{mb:.0} MB");
    }
    format!("{bytes} bytes")
}

fn percent_or(value: Option<f64>) -> String {
    match value {
        Some(value) if value.is_finite() => format!("{}%", format_number(value)),
        _ => "—".to_owned(),
    }
}

/// Renderiza o relatório em texto pt-BR, com o aviso de sanitização no topo.
pub fn render_hardware_report_txt(data: &HardwareReportData) -> String {
    let mut lines: Vec<String> = Vec::new();
    lines.push("Kolnd Hub — Relatório de hardware".to_owned());
    lines.push(format!("Gerado em: {}", data.gerado_em));
    lines.push(String::new());
    lines.push(HARDWARE_REPORT_NOTICE.to_owned());
    lines.push(String::new());

    lines.push("## Resumo do Hub".to_owned());
    lines.push(format!(
        "Versão do Kolnd Hub: {}",
        text_or(Some(data.hub.versao.as_str()), "não disponível")
    ));
    if data.hw_disponivel {
        lines.push("Hardware: disponível".to_owned());
    } else {
        lines.push(format!(
            "Hardware: não disponível ({})",
            data.hw_motivo.as_deref().unwrap_or("motivo desconhecido")
        ));
    }
    lines.push(String::new());

    lines.push("## Processador".to_owned());
    lines.push(format!(
        "Modelo: {}",
        text_or(data.cpu.modelo.as_deref(), "não disponível")
    ));
    lines.push(String::new());

    lines.push("## Placa-mãe / BIOS".to_owned());
    lines.push(format!(
        "Placa-mãe: {}",
        text_or(data.placa_mae.modelo.as_deref(), "não disponível")
    ));
    let bios_fallback = data
        .placa_mae
        .bios_motivo
        .as_deref()
        .unwrap_or("não disponível");
    lines.push(format!(
        "BIOS: {}",
        text_or(data.placa_mae.bios.as_deref(), bios_fallback)
    ));
    lines.push(String::new());

    lines.push("## Memória RAM".to_owned());
    lines.push(format!(
        "Descrição: {}",
        text_or(data.ram.descricao.as_deref(), "não disponível")
    ));
    lines.push(format!(
        "Instalada: {}",
        number_or(data.ram.instalada_gb, " GB")
    ));
    lines.push(format!(
        "Velocidade: {}",
        match data.ram.velocidade_mhz {
            Some(speed) => format!("{speed} MHz"),
            None => "não disponível".to_owned(),
        }
    ));
    lines.push(String::new());

    lines.push("## GPU".to_owned());
    lines.push(format!(
        "Modelo: {}",
        text_or(data.gpu.modelo.as_deref(), "não disponível")
    ));
    lines.push(format!(
        "Fabricante: {}",
        text_or(data.gpu.vendor.as_deref(), "não disponível")
    ));
    lines.push(format!(
        "VRAM: {}",
        integer_or(data.gpu.vram_total_mb, " MB")
    ));
    let driver = data.gpu.driver_version.as_deref();
    let driver_date = data.gpu.driver_date.as_deref();
    let driver_line = if driver.is_some() || driver_date.is_some() {
        match (driver, driver_date) {
            (Some(version), Some(date)) => format!("{version} ({date})"),
            (Some(version), None) => version.to_owned(),
            (None, Some(date)) => format!("não disponível ({date})"),
            (None, None) => "não disponível".to_owned(),
        }
    } else {
        "não disponível".to_owned()
    };
    lines.push(format!("Driver: {driver_line}"));
    lines.push(String::new());

    lines.push("## Discos".to_owned());
    if !data.discos.disponivel {
        lines.push(format!(
            "Discos: não disponível ({})",
            data.discos
                .motivo
                .as_deref()
                .unwrap_or("motivo desconhecido")
        ));
    } else if data.discos.itens.is_empty() {
        lines.push("Nenhum disco físico informado.".to_owned());
    } else {
        for (index, disk) in data.discos.itens.iter().enumerate() {
            lines.push(format!(
                "{}. {} ({}, saúde: {})",
                index + 1,
                text_or(Some(disk.nome.as_str()), "não disponível"),
                disk.tipo,
                disk.saude
            ));
            lines.push(format!("   Tamanho: {}", format_bytes(disk.tamanho_bytes)));
            lines.push(format!("   Desgaste: {}", number_or(disk.desgaste, "%")));
            lines.push(format!(
                "   Horas ligado: {}",
                integer_or(disk.horas_ligado, " h")
            ));
            lines.push(format!(
                "   Temperatura: {}",
                number_or(disk.temperatura_c, " °C")
            ));
            if !disk.volumes.is_empty() {
                let volumes = disk
                    .volumes
                    .iter()
                    .map(|volume| {
                        let letra = volume.letra.as_deref().unwrap_or("sem letra");
                        format!("{letra} — {} livre", percent_or(volume.livre_percent))
                    })
                    .collect::<Vec<_>>()
                    .join("; ");
                lines.push(format!("   Volumes: {volumes}"));
            }
            if !disk.motivos.is_empty() {
                lines.push(format!("   Observações: {}", disk.motivos.join("; ")));
            }
        }
    }
    lines.push(String::new());

    lines.push("## Benchmark".to_owned());
    if data.benchmark.ultimas.is_empty() {
        lines.push("Nenhuma execução registrada.".to_owned());
    } else {
        lines.push(format!(
            "Execuções registradas: {} (exibindo as {} mais recentes)",
            data.benchmark.total,
            data.benchmark.ultimas.len()
        ));
        for entry in &data.benchmark.ultimas {
            let label = if entry.kind == "gpu" { "GPU" } else { "CPU" };
            let mut line = format!("- {}: {label}={}", entry.at, format_number(entry.score));
            if let Some(threads) = entry.threads {
                line.push_str(&format!(", threads={threads}"));
            }
            lines.push(line);
        }
    }
    lines.push(String::new());

    lines.push("## Saúde do Windows".to_owned());
    match &data.saude.windows {
        None => lines.push("Nenhum resultado registrado.".to_owned()),
        Some(saude) => {
            lines.push(format!("Status: {}", saude.status));
            lines.push(format!("Estágio: {}", saude.stage));
            lines.push(format!("Em: {}", saude.at));
            lines.push(format!("Resumo: {}", saude.summary));
        }
    }

    format!("{}\n", lines.join("\n"))
}

/// Serializa o JSON com `aviso` canônico como primeira chave, formatado e com
/// quebra de linha final.
pub fn serialize_hardware_report_json(data: &HardwareReportData) -> String {
    let mut ordered = data.clone();
    ordered.aviso = HARDWARE_REPORT_NOTICE.to_owned();
    let text = serde_json::to_string_pretty(&ordered).unwrap_or_else(|_| "{}".to_owned());
    format!("{text}\n")
}

// ── Redação de dados pessoais ────────────────────────────────────────────

/// Dados pessoais conhecidos do ambiente, usados apenas para remoção.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct KnownPersonalData {
    pub hostname: Option<String>,
    pub username: Option<String>,
    pub paths: Vec<String>,
}

/// Coleta os dados conhecidos do ambiente (apenas para redação; nunca gravados).
pub fn collect_known_personal_data() -> KnownPersonalData {
    let hostname = env_non_empty("COMPUTERNAME").or_else(|| env_non_empty("HOSTNAME"));
    let username = env_non_empty("USERNAME").or_else(|| env_non_empty("USER"));
    let mut paths = Vec::new();
    for key in ["USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"] {
        if let Some(path) = env_non_empty(key) {
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
    }
    KnownPersonalData {
        hostname,
        username,
        paths,
    }
}

fn env_non_empty(key: &str) -> Option<String> {
    let value = std::env::var(key).ok()?;
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_owned())
    }
}

fn replace_at_matches<F>(text: &str, mut finder: F, replacement: &str) -> String
where
    F: FnMut(&str, usize) -> Option<usize>,
{
    let mut output = String::with_capacity(text.len());
    let mut index = 0usize;
    while index < text.len() {
        if let Some(end) = finder(text, index) {
            if end > index {
                output.push_str(replacement);
                index = end;
                continue;
            }
        }
        if let Some(ch) = text[index..].chars().next() {
            output.push(ch);
            index += ch.len_utf8();
        } else {
            break;
        }
    }
    output
}

fn char_before(text: &str, index: usize) -> Option<char> {
    text[..index].chars().next_back()
}

fn char_after(text: &str, index: usize) -> Option<char> {
    text[index..].chars().next()
}

fn is_word_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_'
}

fn starts_with_ci_chars(text: &str, index: usize, needle: &str) -> bool {
    let rest = &text[index..];
    let mut rest_chars = rest.chars();
    for needle_char in needle.chars() {
        let Some(found) = rest_chars.next() else {
            return false;
        };
        if !found.eq_ignore_ascii_case(&needle_char) {
            return false;
        }
    }
    true
}

fn match_ci_at(text: &str, index: usize, needle: &str) -> Option<usize> {
    if needle.is_empty() {
        return None;
    }
    let mut end = index;
    for needle_char in needle.chars() {
        let found = char_after(text, end)?;
        if !found.eq_ignore_ascii_case(&needle_char) {
            return None;
        }
        end += found.len_utf8();
    }
    Some(end)
}

fn replace_literal_ci(text: &str, needle: &str, replacement: &str) -> String {
    replace_at_matches(
        text,
        |source, index| match_ci_at(source, index, needle),
        replacement,
    )
}

fn drive_users_path_end(text: &str, index: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    if index + 8 >= bytes.len() {
        return None;
    }
    if !bytes[index].is_ascii_alphabetic() || bytes[index + 1] != b':' {
        return None;
    }
    let mut cursor = index + 2;
    let mut slashes = 0usize;
    while cursor < bytes.len() && matches!(bytes[cursor], b'\\' | b'/') && slashes < 2 {
        cursor += 1;
        slashes += 1;
    }
    if slashes == 0 {
        return None;
    }
    if !starts_with_ci_chars(text, cursor, "Users") {
        return None;
    }
    cursor += 5;
    let mut after = 0usize;
    while cursor < bytes.len() && matches!(bytes[cursor], b'\\' | b'/') && after < 2 {
        cursor += 1;
        after += 1;
    }
    if after == 0 {
        return None;
    }
    while cursor < text.len() {
        let ch = text[cursor..].chars().next()?;
        if ch.is_whitespace() || matches!(ch, '"' | '\'' | ',' | ';' | '{' | '}' | '[' | ']') {
            break;
        }
        cursor += ch.len_utf8();
    }
    Some(cursor)
}

fn ipv4_match_at(text: &str, index: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    if !bytes[index].is_ascii_digit() {
        return None;
    }
    if let Some(prev) = char_before(text, index) {
        if is_word_char(prev) {
            return None;
        }
    }
    let mut cursor = index;
    let mut octets = [0u32; 4];
    for (group, octet) in octets.iter_mut().enumerate() {
        let start = cursor;
        while cursor < bytes.len() && bytes[cursor].is_ascii_digit() && cursor - start < 4 {
            cursor += 1;
        }
        let len = cursor - start;
        if len == 0 || len > 3 {
            return None;
        }
        *octet = text[start..cursor].parse::<u32>().ok()?;
        if group < 3 {
            if bytes.get(cursor) != Some(&b'.') {
                return None;
            }
            cursor += 1;
        }
    }
    if octets.iter().any(|value| *value > 255) {
        return None;
    }
    if let Some(next) = char_after(text, cursor) {
        if is_word_char(next) {
            return None;
        }
    }
    Some(cursor)
}

fn is_hex_group(group: &str) -> bool {
    !group.is_empty() && group.len() <= 4 && group.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// IPv6 completo (8 grupos) ou comprimido com um único `::`.
pub fn is_valid_ipv6(candidate: &str) -> bool {
    if !candidate.contains(':')
        || !candidate
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b':')
    {
        return false;
    }
    if candidate.contains("::") {
        if candidate.matches("::").count() != 1 {
            return false;
        }
        let mut parts = candidate.split("::");
        let head = parts.next().unwrap_or("");
        let tail = parts.next().unwrap_or("");
        let mut groups: Vec<&str> = Vec::new();
        if !head.is_empty() {
            groups.extend(head.split(':'));
        }
        if !tail.is_empty() {
            groups.extend(tail.split(':'));
        }
        return !groups.is_empty() && groups.len() < 8 && groups.iter().all(|g| is_hex_group(g));
    }
    let groups: Vec<&str> = candidate.split(':').collect();
    groups.len() == 8 && groups.iter().all(|g| is_hex_group(g))
}

fn ipv6_match_at(text: &str, index: usize) -> Option<usize> {
    let ch = char_after(text, index)?;
    if !(ch.is_ascii_hexdigit() || ch == ':') {
        return None;
    }
    if let Some(prev) = char_before(text, index) {
        if prev.is_ascii_alphanumeric() || matches!(prev, ':' | '.') {
            return None;
        }
    }
    let mut cursor = index;
    while cursor < text.len() {
        let Some(current) = char_after(text, cursor) else {
            break;
        };
        if !(current.is_ascii_hexdigit() || current == ':') {
            break;
        }
        cursor += current.len_utf8();
    }
    let candidate = &text[index..cursor];
    if candidate.len() < 2 || candidate.len() > 45 {
        // Um run maior que 45 não casa com `{2,45}` com lookahead de borda.
        return None;
    }
    if let Some(next) = char_after(text, cursor) {
        if next.is_ascii_alphanumeric() || matches!(next, ':' | '.') {
            return None;
        }
    }
    if is_valid_ipv6(candidate) {
        Some(cursor)
    } else {
        None
    }
}

fn mac_match_at(text: &str, index: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    if index + 17 > bytes.len() {
        return None;
    }
    if let Some(prev) = char_before(text, index) {
        if prev.is_ascii_hexdigit() {
            return None;
        }
    }
    for pair in 0..6 {
        let offset = index + pair * 3;
        if !bytes[offset].is_ascii_hexdigit() || !bytes[offset + 1].is_ascii_hexdigit() {
            return None;
        }
        if pair < 5 && !matches!(bytes[offset + 2], b':' | b'-') {
            return None;
        }
    }
    if let Some(next) = char_after(text, index + 17) {
        if next.is_ascii_hexdigit() {
            return None;
        }
    }
    Some(index + 17)
}

fn is_email_local_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '%' | '+' | '-' | '[' | ']')
}

fn is_domain_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-')
}

fn email_match_at(text: &str, index: usize) -> Option<usize> {
    let first = char_after(text, index)?;
    if !is_email_local_char(first) {
        return None;
    }
    if let Some(prev) = char_before(text, index) {
        if is_email_local_char(prev) {
            return None;
        }
    }
    let mut cursor = index;
    while let Some(ch) = char_after(text, cursor) {
        if !is_email_local_char(ch) {
            break;
        }
        cursor += ch.len_utf8();
    }
    if char_after(text, cursor) != Some('@') {
        return None;
    }
    let domain_start = cursor + 1;
    let mut domain_end = domain_start;
    while let Some(ch) = char_after(text, domain_end) {
        if !is_domain_char(ch) {
            break;
        }
        domain_end += ch.len_utf8();
    }
    let domain = &text[domain_start..domain_end];
    let dot = domain.rfind('.')?;
    if dot == 0 {
        return None;
    }
    let tld = &domain[dot + 1..];
    if tld.len() < 2 || !tld.bytes().all(|byte| byte.is_ascii_alphabetic()) {
        return None;
    }
    Some(domain_end)
}

fn guid_match_at(text: &str, index: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    if index + 36 > bytes.len() {
        return None;
    }
    if let Some(prev) = char_before(text, index) {
        if is_word_char(prev) {
            return None;
        }
    }
    for (offset, byte) in bytes[index..index + 36].iter().enumerate() {
        if matches!(offset, 8 | 13 | 18 | 23) {
            if *byte != b'-' {
                return None;
            }
        } else if !byte.is_ascii_hexdigit() {
            return None;
        }
    }
    if let Some(next) = char_after(text, index + 36) {
        if is_word_char(next) {
            return None;
        }
    }
    Some(index + 36)
}

fn product_key_match_at(text: &str, index: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    if index + 29 > bytes.len() {
        return None;
    }
    if let Some(prev) = char_before(text, index) {
        if is_word_char(prev) {
            return None;
        }
    }
    for (offset, byte) in bytes[index..index + 29].iter().enumerate() {
        if matches!(offset, 5 | 11 | 17 | 23) {
            if *byte != b'-' {
                return None;
            }
        } else if !byte.is_ascii_alphanumeric() {
            return None;
        }
    }
    if let Some(next) = char_after(text, index + 29) {
        if is_word_char(next) {
            return None;
        }
    }
    Some(index + 29)
}

const SENSITIVE_LABEL_PHRASES: [&[&str]; 21] = [
    &["hostname"],
    &["computer", "name"],
    &["nome", "do", "pc"],
    &["username"],
    &["nome", "de", "usuário"],
    &["nome", "de", "usuario"],
    &["serial", "number"],
    &["serial"],
    &["machineguid"],
    &["product", "key"],
    &["chave", "do", "produto"],
    &["token"],
    &["api", "key"],
    &["api-key"],
    &["api_key"],
    &["apikey"],
    &["secret"],
    &["senha"],
    &["password"],
    &["passwd"],
    &["pwd"],
];

fn match_sensitive_label(text: &str, index: usize) -> Option<usize> {
    if let Some(prev) = char_before(text, index) {
        if is_word_char(prev) {
            return None;
        }
    }
    for phrase in SENSITIVE_LABEL_PHRASES {
        let mut cursor = index;
        let mut matched = true;
        for (word_index, word) in phrase.iter().enumerate() {
            if word_index > 0 {
                let ws_start = cursor;
                while let Some(ch) = char_after(text, cursor) {
                    if !ch.is_whitespace() {
                        break;
                    }
                    cursor += ch.len_utf8();
                }
                if cursor == ws_start {
                    matched = false;
                    break;
                }
            }
            if !starts_with_ci_chars(text, cursor, word) {
                matched = false;
                break;
            }
            cursor += word.len();
        }
        if !matched {
            continue;
        }
        if let Some(next) = char_after(text, cursor) {
            if is_word_char(next) {
                continue;
            }
        }
        // `cursor` é o fim do rótulo; procura separador `:`/`=`.
        let mut after = cursor;
        while let Some(ch) = char_after(text, after) {
            if !ch.is_whitespace() {
                break;
            }
            after += ch.len_utf8();
        }
        match char_after(text, after) {
            Some(':') | Some('=') => {
                after += 1;
                while let Some(ch) = char_after(text, after) {
                    if !ch.is_whitespace() {
                        break;
                    }
                    after += ch.len_utf8();
                }
                return Some(after);
            }
            _ => continue,
        }
    }
    None
}

fn sensitive_value_end(text: &str, start: usize) -> Option<usize> {
    let first = char_after(text, start)?;
    if first == '"' || first == '\'' {
        let quote = first;
        let mut cursor = start + first.len_utf8();
        while let Some(ch) = char_after(text, cursor) {
            cursor += ch.len_utf8();
            if ch == quote {
                return Some(cursor);
            }
        }
        return None;
    }
    let mut cursor = start;
    while let Some(ch) = char_after(text, cursor) {
        if ch.is_whitespace() || matches!(ch, '"' | '\'' | ',' | ';' | '}' | '{') {
            break;
        }
        cursor += ch.len_utf8();
    }
    if cursor > start {
        Some(cursor)
    } else {
        None
    }
}

fn sensitive_label_match_at(text: &str, index: usize) -> Option<(usize, usize)> {
    let value_start = match_sensitive_label(text, index)?;
    let value_end = sensitive_value_end(text, value_start)?;
    Some((value_start, value_end))
}

/// Segunda camada de redação: remove dados pessoais do texto já renderizado
/// (TXT) ou serializado (JSON). Pura, sem Electron/fs; valores conhecidos são
/// aplicados de forma case-insensitive e os placeholders não têm aspas nem
/// quebras para o JSON continuar válido.
pub fn redact_personal_data(text: &str, known: &KnownPersonalData) -> String {
    if text.is_empty() {
        return String::new();
    }
    let mut output = text.to_owned();

    // 1. Caminhos `C:\Users\…` (texto e JSON escapado).
    output = replace_at_matches(&output, drive_users_path_end, PATH_REDACTED);

    // 2. Caminhos conhecidos (maiores primeiro), incluindo a forma escapada.
    let mut paths: Vec<String> = known
        .paths
        .iter()
        .map(|path| path.trim().to_owned())
        .filter(|path| path.chars().count() >= 3)
        .collect();
    paths.sort_by_key(|path| std::cmp::Reverse(path.len()));
    for path in paths {
        output = replace_literal_ci(&output, &path, PATH_REDACTED);
        let escaped = path.replace('\\', "\\\\");
        if escaped != path {
            output = replace_literal_ci(&output, &escaped, PATH_REDACTED);
        }
    }

    // 3. Hostname/username exatos (valores curtos demais destruiriam o texto).
    for value in [known.hostname.as_deref(), known.username.as_deref()] {
        let Some(trimmed) = value
            .map(str::trim)
            .filter(|value| value.chars().count() >= 3)
        else {
            continue;
        };
        output = replace_at_matches(
            &output,
            |source, index| {
                if let Some(prev) = char_before(source, index) {
                    if is_word_char(prev) {
                        return None;
                    }
                }
                let end = match_ci_at(source, index, trimmed)?;
                if let Some(next) = char_after(source, end) {
                    if is_word_char(next) {
                        return None;
                    }
                }
                Some(end)
            },
            REDACTED,
        );
    }

    // 4. IPv4 válido (octetos 0–255).
    output = replace_at_matches(&output, ipv4_match_at, IP_REDACTED);

    // 5. IPv6 completo/comprimido — valida antes para não estragar horas/versões.
    output = replace_at_matches(&output, ipv6_match_at, IP_REDACTED);

    // 6. MAC.
    output = replace_at_matches(&output, mac_match_at, MAC_REDACTED);

    // 7. E-mail.
    output = replace_at_matches(&output, email_match_at, EMAIL_REDACTED);

    // 8. GUID.
    output = replace_at_matches(&output, guid_match_at, GUID_REDACTED);

    // 9. Product key.
    output = replace_at_matches(&output, product_key_match_at, REDACTED);

    // 10. Rótulos sensíveis (`hostname:`, `serial=`, `product key:`...) + valor.
    let mut result = String::with_capacity(output.len());
    let mut cursor = 0usize;
    let mut index = 0usize;
    while index < output.len() {
        if let Some((value_start, value_end)) = sensitive_label_match_at(&output, index) {
            result.push_str(&output[cursor..value_start]);
            result.push_str(REDACTED);
            cursor = value_end;
            index = value_end;
            continue;
        }
        if let Some(ch) = char_after(&output, index) {
            index += ch.len_utf8();
        } else {
            break;
        }
    }
    result.push_str(&output[cursor..]);
    result
}

/// Renderiza TXT/JSON e aplica as DUAS camadas no texto final:
/// `redact_secrets` (segredos) e `redact_personal_data` (dados pessoais).
pub fn build_hardware_report_with_known(
    format: HardwareReportFormat,
    data: &HardwareReportData,
    known: &KnownPersonalData,
) -> String {
    let rendered = match format {
        HardwareReportFormat::Json => serialize_hardware_report_json(data),
        HardwareReportFormat::Txt => render_hardware_report_txt(data),
    };
    redact_personal_data(&redact_secrets(&rendered), known)
}

/// Produção: usa os dados pessoais conhecidos do ambiente atual.
pub fn build_hardware_report(format: HardwareReportFormat, data: &HardwareReportData) -> String {
    build_hardware_report_with_known(format, data, &collect_known_personal_data())
}

pub mod ipc;

#[cfg(test)]
#[path = "mod.test.rs"]
mod tests;
