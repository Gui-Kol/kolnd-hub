#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod absolem;
mod app_icon;
mod benchmark;
mod big_picture;
mod chat;
mod diagnostic;
mod events;
mod first_run;
mod games;
mod hardware_report;
mod hud;
mod ipc;
mod kolnd_ia;
mod logger;
mod migration;
mod organizador;
mod path_utils;
mod prejogo;
mod shortcuts;
mod single_instance;
mod store;
mod store_schema;
mod system;
mod telemetry;
mod tray;
mod uninstall;
mod updates;
mod usage_log;
mod window;

use std::sync::Arc;
use tauri::{Emitter, Manager};

fn main() {
    // Modo worker do teste de estresse do benchmark: o processo filho roda a
    // carga contínua (stdout JSON/stdin EOF) e encerra sem inicializar o Hub.
    if benchmark::stress::maybe_run_stress_worker() {
        return;
    }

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
    // Preferências gerais que não têm chave no schema da Task 03 (prefs.json).
    let prefs_store = ipc::config::GeneralPrefsStore::open_default();
    // Registro de uso local (JSONL diário) com as preferências persistidas.
    let usage_service = usage_log::UsageLogService::open_default(prefs_store.snapshot().usage_log);
    // Preferências do Chat (`%APPDATA%\kolnd-hub\chat\prefs.json`: adBlock,
    // whatsapp e lastPath) e estado em memória do bloqueador (toggle/contador).
    let chat_preferences = chat::preferences::ChatPreferencesState::open_default();
    let chat_ad_block_state =
        chat::adblock::ChatAdBlockState::with_enabled(chat_preferences.snapshot().ad_block);
    // `--bigpicture`: entra no modo automaticamente após a primeira carga da
    // janela (a flag é consumida uma única vez no `page_load` concluído).
    let big_picture_state = big_picture::BigPictureState::new();
    let start_big_picture = std::env::args().any(|arg| {
        arg.eq_ignore_ascii_case("--bigpicture") || arg.eq_ignore_ascii_case("--big-picture")
    });
    big_picture::set_cli_flag(start_big_picture, &big_picture_state);

    tauri::Builder::default()
        .manage(big_picture_state)
        .manage(config_store)
        .manage(prefs_store)
        .manage(usage_service)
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
        // Cache/controle do winget (lista + upgrade cancelável) da tela Meu PC.
        .manage(Arc::new(system::winget::WingetState::new()))
        // Confirmação/reversão automática de alterações de resolução/escala.
        .manage(Arc::new(system::display::DisplayChangeState::new()))
        // Deadline local do desligamento programado (aba Vídeo e energia).
        .manage(Arc::new(system::power::PowerScheduleState::open_default()))
        // Trava de reentrância da desinstalação de programas instalados.
        .manage(Arc::new(system::programs::ProgramUninstallState::new()))
        // Leitura de discos (cache em memória 60 s; SMART só com UAC explícito).
        .manage(Arc::new(
            system::saude::discos::SaudeDiscosService::open_default(),
        ))
        // Tendência e alertas de saúde (arquivo próprio em %APPDATA%\kolnd-hub\saude).
        .manage(Arc::new(
            system::saude::tendencia::SaudeTendenciaState::open_default(),
        ))
        // Teste de velocidade da aba Rede/DNS (um por vez, cancelável).
        .manage(Arc::new(system::speedtest::SpeedTestState::new()))
        // Rede/DNS: backup do DNS anterior (arquivo próprio) e trava de aplicar/desfazer.
        .manage(system::rede_dns::rede_dns::RedeDnsState::open_default())
        // Stream de amostragem leve do monitor de hardware (evento system:hwmon).
        .manage(system::hwmon::HwmonStream::new())
        // Atalho global do HUD (RegisterHotKey) configuração/registro.
        .manage(hud::hotkey::HotkeyManager::new())
        // Estado de instalação/cancelamento das atualizações do Hub.
        .manage(updates::UpdateState::new())
        // WebViews do Chat (sessões isoladas persist:golive/persist:whatsapp).
        .manage(chat::webview::ChatWebviewState::new())
        // Mídia do Chat: permissões mic/câmera, seletor de fontes e loopback.
        .manage(Arc::new(chat::media::ChatMediaState::new()))
        // Sessão do Chat: última sala (arquivo próprio, fora do ConfigStore).
        .manage(chat::prefs::ChatPrefsState::open_default())
        // Preferências do Chat e estado em memória do bloqueador de anúncios.
        .manage(chat_preferences)
        .manage(chat_ad_block_state)
        // Não lidas do Chat: estado só de sessão (memória do processo).
        .manage(chat::unread::ChatUnreadState::new())
        // Carga/erro/recarga controlada do Chat (timeout de 45 s, até 2 retries).
        .manage(chat::load::ChatLoadState::new())
        // Terminal integrado da OpenCode/Kolnd-IA (PowerShell via ConPTY).
        .manage(kolnd_ia::KolndIaManager::new())
        // Pasta de trabalho configurável do terminal (prefs.json do módulo).
        .manage(kolnd_ia::prefs::KolndIaPrefsState::open_default())
        // Tela cheia real da janela para o terminal (snapshot/restauração).
        .manage(kolnd_ia::fullscreen::TerminalFullscreenState::new())
        // Processo do Absolem gerenciado pelo Hub (lançar/parar/estado).
        .manage(absolem::AbsolemManager::new())
        // Telemetria local (preferências em telemetry.json + fila em memória;
        // sem envio remoto nesta versão).
        .manage(Arc::new(telemetry::ipc::TelemetryState::open_default()))
        // Checklist pré-jogo (cache LRU de 30 s + cache do driver de vídeo).
        .manage(prejogo::PreJogoState::new())
        // Equivalente ao `ready-to-show`: exibe a janela na primeira carga concluída.
        .on_page_load(|webview, payload| {
            window::handle_page_load(webview.app_handle(), webview.label(), payload.event());
        })
        .setup(|app| {
            window::init(app)?;
            tray::create(app)?;

            // Teste de estresse do benchmark: gerenciador com filhos próprios
            // em modo worker, watchdog de ack e evento de progresso 500 ms.
            app.manage(benchmark::stress::StressManager::new_system(
                app.handle().clone(),
            ));

            // Atalhos globais únicos (HUD e Big Picture) restaurados da store;
            // falha de registro (em uso) fica no status sem travar.
            let handle = app.handle().clone();
            let shortcut_manager =
                shortcuts::ShortcutManager::new_system(shortcuts::default_handlers(&handle));
            {
                let store = app.state::<store::ConfigStore>();
                let snapshot = store.snapshot();
                shortcut_manager.restore(shortcuts::ShortcutAccelerators::from_config(&snapshot));
            }
            app.manage(shortcut_manager);

            // Captura de FPS (PresentMon embarcado): heartbeat contínuo e,
            // quando a sobreposição está visível, tentativa direta/elevada.
            let hud_capture = hud::capture::HudCaptureService::start(app.handle().clone());
            app.manage(hud_capture);
            // Runtime da sobreposição: cria/exibe/oculta a janela `hud`
            // conforme `hud.visible` e faz push da leitura (~2 Hz).
            let hud_runtime = hud::overlay::HudRuntime::start(app.handle().clone());
            app.manage(hud_runtime);

            // Sessão do registro de uso: `session-start` agora; `session-end`
            // no RunEvent::Exit (ver abaixo).
            let usage = app.state::<usage_log::UsageLogService>();
            let session = usage_log::UsageSession::start(&usage, env!("CARGO_PKG_VERSION"));
            app.manage(session);

            // Limpeza automática de RAM (trim sem UAC): lê a preferência
            // persistida e agenda a primeira execução só depois do intervalo.
            let ram_auto_emit = app.handle().clone();
            let ram_auto = Arc::new(system::ram_auto::RamAutoService::open_default(
                move |status| {
                    let _ = ram_auto_emit.emit(system::ram_auto::RAM_AUTO_EVENT, status);
                },
            ));
            ram_auto.start();
            app.manage(ram_auto);

            // Organizador Kanban (arquivo próprio `organizador.json`, fora do
            // ConfigStore): domínio com store + emissão de `organizador:changed`.
            app.manage(organizador::ipc::open_domain(app.handle().clone()));

            // Saúde do Windows (DISM + SFC): progresso por evento
            // `saude-windows:progress`; execução em thread própria.
            let saude_windows_emit = app.handle().clone();
            let saude_windows =
                Arc::new(system::saude::windows::SaudeWindowsService::open_default(
                    Arc::new(move |progress| {
                        system::saude::windows::emit_saude_windows_progress(
                            &saude_windows_emit,
                            progress,
                        );
                    }),
                ));
            app.manage(saude_windows);

            logger::info("app", "Janela principal e bandeja inicializadas");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            store::config_set,
            // Eventos equivalentes aos listeners `on*` do preload do Electron.
            events::events_emit_app_status_changed,
            events::events_emit_app_output,
            events::events_emit_chat_display_request,
            events::events_emit_chat_unread,
            events::events_emit_chat_whatsapp_unread,
            events::events_emit_saude_windows_progress,
            events::events_emit_saude_open,
            events::events_emit_analise_espaco_progress,
            events::events_emit_winget_upgrade_progress,
            events::events_emit_speedtest_progress,
            events::events_emit_hwmon_update,
            events::events_emit_display_change_reverted,
            events::events_emit_hud_status,
            events::events_emit_hud_update,
            events::events_emit_focus_changed,
            events::events_emit_game_suspension_change,
            events::events_emit_programas_progress,
            events::events_emit_uninstall_progress,
            events::events_emit_uninstall_log,
            events::events_emit_uninstall_complete,
            events::events_emit_benchmark_progress,
            events::events_emit_benchmark_stress_progress,
            events::events_emit_first_run_progress,
            events::events_emit_first_run_log,
            events::events_emit_first_run_complete,
            events::events_emit_organizador_changed,
            events::events_emit_big_picture_enter_requested,
            ipc::app_config::config_get,
            ipc::app_config::config_set_apps,
            ipc::app_config::config_set_sections,
            ipc::app_config::config_set_startup_importance,
            ipc::app_config::config_migrate,
            ipc::shell::shell_open_external,
            ipc::shell::shell_open_path,
            ipc::shell::clipboard_write,
            ipc::shell::shell_open_logs_folder,
            ipc::dialog::dialog_pick_path,
            ipc::shell_validate_external_url,
            ipc::games_validate_id,
            ipc::games_validate_exe_path,
            ipc::apps_validate_category,
            ipc::prefs_validate_flag,
            ipc::app_validate_launch,
            ipc::shell_validate_clipboard_text,
            first_run::ipc::first_run_check,
            first_run::ipc::first_run_mark_complete,
            first_run::ipc::first_run_start,
            first_run::ipc::first_run_cancel,
            first_run::ipc::first_run_retry_kloud_games,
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
            ipc::games::games_can_run_catalog,
            ipc::system::system_startup_get,
            ipc::system::system_startup_toggle,
            ipc::system::system_startup_set_importance,
            ipc::system::system_video_get,
            ipc::system::system_video_power_plan_set,
            ipc::system::system_video_mode_set,
            ipc::system::system_video_scale_set,
            ipc::system::system_video_change_confirm,
            ipc::system::system_video_change_revert,
            ipc::system::system_power_schedule_get,
            ipc::system::system_power_schedule_shutdown,
            ipc::system::system_power_cancel_shutdown,
            ipc::system::system_winget_list,
            ipc::system::system_winget_upgrade,
            ipc::system::system_winget_cancel,
            ipc::system::system_network_get,
            ipc::system::system_speedtest_start,
            ipc::system::system_speedtest_cancel,
            system::rede_dns::ipc::rede_dns_test,
            system::rede_dns::ipc::rede_dns_apply,
            system::rede_dns::ipc::rede_dns_undo,
            system::rede_dns::ipc::rede_dns_status,
            ipc::system::system_temp_preview,
            ipc::system::system_temp_clean,
            ipc::system::system_programs_get,
            ipc::system::system_programs_uninstall,
            ipc::programas::programas_list,
            ipc::programas::programas_uninstall,
            ipc::programas::programas_uninstall_one,
            ipc::programas::programas_residues,
            ipc::programas::programas_delete_residues,
            ipc::system::system_health_collect,
            ipc::system::system_health_history,
            ipc::system::system_ram_get,
            ipc::system::system_ram_optimize,
            ipc::system::system_ram_purge,
            ipc::system::system_ram_auto_get,
            ipc::system::system_ram_auto_set,
            ipc::system::system_benchmark_cpu,
            ipc::system::system_benchmark_save_gpu,
            ipc::system::system_benchmark_results,
            ipc::system::system_benchmark_clear,
            ipc::system::system_hwmon_sample,
            ipc::system::system_hwmon_start,
            ipc::system::system_hwmon_stop,
            ipc::system::system_hud_status,
            ipc::system::system_hud_config_set,
            ipc::system::system_hud_fps,
            ipc::system::system_hud_fps_activate,
            ipc::system::system_hud_hotkey_enable,
            ipc::system::system_hud_hotkey_disable,
            ipc::config::config_general_get,
            ipc::config::config_general_set,
            ipc::config::prefs_get_usage_log,
            ipc::config::prefs_set_usage_log,
            ipc::config::shortcuts_get,
            ipc::config::shortcuts_set,
            ipc::config::usage_read,
            ipc::config::usage_summary,
            ipc::config::usage_export,
            ipc::config::usage_clear,
            ipc::config::usage_page_view,
            ipc::config::usage_record_app,
            ipc::config::config_flow_status,
            ipc::config::config_uninstall_confirm,
            ipc::uninstall::uninstall_hub_status,
            ipc::uninstall::uninstall_hub,
            ipc::uninstall::uninstall_backup_data,
            ipc::uninstall::uninstall_open_logs,
            ipc::updates::updates_check,
            ipc::updates::updates_install,
            ipc::updates::updates_cancel,
            ipc::updates::updates_open_release_page,
            ipc::big_picture::big_picture_get_prefs,
            ipc::big_picture::big_picture_set_prefs,
            ipc::big_picture::big_picture_get_monitors,
            ipc::big_picture::big_picture_enter,
            ipc::big_picture::big_picture_exit,
            ipc::big_picture::big_picture_status,
            ipc::chat::chat_webview_ensure,
            ipc::chat::chat_webview_set_bounds,
            ipc::chat::chat_webview_set_visible,
            ipc::chat::chat_inspect_allowed,
            ipc::chat::chat_open_devtools,
            ipc::chat::chat_go_home,
            chat::ipc::chat_get_preferences,
            chat::ipc::chat_set_adblock,
            chat::ipc::chat_set_whatsapp_prefs,
            chat::ipc::chat_adblock_stats,
            chat::ipc::chat_clear_session,
            chat::ipc::window_set_full_screen,
            ipc::chat_media::chat_media_status,
            ipc::chat_media::chat_media_permission_get,
            ipc::chat_media::chat_media_permission_set,
            ipc::chat_media::chat_media_list_sources,
            ipc::chat_media::chat_media_respond_display,
            ipc::chat_prefs::chat_prefs_get,
            ipc::chat_prefs::chat_unread_get,
            ipc::chat_errors::chat_error_state_get,
            ipc::chat_errors::chat_load_retry,
            ipc::chat_errors::chat_restart,
            ipc::chat_errors::chat_open_in_browser,
            ipc::kolnd_ia::kolnd_ia_start,
            ipc::kolnd_ia::kolnd_ia_write,
            ipc::kolnd_ia::kolnd_ia_input,
            ipc::kolnd_ia::kolnd_ia_resize,
            ipc::kolnd_ia::kolnd_ia_stop,
            ipc::kolnd_ia::kolnd_ia_state_get,
            ipc::kolnd_ia::kolnd_ia_cwd_get,
            ipc::kolnd_ia::kolnd_ia_pick_cwd,
            ipc::kolnd_ia::kolnd_ia_cwd_reset,
            ipc::kolnd_ia::kolnd_ia_fullscreen_set,
            ipc::kolnd_ia::kolnd_ia_startup_get,
            ipc::kolnd_ia::kolnd_ia_set_startup,
            ipc::app::app_launch,
            ipc::app::app_stop,
            ipc::app::app_status,
            ipc::app::app_preview_icon,
            ipc::app::app_all_status,
            ipc::app::app_logs,
            organizador::ipc::organizador_get,
            organizador::ipc::organizador_task_create,
            organizador::ipc::organizador_task_update,
            organizador::ipc::organizador_task_move,
            organizador::ipc::organizador_task_remove,
            organizador::ipc::organizador_frente_create,
            organizador::ipc::organizador_frente_update,
            organizador::ipc::organizador_frente_remove,
            organizador::ipc::organizador_milestone_create,
            organizador::ipc::organizador_milestone_update,
            organizador::ipc::organizador_milestone_remove,
            organizador::ipc::organizador_plan_save,
            organizador::ipc::organizador_review_daily_save,
            organizador::ipc::organizador_review_weekly_save,
            system::saude::ipc::saude_windows_start,
            system::saude::ipc::saude_windows_status,
            system::saude::ipc::saude_windows_cancel,
            system::saude::ipc::saude_discos_get,
            system::saude::ipc::saude_discos_refresh,
            system::saude::ipc::saude_tendencia_get_history,
            system::saude::ipc::saude_tendencia_clear_history,
            system::saude::ipc::saude_tendencia_get_alertas,
            system::saude::ipc::saude_tendencia_set_alertas,
            telemetry::ipc::telemetry_get_preferences,
            telemetry::ipc::telemetry_set_preferences,
            telemetry::ipc::telemetry_clear_local,
            telemetry::ipc::telemetry_enqueue_event,
            telemetry::ipc::telemetry_send_error,
            telemetry::ipc::telemetry_send_feedback,
            telemetry::ipc::telemetry_refresh_remote,
            diagnostic::ipc::diagnostic_export,
            hardware_report::ipc::hardware_report_export,
            prejogo::ipc::prejogo_check,
            prejogo::ipc::prejogo_open_settings,
            benchmark::ipc::benchmark_stress_start,
            benchmark::ipc::benchmark_stress_stop,
            benchmark::ipc::benchmark_stress_ack,
            benchmark::ipc::benchmark_stress_progress,
            window::app_shutdown,
            window::window_minimize,
            window::window_toggle_maximize,
            window::window_start_dragging,
            window::window_close
        ])
        .build(tauri::generate_context!("../tauri.conf.json"))
        .expect("erro ao executar a aplicação Tauri")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                // Encerra o terminal OpenCode (ConPTY/Job Object) e o Absolem
                // antes de sair; nenhum processo filho fica órfão.
                app_handle.state::<kolnd_ia::KolndIaManager>().shutdown();
                app_handle.state::<absolem::AbsolemManager>().shutdown();
                // Mata os processos filhos do teste de estresse do benchmark.
                if let Some(manager) =
                    app_handle.try_state::<Arc<benchmark::stress::StressManager>>()
                {
                    manager.inner().shutdown();
                }
                // Encerra o HUD (janela da sobreposição, PresentMon direto e
                // heartbeat para o supervisor elevado sair sozinho).
                hud::overlay::shutdown(app_handle);
                // Para o timer da limpeza automática de RAM e faz join da thread.
                app_handle
                    .state::<Arc<system::ram_auto::RamAutoService>>()
                    .inner()
                    .shutdown();
                let usage = app_handle.state::<usage_log::UsageLogService>();
                app_handle.state::<usage_log::UsageSession>().end(&usage);
            }
        });
}
