//! Testes co-localizados do escopo de limpeza de sessão do Chat (Task 22).

use super::*;
use crate::chat::origin::ChatPartition;
use crate::chat::webview::partition_data_dir_in;
use std::sync::atomic::{AtomicU32, Ordering};

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> std::path::PathBuf {
    let unique = format!(
        "kolnd-hub-rust-chat-session-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

#[test]
fn clear_session_padrao_e_somente_golive() {
    assert_eq!(CHAT_CLEAR_SESSION_PARTITION, ChatPartition::GoLive);
    assert_ne!(
        CHAT_CLEAR_SESSION_PARTITION,
        ChatPartition::WhatsApp,
        "clear-session nunca pode limpar a partição do WhatsApp"
    );
}

#[test]
fn resetar_pasta_do_golive_preserva_a_pasta_do_whatsapp() {
    let root = temp_dir("scope");
    let golive_dir = partition_data_dir_in(&root, ChatPartition::GoLive);
    let whatsapp_dir = partition_data_dir_in(&root, ChatPartition::WhatsApp);
    fs::create_dir_all(&golive_dir).unwrap();
    fs::create_dir_all(&whatsapp_dir).unwrap();
    fs::write(golive_dir.join("Cookies"), b"cookie golive").unwrap();
    fs::write(whatsapp_dir.join("Cookies"), b"cookie whatsapp").unwrap();

    reset_partition_directory(&golive_dir).unwrap();

    assert!(golive_dir.is_dir());
    assert_eq!(fs::read_dir(&golive_dir).unwrap().count(), 0);
    assert_eq!(
        fs::read(whatsapp_dir.join("Cookies")).unwrap(),
        b"cookie whatsapp"
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn resetar_pasta_inexistente_cria_vazia() {
    let root = temp_dir("missing");
    let golive_dir = partition_data_dir_in(&root, ChatPartition::GoLive);
    reset_partition_directory(&golive_dir).unwrap();
    assert!(golive_dir.is_dir());
    assert_eq!(fs::read_dir(&golive_dir).unwrap().count(), 0);
    let _ = fs::remove_dir_all(&root);
}
