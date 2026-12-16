//! Testes co-localizados da mídia do Chat (normalização de fontes, pedidos de
//! compartilhamento, permissões de microfone/câmera e loopback).

use super::*;
use std::time::{Duration, Instant};
use tauri::webview::{PermissionKind, PermissionResponse};

fn raw_source(id: &str, name: &str, is_screen: bool) -> RawDisplaySource {
    RawDisplaySource {
        id: id.to_owned(),
        name: name.to_owned(),
        thumbnail_data_url: Some("data:image/png;base64,AAAA".to_owned()),
        icon_data_url: None,
        display_id: is_screen.then(|| "0".to_owned()),
        is_screen: Some(is_screen),
    }
}

fn normalized_source(id: &str, name: &str) -> ChatDisplaySource {
    ChatDisplaySource {
        id: id.to_owned(),
        name: name.to_owned(),
        thumbnail_data_url: None,
        icon_data_url: None,
        display_id: None,
        is_screen: id.starts_with("screen:"),
        thumbnail_width: CHAT_DISPLAY_THUMBNAIL_WIDTH,
        thumbnail_height: CHAT_DISPLAY_THUMBNAIL_HEIGHT,
    }
}

#[test]
fn normalize_descarta_ids_invalidos_duplicados_e_normaliza_nomes() {
    let mut sources = vec![
        raw_source("screen:0", "  Tela   #1  ", true),
        raw_source("screen:0", "Duplicada", true),
        raw_source("", "Sem id", false),
        raw_source("  window:1  ", "Janela\x00com controle", false),
        raw_source("window:2", "   ", false),
        RawDisplaySource {
            id: "screen:1".to_owned(),
            name: "Monitor com um nome absurdamente longo que passa do limite de cento e vinte caracteres permitidos pelo contrato do seletor de fontes do Chat do Hub".to_owned(),
            thumbnail_data_url: None,
            icon_data_url: None,
            display_id: Some(" 1 ".to_owned()),
            is_screen: None,
        },
    ];
    // Id com espaço interno/controle é inválido.
    sources.push(raw_source("window:3\nx", "Id com controle", false));

    let normalized = normalize_chat_display_sources(&sources);
    assert_eq!(normalized.len(), 4);
    assert_eq!(normalized[0].id, "screen:0");
    assert_eq!(normalized[0].name, "Tela #1");
    assert!(normalized[0].is_screen);
    assert_eq!(normalized[0].display_id.as_deref(), Some("0"));
    assert_eq!(
        normalized[0].thumbnail_data_url.as_deref(),
        Some("data:image/png;base64,AAAA")
    );
    assert_eq!(normalized[0].thumbnail_width, 320);
    assert_eq!(normalized[0].thumbnail_height, 180);

    assert_eq!(normalized[1].id, "window:1");
    assert_eq!(normalized[1].name, "Janela com controle");
    assert!(!normalized[1].is_screen);
    assert_eq!(normalized[1].display_id, None);

    assert_eq!(normalized[2].id, "window:2");
    assert_eq!(normalized[2].name, "Janela");

    // `is_screen` ausente deriva do prefixo `screen:`; displayId é trimado.
    assert_eq!(normalized[3].id, "screen:1");
    assert!(normalized[3].is_screen);
    assert_eq!(normalized[3].display_id.as_deref(), Some("1"));
    let truncated: Vec<char> = normalized[3].name.chars().collect();
    assert_eq!(truncated.len(), CHAT_DISPLAY_MAX_SOURCE_NAME);
    assert_eq!(*truncated.last().unwrap(), '…');
}

#[test]
fn normalize_limita_quantidade_e_valida_data_urls() {
    let mut input = Vec::new();
    for index in 0..80 {
        input.push(RawDisplaySource {
            id: format!("window:{index}"),
            name: format!("Janela {index}"),
            thumbnail_data_url: Some(format!(
                "data:image/png;base64,{}",
                "A".repeat(CHAT_DISPLAY_MAX_THUMBNAIL_CHARS)
            )),
            icon_data_url: Some(format!(
                "data:image/png;base64,{}",
                "B".repeat(CHAT_DISPLAY_MAX_ICON_CHARS)
            )),
            display_id: Some("ignorado".to_owned()),
            is_screen: Some(false),
        });
    }
    // Miniaturas que não são data:image ou têm tamanho excessivo são descartadas.
    input.push(RawDisplaySource {
        id: "window:evil".to_owned(),
        name: "URL externa".to_owned(),
        thumbnail_data_url: Some("https://example.com/thumb.png".to_owned()),
        icon_data_url: Some("javascript:alert(1)".to_owned()),
        display_id: Some("x".to_owned()),
        is_screen: Some(false),
    });
    input.push(RawDisplaySource {
        id: "window:big".to_owned(),
        name: "Miniatura grande".to_owned(),
        thumbnail_data_url: Some(format!(
            "data:image/png;base64,{}",
            "A".repeat(CHAT_DISPLAY_MAX_THUMBNAIL_CHARS + 1)
        )),
        icon_data_url: Some(format!(
            "data:image/png;base64,{}",
            "B".repeat(CHAT_DISPLAY_MAX_ICON_CHARS + 1)
        )),
        display_id: None,
        is_screen: Some(false),
    });

    let normalized = normalize_chat_display_sources(&input);
    assert_eq!(normalized.len(), CHAT_DISPLAY_MAX_SOURCES);
    assert_eq!(normalized[0].id, "window:0");
    assert_eq!(normalized[49].id, "window:49");
    // Ids fora das 50 primeiras (inclusive os de URL inválida no fim) são cortados.
    assert!(normalized.iter().all(|source| source.id != "window:evil"));

    let only_invalid = normalize_chat_display_sources(&input[80..]);
    assert_eq!(only_invalid.len(), 2);
    assert_eq!(only_invalid[0].thumbnail_data_url, None);
    assert_eq!(only_invalid[0].icon_data_url, None);
    assert_eq!(only_invalid[1].thumbnail_data_url, None);
    assert_eq!(only_invalid[1].icon_data_url, None);
}

#[test]
fn normalize_deriva_tela_de_prefixo_quando_flag_ausente_e_serializa_camel_case() {
    let raw = RawDisplaySource {
        id: "screen:7".to_owned(),
        name: "Tela principal".to_owned(),
        thumbnail_data_url: None,
        icon_data_url: Some("data:image/png;base64,BBBB".to_owned()),
        display_id: Some("7".to_owned()),
        is_screen: None,
    };
    let normalized = normalize_chat_display_sources(&[raw]);
    assert_eq!(normalized.len(), 1);
    let value = serde_json::to_value(&normalized[0]).unwrap();
    assert_eq!(
        value,
        serde_json::json!({
            "id": "screen:7",
            "name": "Tela principal",
            "thumbnailDataUrl": null,
            "iconDataUrl": "data:image/png;base64,BBBB",
            "displayId": "7",
            "isScreen": true,
            "thumbnailWidth": 320,
            "thumbnailHeight": 180
        })
    );

    // displayId é omitido quando não há (janelas).
    let window = raw_source("window:9", "Janela", false);
    let normalized = normalize_chat_display_sources(&[window]);
    let value = serde_json::to_value(&normalized[0]).unwrap();
    assert!(value.get("displayId").is_none());
}

#[test]
fn sanitize_source_name_usa_fallback_por_tipo() {
    assert_eq!(sanitize_source_name("", true), "Tela");
    assert_eq!(sanitize_source_name(" \t\n ", false), "Janela");
    assert_eq!(sanitize_source_name("A\tB\nC", false), "A B C");
    let long = "x".repeat(200);
    let truncated = sanitize_source_name(&long, false);
    assert_eq!(truncated.chars().count(), CHAT_DISPLAY_MAX_SOURCE_NAME);
    assert!(truncated.ends_with('…'));
}

#[test]
fn pedido_de_compartilhamento_resolve_escolha_cancelamento_e_limites() {
    let state = ChatMediaState::new();
    let now = Instant::now();
    let sources = vec![
        normalized_source("screen:0", "Tela 1"),
        normalized_source("window:10", "Janela"),
    ];
    assert!(state.create_display_request("req-1", &sources, true, now));
    assert!(!state.create_display_request("req-1", &sources, true, now));
    assert_eq!(state.pending_count(now), 1);

    let info = state.pending_info("req-1", now).unwrap();
    assert_eq!(info.source_ids, vec!["screen:0", "window:10"]);
    assert!(info.audio_available);

    // Fonte fora da lista não resolve nem remove o pedido.
    assert_eq!(
        state.respond_display("req-1", Some("window:999".to_owned()), false, now),
        DisplayRespondOutcome::UnknownSource
    );
    assert_eq!(state.pending_count(now), 1);

    // Áudio indisponível é recusado sem consumir o pedido.
    let no_audio_state = ChatMediaState::new();
    assert!(no_audio_state.create_display_request("req-a", &sources, false, now));
    assert_eq!(
        no_audio_state.respond_display("req-a", Some("screen:0".to_owned()), true, now),
        DisplayRespondOutcome::AudioUnavailable
    );
    assert_eq!(no_audio_state.pending_count(now), 1);

    // Compartilhar devolve apenas o id escolhido e marca consentimento.
    let resolved = state.respond_display("req-1", Some("window:10".to_owned()), true, now);
    assert_eq!(
        resolved,
        DisplayRespondOutcome::Resolved {
            source_id: Some("window:10".to_owned()),
            audio: true,
            cancelled: false,
        }
    );
    assert_eq!(state.pending_count(now), 0);
    assert!(state.has_display_consent(now));
    assert!(!state.has_display_consent(now + Duration::from_millis(CHAT_DISPLAY_CONSENT_TTL_MS)));
    // Pedido já resolvido não responde de novo.
    assert_eq!(
        state.respond_display("req-1", None, false, now),
        DisplayRespondOutcome::UnknownRequest
    );
}

#[test]
fn cancelar_responde_null_e_limpa_consentimento() {
    let state = ChatMediaState::new();
    let now = Instant::now();
    let sources = vec![normalized_source("screen:0", "Tela 1")];
    assert!(state.create_display_request("req-2", &sources, true, now));
    state.respond_display("req-2", Some("screen:0".to_owned()), false, now);
    assert!(state.has_display_consent(now));

    assert!(state.create_display_request("req-3", &sources, true, now));
    let outcome = state.respond_display("req-3", None, true, now);
    assert_eq!(
        outcome,
        DisplayRespondOutcome::Resolved {
            source_id: None,
            audio: false,
            cancelled: true,
        }
    );
    assert!(!state.has_display_consent(now));
    let resolution = ChatDisplayResolution {
        request_id: "req-3".to_owned(),
        source_id: None,
        audio: false,
        cancelled: true,
    };
    let value = serde_json::to_value(&resolution).unwrap();
    assert_eq!(
        value,
        serde_json::json!({
            "requestId": "req-3",
            "sourceId": null,
            "audio": false,
            "cancelled": true
        })
    );
}

#[test]
fn pedido_expira_apos_timeout_e_e_limpo() {
    let state = ChatMediaState::new();
    let now = Instant::now();
    let sources = vec![normalized_source("screen:0", "Tela 1")];
    assert!(state.create_display_request_with_timeout(
        "req-x",
        &sources,
        false,
        now,
        Duration::from_millis(50)
    ));
    assert_eq!(state.pending_count(now), 1);
    let later = now + Duration::from_millis(51);
    assert_eq!(state.pending_count(later), 0);
    assert!(state.pending_info("req-x", later).is_none());
    assert_eq!(
        state.respond_display("req-x", Some("screen:0".to_owned()), false, later),
        DisplayRespondOutcome::UnknownRequest
    );
}

#[test]
fn pedidos_pendentes_respeitam_tamanho_de_id() {
    let state = ChatMediaState::new();
    let now = Instant::now();
    let sources = vec![normalized_source("screen:0", "Tela 1")];
    assert!(!state.create_display_request("", &sources, false, now));
    let too_long = "x".repeat(CHAT_DISPLAY_MAX_REQUEST_ID + 1);
    assert!(!state.create_display_request(&too_long, &sources, false, now));
    assert_eq!(state.pending_count(now), 0);
}

#[test]
fn next_display_request_id_e_unico_e_limitado() {
    let first = next_display_request_id();
    let second = next_display_request_id();
    assert_ne!(first, second);
    assert!(first.starts_with("display-"));
    assert!(first.len() <= CHAT_DISPLAY_MAX_REQUEST_ID);
}

#[test]
fn permissoes_de_mic_e_camera_seguem_decisao_do_usuario() {
    let state = ChatMediaState::new();
    assert_eq!(
        state.permission_states(),
        MediaPermissionStates {
            microphone: MediaPermissionState::Prompt,
            camera: MediaPermissionState::Prompt,
        }
    );
    let snapshot = state.permission_snapshot();
    assert_eq!(snapshot.microphone, MediaPermissionState::Prompt);
    assert_eq!(snapshot.camera, MediaPermissionState::Prompt);
    assert_eq!(snapshot.loopback_available, cfg!(windows));

    state.set_permission(ChatMediaKind::Microphone, MediaPermissionState::Allowed);
    state.set_permission(ChatMediaKind::Camera, MediaPermissionState::Blocked);
    assert_eq!(
        state.permission_states(),
        MediaPermissionStates {
            microphone: MediaPermissionState::Allowed,
            camera: MediaPermissionState::Blocked,
        }
    );
    let status = state.status();
    assert_eq!(status.microphone, MediaPermissionState::Allowed);
    assert_eq!(status.camera, MediaPermissionState::Blocked);
    assert_eq!(status.max_sources, 50);
    assert_eq!(status.thumbnail_width, 320);
    assert_eq!(status.thumbnail_height, 180);
    assert_eq!(status.request_timeout_ms, 30_000);

    state.record_permission_request(ChatMediaKind::Camera, ChatPartition::GoLive);
    let last = state.last_permission_request().unwrap();
    assert_eq!(last.kind, ChatMediaKind::Camera);
    assert_eq!(last.partition, "golive");
}

#[test]
fn evaluate_permission_so_aceita_origem_exata_da_particao() {
    let states = MediaPermissionStates {
        microphone: MediaPermissionState::Allowed,
        camera: MediaPermissionState::Allowed,
    };
    for url in [
        Some("https://golive.nemtudo.me/groups"),
        Some("https://golive.nemtudo.me/"),
    ] {
        let decision = evaluate_permission_request(
            ChatPartition::GoLive,
            PermissionKind::Microphone,
            url,
            states,
            false,
        );
        assert_eq!(decision.response, PermissionResponse::Allow);
        assert!(decision.granted);
    }
    for url in [
        None,
        Some("https://web.whatsapp.com/"),
        Some("http://golive.nemtudo.me/groups"),
        Some("https://apigolive.nemtudo.me/"),
        Some("https://evil.example/"),
        Some("https://golive.nemtudo.me:8443/"),
    ] {
        let decision = evaluate_permission_request(
            ChatPartition::GoLive,
            PermissionKind::Microphone,
            url,
            states,
            false,
        );
        assert_eq!(decision.response, PermissionResponse::Deny, "url: {url:?}");
        assert!(!decision.granted);
        assert_eq!(decision.request_to_renderer, None);
    }

    // WhatsApp só permite a própria origem exata.
    let allowed = evaluate_permission_request(
        ChatPartition::WhatsApp,
        PermissionKind::Camera,
        Some("https://web.whatsapp.com/"),
        states,
        false,
    );
    assert_eq!(allowed.response, PermissionResponse::Allow);
    let denied = evaluate_permission_request(
        ChatPartition::WhatsApp,
        PermissionKind::Camera,
        Some("https://golive.nemtudo.me/"),
        states,
        false,
    );
    assert_eq!(denied.response, PermissionResponse::Deny);
}

#[test]
fn evaluate_permission_respeita_allowed_blocked_prompt() {
    let url = Some("https://golive.nemtudo.me/groups");
    let prompt_states = MediaPermissionStates::default();
    let prompt = evaluate_permission_request(
        ChatPartition::GoLive,
        PermissionKind::Microphone,
        url,
        prompt_states,
        false,
    );
    assert_eq!(prompt.response, PermissionResponse::Default);
    assert!(!prompt.granted);
    assert_eq!(prompt.request_to_renderer, Some(ChatMediaKind::Microphone));

    let prompt_camera = evaluate_permission_request(
        ChatPartition::GoLive,
        PermissionKind::Camera,
        url,
        prompt_states,
        false,
    );
    assert_eq!(prompt_camera.response, PermissionResponse::Default);
    assert_eq!(
        prompt_camera.request_to_renderer,
        Some(ChatMediaKind::Camera)
    );

    let blocked_states = MediaPermissionStates {
        microphone: MediaPermissionState::Blocked,
        camera: MediaPermissionState::Blocked,
    };
    let blocked = evaluate_permission_request(
        ChatPartition::GoLive,
        PermissionKind::Microphone,
        url,
        blocked_states,
        false,
    );
    assert_eq!(blocked.response, PermissionResponse::Deny);
    assert_eq!(blocked.request_to_renderer, None);
    let blocked_camera = evaluate_permission_request(
        ChatPartition::GoLive,
        PermissionKind::Camera,
        url,
        blocked_states,
        false,
    );
    assert_eq!(blocked_camera.response, PermissionResponse::Deny);

    let allowed_states = MediaPermissionStates {
        microphone: MediaPermissionState::Allowed,
        camera: MediaPermissionState::Allowed,
    };
    for kind in [PermissionKind::Microphone, PermissionKind::Camera] {
        let decision =
            evaluate_permission_request(ChatPartition::GoLive, kind, url, allowed_states, false);
        assert_eq!(decision.response, PermissionResponse::Allow);
        assert_eq!(decision.request_to_renderer, None);
    }
}

#[test]
fn evaluate_permission_negacao_por_padrao_e_tela_so_com_consentimento_no_golive() {
    let url = Some("https://golive.nemtudo.me/groups");
    let states = MediaPermissionStates::default();
    let notifications = evaluate_permission_request(
        ChatPartition::GoLive,
        PermissionKind::Notifications,
        url,
        states,
        false,
    );
    assert_eq!(notifications.response, PermissionResponse::Allow);

    for kind in [
        PermissionKind::Geolocation,
        PermissionKind::Midi,
        PermissionKind::Sensors,
        PermissionKind::LocalFonts,
        PermissionKind::WindowManagement,
        PermissionKind::FileSystemAccess,
        PermissionKind::ClipboardRead,
    ] {
        let decision = evaluate_permission_request(ChatPartition::GoLive, kind, url, states, false);
        assert_eq!(decision.response, PermissionResponse::Deny, "kind: {kind}");
        assert!(!decision.granted);
    }

    // Compartilhamento de tela: nunca automático, só Go Live e só com consentimento.
    let no_consent = evaluate_permission_request(
        ChatPartition::GoLive,
        PermissionKind::DisplayCapture,
        url,
        states,
        false,
    );
    assert_eq!(no_consent.response, PermissionResponse::Deny);
    let with_consent = evaluate_permission_request(
        ChatPartition::GoLive,
        PermissionKind::DisplayCapture,
        url,
        states,
        true,
    );
    assert_eq!(with_consent.response, PermissionResponse::Allow);
    let whatsapp = evaluate_permission_request(
        ChatPartition::WhatsApp,
        PermissionKind::DisplayCapture,
        Some("https://web.whatsapp.com/"),
        states,
        true,
    );
    assert_eq!(whatsapp.response, PermissionResponse::Deny);
}

#[test]
fn enums_parseiam_apenas_valores_da_allowlist() {
    assert_eq!(
        ChatMediaKind::parse("microphone"),
        Some(ChatMediaKind::Microphone)
    );
    assert_eq!(ChatMediaKind::parse("camera"), Some(ChatMediaKind::Camera));
    assert_eq!(ChatMediaKind::parse("Microphone"), None);
    assert_eq!(
        MediaPermissionState::parse("allowed"),
        Some(MediaPermissionState::Allowed)
    );
    assert_eq!(
        MediaPermissionState::parse("blocked"),
        Some(MediaPermissionState::Blocked)
    );
    assert_eq!(
        MediaPermissionState::parse("prompt"),
        Some(MediaPermissionState::Prompt)
    );
    assert_eq!(MediaPermissionState::parse("denied"), None);
    assert_eq!(ChatMediaKind::Microphone.id(), "microphone");
    assert_eq!(MediaPermissionState::Prompt.id(), "prompt");
    assert_eq!(CHAT_MEDIA_KINDS, ["microphone", "camera"]);
    assert_eq!(
        CHAT_MEDIA_PERMISSION_STATES,
        ["allowed", "blocked", "prompt"]
    );
}

#[test]
fn payload_do_pedido_serializa_em_camel_case_e_omite_erro_ausente() {
    let payload = ChatDisplayRequestPayload {
        request_id: "req-1".to_owned(),
        sources: vec![normalized_source("screen:0", "Tela 1")],
        audio_available: true,
        error: None,
    };
    let value = serde_json::to_value(&payload).unwrap();
    assert_eq!(value["requestId"], "req-1");
    assert_eq!(value["audioAvailable"], true);
    assert!(value.get("error").is_none());
    assert_eq!(value["sources"][0]["id"], "screen:0");

    let event = ChatMediaPermissionRequestPayload {
        kind: ChatMediaKind::Microphone,
        partition: "golive".to_owned(),
    };
    assert_eq!(
        serde_json::to_value(&event).unwrap(),
        serde_json::json!({"kind": "microphone", "partition": "golive"})
    );
}
