//! Bandeja do sistema do Kolnd Hub.
//!
//! Ícone 32x32 (`icons/tray-icon.png`), tooltip "Kolnd Hub" e menu com
//! "Abrir Kolnd Hub" (mostra/foca a janela; recria se não existir) e "Sair"
//! (saída explícita). O clique esquerdo também reabre a janela. Durante
//! desinstalação destrutiva, "Sair" fica inerte (tratado em `request_explicit_quit`).

#![allow(dead_code)]

use crate::logger;
use crate::window;
use tauri::image::Image;
use tauri::menu::{Menu, MenuId, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle};

/// Id do ícone de bandeja no gerenciador do Tauri.
pub const TRAY_ICON_ID: &str = "main-tray";
/// Tooltip exibido ao passar o mouse sobre o ícone.
pub const TRAY_TOOLTIP: &str = "Kolnd Hub";
/// Id do item de menu "Abrir Kolnd Hub".
pub const TRAY_MENU_OPEN_ID: &str = "tray-open";
/// Id do item de menu "Sair".
pub const TRAY_MENU_QUIT_ID: &str = "tray-quit";
/// Rótulo do item de menu que mostra/foca a janela.
pub const TRAY_MENU_OPEN_LABEL: &str = "Abrir Kolnd Hub";
/// Rótulo do item de menu de saída explícita.
pub const TRAY_MENU_QUIT_LABEL: &str = "Sair";

/// Ícone 32x32 compartilhado com o Electron (`resources/tray-icon.png`),
/// decodificado em tempo de compilação (sem dependência de imagem em runtime).
const TRAY_ICON: Image<'static> = tauri::include_image!("icons/tray-icon.png");

/// Ações possíveis do menu da bandeja.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayMenuAction {
    Open,
    Quit,
}

/// Mapeia o id do item de menu para a ação correspondente.
pub fn menu_action_for_id(id: &str) -> Option<TrayMenuAction> {
    match id {
        TRAY_MENU_OPEN_ID => Some(TrayMenuAction::Open),
        TRAY_MENU_QUIT_ID => Some(TrayMenuAction::Quit),
        _ => None,
    }
}

/// Cria o ícone, o menu e os handlers da bandeja.
pub fn create(app: &App) -> tauri::Result<()> {
    let open = MenuItem::with_id(
        app,
        TRAY_MENU_OPEN_ID,
        TRAY_MENU_OPEN_LABEL,
        true,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(
        app,
        TRAY_MENU_QUIT_ID,
        TRAY_MENU_QUIT_LABEL,
        true,
        None::<&str>,
    )?;
    let menu = Menu::with_items(app, &[&open, &separator, &quit])?;

    TrayIconBuilder::with_id(TRAY_ICON_ID)
        .icon(TRAY_ICON)
        .tooltip(TRAY_TOOLTIP)
        .menu(&menu)
        // Clique esquerdo reabre a janela; clique direito abre o menu.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| dispatch_menu_event(app, event.id()))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                window::show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// Despacha um evento de menu da bandeja. Eventos de outros menus são ignorados.
pub fn dispatch_menu_event(app: &AppHandle, id: &MenuId) {
    match menu_action_for_id(id.as_ref()) {
        Some(TrayMenuAction::Open) => window::show_main_window(app),
        Some(TrayMenuAction::Quit) => {
            if let Err(err) = window::request_explicit_quit(app) {
                logger::warn("tray", &format!("Sair ignorado: {}", err.message));
            }
        }
        None => {}
    }
}

// Testes co-localizados (mapeamento de menu, rótulos e dimensões do ícone).
#[cfg(test)]
#[path = "tray.test.rs"]
mod tests;
