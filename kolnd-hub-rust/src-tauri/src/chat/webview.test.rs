//! Testes co-localizados da configuração/isolamento/estado dos WebViews do Chat.

use super::*;
use crate::chat::origin::{is_allowed_navigation_url_for, is_allowed_url_for};

#[test]
fn configuracao_por_particao_usa_rotulos_urls_e_pastas_distintos() {
    let golive = webview_config(ChatPartition::GoLive);
    let whatsapp = webview_config(ChatPartition::WhatsApp);

    assert_eq!(golive.label, "chat-golive");
    assert_eq!(whatsapp.label, "chat-whatsapp");
    assert_ne!(golive.label, whatsapp.label);

    assert_eq!(golive.url, "https://golive.nemtudo.me/groups");
    assert_eq!(whatsapp.url, "https://web.whatsapp.com/");
    assert!(is_allowed_url_for(ChatPartition::GoLive, golive.url));
    assert!(is_allowed_url_for(ChatPartition::WhatsApp, whatsapp.url));
    assert!(!is_allowed_url_for(ChatPartition::GoLive, whatsapp.url));
    assert!(!is_allowed_url_for(ChatPartition::WhatsApp, golive.url));

    assert_eq!(golive.data_dir_name, "golive");
    assert_eq!(whatsapp.data_dir_name, "whatsapp");
    assert_ne!(golive.data_dir_name, whatsapp.data_dir_name);
}

#[test]
fn pastas_de_sessao_sao_irmas_e_nunca_compartilhadas() {
    let base = Path::new("C:/Users/Teste/AppData/Local/com.kolnd.hub");
    let golive = partition_data_dir_in(base, ChatPartition::GoLive);
    let whatsapp = partition_data_dir_in(base, ChatPartition::WhatsApp);

    assert_eq!(golive, base.join("webview2").join("golive"));
    assert_eq!(whatsapp, base.join("webview2").join("whatsapp"));
    assert_eq!(golive.parent(), whatsapp.parent());
    assert_ne!(golive, whatsapp);
    assert_ne!(golive.parent(), Some(whatsapp.as_path()));
    assert_ne!(whatsapp.parent(), Some(golive.as_path()));
    assert!(golive.ends_with("webview2/golive"));
    assert!(whatsapp.ends_with("webview2/whatsapp"));
}

#[test]
fn info_serializa_em_camel_case_sem_caminho_local() {
    let info = ChatWebviewInfo {
        partition: "persist:golive".to_owned(),
        origin: "https://golive.nemtudo.me".to_owned(),
    };
    let value = serde_json::to_value(&info).unwrap();
    assert_eq!(
        value,
        serde_json::json!({
            "partition": "persist:golive",
            "origin": "https://golive.nemtudo.me"
        })
    );
}

#[test]
fn estado_comeca_vazio_e_registra_criacao_geometria_e_visibilidade() {
    let state = ChatWebviewState::new();
    let golive = ChatPartition::GoLive;

    assert!(!state.is_created(golive));
    assert!(!state.is_visible(golive));
    assert_eq!(state.last_bounds(golive), None);

    state.mark_created(golive);
    assert!(state.is_created(golive));
    assert!(!state.is_visible(golive));
    assert_eq!(state.last_bounds(golive), None);

    let bounds = ChatBounds {
        x: 10.0,
        y: 20.0,
        width: 640.0,
        height: 480.0,
    };
    state.record_bounds(golive, bounds, true);
    assert!(state.is_created(golive));
    assert!(state.is_visible(golive));
    assert_eq!(state.last_bounds(golive), Some(bounds));

    state.record_visible(golive, false);
    assert!(state.is_created(golive));
    assert!(!state.is_visible(golive));
    // Ocultar (troca de aba) preserva a última geometria.
    assert_eq!(state.last_bounds(golive), Some(bounds));

    // `mark_present` (WebView já existente) não zera a geometria.
    state.mark_present(golive);
    assert!(state.is_created(golive));
    assert_eq!(state.last_bounds(golive), Some(bounds));

    // Partições são independentes.
    let whatsapp = ChatPartition::WhatsApp;
    assert!(!state.is_created(whatsapp));
    assert_eq!(state.last_bounds(whatsapp), None);

    state.mark_created(golive);
    assert_eq!(state.last_bounds(golive), None);
    state.mark_missing(golive);
    assert!(!state.is_created(golive));
    assert_eq!(state.last_bounds(golive), None);
}

#[test]
fn erro_de_webview_nao_carrega_url() {
    let err = ChatWebviewError::CreateFailed("detalhe interno".to_owned());
    let message = err.to_string();
    assert!(message.contains("não foi possível criar o WebView do Chat"));
    assert!(!message.contains("https://"));
}

#[test]
fn navegacao_do_golive_aceita_login_oauth_sem_ampliar_permissoes() {
    for raw in [
        "https://golive.nemtudo.me/login",
        "https://golive.nemtudo.me/oauth/callback#token=abc",
        "https://apigolive.nemtudo.me/auth/oauth/discord/start",
        "https://discord.com/oauth2/authorize",
    ] {
        assert!(
            is_allowed_navigation_url_for(ChatPartition::GoLive, raw),
            "deveria navegar no guest: {raw}"
        );
    }
    assert!(is_allowed_url_for(
        ChatPartition::GoLive,
        "https://golive.nemtudo.me/login"
    ));
    // Permissões de mídia/notificação continuam só na origem exata do site.
    assert!(!is_allowed_url_for(
        ChatPartition::GoLive,
        "https://apigolive.nemtudo.me/auth/oauth/discord/start"
    ));
    assert!(!is_allowed_url_for(
        ChatPartition::GoLive,
        "https://discord.com/oauth2/authorize"
    ));
    assert!(!is_allowed_navigation_url_for(
        ChatPartition::GoLive,
        "https://discord.com.evil.com/oauth2/authorize"
    ));
    assert!(!is_allowed_navigation_url_for(
        ChatPartition::WhatsApp,
        "https://apigolive.nemtudo.me/auth/oauth/discord/start"
    ));
}
