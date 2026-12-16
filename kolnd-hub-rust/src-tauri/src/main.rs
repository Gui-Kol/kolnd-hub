#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ipc;
mod logger;
mod store;
mod store_schema;

fn main() {
    // Logger disponível antes do bootstrap da janela; escrita em disco é assíncrona.
    logger::init();
    logger::info("app", "Iniciando Kolnd Hub");

    // Store de configuração em %APPDATA%\kolnd-hub\config.json (leitura tolerante).
    let config_store = store::ConfigStore::open_default();

    tauri::Builder::default()
        .manage(config_store)
        // Invariantes de fluxo do IPC (travamento durante desinstalação destrutiva).
        .manage(ipc::IpcFlowState::new())
        .invoke_handler(tauri::generate_handler![
            store::config_get,
            store::config_set,
            ipc::shell_validate_external_url,
            ipc::games_validate_id,
            ipc::games_validate_exe_path,
            ipc::apps_validate_category,
            ipc::prefs_validate_flag,
            ipc::app_validate_launch,
            ipc::shell_validate_clipboard_text
        ])
        .run(tauri::generate_context!("../tauri.conf.json"))
        .expect("erro ao executar a aplicação Tauri");
}
