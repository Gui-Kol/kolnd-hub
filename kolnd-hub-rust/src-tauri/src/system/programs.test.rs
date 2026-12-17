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

#[test]
fn classify_uninstaller_bloqueia_pasta_do_windows_e_prefere_uninstall() {
    assert_eq!(
        classify_uninstaller(
            "C:\\Windows\\System32\\rundll32.exe foo",
            "\"C:\\App\\quiet.exe\" /S"
        ),
        "unsupported"
    );
    assert_eq!(
        classify_uninstaller(
            "\"C:\\Program Files\\App\\uninstall.exe\" /S",
            "\"C:\\Outro\\quiet.exe\""
        ),
        "exe"
    );
    assert!(is_under_windows_directory("C:\\Windows\\System32\\x.exe"));
    assert!(is_under_windows_directory("c:/windows"));
    assert!(!is_under_windows_directory("C:\\WindowsApps\\x.exe"));
    assert!(!is_under_windows_directory("C:\\Program Files\\x.exe"));
}

#[test]
fn tokenizer_windows_respeita_aspas_e_barras() {
    assert_eq!(
        parse_windows_command_line("\"C:\\Program Files\\App\\un.exe\" /S /arg=\"a b\""),
        vec![
            "C:\\Program Files\\App\\un.exe".to_owned(),
            "/S".to_owned(),
            "/arg=a b".to_owned(),
        ]
    );
    assert_eq!(
        parse_windows_command_line("C:\\A\\b.exe   /x\t/y"),
        vec!["C:\\A\\b.exe".to_owned(), "/x".to_owned(), "/y".to_owned()]
    );
    assert_eq!(
        parse_windows_command_line(r#""C:\A\b.exe" "a\\"b""#),
        vec!["C:\\A\\b.exe".to_owned(), "a\\b".to_owned()]
    );
    assert!(parse_windows_command_line("").is_empty());
}

#[test]
fn extract_msi_product_code_valida_guid_canonico() {
    let raw = "MsiExec.exe /I{12345678-1234-1234-1234-1234567890ab} /qn";
    assert_eq!(
        extract_msi_product_code(raw).as_deref(),
        Some("{12345678-1234-1234-1234-1234567890AB}")
    );
    assert_eq!(
        extract_msi_product_code("msiexec /x \"{12345678-1234-1234-1234-1234567890AB}\""),
        Some("{12345678-1234-1234-1234-1234567890AB}".to_owned())
    );
    assert_eq!(
        extract_msi_product_code("MsiExec.exe /I {ABCDEF01-2345-6789-ABCD-EF0123456789}"),
        Some("{ABCDEF01-2345-6789-ABCD-EF0123456789}".to_owned())
    );
    assert_eq!(extract_msi_product_code("MsiExec.exe /I{ABCDEF}"), None);
    assert_eq!(extract_msi_product_code("MsiExec.exe /q"), None);
    assert_eq!(extract_msi_product_code(""), None);
}

#[test]
fn resolve_uninstall_command_aplica_allowlist() {
    let msi =
        resolve_uninstall_command("MsiExec.exe /X{12345678-1234-1234-1234-1234567890ab}").unwrap();
    assert_eq!(
        msi,
        UninstallCommand::Msi {
            product_code: "{12345678-1234-1234-1234-1234567890AB}".to_owned()
        }
    );
    let exe = resolve_uninstall_command("\"C:\\App\\uninstall.exe\" /S /quiet").unwrap();
    assert_eq!(
        exe,
        UninstallCommand::Exe {
            exe: "C:\\App\\uninstall.exe".to_owned(),
            args: vec!["/S".to_owned(), "/quiet".to_owned()]
        }
    );
    assert_eq!(exe.kind(), "exe");
    assert!(resolve_uninstall_command("").is_err());
    assert!(resolve_uninstall_command("   ").is_err());
    assert!(resolve_uninstall_command("MsiExec.exe /I").is_err());
    assert!(resolve_uninstall_command("cmd.exe /c del x").is_err());
    assert!(resolve_uninstall_command("\"C:\\Windows\\System32\\foo.exe\" /S").is_err());
    assert!(resolve_uninstall_command("uninstall.exe /S").is_err());
    assert!(resolve_uninstall_command("\"\\\\server\\share\\un.exe\" /S").is_ok());
}

#[test]
fn nomes_protegidos_e_validacao_de_payload() {
    assert!(is_protected_program_name("Kolnd Hub"));
    assert!(is_protected_program_name("KLOUD_GAMES"));
    assert!(is_protected_program_name("  Kolnd™ Hub  "));
    assert!(!is_protected_program_name("Firefox"));
    assert!(!is_protected_program_name(""));

    assert_eq!(
        validate_uninstall_payload(&json!({ "id": "ABCDEF0123456789" })).unwrap(),
        ProgramUninstallPayload {
            id: "abcdef0123456789".to_owned(),
            elevated: false
        }
    );
    assert_eq!(
        validate_uninstall_payload(&json!({ "id": "abc", "elevated": true })).unwrap(),
        ProgramUninstallPayload {
            id: "abc".to_owned(),
            elevated: true
        }
    );
    assert!(validate_uninstall_payload(&json!({})).is_err());
    assert!(validate_uninstall_payload(&json!({ "id": "xyz" })).is_err());
    assert!(validate_uninstall_payload(&json!({ "id": "abc", "elevated": "sim" })).is_err());
    assert!(validate_uninstall_payload(&json!({ "id": "abc", "extra": 1 })).is_err());
    assert!(validate_uninstall_payload(&json!({ "id": "a".repeat(65) })).is_err());
}

#[test]
fn result_from_run_traduz_sucesso_cancelamento_e_elevacao() {
    let ok = ProcessOutput {
        code: Some(0),
        stdout: "ok".to_owned(),
        stderr: String::new(),
        timed_out: false,
        cancelled: false,
        spawn_error: false,
    };
    let success = result_from_run(&ok, "exe");
    assert!(success.ok);
    assert!(success.error.is_none());
    assert_eq!(success.detail.as_deref(), Some("ok"));

    let reboot = ProcessOutput {
        code: Some(3010),
        ..ok.clone()
    };
    let result = result_from_run(&reboot, "msi");
    assert!(result.ok);
    assert!(result.needs_reboot);

    let already = ProcessOutput {
        code: Some(1605),
        ..ok.clone()
    };
    assert!(result_from_run(&already, "msi").ok);
    assert!(!result_from_run(&already, "exe").ok);
    assert!(result_from_run(&already, "exe")
        .error
        .unwrap()
        .contains("já não estava instalado"));

    let cancelled = ProcessOutput {
        code: Some(1602),
        ..ok.clone()
    };
    assert_eq!(
        result_from_run(&cancelled, "msi").error.as_deref(),
        Some("Cancelado por você.")
    );

    let needs_admin = ProcessOutput {
        code: None,
        stdout: String::new(),
        stderr: "O sistema solicitou elevação (erro 740)".to_owned(),
        timed_out: false,
        cancelled: false,
        spawn_error: true,
    };
    let result = result_from_run(&needs_admin, "exe");
    assert!(!result.ok);
    assert!(result.needs_admin);
    assert!(result.error.unwrap().contains("administrador"));

    let uac = ProcessOutput {
        code: Some(1),
        stdout: String::new(),
        stderr: "The operation was canceled by the user".to_owned(),
        timed_out: false,
        cancelled: false,
        spawn_error: false,
    };
    let result = result_from_run(&uac, "msi");
    assert!(!result.ok);
    assert!(result.error.unwrap().contains("UAC"));

    let timed_out = ProcessOutput {
        code: None,
        stdout: String::new(),
        stderr: String::new(),
        timed_out: true,
        cancelled: false,
        spawn_error: false,
    };
    assert!(result_from_run(&timed_out, "exe")
        .error
        .unwrap()
        .contains("tempo limite"));

    let unknown = ProcessOutput {
        code: Some(1603),
        ..ok.clone()
    };
    assert!(result_from_run(&unknown, "msi")
        .error
        .unwrap()
        .contains("1603"));
    let spawn = ProcessOutput {
        code: None,
        stdout: String::new(),
        stderr: "falhou".to_owned(),
        timed_out: false,
        cancelled: false,
        spawn_error: true,
    };
    assert!(result_from_run(&spawn, "exe")
        .error
        .unwrap()
        .contains("iniciar"));
    let detail_long = ProcessOutput {
        code: Some(0),
        stdout: "x".repeat(PROGRAM_OUTPUT_LIMIT + 10),
        stderr: String::new(),
        timed_out: false,
        cancelled: false,
        spawn_error: false,
    };
    assert_eq!(
        result_from_run(&detail_long, "exe")
            .detail
            .unwrap()
            .chars()
            .count(),
        PROGRAM_OUTPUT_LIMIT
    );
}

#[test]
fn execute_resolved_with_usa_runner_injetavel() {
    let prepared = ResolvedProgram {
        id: "abcdef".to_owned(),
        name: "App".to_owned(),
        command: UninstallCommand::Exe {
            exe: "C:\\App\\un.exe".to_owned(),
            args: vec!["/S".to_owned()],
        },
    };
    let mut seen: Option<(UninstallCommand, bool)> = None;
    let result = execute_resolved_with(&prepared, true, |command, elevated| {
        seen = Some((command.clone(), elevated));
        ProcessOutput {
            code: Some(0),
            stdout: String::new(),
            stderr: String::new(),
            timed_out: false,
            cancelled: false,
            spawn_error: false,
        }
    });
    assert!(result.ok);
    assert_eq!(result.id, "abcdef");
    assert_eq!(result.name, "App");
    assert_eq!(
        seen,
        Some((
            UninstallCommand::Exe {
                exe: "C:\\App\\un.exe".to_owned(),
                args: vec!["/S".to_owned()]
            },
            true
        ))
    );
}

#[test]
fn guarda_de_reentrancia_bloqueia_segunda_desinstalacao() {
    let state = ProgramUninstallState::new();
    assert!(!state.is_running());
    let guard = state.try_begin().unwrap();
    assert!(state.is_running());
    assert!(state.try_begin().is_none());
    drop(guard);
    assert!(!state.is_running());
    let _again = state.try_begin().unwrap();
}

#[test]
fn scripts_elevados_escapam_argumentos() {
    let inner = exe_inner_script("C:\\App's\\un.exe", &["/S".to_owned(), "it's".to_owned()]);
    assert!(inner.contains("'C:\\App''s\\un.exe'"));
    assert!(inner.contains("'it''s'"));
    let runner = build_elevated_runner(&inner);
    assert!(runner.contains("-Verb RunAs"));
    assert!(runner.contains("-EncodedCommand"));
    let msi = msi_inner_script("{12345678-1234-1234-1234-1234567890AB}");
    assert!(msi.contains("msiexec.exe"));
    assert!(msi.contains("/qn"));
    let no_args = exe_inner_script("C:\\App\\un.exe", &[]);
    assert!(!no_args.contains("-ArgumentList"));
}
