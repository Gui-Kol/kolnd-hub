#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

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
        .invoke_handler(tauri::generate_handler![
            store::config_get,
            store::config_set
        ])
        .run(tauri::generate_context!("../tauri.conf.json"))
        .expect("erro ao executar a aplicação Tauri");
}
