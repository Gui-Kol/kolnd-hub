//! Testes do desligamento programado — nunca executa `shutdown /s` real.

use super::*;
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn temp_file(tag: &str) -> PathBuf {
    let id = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "kolnd-power-test-{}-{}-{tag}",
        std::process::id(),
        id
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir.join("power.json")
}

fn fake_runner(rc: i32, calls: &mut Vec<Vec<String>>) -> impl FnMut(&[&str]) -> i32 + '_ {
    move |args| {
        calls.push(args.iter().map(|arg| (*arg).to_owned()).collect());
        rc
    }
}

#[test]
fn validacao_aceita_somente_inteiro_na_faixa() {
    assert_eq!(validate_shutdown_minutes(Some(&json!(1))).unwrap(), 1);
    assert_eq!(validate_shutdown_minutes(Some(&json!(90))).unwrap(), 90);
    assert_eq!(validate_shutdown_minutes(Some(&json!(1440))).unwrap(), 1440);

    for invalid in [
        None,
        Some(&json!(0)),
        Some(&json!(1441)),
        Some(&json!(-5)),
        Some(&json!(1.5)),
        Some(&json!("30")),
        Some(&json!(true)),
        Some(&json!(null)),
        Some(&json!([30])),
        Some(&json!({ "minutes": 30 })),
    ] {
        let error = validate_shutdown_minutes(invalid).unwrap_err();
        assert!(!error.to_string().contains("1441"));
        assert!(!error.to_string().contains("30"));
    }
}

#[test]
fn remaining_seconds_arredonda_para_cima_e_nunca_negativo() {
    assert_eq!(remaining_seconds(None, 1000), None);
    assert_eq!(remaining_seconds(Some(600_000), 0), Some(600));
    assert_eq!(remaining_seconds(Some(1000), 999), Some(1));
    assert_eq!(remaining_seconds(Some(1000), 1000), Some(0));
    assert_eq!(remaining_seconds(Some(1000), 5000), Some(0));
}

#[test]
fn agendar_monta_comando_fixo_e_persiste_deadline() {
    let file = temp_file("schedule");
    let state = PowerScheduleState::at(Some(file.clone()));
    let mut calls: Vec<Vec<String>> = Vec::new();
    let result = state.schedule_with(90, 1_000_000, &mut fake_runner(0, &mut calls));
    assert!(result.ok);
    assert!(result.error.is_none());
    assert!(result.status.active);
    assert_eq!(result.status.shutdown_at, Some(1_000_000 + 90 * 60 * 1000));
    assert_eq!(result.status.seconds_remaining, Some(90 * 60));
    assert_eq!(
        calls,
        vec![vec![
            "/s".to_owned(),
            "/t".to_owned(),
            "5400".to_owned(),
            "/c".to_owned(),
            SHUTDOWN_COMMENT.to_owned()
        ]]
    );

    // Persistido no disco e recarregado por outra instância.
    let reopened = PowerScheduleState::at(Some(file.clone()));
    assert_eq!(reopened.deadline(), Some(1_000_000 + 90 * 60 * 1000));
    let status = reopened.status(1_000_000 + 60_000);
    assert!(status.active);
    assert_eq!(status.seconds_remaining, Some(5400 - 60));

    let leftovers: Vec<_> = fs::read_dir(file.parent().unwrap())
        .unwrap()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains(".tmp-"))
        .collect();
    assert!(leftovers.is_empty(), "temporários: {leftovers:?}");
    let _ = fs::remove_dir_all(file.parent().unwrap());
}

#[test]
fn agendar_com_agendamento_anterior_tenta_cancelar_antes() {
    let state = PowerScheduleState::in_memory();
    let mut calls: Vec<Vec<String>> = Vec::new();
    let first = state.schedule_with(5, 10_000, &mut fake_runner(0, &mut calls));
    assert!(first.ok);
    calls.clear();
    let second = state.schedule_with(10, 20_000, &mut fake_runner(0, &mut calls));
    assert!(second.ok);
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0], vec!["/a".to_owned()]);
    assert_eq!(calls[1][0], "/s");
    assert_eq!(calls[1][2], "600");
    assert_eq!(second.status.shutdown_at, Some(20_000 + 600_000));
}

#[test]
fn falhas_do_shutdown_nao_alteram_agendamento_valido() {
    let state = PowerScheduleState::in_memory();
    let mut calls: Vec<Vec<String>> = Vec::new();
    let invalid_fake = state.schedule_with(1, 1000, &mut fake_runner(1, &mut calls));
    assert!(!invalid_fake.ok);
    assert_eq!(invalid_fake.error.as_deref(), Some(MSG_SCHEDULE_FAILED));
    assert_eq!(state.deadline(), None);

    let already = state.schedule_with(1, 1000, &mut fake_runner(RC_ALREADY_SCHEDULED, &mut calls));
    assert!(!already.ok);
    assert_eq!(already.error.as_deref(), Some(MSG_ALREADY_SCHEDULED));
    assert_eq!(state.deadline(), None);

    // Agendamento anterior continua ativo se o novo /s for recusado.
    let _ = state.schedule_with(1, 1000, &mut fake_runner(0, &mut calls));
    let previous = state.deadline();
    let failed = state.schedule_with(2, 5000, &mut fake_runner(RC_ALREADY_SCHEDULED, &mut calls));
    assert!(!failed.ok);
    assert_eq!(state.deadline(), previous);
}

#[test]
fn cancelar_aceita_zero_e_1116_e_limpa_estado() {
    let file = temp_file("cancel");
    let state = PowerScheduleState::at(Some(file.clone()));
    let mut calls: Vec<Vec<String>> = Vec::new();
    let _ = state.schedule_with(1, 1000, &mut fake_runner(0, &mut calls));
    calls.clear();
    let cancelled = state.cancel_with(2000, &mut fake_runner(0, &mut calls));
    assert!(cancelled.ok);
    assert_eq!(cancelled.status, PowerScheduleStatus::inactive());
    assert_eq!(calls, vec![vec!["/a".to_owned()]]);
    assert_eq!(state.deadline(), None);
    assert_eq!(load_deadline(&file), None);

    let no_active = state.cancel_with(3000, &mut fake_runner(RC_NO_SHUTDOWN, &mut calls));
    assert!(no_active.ok);
    assert_eq!(no_active.status, PowerScheduleStatus::inactive());

    let _ = state.schedule_with(1, 1000, &mut fake_runner(0, &mut calls));
    let failed = state.cancel_with(2000, &mut fake_runner(5, &mut calls));
    assert!(!failed.ok);
    assert_eq!(failed.error.as_deref(), Some(MSG_CANCEL_FAILED));
    assert!(state.deadline().is_some());
    let _ = fs::remove_dir_all(file.parent().unwrap());
}

#[test]
fn deadline_expirada_e_limpa_e_tratada_como_inativa() {
    let state = PowerScheduleState::in_memory();
    let mut calls: Vec<Vec<String>> = Vec::new();
    let _ = state.schedule_with(1, 1000, &mut fake_runner(0, &mut calls));
    let expired = state.status(1000 + 60_000 + 1);
    assert_eq!(expired, PowerScheduleStatus::inactive());
    assert_eq!(state.deadline(), None);
}

#[test]
fn arquivo_corrompido_e_tolerado_e_status_serializa_camel_case() {
    let file = temp_file("corrupt");
    fs::write(&file, b"{ lixo").unwrap();
    let state = PowerScheduleState::at(Some(file.clone()));
    assert_eq!(state.deadline(), None);
    assert_eq!(
        serde_json::to_value(state.status(100)).unwrap(),
        json!({"active": false, "shutdownAt": null, "secondsRemaining": null})
    );
    let value =
        serde_json::to_value(PowerActionResult::ok(PowerScheduleStatus::inactive())).unwrap();
    assert_eq!(value["ok"], true);
    assert!(value.get("error").is_none());
    let _ = fs::remove_dir_all(file.parent().unwrap());
}

#[test]
fn caminho_padrao_termina_em_system_power_json() {
    if let Some(path) = default_power_path() {
        assert!(path.ends_with(Path::new("kolnd-hub").join("system").join("power.json")));
    }
    let dir = temp_file("bad-path");
    let dir = dir.parent().unwrap().join("power-como-pasta");
    fs::create_dir_all(&dir).unwrap();
    let state = PowerScheduleState::at(Some(dir.clone()));
    let mut calls: Vec<Vec<String>> = Vec::new();
    // Falha de escrita não impede o agendamento em memória.
    let result = state.schedule_with(1, 1000, &mut fake_runner(0, &mut calls));
    assert!(result.ok);
    assert!(state.deadline().is_some());
    let _ = fs::remove_dir_all(dir);
}
