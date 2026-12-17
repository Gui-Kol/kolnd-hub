//! Janela principal e ciclo de vida do Kolnd Hub.
//!
//! A janela principal é configurada em `tauri.conf.json` (1280x800, mín. 900x600,
//! sem decorações nativas, visível=true, create=true). O Tauri cria a janela no
//! bootstrap; `init` reutiliza essa janela para anexar o handler de fechamento,
//! garantir exibição/foco e permitir recriá-la a partir da bandeja.
//!
//! Regras de ouro:
//! - X/Alt+F4 ocultam para a bandeja (`prevent_close` + `hide`), sem diálogo e sem
//!   encerrar o app; a saída só acontece por "Sair"/`app:shutdown` explícitos;
//! - durante desinstalação destrutiva, X e `app:shutdown` ficam inertes;
//! - a janela aparece já no bootstrap (config `visible: true`); `handle_page_load`
//!   só exibe uma janela criada oculta (fallback), uma única vez por sessão;
//! - sessões do Windows (logoff/desligamento) não são bloqueadas (o Tao encerra o
//!   processo em `WM_ENDSESSION`; não chamamos `prevent_exit` em `ExitRequested`).

#![allow(dead_code)]

use crate::ipc::{run_normal_command, IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, WebviewWindowBuilder, Window, WindowEvent};

/// Rótulo da janela principal (precisa casar com `tauri.conf.json`).
pub const MAIN_WINDOW_LABEL: &str = "main";
/// Título da janela principal; a segunda instância procura a janela por ele.
pub const MAIN_WINDOW_TITLE: &str = "Kolnd Hub";

/// Ação decidida para um pedido de fechamento da janela.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseAction {
    /// Saída explícita em andamento: deixa o Tauri fechar a janela de verdade.
    AllowClose,
    /// Caminho normal de X/Alt+F4: intercepta e esconde para a bandeja.
    HideToTray,
    /// Desinstalação destrutiva: ignora o pedido (não oculta, não encerra).
    Inert,
}

/// Traduz o estado do app (saída explícita + lock destrutivo) em ação de fechamento.
/// A desinstalação destrutiva tem precedência: nada fecha/oculta no meio de um wipe.
pub fn close_action(quitting: bool, destructive_in_progress: bool) -> CloseAction {
    if destructive_in_progress {
        CloseAction::Inert
    } else if quitting {
        CloseAction::AllowClose
    } else {
        CloseAction::HideToTray
    }
}

/// Estado de ciclo de vida compartilhado pela janela, bandeja e `app:shutdown`.
#[derive(Debug)]
pub struct WindowLifecycle {
    quitting: AtomicBool,
    initial_show_pending: AtomicBool,
}

impl Default for WindowLifecycle {
    fn default() -> Self {
        Self::new()
    }
}

impl WindowLifecycle {
    pub fn new() -> Self {
        Self {
            quitting: AtomicBool::new(false),
            initial_show_pending: AtomicBool::new(true),
        }
    }

    /// `true` depois da saída explícita (tray "Sair"/`app:shutdown`).
    pub fn is_quitting(&self) -> bool {
        self.quitting.load(Ordering::Acquire)
    }

    /// Marca saída explícita para o close da janela deixar de ser interceptado.
    pub fn mark_quitting(&self) {
        self.quitting.store(true, Ordering::Release);
    }

    pub fn initial_show_pending(&self) -> bool {
        self.initial_show_pending.load(Ordering::Acquire)
    }

    /// Consome o direito de exibição inicial ("ready-to-show"); só a primeira
    /// carga deve exibir a janela para não reaparecer após recarregar oculta.
    pub fn take_initial_show(&self) -> bool {
        self.initial_show_pending.swap(false, Ordering::AcqRel)
    }

    /// Cancela exibição inicial pendente (ex.: bandeja já mostrou a janela).
    pub fn cancel_initial_show(&self) {
        self.initial_show_pending.store(false, Ordering::Release);
    }
}

/// Devolve a janela principal pelo registro de janelas do Tauri.
///
/// Usamos `get_window` (e nunca `get_webview_window`) porque no Tauri 2
/// `get_webview_window("main")` retorna `None` assim que a janela ganha
/// WebViews filhos com label diferente — exatamente os guests do Chat
/// (`chat-golive`/`chat-whatsapp` criados com `Window::add_child`). Depois de
/// abrir o Chat, `get_webview_window("main")` passaria a falhar e quebraria os
/// controles da titlebar, o Big Picture, a bandeja e o encerramento da
/// desinstalação. `get_window` consulta o mapa de janelas diretamente e
/// continua funcionando com WebViews filhos.
pub fn main_window(app: &AppHandle) -> Option<Window> {
    app.get_window(MAIN_WINDOW_LABEL)
}

/// Inicializa a janela principal no `.setup()`.
///
/// Com `create: true` no `tauri.conf.json`, o Tauri já criou a janela antes do
/// setup; nesse caso apenas anexamos o handler de fechamento e garantimos que
/// ela esteja visível e focada (não podemos criar outra com o mesmo label).
/// Se a janela não existir, cria como fallback e também exibe.
pub fn init(app: &tauri::App) -> tauri::Result<Window> {
    if let Some(window) = app.get_window(MAIN_WINDOW_LABEL) {
        attach_close_handler(&window, app.handle());
        app.state::<WindowLifecycle>().cancel_initial_show();
        show_and_focus(&window);
        logger::info("window", "janela principal existente exibida no bootstrap");
        return Ok(window);
    }

    let window = create_main_window(app.handle())?;
    app.state::<WindowLifecycle>().cancel_initial_show();
    show_and_focus(&window);
    logger::info("window", "janela principal criada e exibida no bootstrap");
    Ok(window)
}

/// Cria a janela principal a partir do `tauri.conf.json` e anexa o handler de
/// fechamento. A janela criada aqui nasce oculta (`visible(false)`) e é exibida
/// por quem chamou (bandeja ou `init`); usada para recriar a janela destruída.
pub fn create_main_window(app: &AppHandle) -> tauri::Result<Window> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == MAIN_WINDOW_LABEL)
        .cloned()
        .ok_or(tauri::Error::WindowNotFound)?;

    // A janela criada sob demanda nasce oculta; quem decide exibir é a bandeja/init.
    let window = WebviewWindowBuilder::from_config(app, &config)?
        .visible(false)
        .build()?;
    let window = window.as_ref().window();
    attach_close_handler(&window, app);
    Ok(window)
}

fn attach_close_handler(window: &Window, app: &AppHandle) {
    let app_handle = app.clone();
    window.on_window_event(move |event| {
        let WindowEvent::CloseRequested { api, .. } = event else {
            return;
        };
        let lifecycle = app_handle.state::<WindowLifecycle>();
        let flow = app_handle.state::<IpcFlowState>();
        let action = close_action(lifecycle.is_quitting(), flow.is_destructive_in_progress());
        match action {
            CloseAction::AllowClose => {}
            CloseAction::HideToTray => {
                api.prevent_close();
                logger::info("window", "janela ocultada para a bandeja");
                if let Some(current) = main_window(&app_handle) {
                    if let Err(err) = current.hide() {
                        logger::warn(
                            "window",
                            &format!("falha ao ocultar janela principal: {err}"),
                        );
                    }
                }
            }
            CloseAction::Inert => {
                api.prevent_close();
                logger::warn(
                    "window",
                    "fechamento da janela ignorado durante desinstalação destrutiva",
                );
            }
        }
    });
}

/// Mostra/focaliza a janela principal; recria se tiver sido destruída.
pub fn show_main_window(app: &AppHandle) {
    app.state::<WindowLifecycle>().cancel_initial_show();
    if let Some(window) = main_window(app) {
        show_and_focus(&window);
        return;
    }
    match create_main_window(app) {
        Ok(window) => {
            logger::info("window", "janela principal recriada a partir da bandeja");
            show_and_focus(&window);
        }
        Err(err) => logger::error(
            "window",
            &format!("falha ao recriar janela principal: {err}"),
        ),
    }
}

fn show_and_focus(window: &Window) {
    if let Ok(true) = window.is_minimized() {
        let _ = window.unminimize();
    }
    if let Err(err) = window.show() {
        logger::warn(
            "window",
            &format!("falha ao exibir janela principal: {err}"),
        );
        return;
    }
    if let Err(err) = window.set_focus() {
        logger::debug("window", &format!("falha ao focar janela principal: {err}"));
    }
}

/// Equivalente do `ready-to-show` do Electron: na primeira carga concluída da
/// janela principal, exibe e foca (uma única vez por sessão).
pub fn handle_page_load(app: &AppHandle, label: &str, event: PageLoadEvent) {
    if label != MAIN_WINDOW_LABEL || !matches!(event, PageLoadEvent::Finished) {
        return;
    }
    // `--bigpicture`: a janela já carregou; alterna para o modo uma única vez.
    crate::big_picture::maybe_enter_from_cli(app);
    if !app.state::<WindowLifecycle>().take_initial_show() {
        return;
    }
    if let Some(window) = main_window(app) {
        logger::info("window", "janela principal exibida em ready-to-show");
        show_and_focus(&window);
    }
}

/// Checa o travamento de desinstalação destrutiva antes de qualquer saída.
pub fn ensure_exit_allowed(flow: &IpcFlowState) -> Result<(), IpcError> {
    flow.ensure_unlocked()
}

/// Saída explícita (tray "Sair" e comando `app:shutdown`): marca a saída para o
/// close deixar de ser interceptado, encerra processos filhos (gancho das
/// próximas tasks) e pede o encerramento ao Tauri. Durante desinstalação
/// destrutiva permanece inerte, retornando `Locked`.
pub fn request_explicit_quit(app: &AppHandle) -> Result<(), IpcError> {
    {
        let flow = app.state::<IpcFlowState>();
        ensure_exit_allowed(&flow)?;
    }
    let lifecycle = app.state::<WindowLifecycle>();
    if lifecycle.is_quitting() {
        return Ok(());
    }
    lifecycle.mark_quitting();
    logger::info("app", "Saída explícita solicitada");
    terminate_child_processes(app);
    app.exit(0);
    Ok(())
}

/// Ponto único de encerramento dos processos filhos do Hub no quit explícito
/// (equivalente ao `killAll()` do Electron): encerra o Absolem rastreado. O
/// terminal Kolnd-IA é encerrado no `RunEvent::Exit`/Drop do gerenciador.
fn terminate_child_processes(app: &AppHandle) {
    if let Some(manager) = app.try_state::<crate::absolem::AbsolemManager>() {
        manager.shutdown();
    }
}

/// Comando IPC equivalente ao `app:shutdown` do Electron (o Tauri não aceita
/// `:` no nome do comando). Fica inerte durante desinstalação destrutiva.
#[tauri::command]
pub fn app_shutdown(app: AppHandle) -> IpcResponse<()> {
    match request_explicit_quit(&app) {
        Ok(()) => IpcResponse::done(),
        Err(err) => {
            logger::warn("app", &format!("app:shutdown bloqueado: {}", err.message));
            IpcResponse::fail(err)
        }
    }
}

/// Próximo estado de maximização ao alternar Maximizar/Restaurar (lógica pura).
pub fn next_maximized_state(current: bool) -> bool {
    !current
}

/// Rótulo acessível pt-BR do controle de maximizar/restaurar (paridade com o
/// titlebar do frontend).
pub fn maximize_control_label(maximized: bool) -> &'static str {
    if maximized {
        "Restaurar"
    } else {
        "Maximizar"
    }
}

fn window_unavailable() -> IpcError {
    IpcError::new(
        IpcErrorCode::InvalidArgument,
        "Janela principal indisponível.",
    )
}

fn main_window_for_control(app: &AppHandle) -> Result<Window, IpcError> {
    main_window(app).ok_or_else(window_unavailable)
}

fn window_action_error(message: &'static str) -> IpcError {
    IpcError::new(IpcErrorCode::InvalidArgument, message)
}

// ── Controles da titlebar custom (janela sem decorações nativas) ────────────

/// Minimiza a janela principal. Falhas são logadas e devolvidas sem pânico.
#[tauri::command]
pub fn window_minimize(app: AppHandle) -> IpcResponse<()> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || {
        let window = match main_window_for_control(&app) {
            Ok(window) => window,
            Err(err) => return IpcResponse::fail(err),
        };
        match window.minimize() {
            Ok(()) => IpcResponse::done(),
            Err(err) => {
                logger::warn("window", &format!("falha ao minimizar janela: {err}"));
                IpcResponse::fail(window_action_error("Não foi possível minimizar a janela."))
            }
        }
    })
}

/// Alterna maximizar/restaurar e devolve o novo estado (`true` = maximizada).
#[tauri::command]
pub fn window_toggle_maximize(app: AppHandle) -> IpcResponse<bool> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || {
        let window = match main_window_for_control(&app) {
            Ok(window) => window,
            Err(err) => return IpcResponse::fail(err),
        };
        let current = match window.is_maximized() {
            Ok(maximized) => maximized,
            Err(err) => {
                logger::warn(
                    "window",
                    &format!("falha ao consultar maximização da janela: {err}"),
                );
                false
            }
        };
        let next = next_maximized_state(current);
        let result = if next {
            window.maximize()
        } else {
            window.unmaximize()
        };
        match result {
            Ok(()) => {
                logger::info(
                    "window",
                    &format!(
                        "janela {} (controle: {})",
                        if next { "maximizada" } else { "restaurada" },
                        maximize_control_label(next)
                    ),
                );
                IpcResponse::ok(next)
            }
            Err(err) => {
                logger::warn(
                    "window",
                    &format!("falha ao alternar maximização da janela: {err}"),
                );
                IpcResponse::fail(window_action_error(
                    "Não foi possível alterar o estado da janela.",
                ))
            }
        }
    })
}

/// Inicia o arraste da janela (mousedown na região drag da titlebar).
#[tauri::command]
pub fn window_start_dragging(app: AppHandle) -> IpcResponse<()> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || {
        let window = match main_window_for_control(&app) {
            Ok(window) => window,
            Err(err) => return IpcResponse::fail(err),
        };
        match window.start_dragging() {
            Ok(()) => IpcResponse::done(),
            Err(err) => {
                logger::warn("window", &format!("falha ao arrastar janela: {err}"));
                IpcResponse::fail(window_action_error("Não foi possível arrastar a janela."))
            }
        }
    })
}

/// Fecha a janela pelo fluxo normal: `close()` dispara `CloseRequested`, que
/// oculta para a bandeja (ou permite fechar apenas em saída explícita).
#[tauri::command]
pub fn window_close(app: AppHandle) -> IpcResponse<()> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || {
        let window = match main_window_for_control(&app) {
            Ok(window) => window,
            Err(err) => return IpcResponse::fail(err),
        };
        match window.close() {
            Ok(()) => IpcResponse::done(),
            Err(err) => {
                logger::warn("window", &format!("falha ao fechar janela: {err}"));
                IpcResponse::fail(window_action_error("Não foi possível fechar a janela."))
            }
        }
    })
}

// Testes co-localizados (lógica pura de fechamento, ciclo de vida e config).
#[cfg(test)]
#[path = "window.test.rs"]
mod tests;
