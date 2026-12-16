//! Testes co-localizados da bandeja: mapeamento de menu, textos e ícone 32x32.

use super::*;

#[test]
fn menu_da_bandeja_mapeia_ids_conhecidos() {
    assert_eq!(
        menu_action_for_id(TRAY_MENU_OPEN_ID),
        Some(TrayMenuAction::Open)
    );
    assert_eq!(
        menu_action_for_id(TRAY_MENU_QUIT_ID),
        Some(TrayMenuAction::Quit)
    );
    assert_eq!(menu_action_for_id("outro-menu"), None);
}

#[test]
fn rotulos_e_tooltip_seguem_o_padrao_do_hub() {
    assert_eq!(TRAY_MENU_OPEN_LABEL, "Abrir Kolnd Hub");
    assert_eq!(TRAY_MENU_QUIT_LABEL, "Sair");
    assert_eq!(TRAY_TOOLTIP, "Kolnd Hub");
}

#[test]
fn icone_da_bandeja_tem_32x32_rgba() {
    assert_eq!(TRAY_ICON.width(), 32);
    assert_eq!(TRAY_ICON.height(), 32);
    assert_eq!(TRAY_ICON.rgba().len(), 32 * 32 * 4);
}
