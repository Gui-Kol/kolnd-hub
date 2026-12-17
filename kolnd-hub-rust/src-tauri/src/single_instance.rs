//! Lock de instância única do Kolnd Hub.
//!
//! O mutex nomeado vive no namespace `Local\` (uma sessão Windows), então cada
//! sessão de usuário tem sua própria instância. O lock é adquirido ANTES de
//! qualquer bootstrap (logger/store/janela/bandeja): a segunda instância apenas
//! restaura/focaliza a janela da primeira e encerra, sem tocar no disco.

#![allow(dead_code)]

use std::io;
use std::ptr;

/// Nome do mutex da aplicação (namespace `Local\` = sessão Windows atual).
pub const INSTANCE_MUTEX_NAME: &str = "Local\\com.kolnd.hub.single-instance";

/// Resultado da tentativa de lock de instância única.
#[derive(Debug)]
pub enum SingleInstance {
    /// Esta é a instância primária; o guard mantém o mutex aberto até o fim do processo.
    Primary(InstanceGuard),
    /// Já existe uma instância primária; a janela dela deve ser restaurada.
    Secondary,
}

/// Mantém o handle do mutex nomeado aberto enquanto a instância primária viver.
#[derive(Debug)]
pub struct InstanceGuard {
    handle: isize,
}

impl Drop for InstanceGuard {
    fn drop(&mut self) {
        close_handle(self.handle);
    }
}

/// Adquire o lock da aplicação. Retorna erro só se o SO recusar criar o mutex.
pub fn acquire() -> io::Result<SingleInstance> {
    acquire_named(INSTANCE_MUTEX_NAME)
}

/// Adquire um mutex nomeado arbitrário (usado também pelos testes com nome único).
pub fn acquire_named(name: &str) -> io::Result<SingleInstance> {
    let (handle, already_exists) = create_mutex(name)?;
    if already_exists {
        close_handle(handle);
        Ok(SingleInstance::Secondary)
    } else {
        Ok(SingleInstance::Primary(InstanceGuard { handle }))
    }
}

/// Restaura/focaliza a janela da instância primária (segunda instância).
/// Retorna `true` se uma janela com o título do Hub foi encontrada.
pub fn restore_existing_window() -> bool {
    restore_window_titled(crate::window::MAIN_WINDOW_TITLE)
}

/// Restaura/focaliza uma janela de topo pelo título exato.
pub fn restore_window_titled(title: &str) -> bool {
    let wide = to_wide(title);
    // SAFETY: `wide` termina em NUL e permanece vivo durante a chamada; título nulo
    // no primeiro parâmetro casa qualquer classe de janela de topo.
    unsafe {
        let hwnd = FindWindowW(ptr::null(), wide.as_ptr());
        if hwnd.is_null() {
            return false;
        }
        // Minimizada: restaura ao tamanho/posição original; oculta (bandeja): exibe.
        let command = if IsIconic(hwnd) != 0 {
            SW_RESTORE
        } else {
            SW_SHOW
        };
        ShowWindow(hwnd, command);
        SetForegroundWindow(hwnd);
    }
    true
}

fn to_wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

type WinHandle = *mut std::ffi::c_void;

const ERROR_ALREADY_EXISTS: u32 = 183;
const SW_SHOW: i32 = 5;
const SW_RESTORE: i32 = 9;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateMutexW(
        lp_mutex_attributes: *mut std::ffi::c_void,
        b_initial_owner: i32,
        lp_name: *const u16,
    ) -> WinHandle;
    fn GetLastError() -> u32;
    fn CloseHandle(h_object: WinHandle) -> i32;
}

#[link(name = "user32")]
unsafe extern "system" {
    fn FindWindowW(lp_class_name: *const u16, lp_window_name: *const u16) -> WinHandle;
    fn ShowWindow(h_wnd: WinHandle, n_cmd_show: i32) -> i32;
    fn IsIconic(h_wnd: WinHandle) -> i32;
    fn SetForegroundWindow(h_wnd: WinHandle) -> i32;
}

fn create_mutex(name: &str) -> io::Result<(isize, bool)> {
    let wide = to_wide(name);
    // SAFETY: `wide` termina em NUL; atributos nulos usam a DACL padrão e o
    // mutex nasce sem dono (false) — só interessa a existência do objeto nomeado.
    unsafe {
        let handle = CreateMutexW(ptr::null_mut(), 0, wide.as_ptr());
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        // GetLastError precisa ser lido imediatamente após CreateMutexW.
        let already_exists = GetLastError() == ERROR_ALREADY_EXISTS;
        Ok((handle as isize, already_exists))
    }
}

fn close_handle(handle: isize) {
    if handle != 0 {
        // SAFETY: o handle veio de CreateMutexW e é fechado uma única vez no Drop.
        unsafe {
            CloseHandle(handle as WinHandle);
        }
    }
}

// Testes co-localizados (mutex nomeado real + heurísticas puras).
#[cfg(test)]
#[path = "single_instance.test.rs"]
mod tests;
