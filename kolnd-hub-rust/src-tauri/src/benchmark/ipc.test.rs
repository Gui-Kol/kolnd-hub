use super::*;
use crate::benchmark::stress::{
    StressProgress, StressStartResult, StressStopResult, MSG_BUSY, STRESS_ACK_TIMEOUT_MS,
    STRESS_PROGRESS_EVENT,
};
use serde_json::json;

#[test]
fn validate_stress_payload_aceita_so_ausente_ou_nulo() {
    assert_eq!(validate_stress_payload(None), Ok(()));
    assert_eq!(validate_stress_payload(Some(&Value::Null)), Ok(()));
    for invalid in [
        json!({}),
        json!([]),
        json!(true),
        json!(1),
        json!("texto"),
        json!({ "threads": 4 }),
        json!({ "ack": true }),
    ] {
        assert!(
            validate_stress_payload(Some(&invalid)).is_err(),
            "payload deveria ser recusado: {invalid}"
        );
    }
}

#[test]
fn start_result_serializa_contrato_do_electron() {
    assert_eq!(
        serde_json::to_value(StressStartResult::started(8)).unwrap(),
        json!({ "ok": true, "threads": 8 })
    );
    assert_eq!(
        serde_json::to_value(StressStartResult::failed(MSG_BUSY)).unwrap(),
        json!({ "ok": false, "error": MSG_BUSY })
    );
    assert_eq!(
        MSG_BUSY,
        "Já existe um teste em andamento. Aguarde ou pare o teste atual."
    );
}

#[test]
fn stop_result_serializa_contrato_do_electron() {
    assert_eq!(
        serde_json::to_value(StressStopResult::stopped(1250, true)).unwrap(),
        json!({ "ok": true, "elapsedMs": 1250, "checksumOk": true })
    );
    assert_eq!(
        serde_json::to_value(StressStopResult::stopped(0, false)).unwrap(),
        json!({ "ok": true, "elapsedMs": 0, "checksumOk": false })
    );
    assert_eq!(
        serde_json::to_value(StressStopResult::idle()).unwrap(),
        json!({ "ok": true, "elapsedMs": 0, "checksumOk": true })
    );
    assert_eq!(
        serde_json::to_value(StressStopResult::failed("erro")).unwrap(),
        json!({ "ok": false, "error": "erro" })
    );
}

#[test]
fn progress_serializa_camel_case_e_constantes() {
    assert_eq!(
        serde_json::to_value(StressProgress::idle()).unwrap(),
        json!({ "elapsedMs": 0, "threads": 0, "checksumOk": true })
    );
    let progress = StressProgress {
        elapsed_ms: 500,
        threads: 16,
        checksum_ok: false,
    };
    assert_eq!(
        serde_json::to_value(progress).unwrap(),
        json!({ "elapsedMs": 500, "threads": 16, "checksumOk": false })
    );
    assert_eq!(STRESS_PROGRESS_EVENT, "benchmark:stress-progress");
    assert_eq!(STRESS_ACK_TIMEOUT_MS, 10_000);
    assert_eq!(
        MSG_TASK_ABORTED,
        "A operação do teste de estresse foi interrompida antes de terminar. Tente novamente."
    );
}
