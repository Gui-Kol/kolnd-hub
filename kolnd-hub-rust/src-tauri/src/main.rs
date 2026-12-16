#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod first_run;
mod games;
mod ipc;
mod logger;
mod migration;
mod single_instance;
mod store;
mod store_schema;
mod tray;
mod window;

use tauri::Manager;

fn main() {
    // Instância única: o lock é pedido ANTES de qualquer bootstrap (logger,
    // store, janela ou bandeja). Se outra instância já o segura, restaura a
    // janela existente e encerra imediatamente — sem tocar no disco.
    let _instance_guard = match single_instance::acquire() {
        Ok(single_instance::SingleInstance::Primary(guard)) => guard,
        Ok(single_instance::SingleInstance::Secondary) => {
            single_instance::restore_existing_window();
            return;
        }
        Err(err) => {
            eprintln!("Kolnd Hub: falha ao adquirir o lock de instância única: {err}");
            std::process::exit(1);
        }
    };

    // Logger disponível antes do bootstrap da janela; escrita em disco é assíncrona.
    logger::init();
    logger::info("app", "Iniciando Kolnd Hub");

    // Migração do config.json antigo do Electron para o formato Rust, antes de
    // abrir a store/UI. Falhas são logadas e nunca bloqueiam o bootstrap.
    let _ = migration::migrate_default();

    // Store de configuração em %APPDATA%\kolnd-hub\config.json (leitura tolerante).
    let config_store = store::ConfigStore::open_default();

    tauri::Builder::default()
        .manage(config_store)
        // Invariantes de fluxo do IPC (travamento durante desinstalação destrutiva).
        .manage(ipc::IpcFlowState::new())
        // Estado de saída/exibição compartilhado por janela e bandeja.
        .manage(window::WindowLifecycle::new())
        // Controle de reentrância do fluxo de primeira execução.
        .manage(first_run::FirstRunState::new())
        // Processos de jogos iniciados pelo Hub (tempo de jogo/stop).
        .manage(games::launch::RunningGames::new())
        // Trava de reentrância da busca de jogos instalados.
        .manage(games::import::ImportState::new())
        // Equivalente ao `ready-to-show`: exibe a janela na primeira carga concluída.
        .on_page_load(|webview, payload| {
            window::handle_page_load(webview.app_handle(), webview.label(), payload.event());
        })
        .setup(|app| {
            window::init(app)?;
            tray::create(app)?;
            logger::info("app", "Janela principal e bandeja inicializadas");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            store::config_get,
            store::config_set,
            ipc::shell_validate_external_url,
            ipc::games_validate_id,
            ipc::games_validate_exe_path,
            ipc::apps_validate_category,
            ipc::prefs_validate_flag,
            ipc::app_validate_launch,
            ipc::shell_validate_clipboard_text,
            first_run::first_run_check,
            first_run::first_run_start,
            ipc::games::games_get,
            ipc::games::games_add,
            ipc::games::games_update,
            ipc::games::games_remove,
            ipc::games::games_get_icon,
            ipc::games::games_set_icon,
            ipc::games::games_get_cover,
            ipc::games::games_set_cover,
            ipc::games::games_launch,
            ipc::games::games_stop,
            ipc::games::games_running,
            ipc::games::games_collections,
            ipc::games::games_import_all,
            ipc::games::games_import_source,
            ipc::games::games_can_run,
            window::app_shutdown
        ])
        .run(tauri::generate_context!("../tauri.conf.json"))
        .expect("erro ao executar a aplicação Tauri");
}
