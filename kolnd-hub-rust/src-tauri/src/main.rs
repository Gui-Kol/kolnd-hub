#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod logger;

fn main() {
    // Logger disponível antes do bootstrap da janela; escrita em disco é assíncrona.
    logger::init();
    logger::info("app", "Iniciando Kolnd Hub");
    tauri::Builder::default()
        .run(tauri::generate_context!("../tauri.conf.json"))
        .expect("erro ao executar a aplicação Tauri");
}
