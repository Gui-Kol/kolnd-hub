//! Testes co-localizados do despacho de efeitos do Chat (Task 21+).

use super::*;
use std::sync::mpsc;
use std::thread::ThreadId;
use std::time::Duration;

#[test]
fn efeito_roda_em_thread_propria_e_fora_da_chamadora() {
    let caller = std::thread::current().id();
    let (tx, rx) = mpsc::channel::<ThreadId>();
    defer_chat_effect(move || {
        let _ = tx.send(std::thread::current().id());
    });
    let worker = rx
        .recv_timeout(Duration::from_secs(5))
        .expect("efeito deveria executar");
    assert_ne!(worker, caller);
}

#[test]
fn efeitos_sao_executados_em_ordem_fifo() {
    let (tx, rx) = mpsc::channel::<usize>();
    for index in 0..16 {
        let tx = tx.clone();
        defer_chat_effect(move || {
            let _ = tx.send(index);
        });
    }
    drop(tx);
    let received: Vec<usize> = rx.iter().collect();
    assert_eq!(received, (0..16).collect::<Vec<_>>());
}

#[test]
fn enfileirar_nao_espera_o_efeito_lento() {
    // A chamada apenas enfileira; o trabalho lento acontece na thread de
    // efeitos. A chamadora segue livre para continuar seu próprio trabalho.
    let (done_tx, done_rx) = mpsc::channel::<()>();
    let start = std::time::Instant::now();
    defer_chat_effect(move || {
        std::thread::sleep(Duration::from_millis(200));
        let _ = done_tx.send(());
    });
    let enqueue = start.elapsed();
    assert!(
        enqueue < Duration::from_millis(100),
        "enfileirar não deveria esperar o efeito (levou {enqueue:?})"
    );
    assert!(done_rx.recv_timeout(Duration::from_secs(5)).is_ok());
    assert!(start.elapsed() >= Duration::from_millis(180));
}
