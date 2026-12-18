use super::*;
use crate::hud::{reading_with_reason, HudFpsReading};
use crate::store_schema::{HudConfig, HudScale};
use crate::system::hwmon::HudMetrics;

fn metrics() -> HudMetrics {
    HudMetrics {
        cpu_usage_percent: Some(12.5),
        cpu_model: Some("Ryzen".to_owned()),
        ram_used_percent: 40.0,
        ram_used_bytes: 8 * 1024 * 1024 * 1024,
        ram_total_bytes: 16 * 1024 * 1024 * 1024,
        gpu_model: Some("RTX 5060 Ti".to_owned()),
        gpu_usage_percent: Some(30.0),
        gpu_vram_used_mb: Some(1024),
        gpu_vram_total_mb: Some(8151),
    }
}

#[test]
fn altura_cresce_com_itens_visiveis_e_escala() {
    let mut compact = HudConfig {
        visible: true,
        width: 340,
        scale: HudScale::Compacta,
        background_opacity: 45,
        shortcut: Some("Control+Alt+K".to_owned()),
        ..Default::default()
    };
    for flag in [
        &mut compact.items.cpu_model,
        &mut compact.items.cpu_usage,
        &mut compact.items.gpu_model,
        &mut compact.items.gpu_usage,
        &mut compact.items.gpu_vram,
        &mut compact.items.ram_usage,
        &mut compact.items.ram_percent,
        &mut compact.items.updated,
    ] {
        *flag = false;
    }
    let minimal = overlay_height_for(&compact);
    assert!(minimal >= 86.0);
    compact.items.ram_usage = true;
    compact.items.gpu_usage = true;
    let with_metrics = overlay_height_for(&compact);
    assert!(with_metrics > minimal);
    compact.scale = HudScale::Grande;
    assert!(overlay_height_for(&compact) > with_metrics);
    assert!(overlay_height(&HudScale::Compacta) < overlay_height(&HudScale::Normal));
    assert!(overlay_height(&HudScale::Normal) < overlay_height(&HudScale::Grande));
    assert!(overlay_height_for(&HudConfig::default()) <= 640.0);
}

#[test]
fn visibilidade_exige_config_verdadeira_e_sem_big_picture() {
    assert!(overlay_should_be_visible(true, false));
    assert!(!overlay_should_be_visible(false, false));
    assert!(!overlay_should_be_visible(true, true));
    assert!(!overlay_should_be_visible(false, true));
}

#[test]
fn payload_leva_leitura_metricas_itens_e_config() {
    let config = HudConfig {
        visible: true,
        width: 340,
        scale: HudScale::Grande,
        background_opacity: 45,
        shortcut: Some("Control+Alt+K".to_owned()),
        ..Default::default()
    };
    let reading = HudFpsReading {
        state: "live".to_owned(),
        fps: Some(120.0),
        frametime_ms: Some(8.33),
        process_name: Some("Jogo".to_owned()),
        reason: None,
    };
    let payload = overlay_payload(&config, &reading, &metrics());
    assert_eq!(payload["reading"]["state"], "live");
    assert_eq!(payload["reading"]["fps"], 120.0);
    assert_eq!(payload["reading"]["processName"], "Jogo");
    assert_eq!(payload["metrics"]["cpuUsagePercent"], 12.5);
    assert_eq!(payload["metrics"]["gpuUsagePercent"], 30.0);
    assert_eq!(payload["metrics"]["gpuModel"], "RTX 5060 Ti");
    assert_eq!(payload["config"]["width"], 340);
    assert_eq!(payload["config"]["scale"], "grande");
    assert_eq!(payload["config"]["backgroundOpacity"], 45);
    assert_eq!(payload["config"]["shortcut"], "Control+Alt+K");
    assert_eq!(payload["config"]["visible"], true);
    assert_eq!(payload["config"]["items"]["fps"], true);
    assert_eq!(payload["config"]["items"]["frametime"], true);
    assert_eq!(payload["config"]["items"]["process"], true);
    assert!(payload["updatedAt"]
        .as_str()
        .is_some_and(|v| v.ends_with('Z')));
}

#[test]
fn payload_neutro_nao_carrega_numero() {
    let config = HudConfig::default();
    let reading = reading_with_reason("not-activated", Some("not-activated"));
    let payload = overlay_payload(&config, &reading, &metrics());
    assert_eq!(payload["reading"]["state"], "not-activated");
    assert!(payload["reading"]["fps"].is_null());
    assert_eq!(payload["reading"]["reason"], "not-activated");
}
