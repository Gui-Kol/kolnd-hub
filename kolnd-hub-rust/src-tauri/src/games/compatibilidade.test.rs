//! Testes co-localizados de `compatibilidade` (base local, tiers, avaliação).

use super::*;
use std::collections::HashSet;

fn hardware_ok() -> CompatibilidadeHardware {
    CompatibilidadeHardware {
        cpu_model: Some("AMD Ryzen 7 5700X 8-Core Processor".to_owned()),
        cpu_cores: Some(16),
        gpu_model: Some("NVIDIA GeForce RTX 5060 Ti".to_owned()),
        vram_gb: Some(8.0),
        ram_gb: Some(24.0),
        storage_gb: Some(200.0),
    }
}

fn hardware_low() -> CompatibilidadeHardware {
    CompatibilidadeHardware {
        cpu_model: Some("Intel Celeron N4020".to_owned()),
        cpu_cores: Some(2),
        gpu_model: Some("Intel UHD Graphics 600".to_owned()),
        vram_gb: Some(1.0),
        ram_gb: Some(4.0),
        storage_gb: Some(5.0),
    }
}

fn game_by_id(id: &str) -> &'static JogoRequisitos {
    JOGOS_REQUISITOS
        .iter()
        .find(|game| game.id == id)
        .expect("jogo do catálogo")
}

fn component(
    result: &CompatibilityResult,
    id: CompatibilityComponentId,
) -> &CompatibilityComponent {
    result
        .components
        .iter()
        .find(|item| item.id == id)
        .expect("componente")
}

#[test]
fn base_local_espelha_electron_com_ids_unicos_e_ordem_valida() {
    assert_eq!(DB_VERSION, 1);
    assert_eq!(JOGOS_REQUISITOS.len(), 22);
    let mut ids = HashSet::new();
    for game in &JOGOS_REQUISITOS {
        assert!(ids.insert(game.id), "id duplicado: {}", game.id);
        assert!(!game.nome.trim().is_empty());
        for req in [game.minimo, game.recomendado] {
            assert!((1..=10).contains(&req.cpu.tier));
            assert!(req.cpu.cores > 0);
            assert!((1..=10).contains(&req.gpu.tier));
            assert!(req.gpu.vram_gb > 0.0);
            assert!(req.ram_gb > 0.0);
            assert!(req.storage_gb > 0.0);
        }
        assert!(game.minimo.cpu.tier <= game.recomendado.cpu.tier);
        assert!(game.minimo.cpu.cores <= game.recomendado.cpu.cores);
        assert!(game.minimo.gpu.tier <= game.recomendado.gpu.tier);
        assert!(game.minimo.gpu.vram_gb <= game.recomendado.gpu.vram_gb);
        assert!(game.minimo.ram_gb <= game.recomendado.ram_gb);
        assert!(game.minimo.storage_gb <= game.recomendado.storage_gb);
    }
    let names = catalog_names();
    assert_eq!(names.len(), 22);
    assert!(names.contains(&"Cyberpunk 2077"));
    assert!(AVISO_REQUISITOS.contains("indicativos"));
    assert!(AVISO_REQUISITOS.contains("Não substituem"));
}

#[test]
fn normalizacao_remove_acentos_pontuacao_e_caixa() {
    assert_eq!(normalize_game_name("  Ação  "), "acao");
    assert_eq!(normalize_game_name("ÁÉÍÓÚ ÇÑ"), "aeiou cn");
    assert_eq!(normalize_game_name("Baldur's Gate 3"), "baldur s gate 3");
    assert_eq!(normalize_game_name("Tom Clancy's™"), "tom clancy s");
    assert_eq!(normalize_game_name("!!! ???"), "");
}

#[test]
fn match_games_prioriza_nome_exato_alias_e_contem() {
    let cyberpunk = match_games("Cyberpunk 2077");
    assert_eq!(
        cyberpunk.first().map(|game| game.id),
        Some("cyberpunk-2077")
    );
    let rdr2 = match_games("RDR2");
    assert_eq!(
        rdr2.first().map(|game| game.id),
        Some("red-dead-redemption-2")
    );
    let gta = match_games("GTA 5");
    assert_eq!(gta.first().map(|game| game.id), Some("grand-theft-auto-v"));
    assert!(match_games("").is_empty());
    assert!(match_games("jogo inexistente xyz").is_empty());
    assert!(match_games("Mine")
        .first()
        .is_some_and(|game| game.id == "minecraft"));
    // "fort" não deve virar "fortnite" por 1 letra: "fort" está contido em "fortnite".
    assert!(match_games("fort").len() <= 3);
}

#[test]
fn find_catalog_game_for_title_aceita_titulo_da_biblioteca() {
    assert_eq!(
        find_catalog_game_for_title("Minecraft Launcher").map(|game| game.id),
        Some("minecraft")
    );
    assert_eq!(
        find_catalog_game_for_title("Counter-Strike 2").map(|game| game.id),
        Some("counter-strike-2")
    );
    assert_eq!(
        find_catalog_game_for_title("Grand Theft Auto V Enhanced").map(|game| game.id),
        Some("grand-theft-auto-v")
    );
    assert_eq!(
        find_catalog_game_for_title("Baldurs Gate 3").map(|game| game.id),
        Some("baldurs-gate-3")
    );
    assert_eq!(find_catalog_game_for_title("Dying Light"), None);
    assert_eq!(find_catalog_game_for_title("   "), None);
}

#[test]
fn gpu_tier_reconhece_modelos_e_devolve_none_para_desconhecido() {
    assert_eq!(gpu_tier(Some("NVIDIA GeForce RTX 5060 Ti")), Some(7));
    assert_eq!(gpu_tier(Some("NVIDIA GeForce RTX 4060")), Some(6));
    assert_eq!(gpu_tier(Some("Intel Arc A770 Graphics")), Some(6));
    assert_eq!(gpu_tier(Some("AMD Radeon RX 6600")), Some(5));
    assert_eq!(gpu_tier(Some("Intel(R) UHD Graphics 620")), Some(1));
    assert_eq!(gpu_tier(Some("GT 1030")), Some(1));
    assert_eq!(gpu_tier(Some("GPU Desconhecida XYZ")), None);
    assert_eq!(gpu_tier(None), None);
    assert_eq!(gpu_tier(Some("  ")), None);
}

#[test]
fn cpu_tier_reconhece_intel_ryzen_e_refina_por_nucleos() {
    assert_eq!(cpu_tier(Some("Intel Core i5-12400"), Some(6)), Some(6));
    assert_eq!(cpu_tier(Some("Intel Core i9-9900K"), Some(8)), Some(8));
    assert_eq!(cpu_tier(Some("Intel Core i7-8700"), Some(6)), Some(7));
    assert_eq!(
        cpu_tier(Some("AMD Ryzen 7 5700X 8-Core Processor"), Some(16)),
        Some(9)
    );
    assert_eq!(cpu_tier(Some("AMD Ryzen 5 5600X"), Some(6)), Some(6));
    assert_eq!(cpu_tier(Some("AMD Ryzen 3 3200G"), Some(4)), Some(4));
    assert_eq!(cpu_tier(Some("AMD FX 8350"), Some(8)), Some(3));
    assert_eq!(cpu_tier(Some("Intel Core i7"), Some(4)), Some(8));
    assert_eq!(cpu_tier(Some("Intel Celeron N4020"), Some(2)), Some(1));
    // 16+ núcleos sobem um tier apenas quando cabe folga.
    assert_eq!(cpu_tier(Some("Intel Core i5-12400"), Some(16)), Some(7));
    assert_eq!(cpu_tier(Some("AMD Ryzen 9 5900X"), Some(24)), Some(9));
    assert_eq!(cpu_tier(Some("CPU Teste"), Some(8)), None);
    assert_eq!(cpu_tier(None, Some(8)), None);
}

#[test]
fn evaluate_ultra_recomendado_minimo_e_nao_roda() {
    // League of Legends: PC com folga -> ultra.
    let league = evaluate_compatibility(game_by_id("league-of-legends"), &hardware_ok());
    assert_eq!(league.level, CompatibilityLevel::Ultra);
    assert_eq!(league.preset, "1440p/4K alto");
    assert!(!league.indeterminate);
    assert_eq!(league.confidence, CompatibilityConfidence::Alta);
    assert_eq!(league.bottleneck, Some(CompatibilityComponentId::Cpu));
    assert!(league
        .components
        .iter()
        .all(|item| item.meets_recommended == Some(true)));

    // Cyberpunk: GPU fica abaixo do recomendado -> mínimo com gargalo na GPU.
    let cyberpunk = evaluate_compatibility(game_by_id("cyberpunk-2077"), &hardware_ok());
    assert_eq!(cyberpunk.level, CompatibilityLevel::Minimo);
    assert_eq!(cyberpunk.preset, "720p baixo");
    assert_eq!(cyberpunk.bottleneck, Some(CompatibilityComponentId::Gpu));
    let gpu = component(&cyberpunk, CompatibilityComponentId::Gpu);
    assert_eq!(gpu.min, "Tier 5");
    assert_eq!(gpu.recommended, "Tier 8");
    assert!(gpu.actual.contains("RTX 5060 Ti"));
    assert!(gpu.actual.contains("tier 7"));
    assert_eq!(gpu.meets_min, Some(true));
    assert_eq!(gpu.meets_recommended, Some(false));

    // PC fraco: abaixo do mínimo -> não roda, gargalo no primeiro que falha.
    let low = evaluate_compatibility(game_by_id("cyberpunk-2077"), &hardware_low());
    assert_eq!(low.level, CompatibilityLevel::NaoRoda);
    assert_eq!(low.preset, "—");
    assert_eq!(low.bottleneck, Some(CompatibilityComponentId::Cpu));

    // Recomendado exato: GPU tier >= rec, CPU >= rec, vram >= rec, sem folga de ultra.
    let mut exact = hardware_ok();
    exact.gpu_model = Some("NVIDIA GeForce RTX 4070".to_owned());
    exact.cpu_model = Some("AMD Ryzen 7 5700X".to_owned());
    exact.cpu_cores = Some(8);
    exact.vram_gb = Some(8.0);
    let exact_result = evaluate_compatibility(game_by_id("cyberpunk-2077"), &exact);
    assert_eq!(exact_result.level, CompatibilityLevel::Recomendado);
    assert_eq!(exact_result.preset, "1080p alto");
    assert_eq!(exact_result.confidence, CompatibilityConfidence::Alta);
    assert_eq!(exact_result.bottleneck, Some(CompatibilityComponentId::Gpu));
}

#[test]
fn hardware_desconhecido_nunca_vira_nao_roda() {
    let result = evaluate_compatibility(
        game_by_id("cyberpunk-2077"),
        &CompatibilidadeHardware::default(),
    );
    assert_eq!(result.level, CompatibilityLevel::Minimo);
    assert!(result.indeterminate);
    assert_eq!(result.confidence, CompatibilityConfidence::Baixa);
    assert_eq!(result.bottleneck, None);
    let cpu = component(&result, CompatibilityComponentId::Cpu);
    assert_eq!(cpu.actual, "CPU não identificada · tier desconhecido");
    assert_eq!(cpu.meets_min, None);
    assert!(cpu.unknown);
    let gpu = component(&result, CompatibilityComponentId::Gpu);
    assert_eq!(gpu.actual, "GPU não identificada · tier desconhecido");
    let vram = component(&result, CompatibilityComponentId::Vram);
    assert_eq!(vram.actual, "VRAM indisponível");
    let ram = component(&result, CompatibilityComponentId::Ram);
    assert_eq!(ram.actual, "RAM indisponível");
    let storage = component(&result, CompatibilityComponentId::Storage);
    assert_eq!(storage.actual, "Não verificado");
    assert!(storage.unknown);
}

#[test]
fn armazenamento_ausente_nao_impede_resultado_confirmado() {
    let mut hardware = hardware_ok();
    hardware.storage_gb = None;
    let result = evaluate_compatibility(game_by_id("league-of-legends"), &hardware);
    assert_eq!(result.level, CompatibilityLevel::Ultra);
    assert!(!result.indeterminate);
    let storage = component(&result, CompatibilityComponentId::Storage);
    assert_eq!(storage.actual, "Não verificado");
    assert_eq!(storage.meets_min, None);
}

#[test]
fn componentes_mostram_formatacao_e_rotulos() {
    let mut hardware = hardware_ok();
    hardware.vram_gb = Some(7.5);
    hardware.ram_gb = Some(15.96);
    let result = evaluate_compatibility(game_by_id("the-witcher-3"), &hardware);
    let cpu = component(&result, CompatibilityComponentId::Cpu);
    assert_eq!(cpu.label, "CPU");
    assert_eq!(cpu.min, "Tier 4 · 4 núcleos");
    assert_eq!(cpu.recommended, "Tier 6 · 8 núcleos");
    assert!(cpu.actual.contains("tier 9"));
    assert!(cpu.actual.contains("16 núcleos"));
    let vram = component(&result, CompatibilityComponentId::Vram);
    assert_eq!(vram.min, "2 GB");
    assert_eq!(vram.recommended, "4 GB");
    assert_eq!(vram.actual, "7.5 GB");
    let ram = component(&result, CompatibilityComponentId::Ram);
    assert_eq!(ram.min, "8 GB");
    assert_eq!(ram.recommended, "16 GB");
    assert_eq!(ram.actual, "16.0 GB");
    let storage = component(&result, CompatibilityComponentId::Storage);
    assert_eq!(storage.min, "50 GB");
    assert_eq!(storage.actual, "200 GB");
}

#[test]
fn resultado_serializa_em_camel_case_com_niveis_e_gargalo() {
    let result = evaluate_compatibility(game_by_id("cyberpunk-2077"), &hardware_ok());
    let value = serde_json::to_value(&result).expect("serializar");
    assert_eq!(value["level"], "minimo");
    assert_eq!(value["preset"], "720p baixo");
    assert_eq!(value["bottleneck"], "gpu");
    assert_eq!(value["indeterminate"], false);
    assert_eq!(value["confidence"], "alta");
    assert_eq!(value["components"][0]["id"], "cpu");
    assert_eq!(value["components"][0]["meetsMin"], true);
    assert_eq!(value["components"][0]["meetsRecommended"], true);
    assert_eq!(value["components"][1]["unknown"], false);
}

#[test]
fn requisitos_genericos_sao_coerentes() {
    let generic = generic_game();
    assert_eq!(generic.id, "generic");
    assert!(generic.minimo.cpu.tier <= generic.recomendado.cpu.tier);
    assert!(generic.minimo.ram_gb <= generic.recomendado.ram_gb);
    let result = evaluate_compatibility(&generic, &hardware_ok());
    assert_ne!(result.level, CompatibilityLevel::NaoRoda);
}
