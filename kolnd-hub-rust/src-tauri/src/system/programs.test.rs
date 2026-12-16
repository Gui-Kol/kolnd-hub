use super::*;
use serde_json::json;

#[test]
fn stable_id_e_estavel_e_ignora_caixa_espacos() {
    let a = stable_id("HKLM:\\Software\\App");
    let b = stable_id("  hklm:\\software\\app  ");
    assert_eq!(a, b);
    assert_eq!(a.len(), 16);
    assert!(a.chars().all(|ch| ch.is_ascii_hexdigit()));
    assert_ne!(a, stable_id("HKLM:\\Software\\Outro"));
}

#[test]
fn classify_uninstaller_reconhece_msi_exe_e_bloqueados() {
    assert_eq!(classify_uninstaller("MsiExec.exe /I{ABCDEF}", ""), "msi");
    assert_eq!(classify_uninstaller("msiexec /x {ABC}", ""), "msi");
    assert_eq!(
        classify_uninstaller("\"C:\\Program Files\\App\\uninstall.exe\" /S", ""),
        "exe"
    );
    assert_eq!(classify_uninstaller("C:\\App\\uninstall.exe", ""), "exe");
    assert_eq!(
        classify_uninstaller("", "\"C:\\App\\quiet.exe\" /quiet"),
        "exe"
    );
    assert_eq!(classify_uninstaller("cmd.exe /c del x", ""), "unsupported");
    assert_eq!(
        classify_uninstaller("\"C:\\Windows\\System32\\powershell.exe\" -c x", ""),
        "unsupported"
    );
    assert_eq!(classify_uninstaller("uninstall.exe", ""), "unsupported");
    assert_eq!(classify_uninstaller("", ""), "none");
}

#[test]
fn build_programs_normaliza_e_deduplica() {
    let raw = json!({
        "programs": [
            {
                "key": "HKLM:\\Software\\Uninstall\\App1",
                "name": "App 1",
                "version": "1.2.3",
                "publisher": "Fabricante",
                "location": "C:\\Program Files\\App1",
                "uninstall": "MsiExec.exe /I{ABC}",
                "sizeKb": 1024,
                "scope": "machine",
                "arch": "64"
            },
            {
                "key": "HKLM:\\Software\\Uninstall\\App1",
                "name": "App 1 duplicado"
            },
            {
                "key": "HKCU:\\Software\\Uninstall\\App2",
                "name": "App 2",
                "uninstall": "cmd.exe /c x",
                "scope": "user",
                "arch": "32"
            },
            { "name": "" },
            "lixo"
        ]
    });
    let programs = build_programs(&raw);
    assert_eq!(programs.len(), 2);
    let app1 = programs.iter().find(|p| p.name == "App 1").unwrap();
    assert_eq!(app1.version.as_deref(), Some("1.2.3"));
    assert_eq!(app1.estimated_size_bytes, Some(1024 * 1024));
    assert_eq!(app1.scope, "machine");
    assert_eq!(app1.architecture.as_deref(), Some("64"));
    assert_eq!(app1.uninstaller, "msi");
    assert!(app1.uninstaller_supported);
    let app2 = programs.iter().find(|p| p.name == "App 2").unwrap();
    assert_eq!(app2.scope, "user");
    assert_eq!(app2.uninstaller, "unsupported");
    assert!(!app2.uninstaller_supported);
    assert!(app2.version.is_none());
}

#[test]
fn build_programs_tolera_objeto_unico_e_lixo() {
    let single = json!({ "programs": { "key": "k", "name": "Unico", "sizeKb": "abc" } });
    let programs = build_programs(&single);
    assert_eq!(programs.len(), 1);
    assert_eq!(programs[0].estimated_size_bytes, None);
    assert_eq!(programs[0].uninstaller, "none");
    assert!(build_programs(&json!({})).is_empty());
    assert!(build_programs(&json!("lixo")).is_empty());
}
