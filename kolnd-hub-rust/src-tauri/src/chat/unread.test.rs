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
