//! Janela de sobreposição (HUD) do Kolnd Hub.
//!
//! Equivalente ao `overlayWindow.ts` do Electron: janela própria (`label`
//! `hud`), transparente, sempre no topo, sem foco, clique atravessando, fora
//! da barra de tarefas e com o conteúdo servido por `hud.html` (FPS + motivo).
//! A visibilidade vive em `hud.visible` no store; o atalho global e o IPC
//! `system_hud_config_set` atualizam o store e aplicam a janela na hora, e a
//! thread de runtime reconcilia/push a leitura em ~2 Hz.
//!
//! Regra de ouro: comandos IPC que tocam a janela rodam em `spawn_blocking`;
//! esta thread de runtime é própria (nunca a thread do event loop).

use super::capture::{
    activate_capture, record_capture_activation, set_capture_activation_state,
    CaptureActivationState, CapturePaths, HudCaptureService,
};
use super::{read_fps_with_engine, resolve_presentmon_for_app, HudFpsReading};
use crate::logger;
use crate::store::{ConfigKey, ConfigStore};
use crate::store_schema::{HudCategories, HudConfig, HudItems, HudScale};
use crate::system::hwmon::{collect_hud_metrics, HudMetrics};
use crate::system::{now_iso, now_ms};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub const HUD_WINDOW_LABEL: &str = "hud";
pub const HUD_WINDOW_TITLE: &str = "Kolnd Hub — Sobreposição";
pub const HUD_UPDATE_EVENT: &str = "hud:update";
pub const HUD_MARGIN_PX: i32 = 12;
pub const HUD_POLL_INTERVAL_MS: u64 = 500;

/// Gate de tentativa única (uma auto-ativação da captura por execução do app).
pub struct AutoActivationGate(AtomicBool);

impl AutoActivationGate {
    pub const fn new() -> Self {
        Self(AtomicBool::new(false))
    }

    /// `true` somente na primeira chamada; chamadas seguintes (ticks, reabrir,
    /// atalho) não repetem o UAC automaticamente.
    pub fn claim(&self) -> bool {
        self.0
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }
}

impl Default for AutoActivationGate {
    fn default() -> Self {
        Self::new()
    }
}

static AUTO_ACTIVATION_GATE: AutoActivationGate = AutoActivationGate::new();

/// FPS é obrigatório na sobreposição: garante `items.fps` e `categories.fps`
/// ligados sem mexer nas demais preferências. Devolve `true` se corrigiu algo.
pub fn enforce_mandatory_fps(config: &mut HudConfig) -> bool {
    let mut changed = false;
    if !config.items.fps {
        config.items.fps = true;
        changed = true;
    }
    if !config.categories.fps {
        config.categories.fps = true;
        changed = true;
    }
    changed
}

/// Configuração efetiva usada no overlay (sempre com FPS obrigatório ligado).
pub fn effective_hud_config(config: &HudConfig) -> HudConfig {
    let mut effective = config.clone();
    enforce_mandatory_fps(&mut effective);
    effective
}

/// Altura base da faixa de FPS (linha principal + processo/motivo).
pub const HUD_FPS_STRIP_BASE_HEIGHT: f64 = 54.0;
/// Altura adicional da faixa de FPS com as linhas de Frametime (ms),
/// 1% Low FPS e o sparkline SVG de frametime (2 linhas de 15 px, gap de
/// 2 px entre os 3 filhos, margem de 1 px e gráfico de 20 px).
pub const HUD_FPS_EXTRA_HEIGHT: f64 = 56.0;
/// Teto de altura da janela do overlay (acomoda todos os itens + extras).
pub const HUD_MAX_HEIGHT: f64 = 720.0;

/// Altura base (sem itens) por escala; usada como piso histórico.
pub fn overlay_height(scale: &HudScale) -> f64 {
    match scale {
        HudScale::Compacta => 108.0,
        HudScale::Normal => 124.0,
        HudScale::Grande => 148.0,
    }
}

/// Faixa de FPS visível: categoria FPS ligada e ao menos um item de FPS ligado.
pub fn fps_strip_visible(items: &HudItems, categories: &HudCategories) -> bool {
    categories.fps && (items.fps || items.frametime || items.process)
}

/// Rodapé de hora da atualização visível: categoria RODAPÉ e item `updated`.
pub fn footer_visible(items: &HudItems, categories: &HudCategories) -> bool {
    categories.footer && items.updated
}

/// Quantas linhas de métricas (CPU/GPU/RAM/ENERGIA) estão efetivamente
/// visíveis no HUD: categoria ligada E item ligado. Itens desligados dentro de
/// uma categoria continuam persistidos e voltam quando a categoria é religada.
pub fn visible_metric_rows(items: &HudItems, categories: &HudCategories) -> usize {
    let cpu = if categories.cpu {
        [
            items.cpu_model,
            items.cpu_usage,
            items.cpu_clock,
            items.cpu_temp,
            items.cpu_voltage,
            items.cpu_power,
        ]
        .into_iter()
        .filter(|enabled| *enabled)
        .count()
    } else {
        0
    };
    let gpu = if categories.gpu {
        [
            items.gpu_model,
            items.gpu_usage,
            items.gpu_clock,
            items.gpu_temp,
            items.gpu_power,
            items.gpu_vram,
            items.gpu_mem_clock,
            items.gpu_fan,
        ]
        .into_iter()
        .filter(|enabled| *enabled)
        .count()
    } else {
        0
    };
    let ram = if categories.ram {
        [
            items.ram_usage,
            items.ram_percent,
            items.ram_clock,
            items.ram_voltage,
        ]
        .into_iter()
        .filter(|enabled| *enabled)
        .count()
    } else {
        0
    };
    let energy = if categories.energy {
        [
            items.energy_total,
            items.energy_cpu,
            items.energy_gpu,
            items.energy_platform,
        ]
        .into_iter()
        .filter(|enabled| *enabled)
        .count()
    } else {
        0
    };
    cpu + gpu + ram + energy
}

/// Altura da janela calculada a partir de TODOS os itens efetivamente visíveis
/// (26 chaves + categorias), sem cortar linhas nem deixar espaço para itens
/// ocultos.
pub fn overlay_height_for(config: &HudConfig) -> f64 {
    let effective = effective_hud_config(config);
    let items = &effective.items;
    let categories = &effective.categories;
    let fps_strip = fps_strip_visible(items, categories);
    let rows = visible_metric_rows(items, categories);
    let footer = usize::from(footer_visible(items, categories));
    let (scale_extra, row_height) = match effective.scale {
        HudScale::Compacta => (0.0, 20.0),
        HudScale::Normal => (4.0, 20.0),
        HudScale::Grande => (10.0, 23.0),
    };
    let blocks = usize::from(fps_strip) + usize::from(rows > 0) + footer;
    let gaps = (blocks.saturating_sub(1) as f64) * 4.0;
    let height =
        18.0 + if fps_strip {
            HUD_FPS_STRIP_BASE_HEIGHT + HUD_FPS_EXTRA_HEIGHT
        } else {
            0.0
        } + (rows as f64) * row_height
            + (footer as f64) * 18.0
            + gaps
            + scale_extra;
    height.clamp(86.0, HUD_MAX_HEIGHT)
}

/// `true` somente quando o HUD deve aparecer: `hud.visible` ligado.
pub fn overlay_should_be_visible(config_visible: bool) -> bool {
    config_visible
}

/// Payload `hud:update` consumido por `hud.html`.
pub fn overlay_payload(config: &HudConfig, reading: &HudFpsReading, metrics: &HudMetrics) -> Value {
    let effective = effective_hud_config(config);
    json!({
        "reading": reading,
        "metrics": metrics,
        "config": {
            "width": effective.width,
            "scale": effective.scale,
            "backgroundOpacity": effective.background_opacity,
            "shortcut": effective.shortcut,
            "visible": effective.visible,
            "items": effective.items,
            "categories": effective.categories
        },
        "updatedAt": now_iso()
    })
}

fn reading_now(engine_bundled: bool) -> HudFpsReading {
    let sink = super::default_sink_path();
    read_fps_with_engine(&sink, now_ms(), engine_bundled, Some(std::process::id()))
}

fn apply_bounds(window: &WebviewWindow, config: &HudConfig) {
    let height = overlay_height_for(config);
    let _ = window.set_size(LogicalSize::new(f64::from(config.width), height));
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let position = monitor.position();
        let _ = window.set_position(PhysicalPosition::new(
            position.x + HUD_MARGIN_PX,
            position.y + HUD_MARGIN_PX,
        ));
    } else {
        let _ = window.set_position(PhysicalPosition::new(HUD_MARGIN_PX, HUD_MARGIN_PX));
    }
}

/// Cria (idempotente) a janela da sobreposição com todas as travas do HUD.
fn ensure_window(app: &AppHandle, config: &HudConfig) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(HUD_WINDOW_LABEL) {
        apply_bounds(&window, config);
        return Ok(window);
    }
    let height = overlay_height_for(config);
    let window =
        WebviewWindowBuilder::new(app, HUD_WINDOW_LABEL, WebviewUrl::App("hud.html".into()))
            .title(HUD_WINDOW_TITLE)
            .inner_size(f64::from(config.width), height)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible_on_all_workspaces(true)
            .resizable(false)
            .shadow(false)
            .focusable(false)
            .focused(false)
            .visible(false)
            .build()
            .map_err(|err| err.to_string())?;
    let _ = window.set_ignore_cursor_events(true);
    let _ = window.set_focusable(false);
    let _ = window.set_always_on_top(true);
    let _ = window.set_skip_taskbar(true);
    apply_bounds(&window, config);
    logger::info("hud", "janela da sobreposição criada");
    Ok(window)
}

/// Emite a leitura atual para a janela do HUD (se existir).
pub fn emit_update(
    app: &AppHandle,
    config: &HudConfig,
    reading: &HudFpsReading,
    metrics: &HudMetrics,
) {
    let payload = overlay_payload(config, reading, metrics);
    let _ = app.emit_to(HUD_WINDOW_LABEL, HUD_UPDATE_EVENT, payload.clone());
    // Cópia para a janela principal (canal `hud:update` do preload).
    let _ = crate::events::emit_to_main(app, crate::events::EVENT_HUD_UPDATE, payload);
}

/// Mostra/atualiza a sobreposição conforme a configuração persistida.
pub fn show_overlay(app: &AppHandle, config: &HudConfig) -> Result<(), String> {
    let window = ensure_window(app, config)?;
    let _ = window.set_always_on_top(true);
    let _ = window.set_ignore_cursor_events(true);
    let _ = window.set_focusable(false);
    if !window.is_visible().unwrap_or(false) {
        window.show().map_err(|err| err.to_string())?;
    }
    let engine_bundled = resolve_presentmon_for_app(app).is_some();
    let reading = reading_now(engine_bundled);
    let metrics = collect_hud_metrics();
    emit_update(app, config, &reading, &metrics);
    Ok(())
}

/// Destrói a janela da sobreposição para não deixar janela "fantasma" presa.
/// Ocultar de verdade = destruir; ao mostrar de novo, o conteúdo é recriado e
/// recebe a configuração persistida (itens, escala, opacidade, largura).
pub fn destroy_overlay(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(HUD_WINDOW_LABEL) {
        if let Err(err) = window.destroy() {
            logger::warn(
                "hud",
                &format!("falha ao destruir sobreposição: {err}; ocultando"),
            );
            let _ = window.hide();
        } else {
            logger::debug("hud", "janela da sobreposição destruída");
        }
    }
}

/// Alias histórico: ocultar agora destrói a janela (sem fantasma).
pub fn hide_overlay(app: &AppHandle) {
    destroy_overlay(app);
}

/// Garante FPS obrigatório na config, persistindo a correção no store quando
/// necessário, e devolve a configuração efetiva a aplicar.
fn ensure_fps_persisted(app: &AppHandle, config: &HudConfig) -> HudConfig {
    let mut effective = config.clone();
    if !enforce_mandatory_fps(&mut effective) {
        return effective;
    }
    if let Some(store) = app.try_state::<ConfigStore>() {
        if let Ok(value) = serde_json::to_value(&effective) {
            match store.set_key(ConfigKey::Hud, &value) {
                Ok(snapshot) => return snapshot.hud,
                Err(err) => logger::warn(
                    "hud",
                    &format!("falha ao persistir FPS obrigatório do HUD: {err}"),
                ),
            }
        }
    }
    effective
}

/// Valor da chave `hud` ao alternar `visible` pelo atalho global: ao mostrar,
/// força `items.fps` e `categories.fps` ligados sem alterar as demais opções.
pub fn toggle_visibility_value(current: &HudConfig) -> Value {
    let mut value =
        serde_json::to_value(current).unwrap_or_else(|_| Value::Object(Default::default()));
    let next_visible = !current.visible;
    if let Value::Object(map) = &mut value {
        map.insert("visible".to_owned(), Value::Bool(next_visible));
        if next_visible {
            for section in ["items", "categories"] {
                match map.get_mut(section) {
                    Some(Value::Object(entries)) => {
                        entries.insert("fps".to_owned(), Value::Bool(true));
                    }
                    _ => {
                        let mut entries = serde_json::Map::new();
                        entries.insert("fps".to_owned(), Value::Bool(true));
                        map.insert(section.to_owned(), Value::Object(entries));
                    }
                }
            }
        }
    }
    value
}

/// Dispara a ativação elevada da captura de FPS em background (uma única vez
/// por execução do app; nunca na thread da UI/event loop). Se o usuário
/// cancelar/falhar, o estado fica registrado e o comando explícito
/// `system_hud_fps_activate` permite retry.
pub fn trigger_auto_capture(app: &AppHandle) {
    if !AUTO_ACTIVATION_GATE.claim() {
        return;
    }
    set_capture_activation_state(CaptureActivationState::InProgress);
    let handle = app.clone();
    let spawned = thread::Builder::new()
        .name("kolnd-hud-auto-activate".to_owned())
        .spawn(move || {
            let paths = CapturePaths::resolve(&handle);
            let activation = activate_capture(&paths);
            record_capture_activation(&activation);
        });
    if let Err(err) = spawned {
        set_capture_activation_state(CaptureActivationState::Failed);
        logger::warn(
            "hud",
            &format!("falha ao iniciar auto-ativação da captura de FPS: {err}"),
        );
    }
}

/// Aplica visibilidade + captura + leitura para a configuração atual.
pub fn apply_config(app: &AppHandle, config: &HudConfig) {
    let effective = ensure_fps_persisted(app, config);
    let desired = overlay_should_be_visible(effective.visible);
    if let Some(capture) = app.try_state::<HudCaptureService>() {
        capture.set_active(desired);
    }
    if desired {
        trigger_auto_capture(app);
        if let Err(err) = show_overlay(app, &effective) {
            logger::warn("hud", &format!("falha ao mostrar sobreposição: {err}"));
        }
    } else {
        destroy_overlay(app);
    }
}

/// Relê a configuração persistida e reconcilia a janela (usado por transições
/// explícitas de estado).
pub fn refresh_from_store(app: &AppHandle) {
    let Some(store) = app.try_state::<ConfigStore>() else {
        return;
    };
    let config = store.snapshot().hud;
    apply_config(app, &config);
}

/// Alterna `hud.visible` no store (usado pelo atalho global) e aplica a janela.
pub fn toggle_from_shortcut(app: &AppHandle) {
    let handle = app.clone();
    let spawned = thread::Builder::new()
        .name("kolnd-hud-toggle".to_owned())
        .spawn(move || {
            let updated = {
                let store = handle.state::<ConfigStore>();
                let current = store.snapshot().hud;
                let value = toggle_visibility_value(&current);
                match store.set_key(ConfigKey::Hud, &value) {
                    Ok(snapshot) => Some(snapshot.hud),
                    Err(err) => {
                        logger::warn("hud", &format!("falha ao salvar visibilidade: {err}"));
                        None
                    }
                }
            };
            if let Some(config) = updated {
                apply_config(&handle, &config);
                let _ = handle.emit("system:hud-toggle", ());
                let registered = handle
                    .try_state::<crate::shortcuts::ShortcutManager>()
                    .map(|manager| {
                        manager.is_action_registered(crate::shortcuts::ShortcutAction::Hud)
                    })
                    .unwrap_or(false);
                let _ = crate::events::emit_to_main(
                    &handle,
                    crate::events::EVENT_HUD_STATUS,
                    crate::events::HudStatusEvent {
                        config: config.clone(),
                        registered,
                        error: None,
                    },
                );
            }
        });
    if let Err(err) = spawned {
        logger::warn("hud", &format!("falha ao alternar HUD: {err}"));
    }
}

/// Thread de runtime do HUD: reconcilia visibilidade/captura e faz push da
/// leitura (~500 ms) para a sobreposição.
pub struct HudRuntime {
    stop: Arc<AtomicBool>,
    handle: Mutex<Option<JoinHandle<()>>>,
}

impl HudRuntime {
    pub fn start(app: AppHandle) -> Arc<Self> {
        let stop = Arc::new(AtomicBool::new(false));
        let thread_stop = Arc::clone(&stop);
        let handle = thread::Builder::new()
            .name("kolnd-hud-runtime".to_owned())
            .spawn(move || {
                while !thread_stop.load(Ordering::Acquire) {
                    if let Some(store) = app.try_state::<ConfigStore>() {
                        let raw_config = store.snapshot().hud;
                        let config = ensure_fps_persisted(&app, &raw_config);
                        let desired = overlay_should_be_visible(config.visible);
                        if let Some(capture) = app.try_state::<HudCaptureService>() {
                            capture.set_active(desired);
                        }
                        if desired {
                            trigger_auto_capture(&app);
                            match ensure_window(&app, &config) {
                                Ok(window) => {
                                    if !window.is_visible().unwrap_or(false) {
                                        if let Err(err) = window.show() {
                                            logger::warn(
                                                "hud",
                                                &format!("falha ao exibir sobreposição: {err}"),
                                            );
                                        }
                                    }
                                    let engine_bundled = resolve_presentmon_for_app(&app).is_some();
                                    let reading = reading_now(engine_bundled);
                                    let metrics = collect_hud_metrics();
                                    emit_update(&app, &config, &reading, &metrics);
                                }
                                Err(err) => {
                                    logger::warn(
                                        "hud",
                                        &format!("falha ao criar sobreposição: {err}"),
                                    );
                                }
                            }
                        } else if app.get_webview_window(HUD_WINDOW_LABEL).is_some() {
                            destroy_overlay(&app);
                        }
                    }
                    let mut remaining = HUD_POLL_INTERVAL_MS;
                    while remaining > 0 && !thread_stop.load(Ordering::Acquire) {
                        let step = remaining.min(50);
                        thread::sleep(Duration::from_millis(step));
                        remaining -= step;
                    }
                }
            });
        match handle {
            Ok(handle) => Arc::new(Self {
                stop,
                handle: Mutex::new(Some(handle)),
            }),
            Err(err) => {
                logger::warn("hud", &format!("falha ao iniciar runtime do HUD: {err}"));
                Arc::new(Self {
                    stop,
                    handle: Mutex::new(None),
                })
            }
        }
    }

    pub fn shutdown(&self) {
        self.stop.store(true, Ordering::Release);
        let handle = self.handle.lock().ok().and_then(|mut guard| guard.take());
        if let Some(handle) = handle {
            let _ = handle.join();
        }
    }
}

impl Drop for HudRuntime {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Encerra runtime, captura e destrói a janela da sobreposição (shutdown explícito).
pub fn shutdown(app: &AppHandle) {
    if let Some(runtime) = app.try_state::<Arc<HudRuntime>>() {
        runtime.shutdown();
    }
    if let Some(capture) = app.try_state::<HudCaptureService>() {
        capture.shutdown();
    }
    if let Some(window) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let _ = window.destroy();
    }
}

// Testes co-localizados (payload, altura por escala e helpers puros).
#[cfg(test)]
#[path = "overlay.test.rs"]
mod tests;
