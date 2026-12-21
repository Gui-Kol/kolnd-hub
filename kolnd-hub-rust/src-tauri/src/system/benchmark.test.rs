use super::*;

fn temp_path(name: &str) -> PathBuf {
    std::env::temp_dir().join(format!(
        "kolnd-benchmark-{}-{}-{}.json",
        name,
        std::process::id(),
        now_ms()
    ))
}

#[test]
fn cpu_workload_e_deterministico() {
    assert_eq!(cpu_workload(0), 0x9e37_79b9_7f4a_7c15);
    assert_eq!(cpu_workload(100), cpu_workload(100));
    assert_ne!(cpu_workload(100), cpu_workload(101));
}

#[test]
fn compute_score_arredonda_e_protege_entradas_invalidas() {
    assert_eq!(compute_score(1000, 100.0), 10.0);
    assert_eq!(compute_score(100, 300.0), 0.33);
    assert_eq!(compute_score(100, 0.0), 0.0);
    assert_eq!(compute_score(100, -5.0), 0.0);
    assert_eq!(compute_score(100, f64::NAN), 0.0);
    assert_eq!(compute_score(0, 10.0), 0.0);
}

#[test]
fn benchmark_cpu_gera_entrada_plausivel() {
    let entry = run_cpu_benchmark(Some(2), 20_000);
    assert_eq!(entry.kind, "cpu");
    assert_eq!(entry.threads, Some(2));
    assert!(entry.score > 0.0);
    assert_eq!(entry.captured_at.len(), 24);
    assert!(entry.gpu_model.is_none());
    let clamped = run_cpu_benchmark(Some(999), 1_000);
    assert_eq!(clamped.threads, Some(MAX_BENCHMARK_THREADS as u32));
}

#[test]
fn validate_gpu_payload_valida_objeto_estrito() {
    let input = validate_gpu_benchmark_payload(&serde_json::json!({ "score": 1234.5 })).unwrap();
    assert_eq!(input.score, 1234.5);
    assert!(input.gpu_model.is_none());
    let with_model = validate_gpu_benchmark_payload(
        &serde_json::json!({ "score": 10, "gpuModel": " Placa X " }),
    )
    .unwrap();
    assert_eq!(with_model.gpu_model.as_deref(), Some("Placa X"));
    assert!(validate_gpu_benchmark_payload(&serde_json::json!({})).is_err());
    assert!(validate_gpu_benchmark_payload(&serde_json::json!({ "score": "10" })).is_err());
    assert!(validate_gpu_benchmark_payload(&serde_json::json!({ "score": -1 })).is_err());
    assert!(validate_gpu_benchmark_payload(&serde_json::json!({ "score": 1e20 })).is_err());
    assert!(
        validate_gpu_benchmark_payload(&serde_json::json!({ "score": 1, "extra": true })).is_err()
    );
    assert!(
        validate_gpu_benchmark_payload(&serde_json::json!({ "score": 1, "gpuModel": "" })).is_err()
    );
}

#[test]
fn persistencia_le_grava_e_limita_a_20() {
    let path = temp_path("cycle");
    assert!(load_results(&path).is_empty());
    for index in 0..25 {
        let entry = BenchmarkEntry {
            kind: "cpu".to_owned(),
            score: index as f64 + 1.0,
            threads: Some(1),
            captured_at: crate::system::now_iso(),
            cpu_model: Some("CPU Teste".to_owned()),
            gpu_model: None,
        };
        append_result(&path, entry).unwrap();
    }
    let entries = load_results(&path);
    assert_eq!(entries.len(), BENCHMARK_MAX_ENTRIES);
    assert_eq!(entries[0].score, 25.0);
    let _ = fs::remove_file(&path);
}

#[test]
fn arquivo_corrompido_vira_lista_vazia() {
    let path = temp_path("corrupt");
    fs::write(&path, "{ nao e json").unwrap();
    assert!(load_results(&path).is_empty());
    fs::write(
        &path,
        "{\"entries\":[{\"kind\":\"cpu\",\"score\":-5,\"capturedAt\":\"x\"}]}",
    )
    .unwrap();
    assert!(load_results(&path).is_empty());
    let _ = fs::remove_file(&path);
}

#[test]
fn gpu_benchmark_salva_com_modelo_e_le_de_volta() {
    let path = temp_path("gpu");
    let (entry, entries) = save_gpu_benchmark(
        &path,
        GpuBenchmarkInput {
            score: 555.556,
            gpu_model: Some("Placa Teste".to_owned()),
        },
    )
    .unwrap();
    assert_eq!(entry.kind, "gpu");
    assert_eq!(entry.score, 555.56);
    assert_eq!(entry.gpu_model.as_deref(), Some("Placa Teste"));
    assert_eq!(entries.len(), 1);
    let loaded = load_results(&path);
    assert_eq!(loaded[0], entry);
    let _ = fs::remove_file(&path);
}

#[test]
fn limpar_historico_esvazia_arquivo_e_mantem_leitura_valida() {
    let path = temp_path("clear");
    let entry = BenchmarkEntry {
        kind: "cpu".to_owned(),
        score: 10.0,
        threads: Some(1),
        captured_at: crate::system::now_iso(),
        cpu_model: None,
        gpu_model: None,
    };
    append_result(&path, entry).unwrap();
    assert_eq!(load_results(&path).len(), 1);
    let cleared = clear_results(&path).unwrap();
    assert!(cleared.is_empty());
    assert!(load_results(&path).is_empty());
    // Idempotente quando o arquivo não existe.
    let _ = fs::remove_file(&path);
    assert!(clear_results(&path).unwrap().is_empty());
}

#[test]
fn caminho_do_arquivo_fica_em_appdata_do_app() {
    let path = benchmark_path_in(Path::new("C:\\Users\\X\\AppData\\Roaming"));
    assert!(path.ends_with(Path::new("kolnd-hub").join("system").join("benchmark.json")));
}
