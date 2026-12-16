use super::*;

#[test]
fn atalho_padrao_shift_insert_vira_mods_e_vk() {
    let (mods, vk) = accelerator_to_hotkey("Shift+Insert").unwrap();
    assert_eq!(mods, MOD_SHIFT | MOD_NOREPEAT);
    assert_eq!(vk, 0x2D);
}

#[test]
fn atalho_com_multiplos_modificadores_e_aliases() {
    let (mods, vk) = accelerator_to_hotkey("ctrl+alt+k").unwrap();
    assert_eq!(mods, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT);
    assert_eq!(vk, 'K' as u32);
    let (mods, vk) = accelerator_to_hotkey("Super+Shift+5").unwrap();
    assert_eq!(mods, MOD_WIN | MOD_SHIFT | MOD_NOREPEAT);
    assert_eq!(vk, '5' as u32);
}

#[test]
fn teclas_especiais_e_funcao_sao_mapeadas() {
    assert_eq!(accelerator_to_hotkey("Control+F12").unwrap().1, 0x7B);
    assert_eq!(accelerator_to_hotkey("Control+Space").unwrap().1, 0x20);
    assert_eq!(accelerator_to_hotkey("Control+Up").unwrap().1, 0x26);
    assert_eq!(accelerator_to_hotkey("Control+PageDown").unwrap().1, 0x22);
    assert_eq!(
        accelerator_to_hotkey("Control+PrintScreen").unwrap().1,
        0x2C
    );
}

#[test]
fn atalhos_invalidos_sao_recusados() {
    assert_eq!(accelerator_to_hotkey(""), None);
    assert_eq!(accelerator_to_hotkey("K"), None);
    assert_eq!(accelerator_to_hotkey("Control"), None);
    assert_eq!(accelerator_to_hotkey("Control+Alt"), None);
    assert_eq!(accelerator_to_hotkey("Control+F25"), None);
    assert_eq!(accelerator_to_hotkey("Control+Desconhecida"), None);
}

#[test]
fn manager_comeca_sem_registro_e_recusa_atalho_invalido() {
    let manager = HotkeyManager::new();
    assert!(!manager.is_registered());
    assert!(manager.register("invalido", || {}).is_err());
    assert!(!manager.is_registered());
}
