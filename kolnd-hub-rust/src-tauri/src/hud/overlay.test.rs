use super::*;
use crate::hud::{reading_with_reason, HudFpsReading};
use crate::store_schema::{HudConfig, HudScale};

#[test]
fn altura_muda_com_a_escala_sem_inverter() {
    assert!(overlay_height(&HudScale::Compacta) < overlay_height(&HudScale::Normal));
    assert!(overlay_height(&HudScale::Normal) < overlay_height(&HudScale::Grande));
    assert!(overlay_height(&HudScale::Compacta) >= 90.0);
}

#[test]
fn payload_leva_leitura_e_configuracao_do_store() {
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
    let payload = overlay_payload(&config, &reading);
    assert_eq!(payload["reading"]["state"], "live");
    assert_eq!(payload["reading"]["fps"], 120.0);
    assert_eq!(payload["reading"]["processName"], "Jogo");
    assert_eq!(payload["config"]["width"], 340);
    assert_eq!(payload["config"]["scale"], "grande");
    assert_eq!(payload["config"]["backgroundOpacity"], 45);
    assert_eq!(payload["config"]["shortcut"], "Control+Alt+K");
    assert_eq!(payload["config"]["visible"], true);
    assert!(payload["updatedAt"]
        .as_str()
        .is_some_and(|v| v.ends_with('Z')));
}

#[test]
fn payload_neutro_nao_carrega_numero() {
    let config = HudConfig::default();
    let reading = reading_with_reason("not-activated", Some("not-activated"));
    let payload = overlay_payload(&config, &reading);
    assert_eq!(payload["reading"]["state"], "not-activated");
    assert!(payload["reading"]["fps"].is_null());
    assert_eq!(payload["reading"]["reason"], "not-activated");
}
