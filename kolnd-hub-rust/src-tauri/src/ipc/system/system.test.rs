use super::*;
use serde_json::json;

#[test]
fn force_flag_aceita_ausente_nulo_e_booleano() {
    assert_eq!(validate_force_flag(None), Ok(false));
    assert_eq!(validate_force_flag(Some(&Value::Null)), Ok(false));
    assert_eq!(validate_force_flag(Some(&json!(true))), Ok(true));
    assert_eq!(validate_force_flag(Some(&json!(false))), Ok(false));
    assert!(validate_force_flag(Some(&json!("true"))).is_err());
    assert!(validate_force_flag(Some(&json!(1))).is_err());
}

#[test]
fn benchmark_payload_valida_limites() {
    assert_eq!(
        validate_benchmark_payload(None),
        Ok(CpuBenchmarkPayload::default())
    );
    assert_eq!(
        validate_benchmark_payload(Some(&Value::Null)),
        Ok(CpuBenchmarkPayload::default())
    );
    let parsed =
        validate_benchmark_payload(Some(&json!({ "threads": 4, "iterations": 1000 }))).unwrap();
    assert_eq!(parsed.threads, Some(4));
    assert_eq!(parsed.iterations, Some(1000));
    assert!(validate_benchmark_payload(Some(&json!({ "threads": 0 }))).is_err());
    assert!(validate_benchmark_payload(Some(&json!({ "threads": 9 }))).is_err());
    assert!(validate_benchmark_payload(Some(&json!({ "threads": "4" }))).is_err());
    assert!(validate_benchmark_payload(Some(&json!({ "iterations": 0 }))).is_err());
    assert!(validate_benchmark_payload(Some(&json!({ "iterations": 999_999_999 }))).is_err());
    assert!(validate_benchmark_payload(Some(&json!({ "extra": 1 }))).is_err());
    assert!(validate_benchmark_payload(Some(&json!([]))).is_err());
}

#[test]
fn hwmon_payload_normaliza_intervalo() {
    assert_eq!(validate_hwmon_interval_payload(None), Ok(500));
    assert_eq!(validate_hwmon_interval_payload(Some(&Value::Null)), Ok(500));
    assert_eq!(
        validate_hwmon_interval_payload(Some(&json!({ "intervalMs": 254 }))),
        Ok(300)
    );
    assert_eq!(
        validate_hwmon_interval_payload(Some(&json!({ "intervalMs": 5 }))),
        Ok(100)
    );
    assert_eq!(
        validate_hwmon_interval_payload(Some(&json!({ "intervalMs": 99_999 }))),
        Ok(2_000)
    );
    assert!(validate_hwmon_interval_payload(Some(&json!({ "intervalMs": "500" }))).is_err());
    assert!(validate_hwmon_interval_payload(Some(&json!({ "extra": true }))).is_err());
    assert!(validate_hwmon_interval_payload(Some(&json!([]))).is_err());
}

#[test]
fn speedtest_nao_aceita_argumentos() {
    assert!(validate_no_payload(None).is_ok());
    assert!(validate_no_payload(Some(&Value::Null)).is_ok());
    assert!(validate_no_payload(Some(&json!({}))).is_err());
    assert!(validate_no_payload(Some(&json!({"bytes": 10}))).is_err());
    assert!(validate_no_payload(Some(&json!("x"))).is_err());
}

#[test]
fn ram_auto_payload_valida_objeto_estrito_tipos_e_faixa() {
    assert_eq!(
        validate_ram_auto_payload(&json!({"enabled": true, "intervalMinutes": 10})),
        Ok(RamAutoPrefs {
            enabled: true,
            interval_minutes: 10
        })
    );
    assert_eq!(
        validate_ram_auto_payload(&json!({"enabled": false, "intervalMinutes": 1})),
        Ok(RamAutoPrefs {
            enabled: false,
            interval_minutes: 1
        })
    );
    assert_eq!(
        validate_ram_auto_payload(&json!({"enabled": true, "intervalMinutes": 60}))
            .unwrap()
            .interval_minutes,
        60
    );
    for invalid in [
        json!({}),
        json!({"enabled": true}),
        json!({"intervalMinutes": 10}),
        json!({"enabled": 1, "intervalMinutes": 10}),
        json!({"enabled": "true", "intervalMinutes": 10}),
        json!({"enabled": true, "intervalMinutes": 0}),
        json!({"enabled": true, "intervalMinutes": 61}),
        json!({"enabled": true, "intervalMinutes": -1}),
        json!({"enabled": true, "intervalMinutes": 10.5}),
        json!({"enabled": true, "intervalMinutes": "10"}),
        json!({"enabled": true, "intervalMinutes": 10, "extra": true}),
        json!([]),
        json!("lixo"),
    ] {
        assert!(
            validate_ram_auto_payload(&invalid).is_err(),
            "payload inválido aceito: {invalid}"
        );
    }
}

#[test]
fn display_mode_payload_valida_objeto_estrito_e_limites() {
    let parsed = validate_display_mode_payload(&json!({
        "displayId": "\\\\.\\DISPLAY1",
        "width": 1920,
        "height": 1080,
        "refreshHz": 144
    }))
    .unwrap();
    assert_eq!(parsed.display_id, "\\\\.\\DISPLAY1");
    assert_eq!(parsed.width, 1920);
    assert_eq!(parsed.height, 1080);
    assert_eq!(parsed.refresh_hz, 144);

    assert!(validate_display_mode_payload(&json!({
        "displayId": "\\\\.\\DISPLAY1",
        "width": 319,
        "height": 1080,
        "refreshHz": 60
    }))
    .is_err());
    assert!(validate_display_mode_payload(&json!({
        "displayId": "\\\\.\\DISPLAY1",
        "width": 1920,
        "height": 100,
        "refreshHz": 60
    }))
    .is_err());
    assert!(validate_display_mode_payload(&json!({
        "displayId": "\\\\.\\DISPLAY1",
        "width": 1920,
        "height": 1080,
        "refreshHz": 10
    }))
    .is_err());
    assert!(validate_display_mode_payload(&json!({
        "displayId": "cmd.exe",
        "width": 1920,
        "height": 1080,
        "refreshHz": 60
    }))
    .is_err());
    assert!(validate_display_mode_payload(&json!({
        "displayId": "\\\\.\\DISPLAY1",
        "width": "1920",
        "height": 1080,
        "refreshHz": 60
    }))
    .is_err());
    assert!(validate_display_mode_payload(&json!({
        "displayId": "\\\\.\\DISPLAY1",
        "width": 1920,
        "height": 1080,
        "refreshHz": 60,
        "extra": true
    }))
    .is_err());
    assert!(validate_display_mode_payload(&json!([])).is_err());
    assert!(validate_display_mode_payload(&json!({
        "displayId": "",
        "width": 1920,
        "height": 1080,
        "refreshHz": 60
    }))
    .is_err());
    assert!(validate_display_mode_payload(&json!({
        "displayId": "\\\\.\\DISPLAY123456789012345678901234",
        "width": 1920,
        "height": 1080,
        "refreshHz": 60
    }))
    .is_err());
}

#[test]
fn display_scale_payload_exige_degrau_conhecido() {
    let parsed = validate_display_scale_payload(&json!({
        "displayId": "\\\\.\\DISPLAY2",
        "percent": 150
    }))
    .unwrap();
    assert_eq!(parsed.percent, 150);
    assert!(validate_display_scale_payload(&json!({
        "displayId": "\\\\.\\DISPLAY2",
        "percent": 133
    }))
    .is_err());
    assert!(validate_display_scale_payload(&json!({
        "displayId": "\\\\.\\DISPLAY2",
        "percent": "150"
    }))
    .is_err());
    assert!(validate_display_scale_payload(&json!({
        "displayId": "x",
        "percent": 125
    }))
    .is_err());
    assert!(validate_display_scale_payload(&json!({
        "displayId": "\\\\.\\DISPLAY2",
        "percent": 125,
        "extra": 1
    }))
    .is_err());
    assert!(validate_display_scale_payload(&json!({})).is_err());
}

#[test]
fn resultados_ipc_serializam_em_camel_case() {
    let outcome = BenchmarkSaveOutcome {
        entry: BenchmarkEntry {
            kind: "cpu".to_owned(),
            score: 12.5,
            threads: Some(2),
            captured_at: "2026-12-16T12:00:00.000Z".to_owned(),
            cpu_model: None,
            gpu_model: None,
        },
        entries: Vec::new(),
    };
    let value = serde_json::to_value(&outcome).unwrap();
    assert!(value.get("entry").is_some());
    assert_eq!(value["entry"]["score"], 12.5);
    assert!(value["entry"].get("capturedAt").is_some());

    let start = HwmonStartResult {
        running: true,
        interval_ms: 500,
    };
    let value = serde_json::to_value(&start).unwrap();
    assert_eq!(value["intervalMs"], 500);

    let hotkey = HotkeyResult {
        registered: true,
        error: None,
    };
    let value = serde_json::to_value(&hotkey).unwrap();
    assert_eq!(value["registered"], true);
    assert!(value.get("error").is_none());
}
