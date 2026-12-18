//! Testes co-localizados do contador de não lidas do Chat (Task 19).

use super::*;

fn unread(count: u32, has_unread: bool) -> ChatUnread {
    ChatUnread { count, has_unread }
}

#[test]
fn prefixo_entre_parenteses_e_colchetes_vira_contagem() {
    assert_eq!(parse_chat_unread("(3) Grupos | Go Live"), unread(3, true));
    assert_eq!(parse_chat_unread("[12] Grupos | Go Live"), unread(12, true));
    assert_eq!(parse_chat_unread("(7)Sala | Go Live"), unread(7, true));
    assert_eq!(
        parse_chat_unread("(99+) Grupos | Go Live"),
        unread(99, true)
    );
    assert_eq!(
        parse_chat_unread("(150) Grupos | Go Live"),
        unread(99, true)
    );
    assert_eq!(parse_chat_unread("(3) WhatsApp"), unread(3, true));
    assert_eq!(parse_chat_unread("[ 5 + ] Sala"), unread(5, true));
    // Contador zerado não é não lida.
    assert_eq!(parse_chat_unread("(0) WhatsApp"), ChatUnread::NONE);
    // Lixo no contador não vira não lida.
    assert_eq!(parse_chat_unread("(lixo) WhatsApp"), ChatUnread::NONE);
    // Mais de 4 dígitos no prefixo não casa com o padrão.
    assert_eq!(parse_chat_unread("(12345) Sala"), ChatUnread::NONE);
}

#[test]
fn bullets_indicam_nao_lida_sem_numero() {
    for bullet in ['•', '*', '·', '●', '▪', '◦', '‣'] {
        let title = format!("{bullet} Grupos | Go Live");
        assert_eq!(
            parse_chat_unread(&title),
            unread(0, true),
            "bullet: {bullet}"
        );
    }
    assert_eq!(parse_chat_unread("• Grupos | Go Live"), unread(0, true));
    assert_eq!(parse_chat_unread("* Grupos | Go Live"), unread(0, true));
    assert_eq!(parse_chat_unread("● Sala | Go Live"), unread(0, true));
    // Bullet no meio/num rosto comum não conta.
    assert_eq!(parse_chat_unread("Sala * 3 | Go Live"), ChatUnread::NONE);
}

#[test]
fn contagem_e_novas_mensagens_no_titulo() {
    assert_eq!(parse_chat_unread("3 mensagens | Go Live"), unread(3, true));
    assert_eq!(parse_chat_unread("1 mensagem | Go Live"), unread(1, true));
    assert_eq!(
        parse_chat_unread("12 MENSAGENS | Go Live"),
        unread(12, true)
    );
    assert_eq!(
        parse_chat_unread("150 mensagens | Go Live"),
        unread(99, true)
    );
    assert_eq!(
        parse_chat_unread("Go Live — nova mensagem"),
        unread(0, true)
    );
    assert_eq!(
        parse_chat_unread("Go Live — novas mensagens"),
        unread(0, true)
    );
    assert_eq!(parse_chat_unread("NOVA MENSAGEM"), unread(0, true));
}

#[test]
fn titulos_comuns_ficam_sem_nao_lidas() {
    let titles = [
        "",
        "   ",
        "Grupos | Go Live",
        "Sala 3 | Go Live",
        "Go Live",
        "WhatsApp",
        "(lixo) WhatsApp",
        "0 mensagens",
        "GoLive — novidade",
        "renovar mensagem",
        "Sala 3 mensageiro",
    ];
    for title in titles {
        assert_eq!(
            parse_chat_unread(title),
            ChatUnread::NONE,
            "titulo: {title}"
        );
    }
    // Números no meio do título não são contagem.
    assert_eq!(parse_chat_unread("Sala 3 | Go Live"), ChatUnread::NONE);
}

#[test]
fn serializa_em_camel_case_e_normaliza_limites() {
    let value = serde_json::to_value(unread(3, true)).unwrap();
    assert_eq!(value, serde_json::json!({ "count": 3, "hasUnread": true }));

    assert_eq!(
        unread(500, true).normalized(),
        unread(CHAT_UNREAD_MAX, true)
    );
    assert_eq!(unread(7, false).normalized(), ChatUnread::NONE);
}

#[test]
fn snapshot_serializa_as_duas_particoes() {
    let snapshot = ChatUnreadSnapshot {
        golive: unread(2, true),
        whatsapp: unread(0, false),
    };
    let value = serde_json::to_value(snapshot).unwrap();
    assert_eq!(
        value,
        serde_json::json!({
            "golive": { "count": 2, "hasUnread": true },
            "whatsapp": { "count": 0, "hasUnread": false }
        })
    );
}

#[test]
fn evento_muda_por_particao() {
    assert_eq!(
        chat_unread_event_name(ChatPartition::GoLive),
        CHAT_UNREAD_EVENT
    );
    assert_eq!(
        chat_unread_event_name(ChatPartition::WhatsApp),
        CHAT_WHATSAPP_UNREAD_EVENT
    );
    assert_ne!(CHAT_UNREAD_EVENT, CHAT_WHATSAPP_UNREAD_EVENT);
}

#[test]
fn estado_so_devolve_mudanca_quando_valor_muda() {
    let state = ChatUnreadState::new();
    assert_eq!(state.current(ChatPartition::GoLive), ChatUnread::NONE);

    assert_eq!(
        state.record_change(ChatPartition::GoLive, unread(3, true)),
        Some(unread(3, true))
    );
    // Mesmo valor não reemite.
    assert_eq!(
        state.record_change(ChatPartition::GoLive, unread(3, true)),
        None
    );
    // Novo valor reemite.
    assert_eq!(
        state.record_change(ChatPartition::GoLive, unread(4, true)),
        Some(unread(4, true))
    );
    // Valores acima do teto são normalizados antes da comparação.
    assert_eq!(
        state.record_change(ChatPartition::GoLive, unread(400, true)),
        Some(unread(CHAT_UNREAD_MAX, true))
    );
    assert_eq!(
        state.record_change(ChatPartition::GoLive, unread(999, true)),
        None
    );

    // Partições são independentes.
    assert_eq!(state.current(ChatPartition::WhatsApp), ChatUnread::NONE);
    assert_eq!(
        state.record_change(ChatPartition::WhatsApp, unread(0, true)),
        Some(unread(0, true))
    );
    assert_eq!(state.current(ChatPartition::GoLive), unread(99, true));

    let snapshot = state.snapshot();
    assert_eq!(snapshot.golive, unread(99, true));
    assert_eq!(snapshot.whatsapp, unread(0, true));

    // Reset (zero) só emite se havia algo.
    assert_eq!(
        state.record_change(ChatPartition::GoLive, ChatUnread::NONE),
        Some(ChatUnread::NONE)
    );
    assert_eq!(
        state.record_change(ChatPartition::GoLive, ChatUnread::NONE),
        None
    );
}

#[test]
fn parse_nunca_devolve_o_titulo() {
    let title = "Sala Secreta do Grupo (3) | Go Live";
    let parsed = parse_chat_unread(title);
    let serialized = serde_json::to_string(&parsed).unwrap();
    assert!(!serialized.contains("Sala"));
    assert!(!serialized.contains("Grupo"));
    assert!(!serialized.contains("Go Live"));
}

#[test]
fn primeiro_titulo_do_whatsapp_e_baseline_e_depois_aumento_marca_increased() {
    let state = ChatUnreadState::new();

    // Primeiro título depois do attach: baseline, nunca aumento.
    let first = state
        .record_whatsapp_title(unread(3, true), true)
        .expect("primeiro título publica o baseline");
    assert_eq!(
        first,
        ChatWhatsAppUnreadEvent {
            count: 3,
            has_unread: true,
            increased: false,
            focused: true
        }
    );
    assert_eq!(state.current(ChatPartition::WhatsApp), unread(3, true));

    // Título igual não reemite.
    assert_eq!(state.record_whatsapp_title(unread(3, true), false), None);

    // Contagem maior: increased true e foco propagado.
    let increased = state
        .record_whatsapp_title(unread(5, true), false)
        .expect("aumento reemite");
    assert_eq!(
        increased,
        ChatWhatsAppUnreadEvent {
            count: 5,
            has_unread: true,
            increased: true,
            focused: false
        }
    );

    // Contagem menor (lida) reemite sem marcar aumento.
    let decreased = state
        .record_whatsapp_title(unread(2, true), true)
        .expect("mudança reemite");
    assert!(!decreased.increased);
    assert_eq!(decreased.count, 2);

    // Bullet (count 0 + hasUnread) vindo de count > 0 não é aumento.
    let bullet = state
        .record_whatsapp_title(unread(0, true), false)
        .expect("hasUnread mudou");
    assert!(!bullet.increased);

    // Limpar (NONE) reemite e volta ao snapshot.
    let cleared = state
        .record_whatsapp_title(ChatUnread::NONE, false)
        .expect("zerar reemite");
    assert_eq!(cleared, ChatWhatsAppUnreadEvent::NONE);
    assert_eq!(state.current(ChatPartition::WhatsApp), ChatUnread::NONE);
}

#[test]
fn reset_do_whatsapp_zera_baseline_e_evento() {
    let state = ChatUnreadState::new();
    let _ = state.record_whatsapp_title(unread(4, true), true);
    let reset = state.reset_whatsapp();
    assert_eq!(reset, ChatWhatsAppUnreadEvent::NONE);
    assert_eq!(state.current(ChatPartition::WhatsApp), ChatUnread::NONE);

    // Depois do reset, o próximo título vira baseline de novo (sem aumento).
    let next = state
        .record_whatsapp_title(unread(2, true), false)
        .expect("baseline novo");
    assert!(!next.increased);
    assert_eq!(next.count, 2);
}

#[test]
fn aumento_do_whatsapp_compara_com_teto_e_baseline() {
    assert!(!did_whatsapp_unread_increase(None, unread(9, true)));
    assert!(!did_whatsapp_unread_increase(
        Some(unread(5, true)),
        unread(3, true)
    ));
    assert!(!did_whatsapp_unread_increase(
        Some(unread(5, true)),
        unread(5, true)
    ));
    assert!(did_whatsapp_unread_increase(
        Some(unread(5, true)),
        unread(6, true)
    ));
    // Contadores acima do teto são normalizados antes de comparar.
    assert!(!did_whatsapp_unread_increase(
        Some(unread(99, true)),
        unread(400, true)
    ));
}

#[test]
fn evento_do_whatsapp_serializa_contagem_increased_e_focused() {
    let event = ChatWhatsAppUnreadEvent {
        count: 3,
        has_unread: true,
        increased: true,
        focused: false,
    };
    assert_eq!(
        serde_json::to_value(event).unwrap(),
        serde_json::json!({
            "count": 3,
            "hasUnread": true,
            "increased": true,
            "focused": false
        })
    );
    let serialized = serde_json::to_string(&ChatWhatsAppUnreadEvent::NONE).unwrap();
    assert!(!serialized.contains("Sala"));
}
