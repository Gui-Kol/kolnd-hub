//! Tela e escala (Win32 direto, sem dependências novas): enumera monitores e
//! modos via `EnumDisplayDevicesW`/`EnumDisplaySettingsW`, aplica resolução/taxa
//! com `ChangeDisplaySettingsExW` e escala DPI via `DisplayConfigGet/SetDeviceInfo`.
//!
//! Toda alteração passa por validação estrita (id GDI `\\.\DISPLAYn`, limites,
//! modo existente na enumeração do monitor) e agenda uma confirmação de 10 s:
//! sem confirmação explícita a alteração anterior é restaurada automaticamente
//! (mesmo comportamento do PcDisplay do Electron). Nada de comando arbitrário.

#![allow(dead_code)]

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const DISPLAY_CONFIRM_TIMEOUT_MS: u64 = 10_000;
pub const MIN_WIDTH: u32 = 320;
pub const MAX_WIDTH: u32 = 16_384;
pub const MIN_HEIGHT: u32 = 200;
pub const MAX_HEIGHT: u32 = 16_384;
pub const MIN_REFRESH_HZ: u32 = 20;
pub const MAX_REFRESH_HZ: u32 = 1_000;
pub const MAX_DISPLAY_ID_LENGTH: usize = 32;
pub const MAX_DISPLAY_NAME_LENGTH: usize = 200;

/// Mesma tabela de degraus das Configurações do Windows.
pub const SCALE_STEPS: [u32; 12] = [100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayMode {
    pub width: u32,
    pub height: u32,
    pub refresh_hz: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayResolution {
    pub width: u32,
    pub height: u32,
    pub recommended: bool,
    pub refresh_rates: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayScaleInfo {
    pub current: u32,
    pub recommended: u32,
    pub options: Vec<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RawScale {
    pub min_rel: i32,
    pub cur_rel: i32,
    pub max_rel: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayDescriptor {
    pub id: String,
    pub name: String,
    pub primary: bool,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub refresh_hz: Option<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resolutions: Vec<DisplayResolution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale: Option<DisplayScaleInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayChangeTicket {
    pub id: u64,
    pub timeout_ms: u64,
    pub deadline: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayConfirmResult {
    pub ok: bool,
    pub confirmed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayRevertResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayRevertedEvent {
    pub change_id: u64,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

// ── Validação e regras puras ─────────────────────────────────────────────

/// `\\.\DISPLAY1` … `\\.\DISPLAY999` (mesmo padrão do Electron).
pub fn is_valid_display_id(id: &str) -> bool {
    if id.is_empty() || id.len() > MAX_DISPLAY_ID_LENGTH {
        return false;
    }
    let Some(suffix) = id.strip_prefix("\\\\.\\DISPLAY") else {
        return false;
    };
    !suffix.is_empty() && suffix.len() <= 3 && suffix.chars().all(|ch| ch.is_ascii_digit())
}

pub fn validate_mode_values(width: u32, height: u32, refresh_hz: u32) -> bool {
    (MIN_WIDTH..=MAX_WIDTH).contains(&width)
        && (MIN_HEIGHT..=MAX_HEIGHT).contains(&height)
        && (MIN_REFRESH_HZ..=MAX_REFRESH_HZ).contains(&refresh_hz)
}

fn is_valid_mode(mode: &DisplayMode) -> bool {
    validate_mode_values(mode.width, mode.height, mode.refresh_hz)
}

/// Agrupa modos por resolução (taxas decrescentes) e marca o recomendado
/// (modo preferido do monitor; fallback no primeiro). Ordem: área, largura e
/// maior taxa decrescentes — igual às Configurações do Windows.
pub fn build_resolutions(
    modes: &[DisplayMode],
    preferred: Option<(u32, u32)>,
) -> Vec<DisplayResolution> {
    let mut grouped: Vec<DisplayResolution> = Vec::new();
    for mode in modes {
        if !is_valid_mode(mode) {
            continue;
        }
        if let Some(existing) = grouped
            .iter_mut()
            .find(|item| item.width == mode.width && item.height == mode.height)
        {
            if !existing.refresh_rates.contains(&mode.refresh_hz) {
                existing.refresh_rates.push(mode.refresh_hz);
            }
        } else {
            grouped.push(DisplayResolution {
                width: mode.width,
                height: mode.height,
                recommended: false,
                refresh_rates: vec![mode.refresh_hz],
            });
        }
    }
    for item in &mut grouped {
        item.refresh_rates.sort_unstable_by(|a, b| b.cmp(a));
    }
    grouped.sort_by(|a, b| {
        let area_a = u64::from(a.width) * u64::from(a.height);
        let area_b = u64::from(b.width) * u64::from(b.height);
        area_b
            .cmp(&area_a)
            .then_with(|| b.width.cmp(&a.width))
            .then_with(|| {
                let top_a = a.refresh_rates.first().copied().unwrap_or(0);
                let top_b = b.refresh_rates.first().copied().unwrap_or(0);
                top_b.cmp(&top_a)
            })
    });
    let recommended_index = preferred
        .and_then(|(width, height)| {
            grouped
                .iter()
                .position(|item| item.width == width && item.height == height)
        })
        .unwrap_or(0);
    for (index, item) in grouped.iter_mut().enumerate() {
        item.recommended = index == recommended_index;
    }
    grouped
}

/// Preserva a taxa atual quando a nova resolução a aceita; senão usa a maior.
pub fn pick_refresh_rate(resolution: &DisplayResolution, preferred_hz: u32) -> u32 {
    if resolution.refresh_rates.contains(&preferred_hz) {
        return preferred_hz;
    }
    resolution.refresh_rates.iter().copied().max().unwrap_or(0)
}

/// Traduz os índices relativos da API de DPI para percentuais (mesma regra do
/// `shared/display.ts`). Qualquer índice fora da tabela invalida o bloco.
pub fn build_scale_info(min_rel: i32, cur_rel: i32, max_rel: i32) -> Option<DisplayScaleInfo> {
    if max_rel < 0 {
        return None;
    }
    let base = min_rel.unsigned_abs() as usize;
    let last = base.checked_add(max_rel as usize)?;
    if last >= SCALE_STEPS.len() {
        return None;
    }
    let clamped = cur_rel.clamp(min_rel, max_rel);
    let current_index = (base as i32 + clamped) as usize;
    if current_index >= SCALE_STEPS.len() {
        return None;
    }
    Some(DisplayScaleInfo {
        current: SCALE_STEPS[current_index],
        recommended: SCALE_STEPS[base],
        options: SCALE_STEPS[..=last].to_vec(),
    })
}

/// Converte percentual escolhido no índice relativo esperado pela API de DPI.
pub fn scale_percent_to_rel(
    percent: u32,
    recommended: u32,
    min_rel: i32,
    max_rel: i32,
) -> Option<i32> {
    let index = SCALE_STEPS.iter().position(|step| *step == percent)?;
    let recommended_index = SCALE_STEPS.iter().position(|step| *step == recommended)?;
    let limit = min_rel.unsigned_abs() as i32 + max_rel;
    if index as i32 > limit {
        return None;
    }
    let rel = index as i32 - recommended_index as i32;
    if rel < min_rel || rel > max_rel {
        return None;
    }
    Some(rel)
}

/// Mensagens pt-BR dos códigos de `ChangeDisplaySettingsExW`.
pub fn resolution_error_message(rc: i32) -> String {
    match rc {
        0 => "Resolução alterada.".to_owned(),
        1 => "A nova resolução foi aplicada, mas só será exibida após reiniciar o computador."
            .to_owned(),
        -1 => {
            "O Windows não permitiu alterar a resolução agora. Feche jogos ou aplicativos em tela cheia e tente novamente."
                .to_owned()
        }
        -2 => "Esta resolução não é compatível com o monitor conectado.".to_owned(),
        -3 => "Não foi possível salvar a resolução nas configurações do Windows.".to_owned(),
        -5 => "Resolução inválida para este monitor.".to_owned(),
        -100 => {
            "A resolução ou a taxa de atualização escolhida não está disponível para este monitor."
                .to_owned()
        }
        _ => "Não foi possível alterar a resolução de tela. Tente novamente.".to_owned(),
    }
}

/// Mensagens pt-BR dos códigos da API de DPI (0 = sucesso; -100 = não suportado).
pub fn scale_error_message(rc: i32) -> String {
    match rc {
        0 => "Escala alterada.".to_owned(),
        1 => {
            "A nova escala foi aplicada, mas pode exigir sair e entrar novamente na conta."
                .to_owned()
        }
        -1 => {
            "O Windows não permitiu alterar a escala agora. Feche aplicativos em tela cheia e tente novamente."
                .to_owned()
        }
        -2 => "Esta escala não é compatível com a tela atual.".to_owned(),
        -3 => "Não foi possível salvar a escala nas configurações do Windows.".to_owned(),
        -5 => "Escala inválida para esta tela.".to_owned(),
        -100 => "Esta escala não é suportada pelo monitor conectado.".to_owned(),
        5 => "O Windows negou permissão para alterar a escala da tela.".to_owned(),
        87 => "Esta escala não é válida para a tela atual.".to_owned(),
        _ => "Não foi possível alterar a escala da tela. Tente novamente.".to_owned(),
    }
}

// ── Estado da confirmação (rollback automático em 10 s) ──────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PendingDisplayAction {
    Mode {
        device: String,
        width: u32,
        height: u32,
        refresh_hz: u32,
    },
    Scale {
        device: String,
        scale_rel: i32,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingDisplayChange {
    pub id: u64,
    pub action: PendingDisplayAction,
}

#[derive(Debug, Default)]
pub struct DisplayChangeState {
    inner: Mutex<Option<PendingDisplayChange>>,
    next_id: AtomicU64,
}

impl DisplayChangeState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn pending_id(&self) -> Option<u64> {
        self.inner
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|p| p.id))
    }

    /// Agenda a confirmação (confirma automaticamente uma mudança anterior).
    pub fn schedule(&self, action: PendingDisplayAction) -> DisplayChangeTicket {
        let id = self.next_id.fetch_add(1, Ordering::AcqRel) + 1;
        let timeout_ms = DISPLAY_CONFIRM_TIMEOUT_MS;
        let deadline = current_epoch_ms().saturating_add(timeout_ms);
        if let Ok(mut guard) = self.inner.lock() {
            *guard = Some(PendingDisplayChange { id, action });
        }
        DisplayChangeTicket {
            id,
            timeout_ms,
            deadline,
        }
    }

    /// Confirma a mudança pendente sem tocar na tela.
    pub fn confirm(&self) -> bool {
        let guard = self.inner.lock();
        match guard {
            Ok(mut guard) => guard.take().is_some(),
            Err(_) => false,
        }
    }

    /// Reverte imediatamente a mudança pendente (se houver).
    pub fn revert_pending(&self) -> Option<Result<(), String>> {
        self.revert_pending_with(apply_pending_action)
    }

    /// Igual a `revert_pending`, com a função de aplicação injetável (testes).
    pub fn revert_pending_with<F>(&self, mut apply: F) -> Option<Result<(), String>>
    where
        F: FnMut(&PendingDisplayAction) -> Result<(), String>,
    {
        let mut guard = self.inner.lock().ok()?;
        let pending = guard.take()?;
        Some(apply(&pending.action))
    }

    /// Reverte apenas se o id ainda for o pendente; segura o lock durante o
    /// revert para que um `confirm` concorrente espere a tela voltar.
    pub fn revert_if_pending(&self, id: u64) -> Option<Result<(), String>> {
        self.revert_if_pending_with(id, apply_pending_action)
    }

    pub fn revert_if_pending_with<F>(&self, id: u64, mut apply: F) -> Option<Result<(), String>>
    where
        F: FnMut(&PendingDisplayAction) -> Result<(), String>,
    {
        let mut guard = self.inner.lock().ok()?;
        let matches = guard.as_ref().is_some_and(|pending| pending.id == id);
        if !matches {
            return None;
        }
        let pending = guard.take()?;
        Some(apply(&pending.action))
    }
}

pub fn current_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn apply_pending_action(action: &PendingDisplayAction) -> Result<(), String> {
    match action {
        PendingDisplayAction::Mode {
            device,
            width,
            height,
            refresh_hz,
        } => apply_display_mode(device, *width, *height, *refresh_hz),
        PendingDisplayAction::Scale { device, scale_rel } => {
            apply_display_scale_rel(device, *scale_rel)
        }
    }
}

/// Agenda a reversão automática se ninguém confirmar em `timeout_ms`.
pub fn spawn_revert_watchdog<F>(
    state: Arc<DisplayChangeState>,
    change_id: u64,
    timeout_ms: u64,
    on_reverted: F,
) where
    F: FnOnce(bool, Option<String>) + Send + 'static,
{
    spawn_revert_watchdog_with(
        state,
        change_id,
        timeout_ms,
        apply_pending_action,
        on_reverted,
    );
}

/// Igual a `spawn_revert_watchdog`, com a função de aplicação injetável.
pub fn spawn_revert_watchdog_with<A, F>(
    state: Arc<DisplayChangeState>,
    change_id: u64,
    timeout_ms: u64,
    apply: A,
    on_reverted: F,
) where
    A: FnMut(&PendingDisplayAction) -> Result<(), String> + Send + 'static,
    F: FnOnce(bool, Option<String>) + Send + 'static,
{
    let _ = thread::Builder::new()
        .name("kolnd-display-revert".to_owned())
        .spawn(move || {
            thread::sleep(Duration::from_millis(timeout_ms.max(1)));
            if let Some(result) = state.revert_if_pending_with(change_id, apply) {
                match result {
                    Ok(()) => on_reverted(true, None),
                    Err(message) => on_reverted(false, Some(message)),
                }
            }
        });
}

// ── Win32 (FFI direto, sem dependências) ─────────────────────────────────

#[cfg(windows)]
mod win32 {
    use super::*;

    type Bool = i32;
    type Dword = u32;
    type Long = i32;
    type Hwnd = *mut std::ffi::c_void;
    type LpcWstr = *const u16;
    type Cvoid = *mut std::ffi::c_void;

    const ENUM_CURRENT_SETTINGS: u32 = 0xFFFF_FFFF;
    const DISPLAY_DEVICE_ATTACHED_TO_DESKTOP: u32 = 0x0000_0001;
    const DISPLAY_DEVICE_PRIMARY_DEVICE: u32 = 0x0000_0004;
    const CDS_UPDATEREGISTRY: u32 = 0x0000_0001;
    const QDC_ONLY_ACTIVE_PATHS: u32 = 0x0000_0002;
    const INFO_GET_SOURCE_NAME: i32 = 1;
    const INFO_GET_TARGET_NAME: i32 = 2;
    const INFO_GET_TARGET_PREFERRED_MODE: i32 = 3;
    const INFO_GET_DPI_SCALE: i32 = -3;
    const INFO_SET_DPI_SCALE: i32 = -4;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct DevModeW {
        dm_device_name: [u16; 32],
        dm_spec_version: u16,
        dm_driver_version: u16,
        dm_size: u16,
        dm_driver_extra: u16,
        dm_fields: u32,
        dm_position_x: i32,
        dm_position_y: i32,
        dm_display_orientation: u32,
        dm_display_fixed_output: u32,
        dm_color: i16,
        dm_duplex: i16,
        dm_y_resolution: i16,
        dm_t_t_option: i16,
        dm_collate: i16,
        dm_form_name: [u16; 32],
        dm_log_pixels: u16,
        dm_bits_per_pel: u32,
        dm_pels_width: u32,
        dm_pels_height: u32,
        dm_display_flags: u32,
        dm_display_frequency: u32,
        dm_icm_method: u32,
        dm_icm_intent: u32,
        dm_media_type: u32,
        dm_dither_type: u32,
        dm_reserved1: u32,
        dm_reserved2: u32,
        dm_panning_width: u32,
        dm_panning_height: u32,
    }

    impl DevModeW {
        fn new() -> Self {
            // SAFETY: struct só contém inteiros/arrays de u16; zero é válido e
            // `dm_size` recebe o tamanho real exigido pelo Win32.
            let mut mode: Self = unsafe { std::mem::zeroed() };
            mode.dm_size = std::mem::size_of::<Self>() as u16;
            mode
        }
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct DisplayDeviceW {
        cb: u32,
        device_name: [u16; 32],
        device_string: [u16; 128],
        state_flags: u32,
        device_id: [u16; 128],
        device_key: [u16; 128],
    }

    impl DisplayDeviceW {
        fn new() -> Self {
            // SAFETY: struct só contém inteiros/arrays de u16.
            let mut device: Self = unsafe { std::mem::zeroed() };
            device.cb = std::mem::size_of::<Self>() as u32;
            device
        }
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Luid {
        low_part: u32,
        high_part: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct PathSourceInfo {
        adapter_id: Luid,
        id: u32,
        mode_info_idx: u32,
        status_flags: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Rational {
        numerator: u32,
        denominator: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct PathTargetInfo {
        adapter_id: Luid,
        id: u32,
        mode_info_idx: u32,
        output_technology: u32,
        rotation: u32,
        scaling: u32,
        refresh_rate: Rational,
        scan_line_ordering: u32,
        target_available: i32,
        status_flags: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct PathInfo {
        source_info: PathSourceInfo,
        target_info: PathTargetInfo,
        flags: u32,
    }

    /// 64 bytes exatos (mesmo tamanho do `DISPLAYCONFIG_MODE_INFO` do Windows).
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct ModeInfo {
        data: [u8; 64],
    }

    impl Default for ModeInfo {
        fn default() -> Self {
            Self { data: [0; 64] }
        }
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct DeviceInfoHeader {
        info_type: i32,
        size: u32,
        adapter_id: Luid,
        id: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct SourceDeviceName {
        header: DeviceInfoHeader,
        view_gdi_device_name: [u16; 32],
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct TargetDeviceName {
        header: DeviceInfoHeader,
        flags: u32,
        output_technology: u32,
        edid_manufacture_id: u16,
        edid_product_code_id: u16,
        connector_instance: u32,
        monitor_friendly_device_name: [u16; 64],
        monitor_device_path: [u16; 128],
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct DpiScaleInfo {
        header: DeviceInfoHeader,
        min_scale_rel: i32,
        cur_scale_rel: i32,
        max_scale_rel: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct SetDpiScale {
        header: DeviceInfoHeader,
        scale_rel: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Point2d {
        x: u32,
        y: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct VideoSignalInfo {
        pixel_rate: u64,
        h_sync_freq: Rational,
        v_sync_freq: Rational,
        active_size: Point2d,
        total_size: Point2d,
        video_standard: u32,
        scan_line_ordering: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct TargetMode {
        target_video_signal_info: VideoSignalInfo,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct TargetPreferredMode {
        header: DeviceInfoHeader,
        width: u32,
        height: u32,
        target_mode: TargetMode,
    }

    #[link(name = "user32")]
    extern "system" {
        fn EnumDisplayDevicesW(
            lpDevice: LpcWstr,
            iDevNum: u32,
            lpDisplayDevice: *mut DisplayDeviceW,
            dwFlags: u32,
        ) -> Bool;
        fn EnumDisplaySettingsW(
            lpszDeviceName: LpcWstr,
            iModeNum: u32,
            lpDevMode: *mut DevModeW,
        ) -> Bool;
        fn ChangeDisplaySettingsExW(
            lpszDeviceName: LpcWstr,
            lpDevMode: *const DevModeW,
            hwnd: Hwnd,
            dwflags: Dword,
            lParam: Cvoid,
        ) -> Long;
        fn GetDisplayConfigBufferSizes(
            flags: u32,
            numPathArrayElements: *mut u32,
            numModeInfoArrayElements: *mut u32,
        ) -> i32;
        fn QueryDisplayConfig(
            flags: u32,
            numPathArrayElements: *mut u32,
            pathInfoArray: *mut PathInfo,
            numModeInfoArrayElements: *mut u32,
            modeInfoArray: *mut ModeInfo,
            currentTopologyId: *const std::ffi::c_void,
        ) -> i32;
        fn DisplayConfigGetDeviceInfo(requestPacket: *mut std::ffi::c_void) -> i32;
        fn DisplayConfigSetDeviceInfo(requestPacket: *const std::ffi::c_void) -> i32;
    }

    #[cfg(test)]
    pub(crate) fn layout_sizes() -> Vec<usize> {
        vec![
            std::mem::size_of::<DevModeW>(),
            std::mem::size_of::<DisplayDeviceW>(),
            std::mem::size_of::<PathSourceInfo>(),
            std::mem::size_of::<PathTargetInfo>(),
            std::mem::size_of::<PathInfo>(),
            std::mem::size_of::<ModeInfo>(),
            std::mem::size_of::<DeviceInfoHeader>(),
            std::mem::size_of::<SourceDeviceName>(),
            std::mem::size_of::<TargetDeviceName>(),
            std::mem::size_of::<DpiScaleInfo>(),
            std::mem::size_of::<SetDpiScale>(),
            std::mem::size_of::<TargetPreferredMode>(),
        ]
    }

    fn wide_null(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn wide_to_string(chars: &[u16]) -> String {
        let len = chars
            .iter()
            .position(|unit| *unit == 0)
            .unwrap_or(chars.len());
        String::from_utf16_lossy(&chars[..len]).trim().to_owned()
    }

    fn enum_settings(device_name: &str, mode_index: u32) -> Option<DevModeW> {
        let wide = wide_null(device_name);
        let mut mode = DevModeW::new();
        // SAFETY: `wide` é NUL-terminada e `mode` tem `dm_size` correto.
        let ok = unsafe { EnumDisplaySettingsW(wide.as_ptr(), mode_index, &mut mode) };
        if ok != 0 {
            Some(mode)
        } else {
            None
        }
    }

    fn fallback_name(device_name: &str) -> Option<String> {
        let wide = wide_null(device_name);
        let mut monitor = DisplayDeviceW::new();
        // SAFETY: buffers válidos com cb preenchido.
        let ok = unsafe { EnumDisplayDevicesW(wide.as_ptr(), 0, &mut monitor, 0) };
        if ok == 0 {
            return None;
        }
        let name = wide_to_string(&monitor.device_string);
        if name.is_empty() {
            None
        } else {
            Some(name)
        }
    }

    fn query_paths() -> Vec<PathInfo> {
        let mut path_count = 0u32;
        let mut mode_count = 0u32;
        for _ in 0..2 {
            // SAFETY: ponteiros válidos para variáveis locais.
            let err = unsafe {
                GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut path_count, &mut mode_count)
            };
            if err != 0 || path_count == 0 {
                return Vec::new();
            }
            let mut paths = vec![PathInfo::default(); path_count as usize];
            let mut modes = vec![ModeInfo::default(); mode_count.max(1) as usize];
            let mut current_paths = path_count;
            let mut current_modes = mode_count;
            // SAFETY: arrays têm o tamanho reportado pela API.
            let err = unsafe {
                QueryDisplayConfig(
                    QDC_ONLY_ACTIVE_PATHS,
                    &mut current_paths,
                    paths.as_mut_ptr(),
                    &mut current_modes,
                    modes.as_mut_ptr(),
                    std::ptr::null(),
                )
            };
            if err == 0 {
                paths.truncate(current_paths as usize);
                return paths;
            }
        }
        Vec::new()
    }

    fn source_name(path: &PathInfo) -> Option<String> {
        let mut request = SourceDeviceName {
            header: DeviceInfoHeader {
                info_type: INFO_GET_SOURCE_NAME,
                size: std::mem::size_of::<SourceDeviceName>() as u32,
                adapter_id: path.source_info.adapter_id,
                id: path.source_info.id,
            },
            view_gdi_device_name: [0; 32],
        };
        // SAFETY: `request` tem header type/size corretos para a consulta.
        let err = unsafe {
            DisplayConfigGetDeviceInfo(
                &mut request as *mut SourceDeviceName as *mut std::ffi::c_void,
            )
        };
        if err != 0 {
            return None;
        }
        let name = wide_to_string(&request.view_gdi_device_name);
        if name.is_empty() {
            None
        } else {
            Some(name)
        }
    }

    fn find_path<'a>(paths: &'a [PathInfo], device_name: &str) -> Option<&'a PathInfo> {
        paths.iter().find(|path| {
            source_name(path).is_some_and(|name| name.eq_ignore_ascii_case(device_name))
        })
    }

    fn target_name(path: &PathInfo) -> Option<String> {
        let mut request = TargetDeviceName {
            header: DeviceInfoHeader {
                info_type: INFO_GET_TARGET_NAME,
                size: std::mem::size_of::<TargetDeviceName>() as u32,
                adapter_id: path.target_info.adapter_id,
                id: path.target_info.id,
            },
            flags: 0,
            output_technology: 0,
            edid_manufacture_id: 0,
            edid_product_code_id: 0,
            connector_instance: 0,
            monitor_friendly_device_name: [0; 64],
            monitor_device_path: [0; 128],
        };
        // SAFETY: header type/size corretos.
        let err = unsafe {
            DisplayConfigGetDeviceInfo(
                &mut request as *mut TargetDeviceName as *mut std::ffi::c_void,
            )
        };
        if err != 0 {
            return None;
        }
        let name = wide_to_string(&request.monitor_friendly_device_name);
        if name.is_empty() {
            None
        } else {
            Some(name)
        }
    }

    fn preferred_mode(path: &PathInfo) -> Option<(u32, u32)> {
        let mut request = TargetPreferredMode {
            header: DeviceInfoHeader {
                info_type: INFO_GET_TARGET_PREFERRED_MODE,
                size: std::mem::size_of::<TargetPreferredMode>() as u32,
                adapter_id: path.target_info.adapter_id,
                id: path.target_info.id,
            },
            width: 0,
            height: 0,
            target_mode: TargetMode::default(),
        };
        // SAFETY: header type/size corretos.
        let err = unsafe {
            DisplayConfigGetDeviceInfo(
                &mut request as *mut TargetPreferredMode as *mut std::ffi::c_void,
            )
        };
        if err != 0 || request.width == 0 || request.height == 0 {
            return None;
        }
        Some((request.width, request.height))
    }

    fn path_scale(path: &PathInfo) -> Option<RawScale> {
        let mut request = DpiScaleInfo {
            header: DeviceInfoHeader {
                info_type: INFO_GET_DPI_SCALE,
                size: std::mem::size_of::<DpiScaleInfo>() as u32,
                adapter_id: path.source_info.adapter_id,
                id: path.source_info.id,
            },
            min_scale_rel: 0,
            cur_scale_rel: 0,
            max_scale_rel: 0,
        };
        // SAFETY: header type/size corretos.
        let err = unsafe {
            DisplayConfigGetDeviceInfo(&mut request as *mut DpiScaleInfo as *mut std::ffi::c_void)
        };
        if err != 0 {
            return None;
        }
        Some(RawScale {
            min_rel: request.min_scale_rel,
            cur_rel: request.cur_scale_rel,
            max_rel: request.max_scale_rel,
        })
    }

    fn set_path_scale(path: &PathInfo, scale_rel: i32) -> i32 {
        let request = SetDpiScale {
            header: DeviceInfoHeader {
                info_type: INFO_SET_DPI_SCALE,
                size: std::mem::size_of::<SetDpiScale>() as u32,
                adapter_id: path.source_info.adapter_id,
                id: path.source_info.id,
            },
            scale_rel,
        };
        // SAFETY: pacote preenchido conforme a API de DisplayConfig.
        unsafe {
            DisplayConfigSetDeviceInfo(&request as *const SetDpiScale as *const std::ffi::c_void)
        }
    }

    fn collect_modes(device_name: &str, current: &DevModeW) -> Vec<DisplayMode> {
        let mut modes: Vec<DisplayMode> = Vec::new();
        for index in 0..10_000u32 {
            let Some(mode) = enum_settings(device_name, index) else {
                break;
            };
            if mode.dm_bits_per_pel != 32 {
                continue;
            }
            let display_mode = DisplayMode {
                width: mode.dm_pels_width,
                height: mode.dm_pels_height,
                refresh_hz: mode.dm_display_frequency,
            };
            if !is_valid_mode(&display_mode) {
                continue;
            }
            if !modes.contains(&display_mode) {
                modes.push(display_mode);
            }
        }
        // O modo atual nem sempre aparece na enumeração por índice.
        if current.dm_bits_per_pel == 32 {
            let display_mode = DisplayMode {
                width: current.dm_pels_width,
                height: current.dm_pels_height,
                refresh_hz: current.dm_display_frequency,
            };
            if is_valid_mode(&display_mode) && !modes.contains(&display_mode) {
                modes.push(display_mode);
            }
        }
        modes
    }

    pub fn query_displays() -> Vec<DisplayDescriptor> {
        let paths = query_paths();
        let mut displays: Vec<DisplayDescriptor> = Vec::new();
        for adapter_index in 0..32u32 {
            let mut device = DisplayDeviceW::new();
            // SAFETY: `device` preparado com cb e ponteiro nulo de enumeração.
            let ok =
                unsafe { EnumDisplayDevicesW(std::ptr::null(), adapter_index, &mut device, 0) };
            if ok == 0 {
                break;
            }
            if device.state_flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP == 0 {
                continue;
            }
            let device_name = wide_to_string(&device.device_name);
            if device_name.is_empty() || !is_valid_display_id(&device_name) {
                continue;
            }
            let Some(current) = enum_settings(&device_name, ENUM_CURRENT_SETTINGS) else {
                continue;
            };
            let modes = collect_modes(&device_name, &current);
            if modes.is_empty() {
                continue;
            }
            let path = find_path(&paths, &device_name);
            let name = path
                .and_then(target_name)
                .or_else(|| fallback_name(&device_name))
                .map(|name| {
                    if name.chars().count() <= MAX_DISPLAY_NAME_LENGTH {
                        name
                    } else {
                        name.chars().take(MAX_DISPLAY_NAME_LENGTH).collect()
                    }
                })
                .unwrap_or_else(|| format!("Monitor {}", displays.len() + 1));
            let preferred = path.and_then(preferred_mode);
            let scale = path
                .and_then(path_scale)
                .and_then(|raw| build_scale_info(raw.min_rel, raw.cur_rel, raw.max_rel));
            displays.push(DisplayDescriptor {
                id: device_name,
                name,
                primary: device.state_flags & DISPLAY_DEVICE_PRIMARY_DEVICE != 0,
                width: Some(current.dm_pels_width),
                height: Some(current.dm_pels_height),
                refresh_hz: Some(current.dm_display_frequency),
                resolutions: build_resolutions(&modes, preferred),
                scale,
            });
        }
        displays
    }

    fn find_mode_devmode(
        device_name: &str,
        width: u32,
        height: u32,
        refresh_hz: u32,
    ) -> Option<DevModeW> {
        for index in 0..10_000u32 {
            let Some(mode) = enum_settings(device_name, index) else {
                break;
            };
            if mode.dm_pels_width == width
                && mode.dm_pels_height == height
                && mode.dm_display_frequency == refresh_hz
                && mode.dm_bits_per_pel == 32
            {
                return Some(mode);
            }
        }
        let current = enum_settings(device_name, ENUM_CURRENT_SETTINGS)?;
        if current.dm_pels_width == width
            && current.dm_pels_height == height
            && current.dm_display_frequency == refresh_hz
        {
            return Some(current);
        }
        None
    }

    pub fn apply_mode(
        device_name: &str,
        width: u32,
        height: u32,
        refresh_hz: u32,
    ) -> Result<(), String> {
        if !is_valid_display_id(device_name) || !validate_mode_values(width, height, refresh_hz) {
            return Err(resolution_error_message(-5));
        }
        let Some(mode) = find_mode_devmode(device_name, width, height, refresh_hz) else {
            return Err(resolution_error_message(-100));
        };
        let wide = wide_null(device_name);
        // SAFETY: `wide` é NUL-terminada e `mode` é um DEVMODEW válido enumerado.
        let rc = unsafe {
            ChangeDisplaySettingsExW(
                wide.as_ptr(),
                &mode as *const DevModeW,
                std::ptr::null_mut(),
                CDS_UPDATEREGISTRY,
                std::ptr::null_mut(),
            )
        };
        if rc == 0 {
            Ok(())
        } else {
            Err(resolution_error_message(rc))
        }
    }

    pub fn read_scale(device_name: &str) -> Option<RawScale> {
        if !is_valid_display_id(device_name) {
            return None;
        }
        let paths = query_paths();
        let path = find_path(&paths, device_name)?;
        path_scale(path)
    }

    pub fn apply_scale_rel(device_name: &str, scale_rel: i32) -> Result<(), String> {
        if !is_valid_display_id(device_name) {
            return Err(scale_error_message(-5));
        }
        let paths = query_paths();
        let mut matches = 0usize;
        let mut successes = 0usize;
        let mut first_error = 0i32;
        for path in &paths {
            let Some(name) = source_name(path) else {
                continue;
            };
            if !name.eq_ignore_ascii_case(device_name) {
                continue;
            }
            matches += 1;
            let Some(raw) = path_scale(path) else {
                if first_error == 0 {
                    first_error = 87;
                }
                continue;
            };
            if scale_rel < raw.min_rel || scale_rel > raw.max_rel {
                if first_error == 0 {
                    first_error = -100;
                }
                continue;
            }
            let rc = set_path_scale(path, scale_rel);
            if rc == 0 {
                successes += 1;
            } else if first_error == 0 {
                first_error = rc;
            }
        }
        if matches == 0 {
            return Err(scale_error_message(1168));
        }
        if successes > 0 {
            Ok(())
        } else {
            Err(scale_error_message(first_error))
        }
    }
}

#[cfg(windows)]
pub fn query_displays() -> Vec<DisplayDescriptor> {
    win32::query_displays()
}

#[cfg(not(windows))]
pub fn query_displays() -> Vec<DisplayDescriptor> {
    Vec::new()
}

#[cfg(windows)]
pub fn apply_display_mode(
    device_name: &str,
    width: u32,
    height: u32,
    refresh_hz: u32,
) -> Result<(), String> {
    win32::apply_mode(device_name, width, height, refresh_hz)
}

#[cfg(not(windows))]
pub fn apply_display_mode(
    _device_name: &str,
    _width: u32,
    _height: u32,
    _refresh_hz: u32,
) -> Result<(), String> {
    Err(resolution_error_message(-1))
}

#[cfg(windows)]
pub fn read_display_scale(device_name: &str) -> Option<RawScale> {
    win32::read_scale(device_name)
}

#[cfg(not(windows))]
pub fn read_display_scale(_device_name: &str) -> Option<RawScale> {
    None
}

#[cfg(windows)]
pub fn apply_display_scale_rel(device_name: &str, scale_rel: i32) -> Result<(), String> {
    win32::apply_scale_rel(device_name, scale_rel)
}

#[cfg(not(windows))]
pub fn apply_display_scale_rel(_device_name: &str, _scale_rel: i32) -> Result<(), String> {
    Err(scale_error_message(-1))
}

// Testes co-localizados (regras puras de modos/escala e estado da confirmação).
#[cfg(test)]
#[path = "display.test.rs"]
mod tests;
