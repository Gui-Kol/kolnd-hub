//! Testes co-localizados da classificação de erros de carga do Chat (Task 20).

use super::*;
use serde_json::json;

fn by_code(code: i32, description: &str) -> ChatLoadError {
    describe_chat_load_error(code, description, true, "Go Live")
}

#[test]
fn codigos_conhecidos_classificam_offline_dns_timeout_recusa_cert_bloqueio() {
    let cases = [
        (
            -106,
            "ERR_INTERNET_DISCONNECTED",
            ChatErrorReason::Offline,
            true,
        ),
        (-105, "ERR_NAME_NOT_RESOLVED", ChatErrorReason::Dns, true),
        (
            -118,
            "ERR_CONNECTION_TIMED_OUT",
            ChatErrorReason::Timeout,
            true,
        ),
        (-7, "ERR_TIMED_OUT", ChatErrorReason::Timeout, true),
        (
            -102,
            "ERR_CONNECTION_REFUSED",
            ChatErrorReason::Refused,
            true,
        ),
        (-200, "ERR_CERT_DATE_INVALID", ChatErrorReason::Cert, false),
        (
            -201,
            "ERR_CERT_AUTHORITY_INVALID",
            ChatErrorReason::Cert,
            false,
        ),
        (
            -202,
            "ERR_CERT_COMMON_NAME_INVALID",
            ChatErrorReason::Cert,
            false,
        ),
        (-207, "ERR_CERT_INVALID", ChatErrorReason::Cert, false),
        (
            -20,
            "ERR_BLOCKED_BY_CLIENT",
            ChatErrorReason::Blocked,
            false,
        ),
        (-3, "ERR_ABORTED", ChatErrorReason::Aborted, false),
        (-999, "ERR_DESCONHECIDO", ChatErrorReason::Unknown, true),
    ];
    for (code, description, reason, retryable) in cases {
        let error = by_code(code, description);
        assert_eq!(error.reason, reason, "código {code}");
        assert_eq!(error.retryable, retryable, "código {code}");
        assert!(!error.message.is_empty());
        assert!(!error.message.contains("http"));
        assert!(!error.message.contains("ERR_"));
    }
}

#[test]
fn codigos_novos_caem_no_fallback_pelo_nome_da_descricao() {
    assert_eq!(
        by_code(-4242, "ERR_NAME_NOT_RESOLVED").reason,
        ChatErrorReason::Dns
    );
    assert_eq!(
        by_code(-4243, "ERR_CERT_AUTHORITY_INVALID").reason,
        ChatErrorReason::Cert
    );
    assert_eq!(
        by_code(-4244, "ERR_CONNECTION_REFUSED").reason,
        ChatErrorReason::Refused
    );
    assert_eq!(
        by_code(-4245, "err_connection_timed_out").reason,
        ChatErrorReason::Timeout
    );
    assert_eq!(
        by_code(-4246, "ERR_INTERNET_DISCONNECTED").reason,
        ChatErrorReason::Offline
    );
    assert_eq!(
        by_code(-4247, "ERR_BLOCKED_BY_CLIENT").reason,
        ChatErrorReason::Blocked
    );
    assert_eq!(
        by_code(-4248, "ERR_ABORTED").reason,
        ChatErrorReason::Aborted
    );
    assert_eq!(
        by_code(-4249, "OUTRA_COISA").reason,
        ChatErrorReason::Unknown
    );
}

#[test]
fn subframe_nao_cobre_o_chat_e_nem_e_repetivel() {
    let error = describe_chat_load_error(-105, "ERR_NAME_NOT_RESOLVED", false, "Go Live");
    assert_eq!(error.reason, ChatErrorReason::Aborted);
    assert!(!error.retryable);
    assert!(error
        .message
        .contains("Um recurso da página não carregou; o Chat continua disponível."));
}

#[test]
fn mensagens_sao_distintas_para_offline_dns_timeout_recusa_cert_bloqueio() {
    let offline = by_code(-106, "ERR_INTERNET_DISCONNECTED").message;
    let dns = by_code(-105, "ERR_NAME_NOT_RESOLVED").message;
    let timeout = by_code(-118, "ERR_CONNECTION_TIMED_OUT").message;
    let refused = by_code(-102, "ERR_CONNECTION_REFUSED").message;
    let cert = by_code(-201, "ERR_CERT_DATE_INVALID").message;
    let blocked = by_code(-20, "ERR_BLOCKED_BY_CLIENT").message;
    let messages = [&offline, &dns, &timeout, &refused, &cert, &blocked];
    for (index, first) in messages.iter().enumerate() {
        for second in &messages[index + 1..] {
            assert_ne!(first, second);
        }
    }
    assert!(offline.contains("sem conexão"));
    assert!(dns.contains("encontrar o Go Live"));
    assert!(timeout.contains("demorou para responder"));
    assert!(refused.contains("recusou a conexão"));
    assert!(cert.contains("certificado de segurança"));
    assert!(blocked.contains("bloqueado"));
}

#[test]
fn rotulo_do_site_troca_go_live_por_whatsapp_web_sem_alterar_go_live() {
    let golive = describe_chat_load_error(-105, "ERR_NAME_NOT_RESOLVED", true, "Go Live");
    assert!(golive.message.contains("encontrar o Go Live"));

    let whatsapp = describe_chat_load_error(-105, "ERR_NAME_NOT_RESOLVED", true, "WhatsApp Web");
    assert!(whatsapp.message.contains("encontrar o WhatsApp Web"));
    assert!(!whatsapp.message.contains("Go Live"));

    let for_whatsapp = describe_chat_load_error_for(
        ChatPartition::WhatsApp,
        -102,
        "ERR_CONNECTION_REFUSED",
        true,
    );
    assert!(for_whatsapp.message.contains("servidor do WhatsApp Web"));

    let for_golive = describe_chat_load_error_for(
        ChatPartition::GoLive,
        -106,
        "ERR_INTERNET_DISCONNECTED",
        true,
    );
    assert_eq!(for_golive.reason, ChatErrorReason::Offline);
}

#[test]
fn timeout_de_pagina_e_falha_desconhecida_sao_repetiveis() {
    let timeout = chat_page_timeout_error(ChatPartition::GoLive);
    assert_eq!(timeout.reason, ChatErrorReason::Timeout);
    assert!(timeout.retryable);
    assert!(!timeout.message.contains("45"));
    assert!(timeout.message.contains("demorou para responder"));

    let unknown = chat_unknown_load_error(ChatPartition::WhatsApp);
    assert_eq!(unknown.reason, ChatErrorReason::Unknown);
    assert!(unknown.retryable);
    assert!(unknown.message.contains("WhatsApp Web"));
}

#[test]
fn constantes_da_recarga_controlada_espelham_o_electron() {
    assert_eq!(CHAT_LOAD_TIMEOUT_MS, 45_000);
    assert_eq!(CHAT_AUTO_RETRY_DELAY_MS, 1_500);
    assert_eq!(CHAT_MAX_AUTO_RETRIES, 2);
}

#[test]
fn payload_de_erro_serializa_em_camel_case_e_limita_retries() {
    let error = by_code(-105, "ERR_NAME_NOT_RESOLVED");
    let payload = chat_load_error_payload(ChatPartition::GoLive, &error, 9);
    assert_eq!(payload.kind, ChatFailureKind::Load);
    assert_eq!(payload.reason, ChatErrorReason::Dns);
    assert_eq!(payload.retries, CHAT_MAX_AUTO_RETRIES);
    assert_eq!(
        serde_json::to_value(&payload).unwrap(),
        json!({
            "partition": "persist:golive",
            "kind": "load",
            "reason": "dns",
            "title": "Não foi possível abrir o Chat",
            "message": "Não foi possível encontrar o Go Live. Verifique sua conexão ou o DNS e tente novamente.",
            "retryable": true,
            "retries": 2
        })
    );
}

#[test]
fn payload_de_crash_tem_titulo_mensagem_e_reason_proprios() {
    let payload = chat_crash_payload(ChatPartition::GoLive);
    assert_eq!(payload.kind, ChatFailureKind::Crash);
    assert_eq!(payload.reason, ChatErrorReason::Crash);
    assert_eq!(payload.title, "O Chat parou de responder");
    assert!(!payload.retryable);
    assert!(payload.message.contains("Reinicie o Chat"));
    assert!(payload.message.contains("Go Live"));

    let whatsapp = chat_crash_payload(ChatPartition::WhatsApp);
    assert!(whatsapp.message.contains("WhatsApp Web"));
    assert_eq!(
        serde_json::to_value(&whatsapp).unwrap()["reason"],
        json!("crash")
    );
}
