//! Modo Big Picture: preferências, monitores reais, snapshot/restauração da
//! janela principal e alternância pelo atalho global.
//!
//! Paridade razoável com o `main/bigPicture.ts` do Electron:
//! - a janela principal NÃO é recriada: guardamos posição/tamanho/maximizado/
//!   tela cheia ANTES de mexer na janela e restauramos na saída;
//! - o monitor escolhido é resolvido pelo backend (monitor preferido → primário
//!   → primeiro); o renderer nunca manda posição/tamanho;
//! - falhas nunca deixam a janela presa em tela cheia: em erro de entrada
//!   restauramos o snapshot; o estado só fica ativo depois das operações;
//! - o renderer é avisado por eventos (`big-picture:entered`/`exited`/
//!   `fullscreen-changed`/`enter-requested`), que são emitidos fora da thread
//!   de eventos da janela.
//!
//! Regra de ouro do Tauri no Windows: operações de janela/WebView e `emit`
//! nunca rodam em comando síncrono na thread do IPC — os comandos em
//! `ipc/big_picture.rs` são `async` com `spawn_blocking`.
//!
//! Sem telemetria: monitores, prefs e estado ficam no processo/máquina local.
//! A captura de tela da transição do Electron não é feita aqui (o renderer
//! usa uma transição CSS leve); os campos de captura viajam como `null`.

#![allow(dead_code)]

use crate::ipc::validation::{StrictObject, ValidationError, ValidatorRule};
use crate::ipc::{IpcError, IpcErrorCode};
use crate::logger;
use crate::store::ConfigStore;
use crate::store_schema::{
    is_monitor_id, BigPicturePrefs, BIG_PICTURE_DEFAULT_HUD_BUTTON, BIG_PICTURE_MAX_HUD_BUTTON,
};
use crate::window::main_window;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Window, WindowEvent};

pub const EVENT_ENTERED: &str = "big-picture:entered";
pub const EVENT_EXITED: &str = "big-picture:exited";
pub const EVENT_FULLSCREEN_CHANGED: &str = "big-picture:fullscreen-changed";
pub const EVENT_ENTER_REQUESTED: &str = "big-picture:enter-requested";

pub const DEFAULT_HUD_BUTTON: u32 = BIG_PICTURE_DEFAULT_HUD_BUTTON;
pub const MAX_HUD_BUTTON: u32 = BIG_PICTURE_MAX_HUD_BUTTON;

pub const ERR_NO_MONITOR: &str = "Nenhum monitor disponível para o Big Picture.";
pub const ERR_WINDOW_UNAVAILABLE: &str = "Janela principal indisponível.";
pub const ERR_ENTER_FAILED: &str = "Não foi possível abrir o Big Picture em tela cheia.";
pub const ERR_EXIT_FAILED: &str = "Não foi possível restaurar a janela do Big Picture.";
pub const ERR_SAVE_PREFS: &str = "Não foi possível salvar as preferências do Big Picture.";

// ── Tipos públicos (serializados em camelCase no IPC) ─────────────────────

/// Monitor real devolvido por `big_picture_get_monitors`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BigPictureMonitor {
    /// Id estável em string (só dígitos com sinal opcional, como no store).
    pub id: String,
    pub label: String,
    pub primary: bool,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    pub scale_factor: f64,
}

/// Estado atual do modo (`big_picture_status`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BigPictureStatus {
    pub active: bool,
    pub monitor_id: Option<String>,
}

/// Resultado de `big_picture_enter` (campos de captura espelham o Electron,
/// sempre `null` aqui — a transição é CSS no renderer).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BigPictureEnterResult {
    pub ok: bool,
    pub active: bool,
    pub monitor_id: Option<String>,
    pub capture_data_url: Option<String>,
    pub capture_width: Option<u32>,
    pub capture_height: Option<u32>,
}

impl BigPictureEnterResult {
    pub fn already_active(monitor_id: Option<String>) -> Self {
        Self {
            ok: true,
            active: true,
            monitor_id,
            capture_data_url: None,
            capture_width: None,
            capture_height: None,
        }
    }

    pub fn entered(monitor_id: String) -> Self {
        Self {
            ok: true,
            active: true,
            monitor_id: Some(monitor_id),
            capture_data_url: None,
            capture_width: None,
            capture_height: None,
        }
    }
}

/// Snapshot da janela antes de entrar em tela cheia (posição externa e tamanho
/// interno em pixels físicos: no Tauri o `set_size` ajusta o tamanho interno,
/// então guardamos `inner_size` para a janela voltar exatamente ao tamanho
/// original — a moldura invisível de resize soma alguns pixels no retângulo
/// externo).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WindowSnapshot {
    pub position_x: i32,
    pub position_y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
    pub fullscreen: bool,
}

/// Erros de domínio com mensagem amigável fixa em pt-BR (nunca ecoam valores).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BigPictureError {
    NoMonitor,
    WindowUnavailable,
    EnterFailed,
    ExitFailed,
    SavePrefs,
}

impl BigPictureError {
    pub fn user_message(self) -> &'static str {
        match self {
            Self::NoMonitor => ERR_NO_MONITOR,
            Self::WindowUnavailable => ERR_WINDOW_UNAVAILABLE,
            Self::EnterFailed => ERR_ENTER_FAILED,
            Self::ExitFailed => ERR_EXIT_FAILED,
            Self::SavePrefs => ERR_SAVE_PREFS,
        }
    }

    pub fn into_ipc_error(self) -> IpcError {
        IpcError::new(IpcErrorCode::InvalidArgument, self.user_message())
    }
}

// ── Preferências (patch parcial validado/normalizado) ─────────────────────

/// Patch parcial de preferências: campo ausente (`None`) mantém o valor atual;
/// `Some(None)` zera os campos anuláveis (`monitorId`/`hudButton`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BigPicturePrefsPatch {
    pub monitor_id: Option<Option<String>>,
    pub hud_button: Option<Option<u32>>,
    pub sounds: Option<bool>,
}

const PREF_FIELDS: [&str; 3] = ["monitorId", "hudButton", "sounds"];

/// Valida o objeto de patch vindo do renderer (objeto estrito, tipos estritos,
/// faixa 0..=15 para o botão do HUD, id de monitor no formato do store).
pub fn validate_prefs_patch(patch: &Value) -> Result<BigPicturePrefsPatch, ValidationError> {
    let map = StrictObject {
        field: "patch",
        allowed: &PREF_FIELDS,
        required: &[],
    }
    .validate(patch)?;

    let mut parsed = BigPicturePrefsPatch::default();

    if let Some(value) = map.get("monitorId") {
        parsed.monitor_id = Some(match value {
            Value::Null => None,
            Value::String(raw) if is_monitor_id(raw.as_str()) => Some(raw.clone()),
            Value::String(_) => return Err(ValidationError::invalid_format("monitorId")),
            _ => return Err(ValidationError::invalid_type("monitorId")),
        });
    }

    if let Some(value) = map.get("hudButton") {
        parsed.hud_button = Some(match value {
            Value::Null => None,
            other => {
                let Some(number) = other.as_f64() else {
                    return Err(ValidationError::invalid_type("hudButton"));
                };
                if !number.is_finite()
                    || number.fract() != 0.0
                    || !(0.0..=f64::from(MAX_HUD_BUTTON)).contains(&number)
                {
                    return Err(ValidationError::not_allowed("hudButton"));
                }
                Some(number as u32)
            }
        });
    }

    if let Some(value) = map.get("sounds") {
        let flag = value
            .as_bool()
            .ok_or_else(|| ValidationError::invalid_type("sounds"))?;
        parsed.sounds = Some(flag);
    }

    Ok(parsed)
}

/// Aplica um patch já validado sobre as preferências atuais (pura).
pub fn apply_prefs_patch(
    current: &BigPicturePrefs,
    patch: &BigPicturePrefsPatch,
) -> BigPicturePrefs {
    BigPicturePrefs {
        monitor_id: match &patch.monitor_id {
            Some(next) => next.clone(),
            None => current.monitor_id.clone(),
        },
        hud_button: match patch.hud_button {
            Some(next) => next,
            None => current.hud_button,
        },
        sounds: patch.sounds.unwrap_or(current.sounds),
    }
}

/// Serializa as preferências no formato persistido na chave `bigPicture`.
pub fn prefs_to_value(prefs: &BigPicturePrefs) -> Value {
    serde_json::json!({
        "monitorId": prefs.monitor_id,
        "hudButton": prefs.hud_button,
        "sounds": prefs.sounds,
    })
}

// ── Monitores (resolução pura + enumeração Win32) ─────────────────────────

/// Resolve o monitor: id preferido → primário → primeiro da lista.
pub fn resolve_monitor<'a>(
    monitors: &'a [BigPictureMonitor],
    preferred_id: Option<&str>,
) -> Option<&'a BigPictureMonitor> {
    if let Some(preferred) = preferred_id {
        if let Some(found) = monitors.iter().find(|monitor| monitor.id == preferred) {
            return Some(found);
        }
    }
    monitors
        .iter()
        .find(|monitor| monitor.primary)
        .or_else(|| monitors.first())
}

/// Id estável em string para um nome de dispositivo de monitor: FNV-1a 32-bit
/// como inteiro assinado (mesmo formato numérico aceito pelo store).
pub fn stable_monitor_id(source: &str) -> String {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in source.as_bytes() {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    (hash as i32).to_string()
}

/// Entrada crua vinda da enumeração (testável em qualquer plataforma).
#[derive(Debug, Clone, PartialEq)]
pub struct RawMonitor {
    pub device: String,
    pub label: Option<String>,
    pub primary: bool,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
}

/// Ordena (primário primeiro, depois x/y), gera o id estável e o rótulo.
pub fn finalize_monitors(raw: Vec<RawMonitor>) -> Vec<BigPictureMonitor> {
    let mut list = raw;
    list.sort_by(|left, right| {
        right
            .primary
            .cmp(&left.primary)
            .then(left.x.cmp(&right.x))
            .then(left.y.cmp(&right.y))
            .then(left.device.cmp(&right.device))
    });
    list.into_iter()
        .enumerate()
        .map(|(index, item)| {
            let key = if item.device.trim().is_empty() {
                format!("{}:{}:{}x{}", item.x, item.y, item.width, item.height)
            } else {
                item.device.clone()
            };
            let custom_label = item
                .label
                .as_deref()
                .map(str::trim)
                .filter(|label| !label.is_empty())
                .map(str::to_owned);
            let scale = if item.scale_factor.is_finite() && item.scale_factor > 0.0 {
                item.scale_factor
            } else {
                1.0
            };
            BigPictureMonitor {
                id: stable_monitor_id(&key),
                label: custom_label.unwrap_or_else(|| format!("Monitor {}", index + 1)),
                primary: item.primary,
                width: item.width,
                height: item.height,
                x: item.x,
                y: item.y,
                scale_factor: scale,
            }
        })
        .collect()
}

/// Lista os monitores reais; fora do Windows devolve lista vazia.
pub fn list_monitors() -> Vec<BigPictureMonitor> {
    #[cfg(windows)]
    {
        win_monitors::enumerate()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

#[cfg(windows)]
mod win_monitors {
    use super::{finalize_monitors, RawMonitor};
    use std::ffi::c_void;
    use std::ptr;

    type Hmonitor = *mut c_void;
    type Hdc = *mut c_void;
    type Lparam = isize;
    type Bool = i32;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct MonitorInfoExW {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
        sz_device: [u16; 32],
    }

    #[repr(C)]
    struct DisplayDeviceW {
        cb: u32,
        device_name: [u16; 32],
        device_string: [u16; 128],
        state_flags: u32,
        device_id: [u16; 128],
        device_key: [u16; 128],
    }

    // `EnumDisplayMonitors`/`GetMonitorInfoW` são carregados dinamicamente por
    // `GetProcAddress`: o módulo `chat::sources` já declara as mesmas funções
    // com tipos de `Rect`/`MonitorInfo` próprios, e declarar de novo com outro
    // tipo dispara `clashing_extern_declarations` com `-D warnings`.
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LoadLibraryW(name: *const u16) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, name: *const i8) -> *const c_void;
        fn FreeLibrary(module: *mut c_void) -> Bool;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn EnumDisplayDevicesW(
            device: *const u16,
            dev_num: u32,
            display_device: *mut DisplayDeviceW,
            flags: u32,
        ) -> Bool;
    }

    type EnumDisplayMonitorsFn = unsafe extern "system" fn(
        Hdc,
        *const Rect,
        unsafe extern "system" fn(Hmonitor, Hdc, *mut Rect, Lparam) -> Bool,
        Lparam,
    ) -> Bool;
    type GetMonitorInfoWFn = unsafe extern "system" fn(Hmonitor, *mut MonitorInfoExW) -> Bool;
    type GetDpiForMonitorFn = unsafe extern "system" fn(Hmonitor, i32, *mut u32, *mut u32) -> i32;

    const MONITORINFOF_PRIMARY: u32 = 1;
    const MDT_EFFECTIVE_DPI: i32 = 0;

    const USER32_DLL: [u16; 12] = [
        b'u' as u16,
        b's' as u16,
        b'e' as u16,
        b'r' as u16,
        b'3' as u16,
        b'2' as u16,
        b'.' as u16,
        b'd' as u16,
        b'l' as u16,
        b'l' as u16,
        0,
        0,
    ];
    const SHCORE_DLL: [u16; 12] = [
        b's' as u16,
        b'h' as u16,
        b'c' as u16,
        b'o' as u16,
        b'r' as u16,
        b'e' as u16,
        b'.' as u16,
        b'd' as u16,
        b'l' as u16,
        b'l' as u16,
        0,
        0,
    ];

    fn wide_to_string(slice: &[u16]) -> String {
        let len = slice
            .iter()
            .position(|unit| *unit == 0)
            .unwrap_or(slice.len());
        String::from_utf16_lossy(&slice[..len])
    }

    fn friendly_name(device: &[u16; 32]) -> Option<String> {
        let mut info = DisplayDeviceW {
            cb: std::mem::size_of::<DisplayDeviceW>() as u32,
            device_name: [0; 32],
            device_string: [0; 128],
            state_flags: 0,
            device_id: [0; 128],
            device_key: [0; 128],
        };
        // SAFETY: `device` é um array de 32 u16 terminado em NUL (szDevice);
        // `info` está vivo e com `cb` preenchido durante a chamada.
        let ok = unsafe { EnumDisplayDevicesW(device.as_ptr(), 0, &mut info, 0) };
        if ok == 0 {
            return None;
        }
        let name = wide_to_string(&info.device_string).trim().to_owned();
        if name.is_empty() {
            None
        } else {
            Some(name)
        }
    }

    struct EnumContext {
        items: *mut Vec<RawMonitor>,
        get_monitor_info: GetMonitorInfoWFn,
        get_dpi: Option<GetDpiForMonitorFn>,
    }

    unsafe extern "system" fn enum_monitor_proc(
        monitor: Hmonitor,
        _hdc: Hdc,
        _rect: *mut Rect,
        lparam: Lparam,
    ) -> Bool {
        // SAFETY: `lparam` aponta para o EnumContext vivo durante a chamada.
        let ctx = unsafe { &mut *(lparam as *mut EnumContext) };
        let items = unsafe { &mut *ctx.items };
        let mut info = MonitorInfoExW {
            cb_size: std::mem::size_of::<MonitorInfoExW>() as u32,
            rc_monitor: Rect::default(),
            rc_work: Rect::default(),
            dw_flags: 0,
            sz_device: [0; 32],
        };
        // SAFETY: `info` é válido e `cb_size` está preenchido.
        let ok = unsafe { (ctx.get_monitor_info)(monitor, &mut info) } != 0;
        if !ok {
            return 1;
        }

        let scale_factor = match ctx.get_dpi {
            Some(get_dpi) => {
                let mut dpi_x = 0u32;
                let mut dpi_y = 0u32;
                // SAFETY: handles de leitura; falha (HRESULT != 0) cai em 1.0.
                let hr = unsafe { get_dpi(monitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) };
                if hr == 0 && dpi_x > 0 {
                    f64::from(dpi_x) / 96.0
                } else {
                    1.0
                }
            }
            None => 1.0,
        };

        let width = (info.rc_monitor.right - info.rc_monitor.left).max(0) as u32;
        let height = (info.rc_monitor.bottom - info.rc_monitor.top).max(0) as u32;
        items.push(RawMonitor {
            device: wide_to_string(&info.sz_device),
            label: friendly_name(&info.sz_device),
            primary: info.dw_flags & MONITORINFOF_PRIMARY != 0,
            x: info.rc_monitor.left,
            y: info.rc_monitor.top,
            width,
            height,
            scale_factor,
        });
        1
    }

    fn load_proc(module: *mut c_void, name: &[u8]) -> *const c_void {
        // SAFETY: `module` é um HMODULE válido e `name` é termado em NUL.
        unsafe { GetProcAddress(module, name.as_ptr() as *const i8) }
    }

    pub fn enumerate() -> Vec<super::BigPictureMonitor> {
        let mut raw: Vec<RawMonitor> = Vec::new();
        // SAFETY: as bibliotecas do sistema são carregadas/consultadas com
        // nomes estáticos; os ponteiros só são chamados após checagem de nulo
        // e o contexto aponta para `raw`, vivo durante toda a enumeração.
        unsafe {
            let user32 = LoadLibraryW(USER32_DLL.as_ptr());
            if user32.is_null() {
                return Vec::new();
            }
            let enum_monitors = load_proc(user32, b"EnumDisplayMonitors\0");
            let get_monitor_info = load_proc(user32, b"GetMonitorInfoW\0");

            let shcore = LoadLibraryW(SHCORE_DLL.as_ptr());
            let get_dpi = if shcore.is_null() {
                None
            } else {
                let proc = load_proc(shcore, b"GetDpiForMonitor\0");
                if proc.is_null() {
                    None
                } else {
                    Some(std::mem::transmute::<*const c_void, GetDpiForMonitorFn>(
                        proc,
                    ))
                }
            };

            if !enum_monitors.is_null() && !get_monitor_info.is_null() {
                let enum_fn =
                    std::mem::transmute::<*const c_void, EnumDisplayMonitorsFn>(enum_monitors);
                let info_fn =
                    std::mem::transmute::<*const c_void, GetMonitorInfoWFn>(get_monitor_info);
                let mut ctx = EnumContext {
                    items: &mut raw as *mut Vec<RawMonitor>,
                    get_monitor_info: info_fn,
                    get_dpi,
                };
                enum_fn(
                    ptr::null_mut(),
                    ptr::null(),
                    enum_monitor_proc,
                    &mut ctx as *mut EnumContext as Lparam,
                );
            }
            if !shcore.is_null() {
                FreeLibrary(shcore);
            }
            FreeLibrary(user32);
        }
        finalize_monitors(raw)
    }
}

// ── Estado e transições puras (testáveis com janela fake) ─────────────────

/// Operações de janela necessárias ao Big Picture. A produção usa
/// `TauriWindowOps`; os testes usam um fake que registra chamadas.
pub trait BigPictureWindowOps {
    fn snapshot(&self) -> Result<WindowSnapshot, String>;
    fn unmaximize(&self) -> Result<(), String>;
    fn enter_fullscreen_on(&self, monitor: &BigPictureMonitor) -> Result<(), String>;
    fn exit_fullscreen_restore(&self, snapshot: &WindowSnapshot) -> Result<(), String>;

    /// `false` quando a janela está oculta (bandeja) ou minimizada. Ao entrar
    /// no Big Picture com a janela nesse estado ela precisa ser exibida de
    /// novo, senão o modo "abre" na tela cheia sem nada visível.
    fn is_visible(&self) -> bool {
        true
    }

    /// Exibe/restaura/foca a janela principal (best-effort).
    fn ensure_visible(&self) -> Result<(), String> {
        Ok(())
    }
}

/// Estado interno do modo (protegido por Mutex em `BigPictureState`).
#[derive(Debug, Default)]
pub struct BigPictureRuntime {
    active: bool,
    monitor_id: Option<String>,
    snapshot: Option<WindowSnapshot>,
    active_size: Option<(u32, u32)>,
}

impl BigPictureRuntime {
    pub fn is_active(&self) -> bool {
        self.active
    }

    pub fn status(&self) -> BigPictureStatus {
        BigPictureStatus {
            active: self.active,
            monitor_id: self.monitor_id.clone(),
        }
    }

    /// Marca a sessão como ativa preservando o snapshot original; devolve
    /// `false` se já estava ativa (idempotente, não sobrescreve o snapshot).
    pub fn begin_enter(
        &mut self,
        snapshot: WindowSnapshot,
        monitor_id: String,
        width: u32,
        height: u32,
    ) -> bool {
        if self.active {
            return false;
        }
        self.active = true;
        self.monitor_id = Some(monitor_id);
        self.snapshot = Some(snapshot);
        self.active_size = Some((width, height));
        true
    }

    /// Encerra a sessão e devolve o snapshot guardado (se havia sessão ativa).
    pub fn take_snapshot_on_exit(&mut self) -> Option<WindowSnapshot> {
        let snapshot = self.snapshot.take();
        self.active = false;
        self.monitor_id = None;
        self.active_size = None;
        snapshot
    }

    /// Limpa o estado (saída detectada pelo sistema); `false` se já inativo.
    pub fn clear_if_active(&mut self) -> bool {
        if !self.active {
            return false;
        }
        self.active = false;
        self.monitor_id = None;
        self.snapshot = None;
        self.active_size = None;
        true
    }

    pub fn active_size(&self) -> Option<(u32, u32)> {
        self.active_size
    }
}

/// Estado global gerenciado no `main.rs`.
///
/// IMPORTANTE: o `Mutex` de `inner` nunca deve ser mantido durante operações
/// de janela (`TauriWindowOps`). No Windows os getters de janela enviam uma
/// mensagem ao event loop (thread principal) e esperam a resposta; se um
/// callback de evento de janela (`verify_fullscreen_still_active`) tentar o
/// mesmo `Mutex` na thread principal, acontece deadlock. `active_hint` reflete
/// o estado sem lock para uso nesses callbacks.
#[derive(Debug, Default)]
pub struct BigPictureState {
    inner: Mutex<BigPictureRuntime>,
    active_hint: AtomicBool,
    entering: AtomicBool,
    listener_installed: AtomicBool,
    cli_flag: AtomicBool,
}

/// Guarda RAII que libera `entering` ao sair (inclusive em erro/retorno cedo).
struct EnteringGuard<'a>(&'a AtomicBool);

impl Drop for EnteringGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl BigPictureState {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, BigPictureRuntime> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn is_active(&self) -> bool {
        self.lock().is_active()
    }

    /// Estado ativo sem travar o Mutex (seguro na thread de eventos da janela).
    pub fn is_active_hint(&self) -> bool {
        self.active_hint.load(Ordering::Acquire)
    }

    pub fn status(&self) -> BigPictureStatus {
        let status = self.lock().status();
        self.active_hint.store(status.active, Ordering::Release);
        status
    }

    /// Marca a sessão como ativa preservando o snapshot; atualiza o hint.
    pub fn begin_enter(
        &self,
        snapshot: WindowSnapshot,
        monitor_id: String,
        width: u32,
        height: u32,
    ) -> bool {
        let mut runtime = self.lock();
        let started = runtime.begin_enter(snapshot, monitor_id, width, height);
        self.active_hint
            .store(runtime.is_active(), Ordering::Release);
        started
    }

    /// Encerra a sessão ativa e devolve o snapshot guardado (sem lock extra).
    pub fn take_snapshot_on_exit(&self) -> Option<WindowSnapshot> {
        let snapshot = self.lock().take_snapshot_on_exit();
        self.active_hint.store(false, Ordering::Release);
        snapshot
    }

    pub fn clear_if_active(&self) -> bool {
        let cleared = self.lock().clear_if_active();
        if cleared {
            self.active_hint.store(false, Ordering::Release);
        }
        cleared
    }
}

/// Estado ativo reportado pelo runtime mas janela fora de tela cheia (estado
/// travado após fechar/minimizar/restaurar): deve ser reconciliado reentrando.
pub fn should_heal_active_state(window_is_fullscreen: bool) -> bool {
    !window_is_fullscreen
}

/// Plano de entrada já aplicado na janela (antes de marcar o runtime ativo).
struct EnterPlan {
    monitor_id: String,
    snapshot: WindowSnapshot,
    width: u32,
    height: u32,
}

/// Aplica as operações de janela da entrada (sem tocar no runtime): exibe a
/// janela se estiver oculta/minimizada, guarda snapshot e entra em tela cheia
/// no monitor resolvido, com rollback em falha. Pura sobre `BigPictureWindowOps`.
fn prepare_enter(
    window: &impl BigPictureWindowOps,
    monitors: &[BigPictureMonitor],
    prefs: &BigPicturePrefs,
) -> Result<EnterPlan, BigPictureError> {
    let monitor =
        resolve_monitor(monitors, prefs.monitor_id.as_deref()).ok_or(BigPictureError::NoMonitor)?;
    if !window.is_visible() {
        let _ = window.ensure_visible();
    }
    let snapshot = window
        .snapshot()
        .map_err(|_| BigPictureError::WindowUnavailable)?;
    if snapshot.maximized {
        let _ = window.unmaximize();
    }
    if window.enter_fullscreen_on(monitor).is_err() {
        // Rollback: nunca deixar a janela presa em tela cheia/posição errada.
        let _ = window.exit_fullscreen_restore(&snapshot);
        return Err(BigPictureError::EnterFailed);
    }
    Ok(EnterPlan {
        monitor_id: monitor.id.clone(),
        snapshot,
        width: monitor.width,
        height: monitor.height,
    })
}

/// Executa a entrada usando ops abstratas (testável sem janela real).
pub fn enter_with(
    window: &impl BigPictureWindowOps,
    monitors: &[BigPictureMonitor],
    prefs: &BigPicturePrefs,
    runtime: &mut BigPictureRuntime,
) -> Result<BigPictureEnterResult, BigPictureError> {
    if runtime.is_active() {
        return Ok(BigPictureEnterResult::already_active(
            runtime.status().monitor_id,
        ));
    }
    let plan = prepare_enter(window, monitors, prefs)?;
    runtime.begin_enter(
        plan.snapshot,
        plan.monitor_id.clone(),
        plan.width,
        plan.height,
    );
    Ok(BigPictureEnterResult::entered(plan.monitor_id))
}

/// Resultado da saída (testável).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExitOutcome {
    pub was_active: bool,
    pub restore_ok: bool,
}

/// Executa a saída/restauração usando ops abstratas. Idempotente: inativo
/// devolve `was_active: false` sem tocar na janela.
pub fn exit_with<W: BigPictureWindowOps>(
    window: Option<&W>,
    runtime: &mut BigPictureRuntime,
) -> ExitOutcome {
    if !runtime.is_active() {
        return ExitOutcome {
            was_active: false,
            restore_ok: true,
        };
    }
    let snapshot = runtime.take_snapshot_on_exit();
    let restore_ok = match (window, snapshot) {
        (Some(window), Some(snapshot)) => window.exit_fullscreen_restore(&snapshot).is_ok(),
        _ => true,
    };
    ExitOutcome {
        was_active: true,
        restore_ok,
    }
}

/// Plano de restauração (puro): maximizada volta maximizada; senão, posição e
/// tamanho originais; tela cheia anterior é reaplicada por último.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RestorePlan {
    pub leave_fullscreen: bool,
    pub maximize: bool,
    pub position: Option<(i32, i32)>,
    pub size: Option<(u32, u32)>,
    pub restore_fullscreen: bool,
}

pub fn plan_restore(snapshot: &WindowSnapshot) -> RestorePlan {
    RestorePlan {
        leave_fullscreen: true,
        maximize: snapshot.maximized,
        position: if snapshot.maximized {
            None
        } else {
            Some((snapshot.position_x, snapshot.position_y))
        },
        size: if snapshot.maximized {
            None
        } else {
            Some((snapshot.width, snapshot.height))
        },
        restore_fullscreen: snapshot.fullscreen,
    }
}

// ── Implementação real sobre a janela Tauri ───────────────────────────────

struct TauriWindowOps<'a> {
    window: &'a Window,
}

impl BigPictureWindowOps for TauriWindowOps<'_> {
    fn snapshot(&self) -> Result<WindowSnapshot, String> {
        let position = self
            .window
            .outer_position()
            .map_err(|err| err.to_string())?;
        let size = self.window.inner_size().map_err(|err| err.to_string())?;
        let maximized = self.window.is_maximized().unwrap_or(false);
        let fullscreen = self.window.is_fullscreen().unwrap_or(false);
        Ok(WindowSnapshot {
            position_x: position.x,
            position_y: position.y,
            width: size.width,
            height: size.height,
            maximized,
            fullscreen,
        })
    }

    fn unmaximize(&self) -> Result<(), String> {
        self.window.unmaximize().map_err(|err| err.to_string())
    }

    fn enter_fullscreen_on(&self, monitor: &BigPictureMonitor) -> Result<(), String> {
        let _ = self.window.unmaximize();
        self.window
            .set_position(PhysicalPosition::new(monitor.x, monitor.y))
            .map_err(|err| err.to_string())?;
        self.window
            .set_size(PhysicalSize::new(monitor.width, monitor.height))
            .map_err(|err| err.to_string())?;
        self.window
            .set_fullscreen(true)
            .map_err(|err| err.to_string())
    }

    fn is_visible(&self) -> bool {
        let visible = self.window.is_visible().unwrap_or(true);
        let minimized = self.window.is_minimized().unwrap_or(false);
        visible && !minimized
    }

    fn ensure_visible(&self) -> Result<(), String> {
        if let Ok(true) = self.window.is_minimized() {
            let _ = self.window.unminimize();
        }
        self.window.show().map_err(|err| err.to_string())?;
        self.window.set_focus().map_err(|err| err.to_string())
    }

    fn exit_fullscreen_restore(&self, snapshot: &WindowSnapshot) -> Result<(), String> {
        let plan = plan_restore(snapshot);
        let mut first_error: Option<String> = None;
        let mut record = |result: Result<(), tauri::Error>| {
            if let Err(err) = result {
                if first_error.is_none() {
                    first_error = Some(err.to_string());
                }
            }
        };
        if plan.leave_fullscreen {
            record(self.window.set_fullscreen(false));
        }
        if plan.maximize {
            record(self.window.maximize());
        } else {
            let _ = self.window.unmaximize();
            if let Some((x, y)) = plan.position {
                record(self.window.set_position(PhysicalPosition::new(x, y)));
            }
            if let Some((width, height)) = plan.size {
                record(self.window.set_size(PhysicalSize::new(width, height)));
            }
        }
        if plan.restore_fullscreen {
            record(self.window.set_fullscreen(true));
        }
        match first_error {
            Some(err) => Err(err),
            None => Ok(()),
        }
    }
}

fn emit_entered(app: &AppHandle, monitor_id: Option<&str>, from_shortcut: bool) {
    let payload = serde_json::json!({
        "active": true,
        "monitorId": monitor_id,
        "captureDataUrl": Value::Null,
        "captureWidth": Value::Null,
        "captureHeight": Value::Null,
    });
    let _ = app.emit(EVENT_ENTERED, payload);
    let _ = app.emit(
        EVENT_FULLSCREEN_CHANGED,
        serde_json::json!({ "active": true }),
    );
    if from_shortcut {
        let request = serde_json::json!({
            "captureDataUrl": Value::Null,
            "captureWidth": Value::Null,
            "captureHeight": Value::Null,
        });
        let _ = app.emit(EVENT_ENTER_REQUESTED, request.clone());
        // Alias com o canal do preload do Electron (`bigPicture:enter-requested`).
        let _ = crate::events::emit_to_main(
            app,
            crate::events::EVENT_BIG_PICTURE_ENTER_REQUESTED,
            request,
        );
    }
}

fn emit_exited(app: &AppHandle) {
    let _ = app.emit(EVENT_EXITED, serde_json::json!({ "active": false }));
    let _ = app.emit(
        EVENT_FULLSCREEN_CHANGED,
        serde_json::json!({ "active": false }),
    );
}

/// Entra no Big Picture: resolve o monitor das prefs/primário, guarda o
/// snapshot da janela e coloca a janela principal em tela cheia no monitor.
/// Idempotente se já ativo.
pub fn enter_big_picture(
    app: &AppHandle,
    from_shortcut: bool,
) -> Result<BigPictureEnterResult, IpcError> {
    let prefs = app.state::<ConfigStore>().snapshot().big_picture;
    let Some(window) = main_window(app) else {
        return Err(BigPictureError::WindowUnavailable.into_ipc_error());
    };
    let monitors = list_monitors();
    let state = app.state::<BigPictureState>();

    // 1) Checagem rápida do estado, SEM segurar o Mutex em operações de janela.
    let reported = state.status();
    if reported.active {
        let window_fullscreen = window.is_fullscreen().unwrap_or(true);
        if should_heal_active_state(window_fullscreen) {
            // Estado travado como ativo sem a janela em tela cheia: limpa e
            // segue para uma entrada real (não devolve "already_active" mudo).
            state.clear_if_active();
            logger::warn(
                "big-picture",
                "estado ativo sem tela cheia detectado; reentrando no Big Picture",
            );
        } else {
            let ops = TauriWindowOps { window: &window };
            if !ops.is_visible() {
                let _ = ops.ensure_visible();
            }
            return Ok(BigPictureEnterResult::already_active(reported.monitor_id));
        }
    }
    if monitors.is_empty() {
        logger::warn(
            "big-picture",
            "nenhum monitor disponível para o Big Picture",
        );
        return Err(BigPictureError::NoMonitor.into_ipc_error());
    }
    if state.entering.swap(true, Ordering::AcqRel) {
        return Err(IpcError::busy(
            "O Big Picture já está sendo aberto. Aguarde.",
        ));
    }
    let entering_guard = EnteringGuard(&state.entering);

    // 2) Operações de janela fora do lock (evita deadlock com eventos de janela).
    let ops = TauriWindowOps { window: &window };
    let plan = match prepare_enter(&ops, &monitors, &prefs) {
        Ok(plan) => plan,
        Err(error) => {
            logger::warn(
                "big-picture",
                &format!("falha ao entrar no Big Picture: {}", error.user_message()),
            );
            return Err(error.into_ipc_error());
        }
    };

    // 3) Só marca o runtime ativo depois de a janela ter entrado em tela cheia.
    if state.begin_enter(
        plan.snapshot,
        plan.monitor_id.clone(),
        plan.width,
        plan.height,
    ) {
        let entered = BigPictureEnterResult::entered(plan.monitor_id.clone());
        drop(entering_guard);
        ensure_fullscreen_listener(app, &window);
        emit_entered(app, entered.monitor_id.as_deref(), from_shortcut);
        crate::hud::overlay::refresh_from_store(app);
        logger::info(
            "big-picture",
            &format!(
                "modo Big Picture ativado no monitor {}",
                entered.monitor_id.as_deref().unwrap_or("desconhecido")
            ),
        );
        return Ok(entered);
    }

    // Alguém marcou ativo entre a checagem e a entrada: mantém o já existente.
    let current = state.status();
    Ok(BigPictureEnterResult::already_active(current.monitor_id))
}

/// Sai do Big Picture e restaura a janela ao estado anterior. Idempotente.
pub fn exit_big_picture(app: &AppHandle) -> Result<BigPictureStatus, IpcError> {
    let window = main_window(app);
    let state = app.state::<BigPictureState>();
    if !state.is_active() {
        return Ok(BigPictureStatus {
            active: false,
            monitor_id: None,
        });
    }
    // Tira o snapshot sob lock e restaura a janela FORA do lock.
    let snapshot = state.take_snapshot_on_exit();
    let restore_ok = match (window.as_ref(), snapshot) {
        (Some(window), Some(snapshot)) => {
            let ops = TauriWindowOps { window };
            ops.exit_fullscreen_restore(&snapshot).is_ok()
        }
        _ => true,
    };
    emit_exited(app);
    crate::hud::overlay::refresh_from_store(app);
    if !restore_ok {
        logger::warn("big-picture", "falha ao restaurar a janela principal");
        return Err(BigPictureError::ExitFailed.into_ipc_error());
    }
    logger::info("big-picture", "modo Big Picture desativado");
    Ok(BigPictureStatus {
        active: false,
        monitor_id: None,
    })
}

/// Instala (uma única vez) o listener que detecta saída da tela cheia pelo
/// sistema. A verificação roda fora da thread de eventos da janela.
fn ensure_fullscreen_listener(app: &AppHandle, window: &Window) {
    let state = app.state::<BigPictureState>();
    if state.listener_installed.swap(true, Ordering::AcqRel) {
        return;
    }
    let handle = app.clone();
    window.on_window_event(move |event| {
        let relevant = matches!(event, WindowEvent::Resized(_) | WindowEvent::Moved(_));
        if !relevant {
            return;
        }
        let state = handle.state::<BigPictureState>();
        // Na thread de eventos da janela: usa o hint atômico, nunca o Mutex.
        if !state.is_active_hint() {
            return;
        }
        let app_handle = handle.clone();
        let _ = std::thread::Builder::new()
            .name("kolnd-big-picture-check".into())
            .spawn(move || verify_fullscreen_still_active(&app_handle));
    });
}

fn verify_fullscreen_still_active(app: &AppHandle) {
    let state = app.state::<BigPictureState>();
    if !state.is_active_hint() {
        return;
    }
    let Some(window) = main_window(app) else {
        return;
    };
    let fullscreen = window.is_fullscreen().unwrap_or(true);
    let minimized = window.is_minimized().unwrap_or(false);
    if fullscreen || minimized {
        return;
    }
    if state.clear_if_active() {
        logger::info("big-picture", "saída da tela cheia detectada pelo sistema");
        emit_exited(app);
    }
}

/// Alterna o modo a partir do atalho global (entra se inativo, sai se ativo)
/// numa thread própria — o callback do atalho nunca bloqueia nem toca na
/// janela diretamente.
pub fn toggle_from_shortcut(app: &AppHandle) {
    let handle = app.clone();
    let spawned = std::thread::Builder::new()
        .name("kolnd-big-picture-toggle".into())
        .spawn(move || {
            let state = handle.state::<BigPictureState>();
            let active = state.is_active();
            let result = if active {
                exit_big_picture(&handle).map(|_| ())
            } else {
                enter_big_picture(&handle, true).map(|_| ())
            };
            if let Err(error) = result {
                logger::warn(
                    "big-picture",
                    &format!("falha ao alternar pelo atalho: {}", error.message),
                );
            }
        });
    if let Err(error) = spawned {
        logger::warn(
            "big-picture",
            &format!("falha ao agendar alternância do Big Picture: {error}"),
        );
    }
}

/// Marca a flag de `--bigpicture` lida na inicialização.
pub fn set_cli_flag(enabled: bool, state: &BigPictureState) {
    state.cli_flag.store(enabled, Ordering::Release);
}

/// Entra uma única vez se `--bigpicture` foi passado na linha de comando
/// (chamado no primeiro `page_load` concluído da janela).
pub fn maybe_enter_from_cli(app: &AppHandle) {
    let state = app.state::<BigPictureState>();
    if !state.cli_flag.swap(false, Ordering::AcqRel) {
        return;
    }
    toggle_from_shortcut(app);
}

// Testes co-localizados (prefs, monitores, transições e restauração).
#[cfg(test)]
#[path = "big_picture.test.rs"]
mod tests;
