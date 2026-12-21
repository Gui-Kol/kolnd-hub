//! Testes co-localizados do bloqueador de anúncios da sessão do Chat (Task 20).

use super::*;
use serde_json::json;

fn blocked(url: &str, resource_type: &str) -> bool {
    should_block_chat_request(&ChatAdBlockRequest::new(url, resource_type))
}

#[test]
fn bloqueia_dominios_conhecidos_e_subdominios_nos_tipos_permitidos() {
    for url in [
        "https://ad.doubleclick.net/ddm/trackimp",
        "https://doubleclick.net/x.js",
        "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js",
        "https://stats.g.doubleclick.net/gampad/clk",
        "http://x.criteo.com/abc",
        "https://sub.sub.taboola.com/tr",
        "https://adsrvr.org/x",
    ] {
        assert!(blocked(url, "script"), "deveria bloquear: {url}");
        assert!(blocked(url, "image"), "deveria bloquear: {url}");
    }
    for resource_type in [
        "image",
        "script",
        "stylesheet",
        "subFrame",
        "media",
        "other",
        "xhr",
        "xmlhttprequest",
        "fetch",
    ] {
        assert!(
            blocked("https://ads.doubleclick.net/x", resource_type),
            "tipo: {resource_type}"
        );
    }
}

#[test]
fn allowlist_tem_precedencia_e_preserva_o_site_e_discord() {
    for url in [
        "https://golive.nemtudo.me/groups",
        "https://cdn.golive.nemtudo.me/app.js",
        "https://apigolive.nemtudo.me/api",
        "https://discord.com/api/x",
        "https://cdn.discordapp.com/attachments/1/2/file.png",
        "https://media.discordapp.net/x.png",
        "https://discord.gg/convite",
        "https://cdn.discord.media/x",
        "https://discordstatus.com/",
        "https://hcaptcha.com/1/api.js",
        "https://www.recaptcha.net/recaptcha/api.js",
    ] {
        assert!(!blocked(url, "xhr"), "não deveria bloquear: {url}");
    }
}

#[test]
fn nunca_bloqueia_mainframe_websocket_ip_ou_url_invalida() {
    assert!(!blocked("https://ad.doubleclick.net/", "mainFrame"));
    assert!(!blocked("https://ad.doubleclick.net/", "webSocket"));
    assert!(!blocked("https://ad.doubleclick.net/", "websocket"));
    assert!(!blocked("https://ad.doubleclick.net/", "desconhecido"));
    assert!(!blocked("https://93.184.216.34/ads.js", "script"));
    assert!(!blocked("http://127.0.0.1:8080/ads", "xhr"));
    assert!(!blocked("http://[::1]/ads", "image"));
    assert!(!blocked("", "script"));
    assert!(!blocked("javascript:alert(1)", "script"));
    assert!(!blocked("data:text/html,oi", "subFrame"));
    assert!(!blocked("nao-e-url", "fetch"));
    // Host que só contém o domínio como sufixo textual não casa.
    assert!(!blocked("https://notdoubleclick.net/x", "script"));
    assert!(!blocked("https://doubleclick.net.evil.example/x", "script"));
}

#[test]
fn bloqueador_desligado_e_origens_desativadas_liberam_requisicoes() {
    let off = ChatAdBlockRequest {
        url: "https://ad.doubleclick.net/x.js",
        resource_type: "script",
        enabled: false,
        disabled_origins: &[],
        page_origin: None,
    };
    assert!(!should_block_chat_request(&off));

    let disabled = vec![
        "https://GOLIVE.NEMTUDO.ME".to_owned(),
        "sala.example.com".to_owned(),
        "invalido".to_owned(),
        "ftp://arquivo.example.com".to_owned(),
        "sala.example.com".to_owned(),
    ];
    let normalized = normalize_ad_block_disabled_origins(&disabled);
    // Espelha o `new URL('https://' + valor)` do Electron: host de rótulo
    // único (`invalido`) também é aceito como hostname; `ftp://` é descartado
    // e a duplicata `sala.example.com` aparece uma vez só.
    assert_eq!(
        normalized,
        vec![
            "golive.nemtudo.me".to_owned(),
            "sala.example.com".to_owned(),
            "invalido".to_owned(),
        ]
    );

    let req = ChatAdBlockRequest {
        url: "https://ads.doubleclick.net/x.js",
        resource_type: "script",
        enabled: true,
        disabled_origins: &normalized,
        page_origin: Some("https://golive.nemtudo.me/groups"),
    };
    assert!(!should_block_chat_request(&req));

    // Origem não listada continua bloqueando normalmente.
    let other_page = ChatAdBlockRequest {
        page_origin: Some("https://outra.example.com/"),
        ..req
    };
    assert!(should_block_chat_request(&other_page));
}

#[test]
fn toggle_padrao_ligado_e_so_false_explicito_desliga() {
    assert!(parse_ad_block_toggle(None));
    assert!(parse_ad_block_toggle(Some(&json!(null))));
    assert!(parse_ad_block_toggle(Some(&json!("não"))));
    assert!(parse_ad_block_toggle(Some(&json!(0))));
    assert!(parse_ad_block_toggle(Some(&json!(true))));
    assert!(!parse_ad_block_toggle(Some(&json!(false))));
}

#[test]
fn bloqueador_vale_somente_para_a_particao_do_golive() {
    assert!(adblock_applies_to(ChatPartition::GoLive));
    assert!(!adblock_applies_to(ChatPartition::WhatsApp));
}

#[test]
fn lista_e_curada_estatica_sem_duplicatas_e_sem_hosts_do_proprio_site() {
    let mut seen_block = std::collections::HashSet::new();
    for domain in CHAT_AD_BLOCKLIST {
        assert!(!domain.is_empty());
        assert_eq!(*domain, domain.to_ascii_lowercase());
        assert!(!domain.contains("://"));
        assert!(!domain.contains('/'));
        assert!(seen_block.insert(*domain), "duplicado: {domain}");
        // Nenhum domínio bloqueado pode estar na allowlist.
        assert!(
            !CHAT_AD_ALLOWLIST.contains(domain),
            "conflito allowlist/blocklist: {domain}"
        );
    }
    let mut seen_allow = std::collections::HashSet::new();
    for domain in CHAT_AD_ALLOWLIST {
        assert!(!domain.is_empty());
        assert_eq!(*domain, domain.to_ascii_lowercase());
        assert!(seen_allow.insert(*domain), "duplicado allowlist: {domain}");
    }
    assert!(CHAT_AD_ALLOWLIST.contains(&GOLIVE_HOST));
    // Nenhum host do próprio site aparece na blocklist.
    assert!(!CHAT_AD_BLOCKLIST
        .iter()
        .any(|domain| *domain == GOLIVE_HOST || domain.ends_with(".nemtudo.me")));
}

#[test]
fn script_de_inicializacao_e_local_e_traz_as_listas_curadas() {
    let script = chat_adblock_init_script();
    assert!(script.contains("doubleclick.net"));
    assert!(script.contains("golive.nemtudo.me"));
    assert!(script.contains("__kolndChatAdBlockInstalled"));
    assert!(script.contains("fetch"));
    assert!(script.contains("XMLHttpRequest"));
    assert!(script.contains("sendBeacon"));
    assert!(script.contains("MutationObserver"));
    // Nada de rede/download/import remoto no script do bloqueador.
    for forbidden in [
        "fetch(",
        "importScripts",
        "XMLHttpRequest(",
        "https://raw.",
        "https://easylist",
        ".txt",
        "http://",
    ] {
        assert!(
            !script.contains(forbidden),
            "script não deveria conter: {forbidden}"
        );
    }
    // `fetch` só aparece como propriedade original/atribuição, nunca chamando.
    assert!(script.contains("window.fetch"));
    // Segunda chamada é determinística (same order/JSON).
    assert_eq!(script, chat_adblock_init_script());
}

#[test]
fn script_com_toggle_reflete_estado_e_toggle_runtime_e_local() {
    assert!(
        chat_adblock_init_script_with(true).starts_with("window.__kolndChatAdBlockEnabled = true;")
    );
    assert!(chat_adblock_init_script_with(false)
        .starts_with("window.__kolndChatAdBlockEnabled = false;"));
    assert!(chat_adblock_init_script_with(false)
        .contains("if (window.__kolndChatAdBlockEnabled === false) return false;"));
    assert_eq!(
        chat_adblock_toggle_script(true),
        "window.__kolndChatAdBlockEnabled = true;"
    );
    assert_eq!(
        chat_adblock_toggle_script(false),
        "window.__kolndChatAdBlockEnabled = false;"
    );
    // Determinístico e sem chamadas de rede.
    assert_eq!(
        chat_adblock_init_script_with(false),
        chat_adblock_init_script_with(false)
    );
    assert!(!chat_adblock_toggle_script(false).contains("http"));
}

#[test]
fn estado_em_memoria_guarda_toggle_e_contador() {
    let state = ChatAdBlockState::new();
    assert!(state.is_enabled());
    assert_eq!(state.blocked(), 0);
    assert_eq!(state.stats(), ChatAdBlockStats { blocked: 0 });

    state.set_enabled(false);
    assert!(!state.is_enabled());
    assert_eq!(state.record_blocked(), 1);
    assert_eq!(state.record_blocked(), 2);
    assert_eq!(state.stats(), ChatAdBlockStats { blocked: 2 });

    state.set_enabled(true);
    assert_eq!(state.record_blocked(), 3);
    state.reset_stats();
    assert_eq!(state.stats(), ChatAdBlockStats { blocked: 0 });

    let custom = ChatAdBlockState::with_enabled(false);
    assert!(!custom.is_enabled());
}
