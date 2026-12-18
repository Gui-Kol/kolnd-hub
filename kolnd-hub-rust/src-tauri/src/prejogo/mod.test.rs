use super::*;
use crate::store_schema::{GameOrigin, StoredGame};
use crate::system::display::DisplayResolution;
use serde_json::json;
use std::sync::atomic::{AtomicU32, Ordering};

const NOW_MS: i64 = 20_805 * 86_400_000; // 2026-12-18T00:00:00Z

fn utc_ms(year: i64, month: u32, day: u32) -> i64 {
    days_from_civil(year, month, day) * 86_400_000
}

fn display_with(
    name: &str,
    width: Option<u32>,
    height: Option<u32>,
    refresh_hz: Option<u32>,
    rates: Vec<u32>,
) -> DisplayDescriptor {
    let mut resolutions = Vec::new();
    if let (Some(w), Some(h)) = (width, height) {
        resolutions.push(DisplayResolution {
            width: w,
            height: h,
            recommended: true,
            refresh_rates: rates,
        });
    }
    DisplayDescriptor {
        id: "DISPLAY1".to_owned(),
        name: name.to_owned(),
        primary: true,
        width,
        height,
        refresh_hz,
        resolutions,
        scale: None,
    }
}

fn stored_game(id: &str, name: &str, exe_path: &str) -> StoredGame {
    StoredGame {
        id: id.to_owned(),
        name: name.to_owned(),
        exe_path: exe_path.to_owned(),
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

// ── Normalização e parsers ────────────────────────────────────────────────

#[test]
fn normalize_check_params_espelha_contrato_do_electron() {
    assert_eq!(
        normalize_check_params(None),
        Some(PreJogoCheckParams::default())
    );
    assert_eq!(
        normalize_check_params(Some(&json!({}))),
        Some(PreJogoCheckParams::default())
    );
    assert_eq!(
        normalize_check_params(Some(&json!({ "force": true, "gameId": "  g1  " }))),
        Some(PreJogoCheckParams {
            force: true,
            game_id: Some("g1".to_owned())
        })
    );
    assert_eq!(
        normalize_check_params(Some(&json!({ "gameId": "g1" }))),
        Some(PreJogoCheckParams {
            force: false,
            game_id: Some("g1".to_owned())
        })
    );

    let long_id = "x".repeat(PREJOGO_GAME_ID_MAX_LENGTH + 1);
    for invalid in [
        json!(null),
        json!("texto"),
        json!([]),
        json!(1),
        json!({ "force": "true" }),
        json!({ "force": 1 }),
        json!({ "force": null }),
        json!({ "gameId": 1 }),
        json!({ "gameId": null }),
        json!({ "gameId": "" }),
        json!({ "gameId": "   " }),
        json!({ "gameId": long_id }),
        json!({ "extra": true }),
        json!({ "force": true, "gameId": "g1", "extra": 1 }),
    ] {
        assert_eq!(normalize_check_params(Some(&invalid)), None, "{invalid}");
    }
    let max_id = "x".repeat(PREJOGO_GAME_ID_MAX_LENGTH);
    assert!(normalize_check_params(Some(&json!({ "gameId": max_id }))).is_some());
    assert_eq!(
        PreJogoCheckParams {
            force: false,
            game_id: Some("g1".into())
        }
        .cache_key(),
        "g1"
    );
    assert_eq!(PreJogoCheckParams::default().cache_key(), "");
}

#[test]
fn settings_key_whitelist_e_uris_fixas() {
    for key in PreJogoSettingsKey::ALL {
        let text = key.as_str();
        assert_eq!(PreJogoSettingsKey::parse(text), Some(key));
        assert!(serde_json::to_value(key).unwrap().as_str() == Some(text));
        assert!(!key.settings_uris().is_empty());
    }
    assert_eq!(
        PreJogoSettingsKey::parse("game-mode"),
        Some(PreJogoSettingsKey::GameMode)
    );
    assert_eq!(PreJogoSettingsKey::parse("game_mode"), None);
    assert_eq!(PreJogoSettingsKey::parse("file:///c:/"), None);
    assert_eq!(PreJogoSettingsKey::parse(""), None);
    assert_eq!(
        PreJogoSettingsKey::Graficos.settings_uris(),
        &[
            "ms-settings:display-advancedgraphics",
            "ms-settings:graphics"
        ]
    );
    assert_eq!(
        PreJogoSettingsKey::Armazenamento.settings_uris(),
        &["ms-settings:storagesense"]
    );
}

#[test]
fn parse_power_scheme_guid_extrai_guid_localizado() {
    let pt = "GUID do Esquema de Energia: 381b4222-f694-41f0-9685-ff5bb260df2e  (Equilibrado)";
    assert_eq!(
        parse_power_scheme_guid(pt).as_deref(),
        Some("381b4222-f694-41f0-9685-ff5bb260df2e")
    );
    let en = "Power Scheme GUID: A1841308-3541-4FAB-BC81-F71556F20B4A  (Power saver)";
    assert_eq!(
        parse_power_scheme_guid(en).as_deref(),
        Some("a1841308-3541-4fab-bc81-f71556f20b4a")
    );
    assert_eq!(parse_power_scheme_guid("sem guid"), None);
    assert_eq!(
        parse_power_scheme_guid("12345678-1234-1234-1234-12345678901g"),
        None
    );
    assert_eq!(parse_power_scheme_guid(&"a".repeat(35)), None);
}

#[test]
fn parse_reg_dword_valida_tipo_numero_e_nome() {
    let hex = "HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers\r\n    HwSchMode    REG_DWORD    0x2\r\n";
    assert_eq!(parse_reg_dword(hex, "HwSchMode"), Some(2));
    let little = "    AutoGameModeEnabled    REG_DWORD_LITTLE_ENDIAN    1";
    assert_eq!(parse_reg_dword(little, "AutoGameModeEnabled"), Some(1));
    let dec = "    HwSchMode    REG_DWORD    42";
    assert_eq!(parse_reg_dword(dec, "HwSchMode"), Some(42));
    let upper = "    HwSchMode    reg_dword    0X1";
    assert_eq!(parse_reg_dword(upper, "HwSchMode"), Some(1));
    assert_eq!(
        parse_reg_dword("    HWSCHMODE REG_DWORD 0x2", "HwSchMode"),
        Some(2)
    );
    assert_eq!(
        parse_reg_dword("    HwSchModeBackup REG_DWORD 0x2", "HwSchMode"),
        None
    );
    assert_eq!(parse_reg_dword("    HwSchMode REG_SZ 2", "HwSchMode"), None);
    assert_eq!(
        parse_reg_dword("    HwSchMode REG_DWORD 0x100000000", "HwSchMode"),
        None
    );
    assert_eq!(
        parse_reg_dword("    HwSchMode REG_DWORD -1", "HwSchMode"),
        None
    );
    assert_eq!(
        parse_reg_dword("    HwSchMode REG_DWORD 0xZZ", "HwSchMode"),
        None
    );
    assert_eq!(
        parse_reg_dword("    HwSchMode REG_DWORD 2 extra", "HwSchMode"),
        None
    );
    assert_eq!(parse_reg_dword("", "HwSchMode"), None);
    assert_eq!(parse_reg_dword(hex, ""), None);
}

#[test]
fn reg_value_has_data_distingue_multisz_vazio_e_nome_parcial() {
    assert!(reg_value_has_data(
        "    PendingFileRenameOperations    REG_MULTI_SZ    \\??\\C:\\a\\b",
        "PendingFileRenameOperations"
    ));
    assert!(!reg_value_has_data(
        "    PendingFileRenameOperations    REG_MULTI_SZ    ",
        "PendingFileRenameOperations"
    ));
    assert!(!reg_value_has_data(
        "    PendingFileRenameOperations    REG_MULTI_SZ",
        "PendingFileRenameOperations"
    ));
    assert!(!reg_value_has_data(
        "    PendingFileRenameOperations    REG_BINARY    01",
        "PendingFileRenameOperations"
    ));
    let mixed = "    PendingFileRenameOperationsBackup    REG_MULTI_SZ    x\r\n    PendingFileRenameOperations    REG_EXPAND_SZ    C:\\Temp";
    assert!(reg_value_has_data(mixed, "PendingFileRenameOperations"));
    assert!(reg_value_has_data("    X REG_SZ valor", "x"));
    assert!(!reg_value_has_data(
        "    Outro REG_MULTI_SZ x",
        "PendingFileRenameOperations"
    ));
    assert!(!reg_value_has_data("linha sem tipo", "x"));
    assert!(!reg_value_has_data("    X REG_SZ valor", ""));
}

#[test]
fn game_drive_from_exe_path_normaliza_e_rejeita() {
    assert_eq!(
        game_drive_from_exe_path("C:\\Games\\Foo\\foo.exe").as_deref(),
        Some("C:")
    );
    assert_eq!(
        game_drive_from_exe_path("  d:/Games/foo.exe  ").as_deref(),
        Some("D:")
    );
    assert_eq!(game_drive_from_exe_path("C:"), None);
    assert_eq!(game_drive_from_exe_path("C:foo.exe"), None);
    assert_eq!(game_drive_from_exe_path("Games\\foo.exe"), None);
    assert_eq!(game_drive_from_exe_path("\\\\server\\share\\foo.exe"), None);
    assert_eq!(game_drive_from_exe_path(""), None);
    assert_eq!(game_drive_from_exe_path("C:\\a\0b.exe"), None);
}

// ── Datas e driver ────────────────────────────────────────────────────────

#[test]
fn calendario_utc_ida_e_volta() {
    assert_eq!(days_from_civil(1970, 1, 1), 0);
    assert_eq!(civil_from_days(0), (1970, 1, 1));
    assert_eq!(days_from_civil(2026, 1, 1), 20_454);
    assert_eq!(civil_from_days(20_454), (2026, 1, 1));
    assert_eq!(civil_from_days(days_from_civil(2000, 2, 29)), (2000, 2, 29));
    assert_eq!(parse_date_parts("2026-02-29"), None);
    assert_eq!(
        parse_date_parts("2024-02-29").map(|(_, m, d)| (m, d)),
        Some((2, 29))
    );
    assert_eq!(parse_date_parts("0099-01-01"), None);
    assert_eq!(parse_date_parts("2026-13-01"), None);
    assert_eq!(parse_date_parts("2026-01-32"), None);
    assert_eq!(parse_date_parts("2026/01/01"), None);
    assert_eq!(parse_date_parts("2026-1-1"), None);
}

#[test]
fn normalize_driver_date_aceita_formatos_do_cim() {
    assert_eq!(
        normalize_driver_date(Some("/Date(0)/")).as_deref(),
        Some("1970-01-01")
    );
    assert_eq!(
        normalize_driver_date(Some(" /Date(1767225600000)/ ")).as_deref(),
        Some("2026-01-01")
    );
    assert_eq!(
        normalize_driver_date(Some("/Date(1794009600000)/")).as_deref(),
        Some("2026-11-07")
    );
    assert_eq!(
        normalize_driver_date(Some("2025-04-10T12:00:00")).as_deref(),
        Some("2025-04-10")
    );
    assert_eq!(
        normalize_driver_date(Some("20261107000000.000000-000")).as_deref(),
        Some("2026-11-07")
    );
    assert_eq!(normalize_driver_date(Some("2026-13-01")), None);
    assert_eq!(normalize_driver_date(Some("2026-01-32")), None);
    assert_eq!(normalize_driver_date(Some("0000-00-00")), None);
    assert_eq!(
        normalize_driver_date(Some("/Date(999999999999999999)/")),
        None
    );
    assert_eq!(normalize_driver_date(Some("/Date(abc)/")), None);
    assert_eq!(normalize_driver_date(Some("")), None);
    assert_eq!(normalize_driver_date(Some("   ")), None);
    assert_eq!(normalize_driver_date(Some("texto")), None);
    assert_eq!(normalize_driver_date(None), None);
}

#[test]
fn parse_driver_date_from_cim_escolhe_gpu_principal() {
    let rows = json!([
        { "Name": "Parsec Virtual Display Adapter", "DriverDate": "/Date(1706140800000)/" },
        { "Name": "NVIDIA GeForce RTX 5060 Ti", "DriverDate": "/Date(1794009600000)/" },
        { "Name": "Intel(R) UHD Graphics", "DriverDate": "2025-01-01T00:00:00" }
    ]);
    assert_eq!(
        parse_driver_date_from_cim(&rows).as_deref(),
        Some("2026-11-07")
    );
    let single = json!({
        "Name": "AMD Radeon RX 7800 XT",
        "DriverDate": "2025-04-10T12:00:00"
    });
    assert_eq!(
        parse_driver_date_from_cim(&single).as_deref(),
        Some("2025-04-10")
    );
    let invalid = json!([
        { "Name": "NVIDIA GeForce RTX 5060 Ti", "DriverDate": "inválida" },
        { "Name": "", "DriverDate": "2025-01-01" }
    ]);
    assert_eq!(parse_driver_date_from_cim(&invalid), None);
    let virtual_only = json!([
        { "Name": "Parsec Virtual Display Adapter", "DriverDate": "2024-01-25T00:00:00" }
    ]);
    assert_eq!(
        parse_driver_date_from_cim(&virtual_only).as_deref(),
        Some("2024-01-25")
    );
    assert_eq!(parse_driver_date_from_cim(&json!("texto")), None);
    assert_eq!(parse_driver_date_from_cim(&json!([])), None);
}

#[test]
fn evaluate_driver_age_calcula_meses_de_calendario() {
    let now = utc_ms(2026, 12, 18);

    for none in [None, Some("")] {
        let item = evaluate_driver_age(none, now);
        assert_eq!(item.id, "driver");
        assert_eq!(item.status, PreJogoStatus::Desconhecido);
        assert_eq!(item.motivo, "A data do driver de vídeo não foi informada.");
        assert_eq!(item.settings, Some(PreJogoSettingsKey::WindowsUpdate));
    }
    for invalid in ["   ", "2026-02-30", "texto", "2026-12-1"] {
        let item = evaluate_driver_age(Some(invalid), now);
        assert_eq!(item.status, PreJogoStatus::Desconhecido);
        assert_eq!(item.motivo, "A data do driver de vídeo é inválida.");
    }
    let future = evaluate_driver_age(Some("2026-12-19"), now);
    assert_eq!(future.status, PreJogoStatus::Desconhecido);
    assert_eq!(future.motivo, "A data do driver de vídeo está no futuro.");

    let exactly = evaluate_driver_age(Some("2025-12-18"), now);
    assert_eq!(exactly.status, PreJogoStatus::Ok);
    assert_eq!(exactly.motivo, "Driver de 2025-12-18 com 12 meses.");

    let before_day = evaluate_driver_age(Some("2025-12-19"), now);
    assert_eq!(before_day.status, PreJogoStatus::Ok);
    assert_eq!(before_day.motivo, "Driver de 2025-12-19 com 11 meses.");

    let old = evaluate_driver_age(Some("2025-11-18"), now);
    assert_eq!(old.status, PreJogoStatus::Atencao);
    assert_eq!(
        old.motivo,
        "Driver de 2025-11-18 com 13 meses. Atualize para a versão mais recente."
    );

    let zero = evaluate_driver_age(Some("2026-12-18"), now);
    assert_eq!(zero.status, PreJogoStatus::Ok);
    assert_eq!(zero.motivo, "Driver de 2026-12-18 com 0 meses.");
}

// ── Avaliações ────────────────────────────────────────────────────────────

#[test]
fn evaluate_power_scheme_cobre_planos_conhecidos_e_custom() {
    let unknown_null = evaluate_power_scheme(None);
    assert_eq!(unknown_null.id, "energia");
    assert_eq!(unknown_null.status, PreJogoStatus::Desconhecido);
    assert_eq!(
        unknown_null.motivo,
        "Não foi possível ler o plano de energia ativo."
    );
    assert_eq!(unknown_null.settings, Some(PreJogoSettingsKey::Energia));

    let saver = evaluate_power_scheme(Some(PREJOGO_POWER_SAVER_GUID));
    assert_eq!(saver.status, PreJogoStatus::Atencao);
    assert_eq!(
        saver.motivo,
        "O plano Economia de energia reduz o desempenho em jogos."
    );

    let balanced = evaluate_power_scheme(Some(&PREJOGO_BALANCED_GUID.to_uppercase()));
    assert_eq!(balanced.status, PreJogoStatus::Atencao);
    assert_eq!(
        balanced.motivo,
        "O plano Equilibrado pode reduzir o desempenho em jogos."
    );

    let high = evaluate_power_scheme(Some(PREJOGO_HIGH_PERFORMANCE_GUID));
    assert_eq!(high.status, PreJogoStatus::Ok);
    assert_eq!(high.motivo, "O plano Alto desempenho está ativo.");

    let ultimate = evaluate_power_scheme(Some(PREJOGO_ULTIMATE_GUID));
    assert_eq!(ultimate.status, PreJogoStatus::Ok);
    assert_eq!(ultimate.motivo, "O plano Ultimate Performance está ativo.");

    let custom = evaluate_power_scheme(Some("11111111-2222-3333-4444-555555555555"));
    assert_eq!(custom.status, PreJogoStatus::Desconhecido);
    assert_eq!(
        custom.motivo,
        "Plano de energia personalizado (GUID não reconhecido)."
    );
}

#[test]
fn evaluate_game_mode_e_hags_mapeiam_valores() {
    let on = evaluate_game_mode(Some(1));
    assert_eq!(on.id, "game-mode");
    assert_eq!(on.status, PreJogoStatus::Ok);
    assert_eq!(on.motivo, "O Game Mode do Windows está ligado.");
    assert_eq!(on.settings, Some(PreJogoSettingsKey::GameMode));

    let off = evaluate_game_mode(Some(0));
    assert_eq!(off.status, PreJogoStatus::Atencao);
    assert_eq!(off.motivo, "O Game Mode do Windows está desligado.");

    let missing = evaluate_game_mode(None);
    assert_eq!(missing.status, PreJogoStatus::Desconhecido);
    assert_eq!(
        missing.motivo,
        "O Windows não gravou o estado do Game Mode; o padrão pode variar."
    );
    let weird = evaluate_game_mode(Some(9));
    assert_eq!(weird.status, PreJogoStatus::Desconhecido);
    assert_eq!(
        weird.motivo,
        "O Windows informou um valor inesperado para o Game Mode."
    );

    let hags_on = evaluate_hags(Some(2));
    assert_eq!(hags_on.id, "hags");
    assert_eq!(hags_on.status, PreJogoStatus::Ok);
    assert_eq!(hags_on.motivo, "O HAGS está ligado.");
    assert_eq!(hags_on.settings, Some(PreJogoSettingsKey::Graficos));

    let hags_off = evaluate_hags(Some(1));
    assert_eq!(hags_off.status, PreJogoStatus::Atencao);
    assert_eq!(hags_off.motivo, "O HAGS está desligado.");

    let hags_missing = evaluate_hags(None);
    assert_eq!(hags_missing.status, PreJogoStatus::Desconhecido);
    assert_eq!(
        hags_missing.motivo,
        "O Windows não informou o estado do HAGS."
    );

    let hags_weird = evaluate_hags(Some(3));
    assert_eq!(hags_weird.status, PreJogoStatus::Desconhecido);
    assert_eq!(
        hags_weird.motivo,
        "O Windows informou um valor inesperado para o HAGS."
    );
}

#[test]
fn build_vrr_item_e_sempre_desconhecido() {
    let item = build_vrr_item();
    assert_eq!(item.id, "vrr");
    assert_eq!(item.status, PreJogoStatus::Desconhecido);
    assert!(item.motivo.contains("VRR/G-Sync"));
    assert_eq!(item.settings, Some(PreJogoSettingsKey::Graficos));
}

#[test]
fn evaluate_reboot_prioriza_pendencia_confirmada() {
    let none_true = evaluate_reboot(&PreJogoRebootSources {
        windows_update: Some(false),
        servicing: Some(false),
        pending_renames: Some(false),
    });
    assert_eq!(none_true.id, "reinicio");
    assert_eq!(none_true.status, PreJogoStatus::Ok);
    assert_eq!(none_true.motivo, "Nenhum reinício pendente encontrado.");
    assert_eq!(none_true.settings, Some(PreJogoSettingsKey::WindowsUpdate));

    let pending = evaluate_reboot(&PreJogoRebootSources {
        windows_update: Some(false),
        servicing: Some(true),
        pending_renames: Some(false),
    });
    assert_eq!(pending.status, PreJogoStatus::Atencao);
    assert_eq!(
        pending.motivo,
        "O Windows tem uma atualização ou instalação aguardando reinício."
    );

    let unknown = evaluate_reboot(&PreJogoRebootSources {
        windows_update: Some(false),
        servicing: None,
        pending_renames: Some(false),
    });
    assert_eq!(unknown.status, PreJogoStatus::Desconhecido);
    assert_eq!(
        unknown.motivo,
        "Não foi possível confirmar se há reinício pendente."
    );

    let pending_and_unknown = evaluate_reboot(&PreJogoRebootSources {
        windows_update: Some(true),
        servicing: None,
        pending_renames: None,
    });
    assert_eq!(pending_and_unknown.status, PreJogoStatus::Atencao);
}

#[test]
fn evaluate_disk_free_formata_e_limita_percentual() {
    let no_drive = evaluate_disk_free(None, None, None);
    assert_eq!(no_drive.id, "disco");
    assert_eq!(no_drive.status, PreJogoStatus::Desconhecido);
    assert_eq!(
        no_drive.motivo,
        "Selecione um jogo para conferir o espaço no disco dele."
    );
    assert_eq!(no_drive.settings, Some(PreJogoSettingsKey::Armazenamento));

    let missing = evaluate_disk_free(Some("C:"), None, Some(1000));
    assert_eq!(missing.status, PreJogoStatus::Desconhecido);
    assert_eq!(
        missing.motivo,
        "O Windows não informou o espaço livre do disco C:."
    );
    let zero_total = evaluate_disk_free(Some("C:"), Some(10), Some(0));
    assert_eq!(zero_total.status, PreJogoStatus::Desconhecido);
    let over_total = evaluate_disk_free(Some("C:"), Some(1001), Some(1000));
    assert_eq!(over_total.status, PreJogoStatus::Desconhecido);

    let gib: u64 = 1024 * 1024 * 1024;
    let ok = evaluate_disk_free(Some("C:"), Some(100 * gib), Some(1000 * gib));
    assert_eq!(ok.status, PreJogoStatus::Ok);
    assert_eq!(ok.motivo, "O disco C: tem 100,0 GB livres (10%).");

    let low = evaluate_disk_free(Some("D:"), Some(999), Some(10_000));
    assert_eq!(low.status, PreJogoStatus::Atencao);
    assert!(low.motivo.contains("(9,9%)"));
    assert!(!low.motivo.contains("(10%)"));

    let half = evaluate_disk_free(Some("D:"), Some(500), Some(1000));
    assert_eq!(half.status, PreJogoStatus::Ok);
    assert!(half.motivo.ends_with("(50%)."));

    let full = evaluate_disk_free(Some("E:"), Some(1000), Some(1000));
    assert_eq!(full.status, PreJogoStatus::Ok);
    assert!(full.motivo.ends_with("(100%)."));
}

#[test]
fn build_monitor_items_cobre_ok_atencao_e_desconhecido() {
    let empty = build_monitor_items(&[], Some("  Falha ao ler monitores  "));
    assert_eq!(empty.len(), 1);
    assert_eq!(empty[0].id, "monitor");
    assert_eq!(empty[0].titulo, "Taxa de atualização");
    assert_eq!(empty[0].status, PreJogoStatus::Desconhecido);
    assert_eq!(empty[0].motivo, "Falha ao ler monitores");
    assert_eq!(empty[0].settings, Some(PreJogoSettingsKey::Display));

    let empty_default = build_monitor_items(&[], None);
    assert_eq!(
        empty_default[0].motivo,
        "O Windows não informou os monitores conectados."
    );

    let attention = build_monitor_items(
        &[display_with(
            "Monitor A",
            Some(1920),
            Some(1080),
            Some(60),
            vec![60, 144],
        )],
        None,
    );
    assert_eq!(attention.len(), 1);
    assert_eq!(attention[0].id, "monitor-1");
    assert_eq!(attention[0].titulo, "Taxa de atualização — Monitor A");
    assert_eq!(attention[0].status, PreJogoStatus::Atencao);
    assert_eq!(
        attention[0].motivo,
        "Está em 60 Hz, mas esta resolução aceita até 144 Hz."
    );

    let ok = build_monitor_items(
        &[
            display_with("", Some(2560), Some(1440), Some(120), vec![60, 120]),
            display_with("TV", Some(1280), Some(720), Some(100), vec![100]),
        ],
        None,
    );
    assert_eq!(ok.len(), 2);
    assert_eq!(ok[0].titulo, "Taxa de atualização — monitor 1");
    assert_eq!(ok[0].status, PreJogoStatus::Ok);
    assert_eq!(
        ok[0].motivo,
        "Está em 120 Hz, a taxa máxima de 120 Hz para 2560 × 1440."
    );
    assert_eq!(ok[1].id, "monitor-2");
    assert_eq!(ok[1].status, PreJogoStatus::Ok);

    let no_resolution =
        build_monitor_items(&[display_with("X", None, None, Some(60), vec![])], None);
    assert_eq!(no_resolution[0].status, PreJogoStatus::Desconhecido);
    assert_eq!(
        no_resolution[0].motivo,
        "O Windows não informou a taxa máxima desta resolução."
    );

    let no_rates = build_monitor_items(
        &[display_with("Y", Some(1920), Some(1080), Some(60), vec![])],
        None,
    );
    assert_eq!(no_rates[0].status, PreJogoStatus::Desconhecido);

    let invalid_hz = build_monitor_items(
        &[display_with("Z", Some(1920), Some(1080), Some(0), vec![60])],
        None,
    );
    assert_eq!(invalid_hz[0].status, PreJogoStatus::Desconhecido);
}

#[test]
fn build_game_disk_with_resolve_jogo_drive_e_volume() {
    let gib: u64 = 1024 * 1024 * 1024;
    let no_id = build_game_disk_with(None, |_| None, |_| None);
    assert!(no_id.game.is_none());
    assert_eq!(
        no_id.item.motivo,
        "Selecione um jogo para conferir o espaço no disco dele."
    );

    let missing = build_game_disk_with(Some("x"), |_| None, |_| None);
    assert!(missing.game.is_none());
    assert_eq!(missing.item.motivo, "Jogo não encontrado na biblioteca.");
    assert_eq!(missing.item.status, PreJogoStatus::Desconhecido);

    let game = stored_game("g1", "Jogo Teste", "D:\\Games\\Teste\\teste.exe");
    let found = build_game_disk_with(
        Some(" g1 "),
        |id| (id == "g1").then(|| game.clone()),
        |drive| (drive == "D:").then_some((Some(10 * gib), Some(100 * gib))),
    );
    assert_eq!(
        found.game,
        Some(PreJogoGameRef {
            id: "g1".to_owned(),
            name: "Jogo Teste".to_owned(),
            drive: "D:".to_owned()
        })
    );
    assert_eq!(found.item.status, PreJogoStatus::Ok);
    assert_eq!(found.item.motivo, "O disco D: tem 10,0 GB livres (10%).");

    let relative = stored_game("g2", "Sem Drive", "teste.exe");
    let no_drive = build_game_disk_with(
        Some("g2"),
        |_| Some(relative.clone()),
        |_| Some((Some(1), Some(2))),
    );
    assert_eq!(
        no_drive.game,
        Some(PreJogoGameRef {
            id: "g2".to_owned(),
            name: "Sem Drive".to_owned(),
            drive: String::new()
        })
    );
    assert_eq!(
        no_drive.item.motivo,
        "Não foi possível identificar o disco do jogo."
    );

    let no_volume = build_game_disk_with(Some("g1"), |_| Some(game), |_| None);
    assert_eq!(no_volume.item.status, PreJogoStatus::Desconhecido);
    assert_eq!(
        no_volume.item.motivo,
        "O Windows não informou o espaço livre do disco D:."
    );
}

// ── Snapshot + cache com fonte falsa ──────────────────────────────────────

struct FakeProbes {
    monitors: MonitorProbe,
    power: Option<String>,
    game_mode: Option<u32>,
    hags: Option<u32>,
    driver: DriverProbe,
    disk: GameDiskResult,
    reboot: PreJogoRebootSources,
    calls: AtomicU32,
}

impl FakeProbes {
    fn ok() -> Self {
        Self {
            monitors: MonitorProbe {
                displays: vec![display_with(
                    "Monitor A",
                    Some(1920),
                    Some(1080),
                    Some(144),
                    vec![60, 144],
                )],
                error: None,
            },
            power: Some(PREJOGO_HIGH_PERFORMANCE_GUID.to_owned()),
            game_mode: Some(1),
            hags: Some(2),
            driver: DriverProbe {
                driver_date: Some("2026-11-07".to_owned()),
                model: Some("NVIDIA GeForce RTX 5060 Ti".to_owned()),
            },
            disk: GameDiskResult {
                game: None,
                item: evaluate_disk_free(None, None, None),
            },
            reboot: PreJogoRebootSources {
                windows_update: Some(false),
                servicing: Some(false),
                pending_renames: Some(false),
            },
            calls: AtomicU32::new(0),
        }
    }
}

impl PreJogoProbeSource for FakeProbes {
    fn monitors(&self) -> MonitorProbe {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.monitors.clone()
    }
    fn power_scheme_guid(&self) -> Option<String> {
        self.power.clone()
    }
    fn game_mode(&self) -> Option<u32> {
        self.game_mode
    }
    fn hags(&self) -> Option<u32> {
        self.hags
    }
    fn driver(&self) -> DriverProbe {
        self.driver.clone()
    }
    fn game_disk(&self, _game_id: Option<&str>) -> GameDiskResult {
        self.disk.clone()
    }
    fn reboot(&self) -> PreJogoRebootSources {
        self.reboot
    }
}

const AT: &str = "2026-12-18T12:00:00.000Z";

fn params_for(game_id: &str, force: bool) -> PreJogoCheckParams {
    PreJogoCheckParams {
        force,
        game_id: if game_id.is_empty() {
            None
        } else {
            Some(game_id.to_owned())
        },
    }
}

#[test]
fn check_pre_jogo_monta_itens_na_ordem_e_marca_cache() {
    let state = PreJogoState::new();
    let source = FakeProbes::ok();
    let params = params_for("", false);
    let snapshot = check_pre_jogo_with_source(&state, &params, AT, NOW_MS, true, &source);
    assert!(snapshot.supported);
    assert_eq!(snapshot.at.as_deref(), Some(AT));
    assert!(snapshot.game.is_none());
    assert!(snapshot.error.is_none());
    assert_eq!(
        snapshot
            .items
            .iter()
            .map(|item| item.id.as_str())
            .collect::<Vec<_>>(),
        vec![
            "monitor-1",
            "energia",
            "game-mode",
            "hags",
            "vrr",
            "driver",
            "disco",
            "reinicio"
        ]
    );
    assert_eq!(snapshot.items[0].status, PreJogoStatus::Ok);
    assert_eq!(snapshot.items[1].status, PreJogoStatus::Ok);
    assert_eq!(snapshot.items[2].status, PreJogoStatus::Ok);
    assert_eq!(snapshot.items[3].status, PreJogoStatus::Ok);
    assert_eq!(snapshot.items[4].status, PreJogoStatus::Desconhecido);
    assert_eq!(snapshot.items[5].status, PreJogoStatus::Ok);
    assert_eq!(
        snapshot.items[5].titulo,
        "Driver de vídeo — NVIDIA GeForce RTX 5060 Ti"
    );
    assert_eq!(snapshot.items[6].status, PreJogoStatus::Desconhecido);
    assert_eq!(snapshot.items[7].status, PreJogoStatus::Ok);
    assert_eq!(source.calls.load(Ordering::SeqCst), 1);
    assert_eq!(state.cache_len_for_tests(), 1);

    // Sem `force` e dentro do TTL: devolve o cache sem rodar os probes.
    let cached =
        check_pre_jogo_with_source(&state, &params, "outro-at", NOW_MS + 29_999, true, &source);
    assert_eq!(cached, snapshot);
    assert_eq!(source.calls.load(Ordering::SeqCst), 1);

    // Ao expirar o TTL volta a consultar.
    let expired =
        check_pre_jogo_with_source(&state, &params, "novo-at", NOW_MS + 30_000, true, &source);
    assert_eq!(expired.at.as_deref(), Some("novo-at"));
    assert_eq!(source.calls.load(Ordering::SeqCst), 2);

    // `force` ignora o cache mesmo dentro do TTL.
    let forced = check_pre_jogo_with_source(
        &state,
        &params_for("", true),
        "force-at",
        NOW_MS + 30_001,
        true,
        &source,
    );
    assert_eq!(forced.at.as_deref(), Some("force-at"));
    assert_eq!(source.calls.load(Ordering::SeqCst), 3);
}

#[test]
fn check_pre_jogo_usa_cache_por_game_id_e_lru() {
    let state = PreJogoState::new();
    let source = FakeProbes::ok();
    for index in 0..PREJOGO_CACHE_MAX_ENTRIES {
        let params = params_for(&format!("g{index}"), false);
        let _ = check_pre_jogo_with_source(&state, &params, AT, NOW_MS, true, &source);
    }
    assert_eq!(state.cache_len_for_tests(), PREJOGO_CACHE_MAX_ENTRIES);
    let calls = source.calls.load(Ordering::SeqCst);
    assert_eq!(calls, PREJOGO_CACHE_MAX_ENTRIES as u32);

    // Tocar g0 o mantém como mais recente (LRU).
    let touched = check_pre_jogo_with_source(
        &state,
        &params_for("g0", false),
        AT,
        NOW_MS + 1,
        true,
        &source,
    );
    assert_eq!(touched.at.as_deref(), Some(AT));
    assert_eq!(source.calls.load(Ordering::SeqCst), calls);

    // Inserir g24 evicta o mais antigo (g1), não g0.
    let _ = check_pre_jogo_with_source(
        &state,
        &params_for("g24", false),
        AT,
        NOW_MS + 2,
        true,
        &source,
    );
    assert_eq!(state.cache_len_for_tests(), PREJOGO_CACHE_MAX_ENTRIES);
    assert_eq!(source.calls.load(Ordering::SeqCst), calls + 1);

    let still_cached = check_pre_jogo_with_source(
        &state,
        &params_for("g0", false),
        AT,
        NOW_MS + 3,
        true,
        &source,
    );
    assert_eq!(still_cached.at.as_deref(), Some(AT));
    assert_eq!(source.calls.load(Ordering::SeqCst), calls + 1);

    let evicted = check_pre_jogo_with_source(
        &state,
        &params_for("g1", false),
        "recomputado",
        NOW_MS + 4,
        true,
        &source,
    );
    assert_eq!(evicted.at.as_deref(), Some("recomputado"));
    assert_eq!(source.calls.load(Ordering::SeqCst), calls + 2);
}

#[test]
fn check_pre_jogo_fora_do_windows_nao_consulta_probes() {
    let state = PreJogoState::new();
    let source = FakeProbes::ok();
    let snapshot =
        check_pre_jogo_with_source(&state, &params_for("g1", false), AT, NOW_MS, false, &source);
    assert!(!snapshot.supported);
    assert_eq!(snapshot.at.as_deref(), Some(AT));
    assert!(snapshot.items.is_empty());
    assert!(snapshot.game.is_none());
    assert_eq!(source.calls.load(Ordering::SeqCst), 0);
    assert_eq!(state.cache_len_for_tests(), 0);
    state.clear_cache_for_tests();
    assert_eq!(state.cache_len_for_tests(), 0);
}

#[test]
fn check_pre_jogo_propaga_game_ref_e_modelo_ausente() {
    let state = PreJogoState::new();
    let mut source = FakeProbes::ok();
    source.driver.model = Some("   ".to_owned());
    source.disk = GameDiskResult {
        game: Some(PreJogoGameRef {
            id: "g1".to_owned(),
            name: "Jogo".to_owned(),
            drive: "C:".to_owned(),
        }),
        item: evaluate_disk_free(Some("C:"), Some(5), Some(100)),
    };
    let snapshot =
        check_pre_jogo_with_source(&state, &params_for("g1", false), AT, NOW_MS, true, &source);
    assert_eq!(
        snapshot.game,
        Some(PreJogoGameRef {
            id: "g1".to_owned(),
            name: "Jogo".to_owned(),
            drive: "C:".to_owned()
        })
    );
    let driver_item = snapshot
        .items
        .iter()
        .find(|item| item.id == "driver")
        .unwrap();
    assert_eq!(driver_item.titulo, "Driver de vídeo");
    let disk_item = snapshot
        .items
        .iter()
        .find(|item| item.id == "disco")
        .unwrap();
    assert_eq!(disk_item.status, PreJogoStatus::Atencao);
    assert!(disk_item.motivo.contains("(5%)"));
}

#[test]
fn snapshot_serializa_camel_case_e_omite_campos_ausentes() {
    let snapshot = PreJogoSnapshot {
        supported: true,
        at: Some(AT.to_owned()),
        items: vec![PreJogoItem {
            id: "monitor-1".to_owned(),
            titulo: "Taxa de atualização — Tela".to_owned(),
            status: PreJogoStatus::Atencao,
            motivo: "Está em 60 Hz.".to_owned(),
            como_corrigir: "Abra Configurações.".to_owned(),
            settings: Some(PreJogoSettingsKey::Display),
        }],
        game: None,
        error: None,
    };
    let value = serde_json::to_value(&snapshot).unwrap();
    assert_eq!(
        value,
        json!({
            "supported": true,
            "at": AT,
            "items": [{
                "id": "monitor-1",
                "titulo": "Taxa de atualização — Tela",
                "status": "atencao",
                "motivo": "Está em 60 Hz.",
                "comoCorrigir": "Abra Configurações.",
                "settings": "display"
            }]
        })
    );
    let parsed: PreJogoSnapshot = serde_json::from_value(value).unwrap();
    assert_eq!(parsed, snapshot);
    let unsupported = PreJogoSnapshot {
        supported: false,
        at: None,
        items: Vec::new(),
        game: None,
        error: Some("motivo".to_owned()),
    };
    let value = serde_json::to_value(&unsupported).unwrap();
    assert_eq!(
        value,
        json!({ "supported": false, "at": null, "items": [], "error": "motivo" })
    );
}

#[test]
fn validate_check_payload_recusa_sem_ecar_vals() {
    assert_eq!(
        validate_check_payload(None),
        Ok(PreJogoCheckParams::default())
    );
    assert_eq!(
        validate_check_payload(Some(&json!({ "force": true, "gameId": " g1 " }))),
        Ok(PreJogoCheckParams {
            force: true,
            game_id: Some("g1".to_owned())
        })
    );
    let secret = "SEGREDO-CAMINHO-C:\\Users\\Fulano";
    let error =
        validate_check_payload(Some(&json!({ "gameId": secret, "extra": secret }))).unwrap_err();
    assert!(!error.to_string().contains("SEGREDO"));
    assert!(validate_check_payload(Some(&json!(null))).is_err());
    assert!(validate_check_payload(Some(&json!({ "gameId": "" }))).is_err());
    assert!(validate_check_payload(Some(&json!({ "gameId": 10 }))).is_err());
    assert!(validate_check_payload(Some(&json!({ "force": 1 }))).is_err());
    assert!(validate_check_payload(Some(&json!({ "gameId": "x".repeat(201) }))).is_err());
}
