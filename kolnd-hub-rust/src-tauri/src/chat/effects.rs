//! Despacho serializado de efeitos do Chat fora da thread principal.
//!
//! Callbacks do WebView2 (`on_page_load`, `on_new_window`, título, permissão)
//! rodam na thread principal/UI. Dentro deles, `emit`/`eval` e qualquer operação
//! de WebView (`show`/`hide`/bounds/`navigate`/`reload`) despacham para o event
//! loop e esperam — ou chamam a API COM do WebView2 de forma reentrante — o que
//! trava se executado ali mesmo. Este módulo entrega cada efeito a uma thread
//! própria, em ordem FIFO, mantendo o event loop livre.
//!
//! Sem telemetria: nada sai da máquina.

#![allow(dead_code)]

use crate::logger;
use std::sync::mpsc::{self, Sender};
use std::sync::OnceLock;

type ChatEffect = Box<dyn FnOnce() + Send + 'static>;

fn effect_sender() -> Option<&'static Sender<ChatEffect>> {
    static SENDER: OnceLock<Option<Sender<ChatEffect>>> = OnceLock::new();
    SENDER
        .get_or_init(|| {
            let (tx, rx) = mpsc::channel::<ChatEffect>();
            let spawned = std::thread::Builder::new()
                .name("kolnd-chat-effects".to_owned())
                .spawn(move || {
                    while let Ok(effect) = rx.recv() {
                        effect();
                    }
                });
            match spawned {
                Ok(_) => Some(tx),
                Err(_) => {
                    logger::warn("chat", "falha ao iniciar a thread de efeitos do Chat");
                    None
                }
            }
        })
        .as_ref()
}

/// Agenda o efeito para rodar em thread própria (fora da thread principal),
/// preservando a ordem de chegada. Nunca executa o efeito na thread chamadora.
pub fn defer_chat_effect<F: FnOnce() + Send + 'static>(effect: F) {
    match effect_sender() {
        Some(tx) => {
            if tx.send(Box::new(effect)).is_err() {
                logger::warn("chat", "fila de efeitos do Chat indisponível");
            }
        }
        None => logger::warn("chat", "efeito do Chat descartado: thread indisponível"),
    }
}

// Testes co-localizados (execução fora da thread chamadora e ordem FIFO).
#[cfg(test)]
#[path = "effects.test.rs"]
mod tests;
