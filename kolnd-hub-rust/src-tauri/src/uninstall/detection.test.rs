//! Testes co-localizados da detecção de desinstalação (lógica pura + parsers).

use super::*;
use serde_json::json;

const TEST_GUID: &str = "{12345678-1234-1234-1234-1234567890AB}";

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
fn is_hub_display_name_reconhece_somente_o_hub() {
    assert!(is_hub_display_name("Kolnd Hub"));
    assert!(is_hub_display_name("  kolnd hub  "));
    assert!(is_hub_display_name("KOLND HUB"));
    assert!(!is_hub_display_name("Kolnd Hub Beta"));
    assert!(!is_hub_display_name("Outro Programa"));
    assert!(!is_hub_display_name(""));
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
            "C:\\Program Files\\Outro\\uninstall.exe {12345678-1234-1234-1234-1234567890ab}"
        ),
        None
    );
    assert_eq!(extract_product_code("MsiExec.exe /I{curto}"), None);
    assert_eq!(
        extract_product_code("MsiExec.exe /I{zzzzzzzz-1234-1234-1234-1234567890ab}"),
        None
    );
    assert_eq!(
        extract_product_code("MsiExec.exe /I{12345678-1234-1234-1234-1234567890ab}"),
        Some(TEST_GUID.to_owned())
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
            "DisplayName": "Outro Programa",
            "DisplayVersion": "1.2.3",
            "Publisher": "Fornecedor",
            "InstallLocation": "C:\\Program Files\\Outro",
            "UninstallString": format!("MsiExec.exe /I{}", TEST_GUID.to_uppercase())
        },
        {
            "scope": "user",
            "DisplayName": "Kolnd Hub",
            "DisplayVersion": "1.5.0",
            "UninstallString": "\"C:\\Users\\x\\AppData\\Local\\Programs\\Kolnd Hub\\Uninstall Kolnd Hub.exe\""
        },
        { "scope": "machine", "DisplayName": "Outro", "UninstallString": "x.exe" },
        { "scope": "both", "DisplayName": "Kolnd Hub", "UninstallString": format!("MsiExec.exe /I{TEST_GUID}") },
        { "scope": "machine", "DisplayName": "Kolnd Hub sem uninstall" }
    ]);
    let entries = parse_uninstall_entries(&array.to_string());
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].display_name, "Kolnd Hub");
    assert_eq!(entries[0].scope, "user");
    assert_eq!(entries[0].product_code, None);
    assert_eq!(entries[0].display_version.as_deref(), Some("1.5.0"));
    assert_eq!(entries[1].scope, "both");
    assert_eq!(entries[1].product_code.as_deref(), Some(TEST_GUID));

    // Objeto único (ConvertTo-Json com uma entrada) e BOM.
    let single = json!({
        "DisplayName": "Kolnd Hub",
        "UninstallString": "C:\\Apps\\Uninstall.exe"
    });
    let single_entries = parse_uninstall_entries(&format!("\u{feff}{}", single));
    assert_eq!(single_entries.len(), 1);
    assert_eq!(single_entries[0].scope, "unknown");

    // UninstallString vazio é ignorado mesmo com nome reconhecido.
    let empty_uninstall = json!({
        "DisplayName": "Kolnd Hub",
        "UninstallString": "   "
    });
    assert!(parse_uninstall_entries(&empty_uninstall.to_string()).is_empty());

    assert!(parse_uninstall_entries("").is_empty());
    assert!(parse_uninstall_entries("   ").is_empty());
    assert!(parse_uninstall_entries("{nao-e-json").is_empty());
    assert!(parse_uninstall_entries("[]").is_empty());
    assert!(parse_uninstall_entries("null").is_empty());
}

#[test]
fn merge_scopes_marca_both_e_mantem_usuario_extra() {
    let machine = vec![
        sample_entry("Kolnd Hub", "C:\\Machine\\Uninstall.exe", "machine"),
        sample_entry("Outro", "C:\\Outro\\Uninstall.exe", "machine"),
    ];
    let mut extra_user = sample_entry(
        "Kolnd Hub",
        format!("MsiExec.exe /I{TEST_GUID}").as_str(),
        "user",
    );
    extra_user.display_version = Some("2.0".to_owned());
    let user = vec![
        sample_entry("Kolnd Hub", "C:\\Machine\\Uninstall.exe", "user"),
        sample_entry("Outro", "C:\\Outro\\Uninstall.exe", "user"),
        extra_user,
    ];
    let merged = merge_scopes(&machine, &user);
    assert_eq!(merged.len(), 3);
    assert_eq!(merged[0].scope, "both");
    assert_eq!(merged[1].scope, "both");
    assert_eq!(merged[2].scope, "user");

    let mut only_user_entry = sample_entry("Kolnd Hub", "C:\\User\\Uninstall.exe", "user");
    only_user_entry.display_version = Some("2.0".to_owned());
    let only_user = vec![only_user_entry];
    let merged = merge_scopes(&machine[..1], &only_user);
    assert_eq!(merged.len(), 2);
    assert_eq!(merged[0].scope, "machine");
    assert_eq!(merged[1].scope, "user");
}

#[test]
fn pick_best_uninstall_entry_prioriza_product_code() {
    assert!(pick_best_uninstall_entry(&[]).is_none());
    let mut plain = sample_entry("Kolnd Hub", "C:\\x\\u.exe", "machine");
    plain.display_version = Some("1.0".to_owned());
    let with_code = sample_entry(
        "Kolnd Hub",
        &format!("MsiExec.exe /I{}", TEST_GUID),
        "machine",
    );

    assert_eq!(
        pick_best_uninstall_entry(&[plain.clone(), with_code.clone()])
            .unwrap()
            .product_code
            .as_deref(),
        Some(TEST_GUID)
    );
    assert_eq!(
        pick_best_uninstall_entry(&[plain]).unwrap().display_name,
        "Kolnd Hub"
    );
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

    // Sem pasta do executável: cai no registro.
    assert!(!resolve_hub_uninstaller_from(true, None, &[], &|_| false).available);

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
