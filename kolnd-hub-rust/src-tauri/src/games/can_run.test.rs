//! Testes co-localizados de `can_run` (avaliação pura, catálogo, parse).

use super::*;
use crate::store_schema::{GameOrigin, StoredGame};

fn hardware_ok() -> HardwareInfo {
    HardwareInfo {
        cpu_name: Some("CPU Teste".to_owned()),
        cpu_cores: Some(8),
        cpu_ghz: Some(4.2),
        gpu_name: Some("NVIDIA GeForce RTX 4060".to_owned()),
        gpu_vram_mb: Some(8192),
        ram_mb: Some(32768),
    }
}

fn hardware_unknown() -> HardwareInfo {
    HardwareInfo::default()
}

fn game_named(name: &str) -> StoredGame {
    StoredGame {
        id: "g1".to_owned(),
        name: name.to_owned(),
        exe_path: r"C:\Games\g1\game.exe".to_owned(),
        icon_path: None,
        icon_sha: None,
        icon_ext: None,
        icon_origin: None,
        origin: GameOrigin::Custom,
        steam_app_id: None,
        added_at: "2026-01-01T00:00:00.000Z".to_owned(),
        favorite: None,
        collections: None,
        playtime_seconds: None,
        playtime_days: None,
        last_played_at: None,
        cover_path: None,
    }
}

#[test]
fn requirement_set_vazio_e_detectado() {
    assert!(RequirementSet::default().is_empty());
    let set = RequirementSet {
        ram_mb: Some(4096),
        ..Default::default()
    };
    assert!(!set.is_empty());
}

#[test]
fn evaluate_requirement_set_classifica_pass_fail_unknown() {
    let set = RequirementSet {
        cpu_cores: Some(4),
        cpu_ghz: Some(3.0),
        ram_mb: Some(8192),
        gpu_vram_mb: Some(2048),
        gpu_name_contains: Some("rtx".to_owned()),
    };
    let checks = evaluate_requirement_set(&set, &hardware_ok());
    assert_eq!(checks.len(), 5);
    assert!(checks.iter().all(|check| check.status == CheckStatus::Pass));
    assert_eq!(checks[0].field, "cpuCores");
    assert_eq!(checks[0].required, "4 núcleos");
    assert_eq!(checks[0].detected, "8 núcleos");
    assert_eq!(checks[1].required, "3 GHz");
    assert_eq!(checks[2].label, "Memória RAM");
    assert_eq!(checks[4].required, "contém: rtx");

    let too_high = RequirementSet {
        cpu_cores: Some(16),
        cpu_ghz: Some(5.0),
        ram_mb: Some(65536),
        gpu_vram_mb: Some(16384),
        gpu_name_contains: Some("amd".to_owned()),
    };
    let checks = evaluate_requirement_set(&too_high, &hardware_ok());
    assert!(checks.iter().all(|check| check.status == CheckStatus::Fail));

    let unknown = evaluate_requirement_set(&set, &hardware_unknown());
    assert!(unknown
        .iter()
        .all(|check| check.status == CheckStatus::Unknown));
    assert!(unknown
        .iter()
        .all(|check| check.detected == "Não detectado"));
}

#[test]
fn evaluate_requirement_set_aceita_limiar_exato_e_ignora_gpu_vazia() {
    let set = RequirementSet {
        cpu_cores: Some(8),
        cpu_ghz: Some(4.2),
        ram_mb: Some(32768),
        gpu_vram_mb: Some(8192),
        gpu_name_contains: Some("   ".to_owned()),
    };
    let checks = evaluate_requirement_set(&set, &hardware_ok());
    assert_eq!(checks.len(), 4);
    assert!(checks.iter().all(|check| check.status == CheckStatus::Pass));
}

#[test]
fn evaluate_can_run_vereditos_principais() {
    let requirements = GameRequirements {
        minimum: RequirementSet {
            cpu_cores: Some(4),
            ram_mb: Some(8192),
            ..Default::default()
        },
        recommended: Some(RequirementSet {
            cpu_cores: Some(8),
            ram_mb: Some(16384),
            ..Default::default()
        }),
        notes: None,
    };
    let (verdict, summary, minimum_checks, recommended_checks) =
        evaluate_can_run(&requirements, &hardware_ok());
    assert_eq!(verdict, CanRunVerdict::Recommended);
    assert!(summary.contains("recomendados"));
    assert_eq!(minimum_checks.len(), 2);
    assert_eq!(recommended_checks.len(), 2);
}

#[test]
fn evaluate_can_run_minimo_quando_recomendado_falha_ou_e_incerto() {
    let requirements = GameRequirements {
        minimum: RequirementSet {
            ram_mb: Some(4096),
            ..Default::default()
        },
        recommended: Some(RequirementSet {
            ram_mb: Some(65536),
            ..Default::default()
        }),
        notes: None,
    };
    let (verdict, summary, _, _) = evaluate_can_run(&requirements, &hardware_ok());
    assert_eq!(verdict, CanRunVerdict::Minimum);
    assert!(summary.contains("mínimos"));

    let mut hardware = hardware_ok();
    hardware.cpu_cores = None;
    let requirements = GameRequirements {
        minimum: RequirementSet {
            ram_mb: Some(4096),
            ..Default::default()
        },
        recommended: Some(RequirementSet {
            cpu_cores: Some(4),
            ..Default::default()
        }),
        notes: None,
    };
    let (verdict, _, _, _) = evaluate_can_run(&requirements, &hardware);
    assert_eq!(verdict, CanRunVerdict::Minimum);
}

#[test]
fn evaluate_can_run_unsupported_e_unknown() {
    let requirements = GameRequirements {
        minimum: RequirementSet {
            ram_mb: Some(65536),
            ..Default::default()
        },
        recommended: None,
        notes: None,
    };
    let (verdict, summary, _, _) = evaluate_can_run(&requirements, &hardware_ok());
    assert_eq!(verdict, CanRunVerdict::Unsupported);
    assert!(summary.contains("não atende"));

    let empty = GameRequirements::default();
    let (verdict, _, _, _) = evaluate_can_run(&empty, &hardware_ok());
    assert_eq!(verdict, CanRunVerdict::Unknown);

    let unknown_hw = evaluate_can_run(&requirements, &hardware_unknown()).0;
    assert_eq!(unknown_hw, CanRunVerdict::Unknown);
}

#[test]
fn catalogo_local_reconhece_jogos_conhecidos() {
    let minecraft = catalog_requirements("Minecraft Launcher").expect("minecraft");
    assert_eq!(minecraft.minimum.ram_mb, Some(4096));
    let cs2 = catalog_requirements("Counter-Strike 2").expect("cs2");
    assert!(cs2.recommended.is_some());
    let gta = catalog_requirements("Grand Theft Auto V").expect("gta");
    assert_eq!(gta.minimum.gpu_vram_mb, Some(2048));
    assert_eq!(catalog_requirements("Jogo Desconhecido"), None);
}

#[test]
fn requisitos_genericos_e_resolucao_por_prioridade() {
    let generic = generic_requirements();
    assert!(!generic.minimum.is_empty());
    assert!(generic.recommended.is_some());

    let game = game_named("Minecraft");
    let (found, source) = resolve_requirements(&game, None);
    assert_eq!(source, RequirementSource::Catalog);
    assert_eq!(found.minimum.ram_mb, Some(4096));

    let unknown_game = game_named("Jogo Qualquer");
    let (found, source) = resolve_requirements(&unknown_game, None);
    assert_eq!(source, RequirementSource::Generic);
    assert_eq!(found, generic);

    let custom = GameRequirements {
        minimum: RequirementSet {
            ram_mb: Some(1024),
            ..Default::default()
        },
        recommended: None,
        notes: Some("Custom".to_owned()),
    };
    let (found, source) = resolve_requirements(&game, Some(custom.clone()));
    assert_eq!(source, RequirementSource::Custom);
    assert_eq!(found, custom);
}

#[test]
fn build_can_run_result_serializa_em_camel_case() {
    let requirements = GameRequirements {
        minimum: RequirementSet {
            ram_mb: Some(4096),
            ..Default::default()
        },
        recommended: None,
        notes: None,
    };
    let result = build_can_run_result(requirements, RequirementSource::Catalog, hardware_ok());
    let value = serde_json::to_value(&result).expect("serializar");
    assert_eq!(value["verdict"], "minimum");
    assert_eq!(value["source"], "catalog");
    assert_eq!(value["summary"], "Seu PC atende aos requisitos mínimos.");
    assert_eq!(value["hardware"]["ramMb"], 32768);
    assert_eq!(value["requirements"]["minimum"]["ramMb"], 4096);
    assert_eq!(value["minimumChecks"][0]["status"], "pass");
    assert_eq!(value["minimumChecks"][0]["field"], "ramMb");
    assert!(value["recommendedChecks"]
        .as_array()
        .is_some_and(Vec::is_empty));
}

#[test]
fn parse_registry_u64_aceita_hex_e_decimal() {
    assert_eq!(parse_registry_u64("0x1000"), Some(4096));
    assert_eq!(parse_registry_u64("0X10"), Some(16));
    assert_eq!(parse_registry_u64(" 4096 "), Some(4096));
    assert_eq!(parse_registry_u64(""), None);
    assert_eq!(parse_registry_u64("abc"), None);
    assert_eq!(parse_registry_u64("0xZZ"), None);
}

fn hardware_compat() -> HardwareInfo {
    HardwareInfo {
        cpu_name: Some("AMD Ryzen 7 5700X 8-Core Processor".to_owned()),
        cpu_cores: Some(8),
        cpu_ghz: Some(3.4),
        gpu_name: Some("NVIDIA GeForce RTX 4060".to_owned()),
        gpu_vram_mb: Some(8192),
        ram_mb: Some(32768),
    }
}

#[test]
fn catalogo_local_cobre_a_base_do_electron() {
    for game in &compatibilidade::JOGOS_REQUISITOS {
        let requirements =
            catalog_requirements(game.nome).unwrap_or_else(|| panic!("catálogo sem {}", game.nome));
        assert_eq!(
            requirements.minimum.ram_mb,
            Some((game.minimo.ram_gb * 1024.0).round() as u64)
        );
        assert_eq!(
            requirements.minimum.gpu_vram_mb,
            Some((game.minimo.gpu.vram_gb * 1024.0).round() as u64)
        );
        assert!(requirements.recommended.is_some());
    }
    assert!(catalog_requirements("Minecraft Launcher").is_some());
    assert_eq!(
        catalog_requirements("Minecraft Launcher").and_then(|req| req.minimum.ram_mb),
        Some(4096)
    );
}

#[test]
fn build_catalog_can_run_inclui_compatibilidade_por_tiers() {
    let game = compatibilidade::find_catalog_game_for_title("Cyberpunk 2077").expect("cyberpunk");
    let result = build_catalog_can_run(game, &hardware_compat(), Some(200.0));
    assert_eq!(result.source, RequirementSource::Catalog);
    let compatibility = result.compatibility.as_ref().expect("compatibilidade");
    assert_eq!(
        compatibility.level,
        compatibilidade::CompatibilityLevel::Minimo
    );
    assert_eq!(
        compatibility.bottleneck,
        Some(compatibilidade::CompatibilityComponentId::Gpu)
    );
    assert_eq!(compatibility.components.len(), 5);
    assert_eq!(compatibility.components[0].min, "Tier 5 · 4 núcleos");
    assert_eq!(compatibility.components[0].meets_min, Some(true));
    assert_eq!(compatibility.components[1].meets_recommended, Some(false));
    assert_eq!(compatibility.components[4].actual, "200 GB");
    assert_eq!(result.minimum_checks.len(), 3);
    let value = serde_json::to_value(&result).expect("serializar");
    assert_eq!(value["compatibility"]["level"], "minimo");
    assert_eq!(value["compatibility"]["bottleneck"], "gpu");
    assert_eq!(value["compatibility"]["components"][0]["id"], "cpu");
    assert_eq!(value["source"], "catalog");
}

#[test]
fn build_generic_e_no_data_can_run() {
    let generic = build_generic_can_run(&hardware_compat(), Some(200.0));
    assert_eq!(generic.source, RequirementSource::Generic);
    assert!(generic.compatibility.is_some());
    assert_eq!(generic.verdict, CanRunVerdict::Recommended);

    let no_data = build_no_data_can_run(&hardware_compat());
    assert_eq!(no_data.verdict, CanRunVerdict::Unknown);
    assert_eq!(no_data.source, RequirementSource::None);
    assert!(no_data.summary.contains("Sem dados"));
    assert!(no_data.minimum_checks.is_empty());
    assert!(no_data.recommended_checks.is_empty());
    assert!(no_data.compatibility.is_none());
    let value = serde_json::to_value(&no_data).expect("serializar");
    assert_eq!(value["source"], "none");
    assert!(value.get("compatibility").is_none());
}

#[test]
fn armazenamento_em_gb_e_deteccao_best_effort() {
    assert_eq!(bytes_to_gb(2 * 1024 * 1024 * 1024), 2.0);
    assert_eq!(bytes_to_gb(0), 0.0);
    if let Some(free) = detect_storage_free_gb() {
        assert!(free >= 0.0);
    }
}
