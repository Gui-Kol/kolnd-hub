//! Atalho global do HUD via Win32 `RegisterHotKey` (sem dependências novas).
//!
//! O atalho é validado/normalizado no formato do Electron (`Control+Alt+K`),
//! convertido para modificadores + virtual-key e registrado em uma thread
//! dedicada com loop de mensagens; quando pressionado, dispara o callback
//! (que emite o evento `system:hud-toggle`). Qualquer falha (combinação em uso)
//! vira mensagem amigável, sem pânico.

#![allow(dead_code)]

use crate::store_schema::normalize_accelerator;
use std::sync::Mutex;

pub const MOD_ALT: u32 = 0x0001;
pub const MOD_CONTROL: u32 = 0x0002;
pub const MOD_SHIFT: u32 = 0x0004;
pub const MOD_WIN: u32 = 0x0008;
pub const MOD_NOREPEAT: u32 = 0x4000;

/// Converte um accelerator canônico em `(modificadores, virtual-key)`.
pub fn accelerator_to_hotkey(accelerator: &str) -> Option<(u32, u32)> {
    let normalized = normalize_accelerator(accelerator)?;
    let parts: Vec<&str> = normalized.split('+').collect();
    if parts.len() < 2 {
        return None;
    }
    let (modifier_parts, key_part) = parts.split_at(parts.len() - 1);
    let mut modifiers = 0u32;
    for part in modifier_parts {
        modifiers |= match *part {
            "Control" => MOD_CONTROL,
            "Alt" => MOD_ALT,
            "Shift" => MOD_SHIFT,
            "Super" => MOD_WIN,
            _ => return None,
        };
    }
    if modifiers == 0 {
        return None;
    }
    let vk = key_to_vk(key_part[0])?;
    Some((modifiers | MOD_NOREPEAT, vk))
}

fn key_to_vk(key: &str) -> Option<u32> {
    let mut chars = key.chars();
    let first = chars.next()?;
    if chars.next().is_none() {
        if first.is_ascii_alphabetic() {
            return Some(first.to_ascii_uppercase() as u32);
        }
        if first.is_ascii_digit() {
            return Some(first as u32);
        }
    }
    if let Some(rest) = key.strip_prefix('F') {
        if let Ok(number) = rest.parse::<u32>() {
            if (1..=24).contains(&number) {
                return Some(0x70 + number - 1);
            }
        }
    }
    let vk = match key {
        "Space" => 0x20,
        "Tab" => 0x09,
        "Enter" => 0x0D,
        "Esc" => 0x1B,
        "Backspace" => 0x08,
        "Delete" => 0x2E,
        "Insert" => 0x2D,
        "Home" => 0x24,
        "End" => 0x23,
        "PageUp" => 0x21,
        "PageDown" => 0x22,
        "Up" => 0x26,
        "Down" => 0x28,
        "Left" => 0x25,
        "Right" => 0x27,
        "PrintScreen" => 0x2C,
        "Pause" => 0x13,
        _ => return None,
    };
    Some(vk)
}

#[cfg(windows)]
mod win {
    use std::ffi::c_void;
    use std::sync::mpsc;
    use std::thread;
    use std::time::Duration;

    const HOTKEY_ID: i32 = 1;
    const WM_HOTKEY: u32 = 0x0312;
    const WM_QUIT: u32 = 0x0012;

    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct Msg {
        hwnd: *mut c_void,
        message: u32,
        wparam: usize,
        lparam: isize,
        time: u32,
        pt: Point,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn RegisterHotKey(hwnd: *mut c_void, id: i32, modifiers: u32, vk: u32) -> i32;
        fn UnregisterHotKey(hwnd: *mut c_void, id: i32) -> i32;
        fn GetMessageW(msg: *mut Msg, hwnd: *mut c_void, min: u32, max: u32) -> i32;
        fn PostThreadMessageW(id: u32, msg: u32, wparam: usize, lparam: isize) -> i32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentThreadId() -> u32;
    }

    pub struct RegisteredHotkey {
        pub thread_id: u32,
        pub handle: thread::JoinHandle<()>,
    }

    pub fn spawn_registration<F>(
        modifiers: u32,
        vk: u32,
        on_press: F,
    ) -> Result<RegisteredHotkey, String>
    where
        F: Fn() + Send + 'static,
    {
        let (tx, rx) = mpsc::channel::<Result<u32, String>>();
        let handle = thread::Builder::new()
            .name("kolnd-hud-hotkey".to_owned())
            .spawn(move || {
                // SAFETY: RegisterHotKey/GetCurrentThreadId são chamadas Win32 simples.
                let registered = unsafe { RegisterHotKey(std::ptr::null_mut(), HOTKEY_ID, modifiers, vk) };
                if registered == 0 {
                    let _ = tx.send(Err(
                        "Não foi possível registrar o atalho global (pode estar em uso por outro app)."
                            .to_owned(),
                    ));
                    return;
                }
                // SAFETY: GetCurrentThreadId não recebe ponteiros.
                let thread_id = unsafe { GetCurrentThreadId() };
                let _ = tx.send(Ok(thread_id));
                let mut msg = Msg {
                    hwnd: std::ptr::null_mut(),
                    message: 0,
                    wparam: 0,
                    lparam: 0,
                    time: 0,
                    pt: Point { x: 0, y: 0 },
                };
                loop {
                    // SAFETY: `msg` é uma struct #[repr(C)] viva durante a chamada.
                    let result = unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) };
                    if result <= 0 {
                        break;
                    }
                    if msg.message == WM_HOTKEY {
                        on_press();
                    }
                }
                // SAFETY: libera o registro ao sair do loop.
                unsafe {
                    UnregisterHotKey(std::ptr::null_mut(), HOTKEY_ID);
                }
            })
            .map_err(|_| "Não foi possível iniciar o atalho global.".to_owned())?;
        match rx.recv_timeout(Duration::from_secs(3)) {
            Ok(Ok(thread_id)) => Ok(RegisteredHotkey { thread_id, handle }),
            Ok(Err(message)) => {
                let _ = handle.join();
                Err(message)
            }
            Err(_) => {
                let _ = handle.join();
                Err("O atalho global não respondeu a tempo.".to_owned())
            }
        }
    }

    pub fn request_stop(thread_id: u32) {
        // SAFETY: PostThreadMessageW apenas enfileira WM_QUIT na thread.
        unsafe {
            PostThreadMessageW(thread_id, WM_QUIT, 0, 0);
        }
    }
}

struct ActiveHotkey {
    #[cfg(windows)]
    registered: win::RegisteredHotkey,
    #[cfg(not(windows))]
    _marker: (),
}

/// Gerenciador do atalho global atual (um por vez).
#[derive(Default)]
pub struct HotkeyManager {
    current: Mutex<Option<ActiveHotkey>>,
}

impl HotkeyManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registra (ou substitui) o atalho global; devolve erro amigável em falha.
    pub fn register<F>(&self, accelerator: &str, on_press: F) -> Result<(), String>
    where
        F: Fn() + Send + 'static,
    {
        let Some((modifiers, vk)) = accelerator_to_hotkey(accelerator) else {
            return Err("Atalho inválido. Use ao menos um modificador e uma tecla.".to_owned());
        };
        self.unregister();
        #[cfg(windows)]
        {
            let registered = win::spawn_registration(modifiers, vk, on_press)?;
            if let Ok(mut guard) = self.current.lock() {
                *guard = Some(ActiveHotkey { registered });
            }
            Ok(())
        }
        #[cfg(not(windows))]
        {
            let _ = (modifiers, vk, on_press);
            Err("Atalho global disponível apenas no Windows.".to_owned())
        }
    }

    /// Remove o atalho global atual, se houver.
    pub fn unregister(&self) {
        let active = self.current.lock().ok().and_then(|mut guard| guard.take());
        #[cfg(windows)]
        if let Some(active) = active {
            win::request_stop(active.registered.thread_id);
            let _ = active.registered.handle.join();
        }
        #[cfg(not(windows))]
        let _ = active;
    }

    pub fn is_registered(&self) -> bool {
        self.current
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }
}

impl Drop for HotkeyManager {
    fn drop(&mut self) {
        self.unregister();
    }
}

impl std::fmt::Debug for HotkeyManager {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("HotkeyManager")
            .field("registered", &self.is_registered())
            .finish()
    }
}

// Testes co-localizados (conversão de accelerator para virtual-key).
#[cfg(test)]
#[path = "hotkey.test.rs"]
mod tests;
