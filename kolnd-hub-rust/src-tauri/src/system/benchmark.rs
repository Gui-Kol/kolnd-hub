//! Benchmark local de CPU e GPU.
//!
//! - CPU: carga inteira determinística em Rust (uma thread por núcleo lógico
//!   disponível, limitada a 8), medida com `Instant`;
//! - GPU: o teste roda no WebView (WebGL) e o score validado é persistido aqui;
//! - resultados salvos localmente em `%APPDATA%\kolnd-hub\system\benchmark.json`
//!   (últimas 20 entradas), sem envio remoto e sem log de hardware.

#![allow(dead_code)]

use crate::ipc::validation::{
    validate_strict_object, BoundedString, ValidationError, ValidatorRule,
};
use crate::logger;
use crate::store_schema::now_ms;
use crate::system::now_iso;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Instant;

pub const BENCHMARK_MAX_ENTRIES: usize = 20;
pub const MAX_BENCHMARK_THREADS: usize = 8;
pub const DEFAULT_CPU_ITERATIONS: u64 = 2_000_000;
pub const GPU_SCORE_MAX: f64 = 100_000_000.0;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkEntry {
    /// `cpu` ou `gpu`.
    pub kind: String,
    pub score: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub threads: Option<u32>,
    pub captured_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_model: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GpuBenchmarkInput {
    pub score: f64,
    pub gpu_model: Option<String>,
}

/// Carga inteira determinística (xorshift/multiplicação) usada pelo benchmark.
pub fn cpu_workload(iterations: u64) -> u64 {
    let mut state: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut index: u64 = 0;
    while index < iterations {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(index ^ 1_442_695_040_888_963_407);
        state ^= state >> 29;
        state = state.wrapping_add(state << 13);
        index += 1;
    }
    state
}

/// Score em operações por milissegundo, arredondado a 2 casas (nunca negativo).
pub fn compute_score(total_ops: u64, elapsed_ms: f64) -> f64 {
    if !elapsed_ms.is_finite() || elapsed_ms <= 0.0 {
        return 0.0;
    }
    let raw = total_ops as f64 / elapsed_ms;
    ((raw * 100.0).round() / 100.0).max(0.0)
}

fn default_threads() -> usize {
    thread::available_parallelism()
        .map(|value| value.get())
        .unwrap_or(1)
        .clamp(1, MAX_BENCHMARK_THREADS)
}

fn run_workload(threads: usize, iterations: u64) -> (u64, f64) {
    let threads = threads.clamp(1, MAX_BENCHMARK_THREADS);
    let started = Instant::now();
    let mut handles = Vec::with_capacity(threads);
    for _ in 0..threads {
        handles.push(thread::spawn(move || cpu_workload(iterations)));
    }
    let mut checksum = 0u64;
    for handle in handles {
        if let Ok(value) = handle.join() {
            checksum = checksum.wrapping_add(value);
        }
    }
    let _ = checksum;
    let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
    let total_ops = iterations.saturating_mul(threads as u64);
    (total_ops, elapsed_ms)
}

/// Executa o benchmark de CPU e devolve a entrada pronta para persistir.
pub fn run_cpu_benchmark(threads: Option<usize>, iterations: u64) -> BenchmarkEntry {
    let threads = threads
        .map(|value| value.clamp(1, MAX_BENCHMARK_THREADS))
        .unwrap_or_else(default_threads);
    let (total_ops, elapsed_ms) = run_workload(threads, iterations.max(1));
    let score = compute_score(total_ops, elapsed_ms);
    let hardware = crate::games::can_run::detect_hardware();
    logger::info(
        "system",
        &format!("benchmark: CPU em {} thread(s), score {score}", threads),
    );
    BenchmarkEntry {
        kind: "cpu".to_owned(),
        score,
        threads: u32::try_from(threads).ok(),
        captured_at: now_iso(),
        cpu_model: hardware.cpu_name,
        gpu_model: None,
    }
}

/// Caminho do arquivo de resultados dentro de uma raiz de dados do app.
pub fn benchmark_path_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir
        .join("kolnd-hub")
        .join("system")
        .join("benchmark.json")
}

/// `%APPDATA%\kolnd-hub\system\benchmark.json` (best-effort).
pub fn default_benchmark_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(benchmark_path_in(Path::new(&appdata)))
}

fn normalize_entry(value: &Value) -> Option<BenchmarkEntry> {
    let map = value.as_object()?;
    let kind = match map.get("kind").and_then(Value::as_str) {
        Some("cpu") => "cpu",
        Some("gpu") => "gpu",
        _ => return None,
    };
    let score = map
        .get("score")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value >= 0.0 && *value <= GPU_SCORE_MAX)?;
    let captured_at = map.get("capturedAt").and_then(Value::as_str)?.trim();
    if captured_at.len() != 24 || !captured_at.ends_with('Z') {
        return None;
    }
    let threads = map
        .get("threads")
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .filter(|value| (1..=MAX_BENCHMARK_THREADS as u32).contains(value));
    let sanitize = |key: &str| -> Option<String> {
        let text = map.get(key)?.as_str()?.trim();
        if text.is_empty() || text.len() > 200 || text.chars().any(char::is_control) {
            None
        } else {
            Some(text.to_owned())
        }
    };
    Some(BenchmarkEntry {
        kind: kind.to_owned(),
        score,
        threads,
        captured_at: captured_at.to_owned(),
        cpu_model: sanitize("cpuModel"),
        gpu_model: sanitize("gpuModel"),
    })
}

/// Lê os resultados salvos; arquivo ausente/corrompido → lista vazia.
pub fn load_results(path: &Path) -> Vec<BenchmarkEntry> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let Some(array) = parsed.get("entries").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut entries: Vec<BenchmarkEntry> = array.iter().filter_map(normalize_entry).collect();
    if entries.len() > BENCHMARK_MAX_ENTRIES {
        entries.truncate(BENCHMARK_MAX_ENTRIES);
    }
    entries
}

fn write_results(path: &Path, entries: &[BenchmarkEntry]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Caminho de resultados inválido.".to_owned())?;
    fs::create_dir_all(parent)
        .map_err(|_| "Não foi possível criar a pasta de resultados.".to_owned())?;
    let payload = serde_json::json!({ "version": 1, "entries": entries });
    let text = serde_json::to_string(&payload)
        .map_err(|_| "Não foi possível serializar os resultados.".to_owned())?;
    static TEMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = TEMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let temp = parent.join(format!(
        "benchmark-{}-{}-{}.tmp",
        std::process::id(),
        now_ms(),
        seq
    ));
    let write_result = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&temp)?;
        file.write_all(text.as_bytes())?;
        file.flush()?;
        file.sync_all()?;
        fs::rename(&temp, path)
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&temp);
        return Err("Não foi possível salvar os resultados do benchmark.".to_owned());
    }
    Ok(())
}

/// Insere uma entrada no início e persiste mantendo no máximo 20 resultados.
pub fn append_result(path: &Path, entry: BenchmarkEntry) -> Result<Vec<BenchmarkEntry>, String> {
    let mut entries = load_results(path);
    entries.insert(0, entry);
    entries.truncate(BENCHMARK_MAX_ENTRIES);
    write_results(path, &entries)?;
    Ok(entries)
}

/// Limpa o histórico local de resultados (mantém o arquivo válido e vazio).
pub fn clear_results(path: &Path) -> Result<Vec<BenchmarkEntry>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    write_results(path, &[])?;
    Ok(Vec::new())
}

/// Valida o payload do benchmark de GPU vindo do WebView.
pub fn validate_gpu_benchmark_payload(
    payload: &Value,
) -> Result<GpuBenchmarkInput, ValidationError> {
    let map = validate_strict_object(payload, "payload", &["score", "gpuModel"], &["score"])?;
    let score_value = map.get("score").cloned().unwrap_or(Value::Null);
    let score = score_value
        .as_f64()
        .filter(|value| value.is_finite() && *value >= 0.0 && *value <= GPU_SCORE_MAX)
        .ok_or_else(|| ValidationError::invalid_format("score"))?;
    let gpu_model = match map.get("gpuModel") {
        None | Some(Value::Null) => None,
        Some(value) => {
            let text = BoundedString::new("gpuModel", 200).validate(value)?;
            Some(text.trim().to_owned())
        }
    };
    Ok(GpuBenchmarkInput { score, gpu_model })
}

/// Persiste um resultado de GPU validado (benchmark executado no WebView).
pub fn save_gpu_benchmark(
    path: &Path,
    input: GpuBenchmarkInput,
) -> Result<(BenchmarkEntry, Vec<BenchmarkEntry>), String> {
    let hardware = crate::games::can_run::detect_hardware();
    let entry = BenchmarkEntry {
        kind: "gpu".to_owned(),
        score: (input.score * 100.0).round() / 100.0,
        threads: None,
        captured_at: now_iso(),
        cpu_model: None,
        gpu_model: input.gpu_model.or(hardware.gpu_name),
    };
    let entries = append_result(path, entry.clone())?;
    Ok((entry, entries))
}

// Testes co-localizados (carga, score, validação e persistência local).
#[cfg(test)]
#[path = "benchmark.test.rs"]
mod tests;
