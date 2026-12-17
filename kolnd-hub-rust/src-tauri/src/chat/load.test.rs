//! Testes co-localizados da máquina de recarga controlada do Chat (Task 20).

use super::*;
use crate::chat::errors::{ChatErrorReason, CHAT_AUTO_RETRY_DELAY_MS};
use serde_json::json;

fn golive() -> ChatPartition {
    ChatPartition::GoLive
}

#[test]
fn navegacao_inicia_timeout_e_finish_zera_recargas_e_ignora_token_antigo() {
    let mut machine = ChatLoadMachine::new();
    assert_eq!(machine.phase(), ChatLoadPhase::Idle);

    let action = machine.on_navigation_started(golive());
    let LoadAction::StartTimeout { token } = action else {
        panic!("esperava StartTimeout");
    };
    assert_eq!(machine.phase(), ChatLoadPhase::Loading);
    assert_eq!(machine.retries(), 0);

    // Token de tentativa antiga não dispara timeout.
    assert_eq!(
        machine.on_timeout(golive(), token.wrapping_sub(1)),
        LoadAction::None
    );
    assert_eq!(machine.phase(), ChatLoadPhase::Loading);

    assert_eq!(machine.on_page_finished(golive()), LoadAction::Loaded);
    assert_eq!(machine.phase(), ChatLoadPhase::Loaded);
    // Finish repetido não faz nada.
    assert_eq!(machine.on_page_finished(golive()), LoadAction::None);
    // Timeout atrasado depois do finish é ignorado.
    assert_eq!(machine.on_timeout(golive(), token), LoadAction::None);
}

#[test]
fn falha_repetivel_agenda_duas_recargas_e_depois_mostra_erro() {
    let mut machine = ChatLoadMachine::new();
    machine.on_navigation_started(golive());

    // 1ª falha offline -> agenda recarga 1.
    let first = machine.on_load_error(golive(), -106, "ERR_INTERNET_DISCONNECTED", true);
    let LoadAction::ScheduleReload {
        delay_ms,
        token: t1,
    } = first
    else {
        panic!("esperava ScheduleReload na 1ª falha");
    };
    assert_eq!(delay_ms, CHAT_AUTO_RETRY_DELAY_MS);
    assert_eq!(machine.retries(), 1);
    assert_eq!(machine.phase(), ChatLoadPhase::Retrying);

    // Token errado não recarrega.
    assert_eq!(machine.on_retry_due(golive(), t1 + 99), LoadAction::None);
    let LoadAction::ReloadNow { token: t2 } = machine.on_retry_due(golive(), t1) else {
        panic!("esperava ReloadNow");
    };
    assert_eq!(machine.phase(), ChatLoadPhase::Loading);
    assert_eq!(machine.retries(), 1);

    // Nova navegação após a recarga não zera o contador.
    let LoadAction::StartTimeout { token: t3 } = machine.on_navigation_started(golive()) else {
        panic!("esperava StartTimeout");
    };
    assert_eq!(machine.retries(), 1);
    // Timeout antigo do ReloadNow é ignorado.
    assert_eq!(machine.on_timeout(golive(), t2), LoadAction::None);

    // 2ª falha -> agenda recarga 2.
    let second = machine.on_load_error(golive(), -105, "ERR_NAME_NOT_RESOLVED", true);
    let LoadAction::ScheduleReload { token: t4, .. } = second else {
        panic!("esperava ScheduleReload na 2ª falha");
    };
    assert_eq!(machine.retries(), 2);
    let _ = t3;
    let LoadAction::ReloadNow { .. } = machine.on_retry_due(golive(), t4) else {
        panic!("esperava ReloadNow na 2ª recarga");
    };
    machine.on_navigation_started(golive());

    // 3ª falha com teto esgotado -> tela de erro, sem nova recarga.
    let third = machine.on_load_error(golive(), -102, "ERR_CONNECTION_REFUSED", true);
    let LoadAction::ShowError(payload) = third else {
        panic!("esperava ShowError após 2 recargas");
    };
    assert_eq!(machine.phase(), ChatLoadPhase::Error);
    assert_eq!(machine.retries(), 2);
    assert_eq!(payload.kind, ChatFailureKind::Load);
    assert_eq!(payload.reason, ChatErrorReason::Refused);
    assert_eq!(payload.retries, 2);
    assert_eq!(payload.partition, "persist:golive");
    assert_eq!(machine.error(), Some(&payload));

    // Falha duplicada enquanto já está em erro não reinicia recargas.
    assert_eq!(
        machine.on_load_error(golive(), -102, "ERR_CONNECTION_REFUSED", true),
        LoadAction::None
    );
}

#[test]
fn falha_nao_repetivel_mostra_erro_sem_recarga() {
    for (code, description, reason) in [
        (-201, "ERR_CERT_AUTHORITY_INVALID", ChatErrorReason::Cert),
        (-20, "ERR_BLOCKED_BY_CLIENT", ChatErrorReason::Blocked),
    ] {
        let mut machine = ChatLoadMachine::new();
        machine.on_navigation_started(golive());
        let action = machine.on_load_error(golive(), code, description, true);
        let LoadAction::ShowError(payload) = action else {
            panic!("esperava ShowError imediato para {description}");
        };
        assert_eq!(payload.reason, reason);
        assert!(!payload.retryable);
        assert_eq!(payload.retries, 0);
        assert_eq!(machine.phase(), ChatLoadPhase::Error);
    }
}

#[test]
fn falha_de_subframe_ou_aborted_e_ignorada_sem_cobrir_o_chat() {
    let mut machine = ChatLoadMachine::new();
    machine.on_navigation_started(golive());

    assert_eq!(
        machine.on_load_error(golive(), -105, "ERR_NAME_NOT_RESOLVED", false),
        LoadAction::None
    );
    assert_eq!(
        machine.on_load_error(golive(), -3, "ERR_ABORTED", true),
        LoadAction::None
    );
    assert_eq!(machine.phase(), ChatLoadPhase::Loading);
    assert_eq!(machine.retries(), 0);
}

#[test]
fn timeout_de_45s_conta_como_falha_repetivel_e_esgota_em_duas_recargas() {
    let mut machine = ChatLoadMachine::new();

    let LoadAction::StartTimeout { token: t1 } = machine.on_navigation_started(golive()) else {
        panic!("esperava StartTimeout");
    };
    let LoadAction::ScheduleReload { token: t2, .. } = machine.on_timeout(golive(), t1) else {
        panic!("esperava ScheduleReload no timeout");
    };
    assert_eq!(machine.retries(), 1);

    let LoadAction::ReloadNow { token: t3 } = machine.on_retry_due(golive(), t2) else {
        panic!("esperava ReloadNow");
    };
    let LoadAction::ScheduleReload { .. } = machine.on_timeout(golive(), t3) else {
        panic!("esperava ScheduleReload no 2º timeout");
    };
    assert_eq!(machine.retries(), 2);

    // Sem evento novo de navegação, o timeout do ReloadNow também é teto.
    let LoadAction::ReloadNow { token: t4 } = machine.on_retry_due(golive(), machine.token())
    else {
        panic!("esperava ReloadNow");
    };
    let LoadAction::ShowError(payload) = machine.on_timeout(golive(), t4) else {
        panic!("esperava ShowError no 3º timeout");
    };
    assert_eq!(payload.reason, ChatErrorReason::Timeout);
    assert_eq!(payload.retries, 2);
}

#[test]
fn finish_atrasado_durante_retry_e_ignorado() {
    let mut machine = ChatLoadMachine::new();
    machine.on_navigation_started(golive());
    let LoadAction::ScheduleReload { .. } =
        machine.on_load_error(golive(), -106, "ERR_INTERNET_DISCONNECTED", true)
    else {
        panic!("esperava ScheduleReload");
    };
    assert_eq!(machine.on_page_finished(golive()), LoadAction::None);
    assert_eq!(machine.phase(), ChatLoadPhase::Retrying);
    assert_eq!(machine.retries(), 1);
}

#[test]
fn carregar_com_sucesso_zera_contador_para_nova_falha() {
    let mut machine = ChatLoadMachine::new();
    machine.on_navigation_started(golive());
    let LoadAction::ScheduleReload { token, .. } =
        machine.on_load_error(golive(), -106, "ERR_INTERNET_DISCONNECTED", true)
    else {
        panic!("esperava ScheduleReload");
    };
    machine.on_retry_due(golive(), token);
    machine.on_navigation_started(golive());
    assert_eq!(machine.on_page_finished(golive()), LoadAction::Loaded);
    assert_eq!(machine.retries(), 0);

    // Nova falha depois de carregar volta a ter 2 recargas automáticas.
    machine.on_navigation_started(golive());
    let action = machine.on_load_error(golive(), -105, "ERR_NAME_NOT_RESOLVED", true);
    assert!(matches!(action, LoadAction::ScheduleReload { .. }));
    assert_eq!(machine.retries(), 1);
}

#[test]
fn retry_manual_zera_contador_limpa_erro_e_abre_nova_tentativa() {
    let mut machine = ChatLoadMachine::new();
    machine.on_navigation_started(golive());
    machine.on_load_error(golive(), -201, "ERR_CERT_DATE_INVALID", true);
    assert_eq!(machine.phase(), ChatLoadPhase::Error);
    assert!(machine.error().is_some());

    let action = machine.on_manual_retry(golive());
    assert!(matches!(action, LoadAction::StartTimeout { .. }));
    assert_eq!(machine.phase(), ChatLoadPhase::Loading);
    assert_eq!(machine.retries(), 0);
    assert!(machine.error().is_none());
}

#[test]
fn pagina_fora_da_origem_vira_falha_desconhecida_repetivel() {
    let mut machine = ChatLoadMachine::new();
    machine.on_navigation_started(golive());
    let LoadAction::ScheduleReload { .. } = machine.on_unknown_failure(golive()) else {
        panic!("esperava ScheduleReload para página de erro");
    };
    assert_eq!(machine.retries(), 1);
    assert_eq!(machine.phase(), ChatLoadPhase::Retrying);

    let mut machine = ChatLoadMachine::new();
    machine.on_navigation_started(golive());
    let LoadAction::ScheduleReload { token: t1, .. } = machine.on_unknown_failure(golive()) else {
        panic!("esperava ScheduleReload");
    };
    let LoadAction::ReloadNow { .. } = machine.on_retry_due(golive(), t1) else {
        panic!("esperava ReloadNow");
    };
    machine.on_navigation_started(golive());
    let LoadAction::ScheduleReload { token: t2, .. } = machine.on_unknown_failure(golive()) else {
        panic!("esperava 2ª recarga");
    };
    let LoadAction::ReloadNow { .. } = machine.on_retry_due(golive(), t2) else {
        panic!("esperava 2º ReloadNow");
    };
    machine.on_navigation_started(golive());
    let LoadAction::ShowError(payload) = machine.on_unknown_failure(golive()) else {
        panic!("esperava erro após recarga");
    };
    assert_eq!(payload.reason, ChatErrorReason::Unknown);
    assert!(payload.retryable);
    assert_eq!(payload.retries, 2);
}

#[test]
fn crash_mostra_erro_especifico_e_restart_limpa_estado() {
    let mut machine = ChatLoadMachine::new();
    machine.on_navigation_started(golive());
    let LoadAction::ShowError(payload) = machine.on_crash(golive()) else {
        panic!("esperava ShowError de crash");
    };
    assert_eq!(payload.kind, ChatFailureKind::Crash);
    assert_eq!(payload.reason, ChatErrorReason::Crash);
    assert!(!payload.retryable);
    assert!(is_crash_payload(&payload));
    assert_eq!(machine.phase(), ChatLoadPhase::Error);

    assert_eq!(machine.on_restart(golive()), LoadAction::None);
    assert_eq!(machine.phase(), ChatLoadPhase::Idle);
    assert_eq!(machine.retries(), 0);
    assert!(machine.error().is_none());
}

#[test]
fn snapshot_serializa_em_camel_case_com_particao_e_erro() {
    let mut machine = ChatLoadMachine::new();
    let snapshot = machine.snapshot(golive());
    assert_eq!(
        serde_json::to_value(&snapshot).unwrap(),
        json!({
            "partition": "persist:golive",
            "state": "idle",
            "retries": 0,
            "error": null
        })
    );

    machine.on_navigation_started(golive());
    machine.on_load_error(golive(), -201, "ERR_CERT_DATE_INVALID", true);
    let snapshot = machine.snapshot(golive());
    assert_eq!(snapshot.state, ChatLoadPhase::Error);
    assert_eq!(
        snapshot.error.as_ref().unwrap().reason,
        ChatErrorReason::Cert
    );
    let value = serde_json::to_value(&snapshot).unwrap();
    assert_eq!(value["state"], json!("error"));
    assert_eq!(value["error"]["kind"], json!("load"));
    assert_eq!(value["error"]["reason"], json!("cert"));
}

#[test]
fn estado_de_carga_vazio_comeca_idle_para_as_duas_particoes() {
    let state = ChatLoadState::new();
    for partition in ChatPartition::ALL {
        let snapshot = state.snapshot(partition);
        assert_eq!(snapshot.partition, partition.id());
        assert_eq!(snapshot.state, ChatLoadPhase::Idle);
        assert_eq!(snapshot.retries, 0);
        assert!(snapshot.error.is_none());
    }
}

#[test]
fn estado_de_carga_evento_serializa_em_camel_case() {
    let event = ChatLoadStateEvent {
        partition: "persist:whatsapp".to_owned(),
        state: ChatLoadPhase::Loading,
    };
    assert_eq!(
        serde_json::to_value(&event).unwrap(),
        json!({ "partition": "persist:whatsapp", "state": "loading" })
    );
}
