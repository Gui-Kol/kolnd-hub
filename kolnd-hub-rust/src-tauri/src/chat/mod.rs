//! Chat embutido via WebView2 com sessões isoladas (Task 17).
//!
//! O Chat do Hub tem dois guests: Go Live (`golive.nemtudo.me`) e WhatsApp Web
//! (`web.whatsapp.com`). Cada guest roda em uma sessão persistente própria
//! (`persist:golive` / `persist:whatsapp`), mapeada para uma pasta de dados
//! exclusiva do WebView2 — cookies, localStorage e cache nunca se misturam.
//!
//! Regras de ouro:
//! - navegação interna só para a origem exata da PARTIÇÃO (https, sem porta
//!   alternativa, sem subdomínio);
//! - popup nunca cria janela no Hub (`NewWindowResponse::Deny` em todos os
//!   caminhos); popup da própria origem navega o guest, link externo
//!   https/http/mailto abre no navegador do sistema, o resto é bloqueado;
//! - o renderer nunca escolhe pasta de sessão nem URL: só informa a partição
//!   (`persist:golive` ou `persist:whatsapp`) e a geometria da área visível;
//! - inspecionar elemento/devtools só em build não empacotado com
//!   `KOLND_HUB_LOG_LEVEL=debug`;
//! - nenhuma telemetria: toda sessão fica no disco local do usuário.

#![allow(dead_code)]

pub mod adblock;
pub mod effects;
pub mod errors;
pub mod ipc;
pub mod load;
pub mod media;
pub mod origin;
pub mod preferences;
pub mod prefs;
pub mod session;
pub mod sources;
pub mod unread;
pub mod webview;
