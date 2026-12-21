//! Testes co-localizados da política de origem/navegação/popup do Chat.

use super::*;

#[test]
fn particoes_aceitam_apenas_os_dois_nomes_exatos() {
    assert_eq!(
        ChatPartition::parse("persist:golive"),
        Some(ChatPartition::GoLive)
    );
    assert_eq!(
        ChatPartition::parse("persist:whatsapp"),
        Some(ChatPartition::WhatsApp)
    );
    for raw in [
        "",
        "golive",
        "whatsapp",
        "persist:golive ",
        "persist:golive2",
        "PERSIST:GOLIVE",
        "persist:outra",
    ] {
        assert_eq!(ChatPartition::parse(raw), None, "valor: {raw}");
    }
    assert_eq!(ChatPartition::GoLive.id(), GOLIVE_PARTITION);
    assert_eq!(ChatPartition::WhatsApp.id(), WHATSAPP_PARTITION);
    assert_eq!(
        ChatPartition::ALL
            .iter()
            .map(|partition| partition.id())
            .collect::<Vec<_>>(),
        vec![GOLIVE_PARTITION, WHATSAPP_PARTITION]
    );
}

#[test]
fn golive_aceita_somente_https_no_host_exato() {
    for raw in [
        "https://golive.nemtudo.me",
        "https://golive.nemtudo.me/",
        "https://golive.nemtudo.me/groups",
        "https://golive.nemtudo.me/login",
        "https://golive.nemtudo.me/oauth/callback#token=abc",
        "https://golive.nemtudo.me/auth/discord",
        "https://golive.nemtudo.me/groups/123?tab=voz#sala",
        "HTTPS://GOLIVE.NEMTUDO.ME/groups",
        "https://golive.nemtudo.me:443/groups",
    ] {
        assert!(is_golive_url(raw), "deveria aceitar: {raw}");
    }
    for raw in [
        "http://golive.nemtudo.me/groups",
        "https://app.golive.nemtudo.me/groups",
        "https://apigolive.nemtudo.me/auth/oauth/discord/start",
        "https://discord.com/oauth2/authorize",
        "https://golive.nemtudo.me.evil.com/groups",
        "https://evil.golive.nemtudo.me/groups",
        "https://golive.nemtudo.me:8443/groups",
        "https://golive.nemtudo.me@evil.com/groups",
        "https://user@golive.nemtudo.me/groups",
        "https://golive.nemtudo.me/groups ",
        " https://golive.nemtudo.me/groups",
        "https://golive.nemtudo.me/\ngroups",
        "javascript:alert(1)",
        "data:text/html,x",
        "file:///C:/Windows",
        "ftp://golive.nemtudo.me/",
        "about:blank",
        "",
        "não é url",
    ] {
        assert!(!is_golive_url(raw), "não deveria aceitar: {raw:?}");
    }
}

#[test]
fn golive_guest_aceita_site_e_hosts_fixos_de_login_oauth() {
    for raw in [
        "https://golive.nemtudo.me/login",
        "https://golive.nemtudo.me/login?next=%2Fgroups",
        "https://golive.nemtudo.me/oauth/callback#token=abc",
        "https://golive.nemtudo.me/auth/callback",
        "https://apigolive.nemtudo.me/auth/oauth/discord/start",
        "https://apigolive.nemtudo.me/auth/oauth/discord/callback?code=1",
        "https://discord.com/oauth2/authorize?client_id=1",
        "https://discord.com/login",
        "HTTPS://DISCORD.COM/oauth2/authorize",
    ] {
        assert!(is_golive_guest_url(raw), "deveria aceitar: {raw}");
    }
    for raw in [
        "http://golive.nemtudo.me/login",
        "http://apigolive.nemtudo.me/auth/oauth/discord/start",
        "http://discord.com/oauth2/authorize",
        "https://api.golive.nemtudo.me/auth",
        "https://apigolive.nemtudo.me.evil.com/auth",
        "https://evil.apigolive.nemtudo.me/auth",
        "https://discord.com.evil.com/oauth2/authorize",
        "https://cdn.discordapp.com/attachments/1",
        "https://web.whatsapp.com/",
        "https://golive.nemtudo.me:8443/login",
        "https://user@apigolive.nemtudo.me/auth",
        "javascript:alert(1)",
        "file:///C:/Windows",
        "about:blank",
        "",
    ] {
        assert!(!is_golive_guest_url(raw), "não deveria aceitar: {raw:?}");
    }
}

#[test]
fn whatsapp_aceita_somente_https_no_host_exato() {
    for raw in [
        "https://web.whatsapp.com",
        "https://web.whatsapp.com/",
        "https://web.whatsapp.com/chat?x=1#y",
        "HTTPS://WEB.WHATSAPP.COM/",
    ] {
        assert!(is_whatsapp_url(raw), "deveria aceitar: {raw}");
    }
    for raw in [
        "http://web.whatsapp.com/",
        "https://web.whatsapp.com.br/",
        "https://web.whatsapp.com.evil.com/",
        "https://static.whatsapp.net/",
        "https://web.whatsapp.com:8443/",
        "https://user:pass@web.whatsapp.com/",
        "https://golive.nemtudo.me/",
        "javascript:alert(1)",
        "file:///C:/",
        "",
    ] {
        assert!(!is_whatsapp_url(raw), "não deveria aceitar: {raw:?}");
    }
}

#[test]
fn allowlist_e_por_particao_e_nao_cruza_origens() {
    assert!(is_allowed_url_for(
        ChatPartition::GoLive,
        "https://golive.nemtudo.me/groups"
    ));
    assert!(is_allowed_url_for(
        ChatPartition::GoLive,
        "https://golive.nemtudo.me/login"
    ));
    assert!(!is_allowed_url_for(
        ChatPartition::GoLive,
        "https://web.whatsapp.com/"
    ));
    // Permissões/origem exata: hosts de login/OAuth nunca entram aqui.
    assert!(!is_allowed_url_for(
        ChatPartition::GoLive,
        "https://apigolive.nemtudo.me/auth/oauth/discord/start"
    ));
    assert!(!is_allowed_url_for(
        ChatPartition::GoLive,
        "https://discord.com/oauth2/authorize"
    ));
    assert!(is_allowed_url_for(
        ChatPartition::WhatsApp,
        "https://web.whatsapp.com/"
    ));
    assert!(!is_allowed_url_for(
        ChatPartition::WhatsApp,
        "https://golive.nemtudo.me/groups"
    ));

    // Navegação do guest: Go Live inclui só os hosts fixos de login/OAuth.
    assert!(is_allowed_navigation_url_for(
        ChatPartition::GoLive,
        "https://golive.nemtudo.me/login"
    ));
    assert!(is_allowed_navigation_url_for(
        ChatPartition::GoLive,
        "https://apigolive.nemtudo.me/auth/oauth/discord/start"
    ));
    assert!(is_allowed_navigation_url_for(
        ChatPartition::GoLive,
        "https://discord.com/oauth2/authorize"
    ));
    assert!(!is_allowed_navigation_url_for(
        ChatPartition::GoLive,
        "https://discord.com.evil.com/oauth2/authorize"
    ));
    assert!(!is_allowed_navigation_url_for(
        ChatPartition::GoLive,
        "https://web.whatsapp.com/"
    ));
    assert!(is_allowed_navigation_url_for(
        ChatPartition::WhatsApp,
        "https://web.whatsapp.com/"
    ));
    assert!(!is_allowed_navigation_url_for(
        ChatPartition::WhatsApp,
        "https://apigolive.nemtudo.me/auth/oauth/discord/start"
    ));
}

#[test]
fn navegacao_permitida_somente_na_origem_da_particao() {
    let golive = ChatPartition::GoLive;
    for raw in [
        "https://golive.nemtudo.me/groups",
        "https://golive.nemtudo.me/rooms/abc?x=1#y",
        "https://golive.nemtudo.me/login",
        "https://golive.nemtudo.me/login?next=%2Fgroups",
        "https://golive.nemtudo.me/oauth/callback#token=abc",
        "https://golive.nemtudo.me/auth/callback",
        "https://apigolive.nemtudo.me/auth/oauth/discord/start",
        "https://apigolive.nemtudo.me/auth/oauth/discord/callback?code=1",
        "https://discord.com/oauth2/authorize",
    ] {
        assert_eq!(
            classify_navigation(golive, raw),
            ChatNavigationDecision::Allow,
            "valor: {raw}"
        );
    }
    // Outros hosts https/http/mailto são externos (nunca navegam no guest).
    for raw in [
        "https://web.whatsapp.com/",
        "https://discord.com.evil.com/oauth2/authorize",
        "https://exemplo.com/pagina",
        "http://golive.nemtudo.me/groups",
        "http://discord.com/oauth2/authorize",
        "mailto:suporte@exemplo.com",
    ] {
        assert_eq!(
            classify_navigation(golive, raw),
            ChatNavigationDecision::External,
            "valor: {raw}"
        );
    }
    // Esquemas perigosos/desconhecidos e lixo são bloqueados.
    for raw in [
        "javascript:alert(1)",
        "data:text/html,x",
        "file:///C:/Windows/System32",
        "ftp://exemplo.com",
        "steam://run/123",
        "about:blank",
        "blob:https://golive.nemtudo.me/abc",
        "",
        "não é url",
    ] {
        assert_eq!(
            classify_navigation(golive, raw),
            ChatNavigationDecision::Block,
            "valor: {raw}"
        );
    }

    let whatsapp = ChatPartition::WhatsApp;
    assert_eq!(
        classify_navigation(whatsapp, "https://web.whatsapp.com/"),
        ChatNavigationDecision::Allow
    );
    assert_eq!(
        classify_navigation(whatsapp, "https://golive.nemtudo.me/groups"),
        ChatNavigationDecision::External
    );
    assert_eq!(
        classify_navigation(
            whatsapp,
            "https://apigolive.nemtudo.me/auth/oauth/discord/start"
        ),
        ChatNavigationDecision::External
    );
    assert_eq!(
        classify_navigation(whatsapp, "http://web.whatsapp.com/"),
        ChatNavigationDecision::External
    );
    assert_eq!(
        classify_navigation(whatsapp, "javascript:alert(1)"),
        ChatNavigationDecision::Block
    );
}

#[test]
fn popup_nunca_abre_janela_nova_e_classifica_como_eletron() {
    let golive = ChatPartition::GoLive;
    for raw in [
        "https://golive.nemtudo.me/sala?convite=abc#topo",
        "https://golive.nemtudo.me/login",
        "https://golive.nemtudo.me/oauth/callback#token=abc",
        "https://apigolive.nemtudo.me/auth/oauth/discord/start?returnTo=%2Flogin",
        "https://discord.com/oauth2/authorize",
    ] {
        assert_eq!(
            classify_popup(golive, raw),
            PopupDecision::Guest,
            "valor: {raw}"
        );
    }
    for raw in [
        "https://discord.com.evil.com/oauth2/authorize",
        "https://exemplo.com/",
        "http://exemplo.com/",
        "mailto:suporte@exemplo.com",
    ] {
        assert_eq!(
            classify_popup(golive, raw),
            PopupDecision::External,
            "valor: {raw}"
        );
    }
    for raw in [
        "javascript:alert(1)",
        "data:text/html,x",
        "file:///C:/",
        "about:blank",
        "",
        "lixo",
    ] {
        assert_eq!(
            classify_popup(golive, raw),
            PopupDecision::Block,
            "valor: {raw}"
        );
    }

    let whatsapp = ChatPartition::WhatsApp;
    assert_eq!(
        classify_popup(whatsapp, "https://web.whatsapp.com/"),
        PopupDecision::Guest
    );
    assert_eq!(
        classify_popup(whatsapp, "https://golive.nemtudo.me/groups"),
        PopupDecision::External
    );
    assert_eq!(
        classify_popup(
            whatsapp,
            "https://apigolive.nemtudo.me/auth/oauth/discord/start"
        ),
        PopupDecision::External
    );
    assert_eq!(
        classify_popup(whatsapp, "https://discord.com/oauth2/authorize"),
        PopupDecision::External
    );
    assert_eq!(
        classify_popup(whatsapp, "javascript:alert(1)"),
        PopupDecision::Block
    );
}

#[test]
fn redacao_de_url_remove_query_hash_e_credenciais() {
    assert_eq!(
        redact_chat_url("https://golive.nemtudo.me/rooms/1?convite=segredo#topo"),
        "https://golive.nemtudo.me/rooms/1"
    );
    assert_eq!(
        redact_chat_url("https://user:senha@golive.nemtudo.me/groups?token=abc"),
        "https://golive.nemtudo.me/groups"
    );
    assert_eq!(
        redact_chat_url("http://exemplo.com:8080/path?x=1"),
        "http://exemplo.com:8080/path"
    );
    assert_eq!(redact_chat_url("mailto:suporte@exemplo.com"), "mailto:");
    assert_eq!(redact_chat_url("javascript:alert(1)"), "javascript:");
    assert_eq!(redact_chat_url("não é url"), "<url inválida>");
    assert_eq!(redact_chat_url(""), "<url inválida>");

    let long = format!("https://golive.nemtudo.me/{}", "a".repeat(300));
    let redacted = redact_chat_url(&long);
    assert_eq!(redacted.chars().count(), 200);
    assert!(redacted.ends_with('…'));
    assert!(redacted.starts_with("https://golive.nemtudo.me/aaaa"));
}

#[test]
fn inspecionar_elemento_so_em_build_nao_empacotado_com_log_debug() {
    assert!(is_inspect_allowed(false, Some("debug")));
    assert!(is_inspect_allowed(false, Some("  DEBUG  ")));
    assert!(is_inspect_allowed(false, Some("DeBuG")));
    assert!(!is_inspect_allowed(false, Some("info")));
    assert!(!is_inspect_allowed(false, Some("")));
    assert!(!is_inspect_allowed(false, None));
    // Build empacotado nunca habilita inspeção, nem com log em debug.
    assert!(!is_inspect_allowed(true, Some("debug")));
    assert!(!is_inspect_allowed(true, None));
}
