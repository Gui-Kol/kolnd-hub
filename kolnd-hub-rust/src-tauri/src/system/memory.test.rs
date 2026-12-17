use super::*;
use serde_json::json;

#[test]
fn build_memory_snapshot_converte_kib_e_campos_cim() {
    let raw = json!({
        "TotalVisibleMemorySize": 16_777_216,
        "FreePhysicalMemory": 4_194_304,
        "AvailableBytes": (8u64 * 1024 * 1024 * 1024),
        "CacheBytes": 1_048_576,
        "StandbyCacheNormalPriorityBytes": 1024,
        "StandbyCacheReserveBytes": 2048,
        "StandbyCacheCoreBytes": 4096,
        "CommittedBytes": 9_000_000,
        "Processes": [
            { "Id": 100, "ProcessName": "menor", "WorkingSet64": 1000 },
            { "Id": 200, "ProcessName": "maior", "WorkingSet64": 9000 }
        ]
    });
    let snapshot = build_memory_snapshot(Some(&raw), 1, 0);
    assert!(snapshot.ok);
    assert_eq!(snapshot.source, "cim");
    assert_eq!(snapshot.total_bytes, 16 * 1024 * 1024 * 1024);
    assert_eq!(snapshot.available_bytes, Some(8 * 1024 * 1024 * 1024));
    assert_eq!(
        snapshot.used_bytes,
        snapshot.total_bytes - 8 * 1024 * 1024 * 1024
    );
    assert_eq!(snapshot.free_bytes, 4 * 1024 * 1024 * 1024);
    assert_eq!(snapshot.cache_bytes, Some(1_048_576));
    assert_eq!(snapshot.standby_bytes, Some(1024 + 2048 + 4096));
    assert_eq!(snapshot.committed_bytes, Some(9_000_000));
    assert_eq!(snapshot.top_processes.len(), 2);
    assert_eq!(snapshot.top_processes[0].name, "maior");
    assert_eq!(snapshot.top_processes[0].pid, 200);
    assert!(snapshot.error.is_none());
    assert!((snapshot.used_percent - 50.0).abs() < 0.01);
}

#[test]
fn build_memory_snapshot_usa_fallback_sem_json_valido() {
    let fallback = build_memory_snapshot(None, 8_000, 2_000);
    assert_eq!(fallback.source, "os");
    assert_eq!(fallback.total_bytes, 8_000);
    assert_eq!(fallback.available_bytes, Some(2_000));
    assert_eq!(fallback.used_bytes, 6_000);
    assert!(fallback.top_processes.is_empty());

    let invalid = build_memory_snapshot(Some(&json!("lixo")), 8_000, 2_000);
    assert_eq!(invalid.total_bytes, 8_000);
    assert_eq!(invalid.source, "os");
}

#[test]
fn parse_top_processes_ignora_invalidos_e_limita_a_dez() {
    let mut rows = Vec::new();
    for index in 1..=15 {
        rows.push(
            json!({ "Id": index, "ProcessName": format!("p{index}"), "WorkingSet64": index * 10 }),
        );
    }
    rows.push(json!({ "Id": 0, "ProcessName": "zero", "WorkingSet64": 99999 }));
    rows.push(json!({ "Id": 99, "ProcessName": "", "WorkingSet64": 99999 }));
    rows.push(json!("lixo"));
    let processes = parse_top_processes(Some(&json!(rows)));
    assert_eq!(processes.len(), MAX_TOP_PROCESSES);
    assert_eq!(processes[0].name, "p15");
    assert_eq!(processes[0].working_set_bytes, 150);
    let single = parse_top_processes(Some(
        &json!({ "Id": 7, "ProcessName": "unico", "WorkingSet64": 42 }),
    ));
    assert_eq!(single.len(), 1);
    assert!(parse_top_processes(None).is_empty());
}

#[test]
fn trim_output_e_purge_sao_interpretados() {
    let counts = parse_trim_output("{\"trimmed\":5,\"skipped\":3,\"errors\":1}").unwrap();
    assert_eq!(counts.trimmed, 5);
    assert_eq!(counts.skipped, 3);
    assert_eq!(counts.errors, 1);
    assert!(parse_trim_output("{}").is_none());
    assert!(parse_trim_output("{\"outro\":1}").is_none());
    assert!(parse_trim_output("lixo").is_none());
    assert!(parse_trim_output("{\"trimmed\":-5,\"skipped\":\"x\"}").is_some());
    assert_eq!(
        parse_trim_output("{\"trimmed\":-5,\"skipped\":\"x\"}")
            .unwrap()
            .trimmed,
        0
    );
    assert!(parse_purge_output("{\"ok\":true}"));
    assert!(!parse_purge_output("{\"ok\":false}"));
    assert!(!parse_purge_output("lixo"));
}

#[test]
fn uac_cancelado_e_detectado_em_varias_mensagens() {
    assert!(is_uac_cancelled("The operation was canceled by the user."));
    assert!(is_uac_cancelled("A operação foi cancelada pelo usuário"));
    assert!(is_uac_cancelled("Cancelado pelo usuario"));
    assert!(!is_uac_cancelled("ok"));
    assert!(!is_uac_cancelled(""));
}

#[test]
fn freed_bytes_nunca_e_negativo() {
    assert_eq!(compute_freed_bytes(Some(100), Some(250)), 150);
    assert_eq!(compute_freed_bytes(Some(250), Some(100)), 0);
    assert_eq!(compute_freed_bytes(Some(100), Some(100)), 0);
    assert_eq!(compute_freed_bytes(None, Some(100)), 0);
    assert_eq!(compute_freed_bytes(Some(100), None), 0);
}

#[test]
fn scripts_de_trim_e_purge_sao_bem_formados() {
    let script = build_trim_script(1234, "kolnd-hub");
    assert!(script.contains("$hubPid = 1234"));
    assert!(script.contains("'explorer'"));
    assert!(script.contains("'Memory Compression'"));
    let args = build_elevated_purge_args();
    assert_eq!(args.len(), 6);
    assert_eq!(args[0], "-NoProfile");
    assert_eq!(args[4], "-EncodedCommand");
    assert!(build_purge_script().contains("NtSetSystemInformation"));
}
