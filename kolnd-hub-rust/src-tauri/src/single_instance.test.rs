//! Testes co-localizados da instância única: mutex nomeado real e busca de janela.

use super::*;
use std::process;
use std::sync::atomic::{AtomicU32, Ordering};

static TEST_COUNTER: AtomicU32 = AtomicU32::new(0);

fn unique_mutex_name() -> String {
    format!(
        "Local\\kolnd-hub-test-{}-{}",
        process::id(),
        TEST_COUNTER.fetch_add(1, Ordering::SeqCst)
    )
}

#[test]
fn nome_do_mutex_usa_namespace_da_sessao_e_identificador_do_app() {
    assert!(INSTANCE_MUTEX_NAME.starts_with("Local\\"));
    assert!(INSTANCE_MUTEX_NAME.contains("com.kolnd.hub"));
}

#[test]
fn mutex_nomeado_permite_apenas_uma_instancia_primaria() {
    let name = unique_mutex_name();

    let first = acquire_named(&name).expect("primeiro lock");
    assert!(matches!(first, SingleInstance::Primary(_)));

    let second = acquire_named(&name).expect("segunda aquisição");
    assert!(matches!(second, SingleInstance::Secondary));

    drop(first);

    let third = acquire_named(&name).expect("lock após liberar");
    assert!(matches!(third, SingleInstance::Primary(_)));
}

#[test]
fn restaurar_janela_inexistente_retorna_falso() {
    assert!(!restore_window_titled(
        "__KolndHubJanelaDeTesteInexistente__"
    ));
}
