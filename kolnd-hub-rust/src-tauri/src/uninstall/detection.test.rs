//! Testes co-localizados da detecção de desinstalação (lógica pura + parsers).

use super::*;
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

const TEST_GUID: &str = "{12345678-1234-1234-1234-1234567890AB}";

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-detection-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

fn sample_entry(display: &str, uninstall: &str, scope: &str) -> UninstallEntry {
    let uninstall_string = dequote(uninstall);
    UninstallEntry {
        product_code: extract_product_code(&uninstall_string),
        uninstall_string,
        display_name: display.to_owned(),
        display_version: None,
        install_location: None,
        publisher: None,
        scope: scope.to_owned(),
    }
}

#[test]
fn match_uninstall_kind_reconhece_kloud_e_hub() {
    assert_eq!(
        match_uninstall_kind("KLOUD_GAMES"),
        Some(UninstallMatchKind::Kloud)
    );
    assert_eq!(
        match_uninstall_kind("Kloud Games 2.0"),
        Some(UninstallMatchKind::Kloud)
    );
    assert_eq!(
        match_uninstall_kind("Pacote kloud-games extra"),
        Some(UninstallMatchKind::Kloud)
    );
    assert_eq!(
        match_uninstall_kind("KLOUDGAMES"),
        Some(UninstallMatchKind::Kloud)
    );
    assert_eq!(
        match_uninstall_kind("Kolnd Hub"),
        Some(UninstallMatchKind::Hub)
    );
    assert_eq!(
        match_uninstall_kind("  kolnd hub  "),
        Some(UninstallMatchKind::Hub)
    );
    assert_eq!(match_uninstall_kind("Kolnd Hub Beta"), None);
    assert_eq!(match_uninstall_kind("Outro Programa"), None);
    assert_eq!(match_uninstall_kind(""), None);
}

#[test]
fn extract_product_code_le_guid_de_msiexec() {
    let lower = "MsiExec.exe /I{12345678-1234-1234-1234-1234567890ab}";
    assert_eq!(extract_product_code(lower), Some(TEST_GUID.to_owned()));
    assert_eq!(
        extract_product_code(
            "\"C:\\Windows\\System32\\msiexec.exe\" /X {12345678-1234-1234-1234-1234567890ab}"
        ),
        Some(TEST_GUID.to_owned())
    );
    assert_eq!(
        extract_product_code(
            "C:\\Program Files\\Kloud\\uninstall.exe {12345678-1234-1234-1234-1234567890ab}"
        ),
        None
    );
    assert_eq!(extract_product_code("MsiExec.exe /I{curto}"), None);
    assert_eq!(
        extract_product_code("MsiExec.exe /I{zzzzzzzz-1234-1234-1234-1234567890ab}"),
        None
    );
    assert!(valid_product_code(TEST_GUID));
    assert!(valid_product_code(
        "  {12345678-1234-1234-1234-1234567890ab}  "
    ));
    assert!(!valid_product_code("12345678-1234-1234-1234-1234567890AB"));
    assert!(!valid_product_code("{1234}"));
}

#[test]
fn resolve_executable_path_remove_aspas_e_argumentos() {
    assert_eq!(
        resolve_executable_path("\"C:\\Program Files\\Kolnd Hub\\Uninstall Kolnd Hub.exe\""),
        "C:\\Program Files\\Kolnd Hub\\Uninstall Kolnd Hub.exe"
    );
    assert_eq!(
        resolve_executable_path("\"C:\\Apps\\Uninstall.exe\" /S"),
        "C:\\Apps\\Uninstall.exe"
    );
    assert_eq!(
        resolve_executable_path("C:\\Apps\\Uninstall.exe"),
        "C:\\Apps\\Uninstall.exe"
    );
    assert_eq!(
        resolve_executable_path("  \"C:\\Apps\\Uninstall.exe\"  "),
        "C:\\Apps\\Uninstall.exe"
    );
}

#[test]
fn parse_uninstall_entries_filtra_outros_programas_e_tolera_json() {
    let array = json!([
        {
            "scope": "machine",
            "DisplayName": "KLOUD_GAMES",
            "DisplayVersion": "1.2.3",
            "Publisher": "LizardByte",
            "InstallLocation": "C:\\Program Files\\KLOUD_GAMES",
            "UninstallString": format!("MsiExec.exe /I{}", TEST_GUID.to_uppercase())
        },
        {
            "scope": "user",
            "DisplayName": "Kolnd Hub",
            "UninstallString": "\"C:\\Users\\x\\AppData\\Local\\Programs\\Kolnd Hub\\Uninstall Kolnd Hub.exe\""
        },
        { "scope": "machine", "DisplayName": "Outro", "UninstallString": "x.exe" },
        { "scope": "machine", "DisplayName": "Kolnd Hub sem uninstall" }
    ]);
    let entries = parse_uninstall_entries(&array.to_string());
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].display_name, "KLOUD_GAMES");
    assert_eq!(entries[0].scope, "machine");
    assert_eq!(entries[0].product_code.as_deref(), Some(TEST_GUID));
    assert_eq!(entries[0].display_version.as_deref(), Some("1.2.3"));
    assert_eq!(
        entries[0].install_location.as_deref(),
        Some("C:\\Program Files\\KLOUD_GAMES")
    );
    assert_eq!(entries[1].display_name, "Kolnd Hub");
    assert_eq!(entries[1].scope, "user");
    assert_eq!(entries[1].product_code, None);

    // Objeto único (ConvertTo-Json com uma entrada) e BOM.
    let single = json!({
        "DisplayName": "Kolnd Hub",
        "UninstallString": "C:\\Apps\\Uninstall.exe"
    });
    let single_entries = parse_uninstall_entries(&format!("\u{feff}{}", single));
    assert_eq!(single_entries.len(), 1);
    assert_eq!(single_entries[0].scope, "unknown");

    assert!(parse_uninstall_entries("").is_empty());
    assert!(parse_uninstall_entries("   ").is_empty());
    assert!(parse_uninstall_entries("{nao-e-json").is_empty());
    assert!(parse_uninstall_entries("[]").is_empty());
    assert!(parse_uninstall_entries("null").is_empty());
}

#[test]
fn merge_scopes_marca_both_e_mantem_usuario_extra() {
    let machine = vec![
        sample_entry(
            "KLOUD_GAMES",
            &format!("MsiExec.exe /I{}", TEST_GUID),
            "machine",
        ),
        sample_entry("Kolnd Hub", "C:\\Machine\\Uninstall.exe", "machine"),
    ];
    let user = vec![
        sample_entry(
            "KLOUD_GAMES",
            &format!("MsiExec.exe /I{}", TEST_GUID.to_lowercase()),
            "user",
        ),
        sample_entry(
            "Kolnd Hub",
            "C:\\User\\AppData\\Local\\Programs\\Kolnd Hub\\Uninstall.exe",
            "user",
        ),
    ];
    let merged = merge_scopes(&machine, &user);
    assert_eq!(merged.len(), 2);
    assert_eq!(merged[0].scope, "both");
    assert_eq!(merged[1].scope, "both");

    let only_user = vec![sample_entry("Kolnd Hub", "C:\\User\\Uninstall.exe", "user")];
    let merged = merge_scopes(&machine[..1], &only_user);
    assert_eq!(merged.len(), 2);
    assert_eq!(merged[1].scope, "user");
}

#[test]
fn pick_best_uninstall_entry_prioriza_install_location_e_product_code() {
    assert!(pick_best_uninstall_entry(&[]).is_none());
    let mut plain = sample_entry("KLOUD_GAMES", "C:\\x\\u.exe", "machine");
    plain.display_version = Some("1.0".to_owned());
    let mut with_code = sample_entry(
        "KLOUD_GAMES",
        &format!("MsiExec.exe /I{}", TEST_GUID),
        "machine",
    );
    with_code.display_version = Some("2.0".to_owned());
    let mut with_location = sample_entry("KLOUD_GAMES", "C:\\x\\u.exe", "machine");
    with_location.install_location = Some("C:\\Program Files\\KLOUD_GAMES".to_owned());

    assert_eq!(
        pick_best_uninstall_entry(&[plain.clone(), with_code.clone()])
            .unwrap()
            .product_code
            .as_deref(),
        Some(TEST_GUID)
    );
    assert_eq!(
        pick_best_uninstall_entry(&[plain.clone(), with_code, with_location])
            .unwrap()
            .install_location
            .as_deref(),
        Some("C:\\Program Files\\KLOUD_GAMES")
    );
    assert_eq!(
        pick_best_uninstall_entry(&[plain]).unwrap().display_name,
        "KLOUD_GAMES"
    );
}

#[test]
fn map_msiexec_exit_code_cobre_todos_os_codigos_conhecidos() {
    let cases = [
        (Some(0), MsiexecExitCodeKind::Success),
        (Some(3010), MsiexecExitCodeKind::NeedsReboot),
        (Some(1641), MsiexecExitCodeKind::NeedsReboot),
        (Some(1602), MsiexecExitCodeKind::Cancelled),
        (Some(1605), MsiexecExitCodeKind::AlreadyAbsent),
        (Some(1612), MsiexecExitCodeKind::AlreadyAbsent),
        (Some(1618), MsiexecExitCodeKind::OtherInstall),
        (Some(1500), MsiexecExitCodeKind::OtherInstall),
        (Some(1625), MsiexecExitCodeKind::PolicyBlocked),
        (Some(1638), MsiexecExitCodeKind::NewerVersion),
        (Some(1603), MsiexecExitCodeKind::Fatal),
        (Some(1604), MsiexecExitCodeKind::Fatal),
        (Some(1609), MsiexecExitCodeKind::Fatal),
        (Some(1619), MsiexecExitCodeKind::Fatal),
        (Some(1223), MsiexecExitCodeKind::UacDenied),
        (Some(999), MsiexecExitCodeKind::Unknown),
        (None, MsiexecExitCodeKind::Unknown),
    ];
    for (code, expected) in cases {
        let mapped = map_msiexec_exit_code(code);
        assert_eq!(mapped.kind, expected, "código {code:?}");
        assert!(!mapped.message.trim().is_empty());
    }
    assert!(map_msiexec_exit_code(Some(999)).message.contains("999"));
    assert!(map_msiexec_exit_code(Some(1223)).message.contains("UAC"));
}

#[test]
fn parse_sc_query_output_e_falha_classificam_servico() {
    assert_eq!(
        parse_sc_query_output("STATE : 4 RUNNING"),
        ServiceStatus::Running
    );
    assert_eq!(
        parse_sc_query_output("STATE : 1 STOPPED"),
        ServiceStatus::Stopped
    );
    assert_eq!(
        parse_sc_query_output("FAILED 1060: The specified service does not exist"),
        ServiceStatus::Missing
    );
    assert_eq!(parse_sc_query_output(""), ServiceStatus::Missing);
    assert_eq!(
        parse_sc_query_output("qualquer texto"),
        ServiceStatus::Stopped
    );

    assert_eq!(
        service_status_from_failure("erro\nRUNNING"),
        ServiceStatus::Running
    );
    assert_eq!(
        service_status_from_failure("erro\nSTOPPED"),
        ServiceStatus::Stopped
    );
    assert_eq!(service_status_from_failure("1060"), ServiceStatus::Missing);
}

#[test]
fn combine_e_classify_deteccao_do_kloud() {
    let entry = sample_entry(
        "KLOUD_GAMES",
        &format!("MsiExec.exe /I{}", TEST_GUID),
        "machine",
    );
    let missing = combine_kloud_games_detection(None, None, ServiceStatus::Missing);
    assert_eq!(missing.status, KloudGamesStatus::Missing);
    assert_eq!(classify_kloud_games_partial(&missing), None);

    let installed = combine_kloud_games_detection(
        Some("C:\\Program Files\\KLOUD_GAMES\\KLOUD_GAMES.exe".to_owned()),
        Some(entry.clone()),
        ServiceStatus::Running,
    );
    assert_eq!(installed.status, KloudGamesStatus::Installed);
    assert_eq!(classify_kloud_games_partial(&installed), None);

    let exe_orphan = combine_kloud_games_detection(
        Some("C:\\Program Files\\KLOUD_GAMES\\KLOUD_GAMES.exe".to_owned()),
        None,
        ServiceStatus::Missing,
    );
    assert_eq!(exe_orphan.status, KloudGamesStatus::Partial);
    assert_eq!(
        classify_kloud_games_partial(&exe_orphan),
        Some(KloudGamesPartialKind::Exe)
    );
    assert_eq!(
        classify_kloud_games_partial(&exe_orphan).unwrap().as_str(),
        "exe-orphan"
    );

    let registry_orphan = combine_kloud_games_detection(None, Some(entry), ServiceStatus::Missing);
    assert_eq!(
        classify_kloud_games_partial(&registry_orphan),
        Some(KloudGamesPartialKind::Registry)
    );

    let service_orphan = combine_kloud_games_detection(None, None, ServiceStatus::Stopped);
    assert_eq!(service_orphan.status, KloudGamesStatus::Partial);
    assert_eq!(
        classify_kloud_games_partial(&service_orphan),
        Some(KloudGamesPartialKind::Service)
    );
}

#[test]
fn find_kloud_games_exe_in_usa_salvo_candidatos_e_varredura_limitada() {
    let base = temp_dir("exe");
    let saved = base.join("salvo").join("KLOUD_GAMES.exe");
    fs::create_dir_all(saved.parent().unwrap()).unwrap();
    fs::write(&saved, "exe").unwrap();
    let candidate = base.join("candidato").join("KLOUD_GAMES.exe");
    fs::create_dir_all(candidate.parent().unwrap()).unwrap();
    fs::write(&candidate, "exe").unwrap();

    // Salvo existente vence.
    assert_eq!(
        find_kloud_games_exe_in(Some(&saved), std::slice::from_ref(&candidate), &[]),
        Some(saved.clone())
    );
    // Salvo inexistente cai para o candidato direto.
    let missing = base.join("nao-existe.exe");
    assert_eq!(
        find_kloud_games_exe_in(Some(&missing), std::slice::from_ref(&candidate), &[]),
        Some(candidate.clone())
    );
    // Varredura com profundidade ≤ 3 encontra; profundidade 4 não.
    let root = base.join("varredura");
    let deep = root.join("a").join("b").join("c").join("kloud_games.exe");
    fs::create_dir_all(deep.parent().unwrap()).unwrap();
    fs::write(&deep, "exe").unwrap();
    let found = find_kloud_games_exe_in(None, &[], std::slice::from_ref(&root)).unwrap();
    assert_eq!(found, deep);

    let root_depth4 = base.join("varredura4");
    // Caminho a/b/c/d/exe: profundidade 4 fica além do limite.
    let d = root_depth4.join("a").join("b").join("c").join("d");
    fs::create_dir_all(&d).unwrap();
    fs::write(d.join("KLOUD_GAMES.exe"), "exe").unwrap();
    assert_eq!(find_kloud_games_exe_in(None, &[], &[root_depth4]), None);

    // Pastas ignoradas (node_modules/_internal) não são varridas.
    let ignored_root = base.join("ignorado");
    let ignored = ignored_root
        .join("node_modules")
        .join("pkg")
        .join("KLOUD_GAMES.exe");
    fs::create_dir_all(ignored.parent().unwrap()).unwrap();
    fs::write(&ignored, "exe").unwrap();
    assert_eq!(find_kloud_games_exe_in(None, &[], &[ignored_root]), None);

    assert_eq!(
        find_kloud_games_exe_in(None, &[], &[base.join("vazio")]),
        None
    );
}

#[test]
fn reset_kloud_games_state_zera_exe_e_preserva_msi() {
    let appdata = temp_dir("reset");
    let state_path = appdata.join("kolnd-hub").join("kloud-games.paths.json");
    // Arquivo ausente: no-op, não cria arquivo.
    assert!(reset_kloud_games_state_in(&appdata));
    assert!(!state_path.exists());

    fs::create_dir_all(state_path.parent().unwrap()).unwrap();
    fs::write(
        &state_path,
        json!({
            "exePath": "C:\\Program Files\\KLOUD_GAMES\\KLOUD_GAMES.exe",
            "msiPath": "C:\\Apps\\KLOUD_GAMES.msi",
            "installedAt": "2026-12-16T10:00:00.000Z",
            "updatedAt": "2026-12-16T10:00:00.000Z"
        })
        .to_string(),
    )
    .unwrap();
    assert!(reset_kloud_games_state_in(&appdata));
    let raw: Value = serde_json::from_str(&fs::read_to_string(&state_path).unwrap()).unwrap();
    assert!(raw["exePath"].is_null());
    assert!(raw["installedAt"].is_null());
    assert_eq!(raw["msiPath"], json!("C:\\Apps\\KLOUD_GAMES.msi"));
    assert!(raw["updatedAt"]
        .as_str()
        .is_some_and(|value| !value.is_empty()));
}

#[test]
fn checks_do_laudo_em_pastas_temporarias() {
    let appdata = temp_dir("atalhos");
    let programs = appdata
        .join("Microsoft")
        .join("Windows")
        .join("Start Menu")
        .join("Programs");
    fs::create_dir_all(&programs).unwrap();
    assert!(check_shortcuts_gone_in(Some(&appdata)));
    assert!(check_shortcuts_gone_in(None));

    let lnk = programs.join("KLOUD_GAMES.lnk");
    fs::write(&lnk, "atalho").unwrap();
    assert!(!check_shortcuts_gone_in(Some(&appdata)));
    fs::remove_file(&lnk).unwrap();

    let lizard = programs.join("LizardByte").join("KLOUD_GAMES");
    fs::create_dir_all(&lizard).unwrap();
    assert!(!check_shortcuts_gone_in(Some(&appdata)));
    fs::remove_dir_all(lizard.parent().unwrap()).unwrap();
    assert!(check_shortcuts_gone_in(Some(&appdata)));

    let temp = temp_dir("temp");
    assert!(check_temp_cleaned_in(Some(&temp)));
    assert!(check_temp_cleaned_in(None));
    fs::create_dir_all(temp.join("KLOUD_GAMES")).unwrap();
    assert!(!check_temp_cleaned_in(Some(&temp)));

    let existente = temp_dir("config");
    let ausente = existente.join("nao-existe");
    assert!(check_config_gone_in(std::slice::from_ref(&ausente)));
    assert!(!check_config_gone_in(&[existente, ausente]));
    assert!(check_config_gone_in(&[]));
}

#[test]
fn resolve_hub_uninstaller_usa_default_path_registro_exe_ou_msi() {
    let exe_dir = Path::new("C:\\Users\\Exemplo\\AppData\\Local\\Programs\\Kolnd Hub");
    let default_exe = exe_dir.join(DEFAULT_HUB_UNINSTALLER_NAME);
    let not_packaged =
        resolve_hub_uninstaller_from(false, Some(exe_dir), &[], &|path| path == default_exe);
    assert!(!not_packaged.available);
    assert!(not_packaged.target().is_none());

    let by_default =
        resolve_hub_uninstaller_from(true, Some(exe_dir), &[], &|path| path == default_exe);
    assert!(by_default.available);
    assert_eq!(by_default.source.as_deref(), Some("default-path"));
    assert_eq!(by_default.method.as_deref(), Some("exe"));
    assert_eq!(
        by_default.uninstaller_path.as_deref(),
        Some(default_exe.to_string_lossy().as_ref())
    );
    assert_eq!(
        by_default.target(),
        Some(HubUninstallTarget::Exe(
            default_exe.to_string_lossy().into_owned()
        ))
    );

    // Fallback pelo registro: UninstallString aponta para um .exe existente.
    let registry_exe = "C:\\Custom\\Uninstall Hub.exe";
    let entry_exe = sample_entry("Kolnd Hub", &format!("\"{registry_exe}\""), "user");
    let by_registry = resolve_hub_uninstaller_from(true, Some(exe_dir), &[entry_exe], &|path| {
        path == Path::new(registry_exe)
    });
    assert!(by_registry.available);
    assert_eq!(by_registry.source.as_deref(), Some("registry"));
    assert_eq!(by_registry.method.as_deref(), Some("exe"));
    assert_eq!(by_registry.uninstaller_path.as_deref(), Some(registry_exe));

    // Registro só com MSI (ProductCode) — método msi, sem caminho de exe.
    let entry_msi = sample_entry(
        "Kolnd Hub",
        &format!("MsiExec.exe /I{}", TEST_GUID),
        "machine",
    );
    let by_msi = resolve_hub_uninstaller_from(true, Some(exe_dir), &[entry_msi], &|_| false);
    assert!(by_msi.available);
    assert_eq!(by_msi.method.as_deref(), Some("msi"));
    assert_eq!(by_msi.source.as_deref(), Some("registry"));
    assert_eq!(by_msi.uninstaller_path, None);
    assert_eq!(
        by_msi.target(),
        Some(HubUninstallTarget::Msi(TEST_GUID.to_owned()))
    );

    // Entrada sem exe e sem ProductCode: indisponível, mas mantém a entrada.
    let entry_broken = sample_entry("Kolnd Hub", "C:\\Nao\\Existe.exe", "user");
    let broken = resolve_hub_uninstaller_from(true, Some(exe_dir), &[entry_broken], &|_| false);
    assert!(!broken.available);
    assert!(broken.target().is_none());
    assert!(broken.entry.is_some());

    // Outros programas são ignorados.
    let other = sample_entry("Outro Programa", "C:\\Outro\\u.exe", "user");
    let none = resolve_hub_uninstaller_from(true, Some(exe_dir), &[other], &|_| false);
    assert!(!none.available);
}

#[test]
fn hub_uninstall_status_serializa_camel_case() {
    let status = HubUninstallStatus {
        available: true,
        uninstaller_path: Some("C:\\Apps\\Uninstall Kolnd Hub.exe".to_owned()),
        is_packaged: true,
    };
    assert_eq!(
        serde_json::to_value(&status).unwrap(),
        json!({
            "available": true,
            "uninstallerPath": "C:\\Apps\\Uninstall Kolnd Hub.exe",
            "isPackaged": true
        })
    );
    let detection = HubUninstallDetection::unavailable();
    let status = HubUninstallStatus::from_detection(&detection, false);
    assert_eq!(
        serde_json::to_value(&status).unwrap(),
        json!({ "available": false, "uninstallerPath": null, "isPackaged": false })
    );
}
