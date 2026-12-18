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

use super::capture::HudCaptureService;
use super::{read_fps_with_engine, resolve_presentmon_for_app, HudFpsReading};
use crate::logger;
use crate::store::{ConfigKey, ConfigStore};
use crate::store_schema::{HudConfig, HudItems, HudScale};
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

/// Altura base (sem itens) por escala; usada como piso histórico.
pub fn overlay_height(scale: &HudScale) -> f64 {
    match scale {
        HudScale::Compacta => 108.0,
        HudScale::Normal => 124.0,
        HudScale::Grande => 148.0,
    }
}

/// Quantas linhas de métricas (CPU/GPU/RAM) estão ligadas no HUD.
pub fn visible_metric_rows(items: &HudItems) -> usize {
    [
        items.cpu_model,
        items.cpu_usage,
        items.gpu_model,
        items.gpu_usage,
        items.gpu_vram,
        items.ram_usage,
        items.ram_percent,
    ]
    .into_iter()
    .filter(|enabled| *enabled)
    .count()
}

/// Altura da janela calculada a partir dos itens visíveis (sem cortar linhas).
pub fn overlay_height_for(config: &HudConfig) -> f64 {
    let items = &config.items;
    let fps_strip = items.fps || items.frametime || items.process;
    let rows = visible_metric_rows(items);
    let footer = usize::from(items.updated);
    let scale_extra = match config.scale {
        HudScale::Compacta => 0.0,
        HudScale::Normal => 4.0,
        HudScale::Grande => 10.0,
    };
    let height = 18.0
        + if fps_strip { 54.0 } else { 0.0 }
        + (rows as f64) * 20.0
        + (footer as f64) * 18.0
        + scale_extra;
    height.clamp(86.0, 640.0)
}

/// `true` somente quando o HUD deve aparecer: `hud.visible` ligado e Big
/// Picture inativo.
pub fn overlay_should_be_visible(config_visible: bool, big_picture_active: bool) -> bool {
    config_visible && !big_picture_active
}

/// Payload `hud:update` consumido por `hud.html`.
pub fn overlay_payload(config: &HudConfig, reading: &HudFpsReading, metrics: &HudMetrics) -> Value {
    json!({
        "reading": reading,
        "metrics": metrics,
        "config": {
            "width": config.width,
            "scale": config.scale,
            "backgroundOpacity": config.background_opacity,
            "shortcut": config.shortcut,
            "visible": config.visible,
            "items": config.items
        },
        "updatedAt": now_iso()
    })
}

fn reading_now(engine_bundled: bool) -> HudFpsReading {
    let sink = super::default_sink_path();
    read_fps_with_engine(&sink, now_ms(), engine_bundled, Some(std::process::id()))
}

fn big_picture_active(app: &AppHandle) -> bool {
    app.try_state::<crate::big_picture::BigPictureState>()
        .map(|state| state.is_active())
        .unwrap_or(false)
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

/// Aplica visibilidade + captura + leitura para a configuração atual.
pub fn apply_config(app: &AppHandle, config: &HudConfig) {
    let desired = overlay_should_be_visible(config.visible, big_picture_active(app));
    if let Some(capture) = app.try_state::<HudCaptureService>() {
        capture.set_active(desired);
    }
    if desired {
        if let Err(err) = show_overlay(app, config) {
            logger::warn("hud", &format!("falha ao mostrar sobreposição: {err}"));
        }
    } else {
        destroy_overlay(app);
    }
}

/// Relê a configuração persistida e reconcilia a janela (usado pelo Big
/// Picture e por transições explícitas de estado).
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
                let mut value = serde_json::to_value(&current)
                    .unwrap_or_else(|_| Value::Object(Default::default()));
                if let Value::Object(map) = &mut value {
                    map.insert("visible".to_owned(), Value::Bool(!current.visible));
                }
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
                        let config = store.snapshot().hud;
                        let desired =
                            overlay_should_be_visible(config.visible, big_picture_active(&app));
                        if let Some(capture) = app.try_state::<HudCaptureService>() {
                            capture.set_active(desired);
                        }
                        if desired {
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
