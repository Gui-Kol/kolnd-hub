use super::*;
use crate::hud::{reading_with_reason, HudFpsReading};
use crate::store_schema::{HudCategories, HudConfig, HudItems, HudScale};
use crate::system::hwmon::HudMetrics;

fn metrics() -> HudMetrics {
    HudMetrics {
        cpu_usage_percent: Some(12.5),
        cpu_model: Some("Ryzen".to_owned()),
        cpu_clock_mhz: Some(3600.0),
        cpu_temp_c: Some(55.0),
        cpu_voltage_v: Some(1.1),
        cpu_power_w: None,
        ram_used_percent: 40.0,
        ram_used_bytes: 8 * 1024 * 1024 * 1024,
        ram_total_bytes: 16 * 1024 * 1024 * 1024,
        ram_clock_mhz: Some(3200.0),
        ram_voltage_v: Some(1.35),
        gpu_model: Some("RTX 5060 Ti".to_owned()),
        gpu_usage_percent: Some(30.0),
        gpu_clock_mhz: Some(2775.0),
        gpu_temp_c: Some(60.0),
        gpu_power_w: Some(120.0),
        gpu_vram_used_mb: Some(1024),
        gpu_vram_total_mb: Some(8151),
        gpu_mem_clock_mhz: Some(14000.0),
        gpu_fan_percent: Some(45.0),
        gpu_fan_rpm: Some(1500),
        energy_total_w: None,
        energy_cpu_w: None,
        energy_gpu_w: Some(120.0),
        energy_platform_w: None,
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
    assert!(overlay_height_for(&HudConfig::default()) <= HUD_MAX_HEIGHT);
}

#[test]
fn altura_inclui_frametime_1pct_low_e_sparkline_sem_cortar() {
    let config = HudConfig {
        scale: HudScale::Compacta,
        ..Default::default()
    };
    let height = overlay_height_for(&config);
    // Faixa FPS (base + extras) + 16 linhas de métricas padrão + 2 gaps de 4.
    let expected = 18.0 + HUD_FPS_STRIP_BASE_HEIGHT + HUD_FPS_EXTRA_HEIGHT + 16.0 * 20.0 + 4.0;
    assert_eq!(HUD_FPS_STRIP_BASE_HEIGHT, 54.0);
    assert_eq!(HUD_FPS_EXTRA_HEIGHT, 56.0);
    assert_eq!(height, expected);

    // Com todos os itens na escala grande as linhas novas continuam dentro
    // do teto de altura (sem cortar rodapé nem sparkline).
    let mut all = config.clone();
    all.scale = HudScale::Grande;
    all.items.ram_percent = true;
    all.items.ram_clock = true;
    all.items.ram_voltage = true;
    all.items.energy_cpu = true;
    all.items.energy_gpu = true;
    all.items.energy_platform = true;
    all.items.updated = true;
    all.categories.footer = true;
    let height_all = overlay_height_for(&all);
    let raw_all =
        18.0 + HUD_FPS_STRIP_BASE_HEIGHT + HUD_FPS_EXTRA_HEIGHT + 22.0 * 23.0 + 18.0 + 8.0 + 10.0;
    assert_eq!(height_all, raw_all);
    assert!(height_all <= HUD_MAX_HEIGHT);
}

#[test]
fn visibilidade_exige_config_verdadeira() {
    assert!(overlay_should_be_visible(true));
    assert!(!overlay_should_be_visible(false));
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
    assert_eq!(payload["config"]["categories"]["fps"], true);
    assert_eq!(payload["config"]["categories"]["footer"], true);
    assert_eq!(payload["metrics"]["cpuClockMhz"], 3600.0);
    assert_eq!(payload["metrics"]["gpuMemClockMhz"], 14000.0);
    assert_eq!(payload["metrics"]["energyGpuW"], 120.0);
    assert!(payload["metrics"]["energyTotalW"].is_null());
    assert!(payload["updatedAt"]
        .as_str()
        .is_some_and(|v| v.ends_with('Z')));
}

#[test]
fn altura_considera_todos_os_itens_e_categorias_efetivas() {
    let base = HudConfig {
        scale: HudScale::Compacta,
        ..Default::default()
    };
    // Defaults: fps + 3 fps strip, cpu 6, gpu 8, ram 1, energy 1.
    assert_eq!(visible_metric_rows(&base.items, &base.categories), 16);
    assert!(fps_strip_visible(&base.items, &base.categories));
    assert!(!footer_visible(&base.items, &base.categories));

    let height_default = overlay_height_for(&base);

    // Ligar todos os itens aumenta a altura (sem cortar linhas).
    let mut all = base.clone();
    all.items.ram_percent = true;
    all.items.ram_clock = true;
    all.items.ram_voltage = true;
    all.items.energy_cpu = true;
    all.items.energy_gpu = true;
    all.items.energy_platform = true;
    all.items.updated = true;
    all.categories.footer = true;
    assert_eq!(visible_metric_rows(&all.items, &all.categories), 22);
    assert!(footer_visible(&all.items, &all.categories));
    let height_all = overlay_height_for(&all);
    assert!(height_all > height_default);
    assert!(height_all <= HUD_MAX_HEIGHT);
    let mut all_grande = all.clone();
    all_grande.scale = HudScale::Grande;
    let height_grande = overlay_height_for(&all_grande);
    assert!(height_grande > height_all);
    assert!(height_grande <= HUD_MAX_HEIGHT);

    // Desligar uma categoria zera apenas as linhas dela, preservando itens.
    let mut cpu_off = all.clone();
    cpu_off.categories.cpu = false;
    assert_eq!(visible_metric_rows(&cpu_off.items, &cpu_off.categories), 16);
    assert!(cpu_off.items.cpu_model);
    assert!(overlay_height_for(&cpu_off) < height_all);

    // FPS é obrigatório: categoria desligada é forçada de volta para ligada
    // (a faixa continua visível e a altura não encolhe por causa do FPS).
    let mut fps_off = all.clone();
    fps_off.categories.fps = false;
    assert!(!fps_strip_visible(&fps_off.items, &fps_off.categories));
    assert_eq!(overlay_height_for(&fps_off), height_all);
    let effective = effective_hud_config(&fps_off);
    assert!(effective.categories.fps);
    assert!(fps_strip_visible(&effective.items, &effective.categories));

    // Rodapé: categoria ou item desligado oculta.
    let mut footer_item_off = all.clone();
    footer_item_off.items.updated = false;
    assert!(!footer_visible(
        &footer_item_off.items,
        &footer_item_off.categories
    ));
    let mut footer_cat_off = all.clone();
    footer_cat_off.categories.footer = false;
    assert!(!footer_visible(
        &footer_cat_off.items,
        &footer_cat_off.categories
    ));

    // Todas as categorias desligadas: só o piso mínimo.
    let mut none = all;
    none.categories = HudCategories {
        fps: false,
        cpu: false,
        gpu: false,
        ram: false,
        energy: false,
        footer: false,
    };
    assert_eq!(visible_metric_rows(&none.items, &none.categories), 0);
    // FPS obrigatório mantém a faixa (base + extras) mesmo sem métricas.
    assert_eq!(
        overlay_height_for(&none),
        18.0 + HUD_FPS_STRIP_BASE_HEIGHT + HUD_FPS_EXTRA_HEIGHT
    );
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

#[test]
fn fps_obrigatorio_e_forcado_em_config_efetiva_e_payload() {
    let mut config = HudConfig {
        visible: true,
        items: HudItems {
            fps: false,
            frametime: false,
            process: true,
            cpu_usage: false,
            ..HudItems::default()
        },
        categories: HudCategories {
            fps: false,
            gpu: false,
            ..HudCategories::default()
        },
        ..Default::default()
    };
    assert!(enforce_mandatory_fps(&mut config));
    assert!(config.items.fps);
    assert!(config.categories.fps);
    // Demais preferências preservadas.
    assert!(!config.items.frametime);
    assert!(config.items.process);
    assert!(!config.items.cpu_usage);
    assert!(!config.categories.gpu);
    assert!(!enforce_mandatory_fps(&mut config));

    let mut legacy = HudConfig {
        items: HudItems {
            fps: false,
            ..HudItems::default()
        },
        categories: HudCategories {
            fps: false,
            ..HudCategories::default()
        },
        ..Default::default()
    };
    legacy.items.cpu_usage = false;
    let payload = overlay_payload(
        &legacy,
        &reading_with_reason("not-activated", Some("not-activated")),
        &metrics(),
    );
    assert_eq!(payload["config"]["items"]["fps"], true);
    assert_eq!(payload["config"]["categories"]["fps"], true);
    assert_eq!(payload["config"]["items"]["cpu.usage"], false);
    assert!(overlay_height_for(&legacy) > 86.0);
}

#[test]
fn atalho_forca_fps_ligado_ao_mostrar_e_preserva_resto() {
    let current = HudConfig {
        visible: false,
        items: HudItems {
            fps: false,
            frametime: false,
            process: true,
            gpu_usage: false,
            ..HudItems::default()
        },
        categories: HudCategories {
            fps: false,
            ram: false,
            ..HudCategories::default()
        },
        ..Default::default()
    };
    let value = toggle_visibility_value(&current);
    assert_eq!(value["visible"], true);
    assert_eq!(value["items"]["fps"], true);
    assert_eq!(value["categories"]["fps"], true);
    assert_eq!(value["items"]["frametime"], false);
    assert_eq!(value["items"]["process"], true);
    assert_eq!(value["items"]["gpu.usage"], false);
    assert_eq!(value["categories"]["ram"], false);
    assert_eq!(value["categories"]["cpu"], true);

    // Oculta normalmente sem reescrever preferências.
    let visible = HudConfig {
        visible: true,
        items: HudItems {
            fps: true,
            frametime: false,
            ..HudItems::default()
        },
        ..Default::default()
    };
    let hidden = toggle_visibility_value(&visible);
    assert_eq!(hidden["visible"], false);
    assert_eq!(hidden["items"]["fps"], true);
    assert_eq!(hidden["items"]["frametime"], false);
}

#[test]
fn auto_ativacao_dispara_uma_unica_vez_por_gate() {
    let gate = AutoActivationGate::new();
    assert!(gate.claim());
    assert!(!gate.claim());
    assert!(!gate.claim());

    let gate = std::sync::Arc::new(AutoActivationGate::new());
    let mut handles = Vec::new();
    for _ in 0..8 {
        let gate = std::sync::Arc::clone(&gate);
        handles.push(std::thread::spawn(move || gate.claim()));
    }
    let claimed = handles
        .into_iter()
        .filter_map(|handle| handle.join().ok())
        .filter(|claimed| *claimed)
        .count();
    assert_eq!(claimed, 1);
}
