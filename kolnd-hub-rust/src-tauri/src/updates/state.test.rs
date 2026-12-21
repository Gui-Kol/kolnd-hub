//! Testes do estado de instalação/cancelamento de atualizações.

use super::*;

#[test]
fn estado_inicial_nao_instala_nem_cancela() {
    let state = UpdateState::new();
    assert!(!state.is_installing());
    assert!(!state.is_cancel_requested());
    assert_eq!(
        state.cancel(),
        CancelUpdateResult {
            ok: false,
            cancelled: false
        }
    );
}

#[test]
fn sessao_unica_bloqueia_reentrada_e_limpa_estado_no_drop() {
    let state = UpdateState::new();
    {
        let session = state.try_begin_install().expect("primeira sessão");
        assert!(state.is_installing());
        assert!(!state.is_cancel_requested());
        assert!(state.try_begin_install().is_none());
        assert!(!session.cancel_flag().load(Ordering::Acquire));

        let cancelled = state.cancel();
        assert_eq!(
            cancelled,
            CancelUpdateResult {
                ok: true,
                cancelled: true
            }
        );
        assert!(session.is_cancel_requested());
        assert!(session.cancel_flag().load(Ordering::Acquire));
    }
    assert!(!state.is_installing());
    assert!(!state.is_cancel_requested());
    assert_eq!(
        state.cancel(),
        CancelUpdateResult {
            ok: false,
            cancelled: false
        }
    );
    let session = state.try_begin_install().expect("nova sessão após drop");
    assert!(state.is_installing());
    assert!(!state.is_cancel_requested());
    drop(session);
}

#[test]
fn apenas_uma_thread_consegue_iniciar_instalacao() {
    let state = UpdateState::new();
    std::thread::scope(|scope| {
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let state_ref = &state;
        let handle = scope.spawn(move || {
            let session = state_ref.try_begin_install();
            ready_tx.send(session.is_some()).expect("sinalizar início");
            done_rx.recv().expect("aguardar fim");
            drop(session);
        });
        assert!(ready_rx.recv().expect("primeira thread iniciou"));
        assert!(state.is_installing());
        assert!(
            state.try_begin_install().is_none(),
            "reentrada deve ser bloqueada"
        );
        done_tx.send(()).expect("liberar thread");
        handle.join().expect("thread principal");
    });
    assert!(!state.is_installing());
}
