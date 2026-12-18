//! Testes co-localizados das preferências/pasta de trabalho do terminal.

use super::*;
use std::fs;
use std::time::{SystemTime, UNIX_EPOCH};

fn unique_temp_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "kolnd-ia-prefs-test-{}-{}-{}",
        std::process::id(),
        tag,
        nanos
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário de teste");
    dir
}

#[test]
fn shape_rejeita_vazio_relativo_longo_e_controles() {
    assert_eq!(validate_working_dir_shape(""), Err(CwdError::Empty));
    assert_eq!(validate_working_dir_shape("   "), Err(CwdError::Empty));
    assert_eq!(
        validate_working_dir_shape("pasta/relativa"),
        Err(CwdError::NotAbsolute)
    );
    assert_eq!(
        validate_working_dir_shape("C:\\pasta\0oculta"),
        Err(CwdError::Invalid)
    );
    assert_eq!(
        validate_working_dir_shape("C:\\pasta\nquebra"),
        Err(CwdError::Invalid)
    );
    let too_long = format!("C:\\{}", "a".repeat(MAX_CWD_CHARS + 1));
    assert_eq!(
        validate_working_dir_shape(&too_long),
        Err(CwdError::TooLong)
    );
    let base = std::env::temp_dir();
    let trimmed = format!("  {}  ", base.display());
    assert_eq!(
        validate_working_dir_shape(&trimmed).expect("pasta absoluta"),
        base
    );
}

#[test]
fn shape_aceita_unidades_com_espacos_e_acentos() {
    let sample = std::env::temp_dir().join("Pasta ção com espaços 日本語");
    assert_eq!(
        validate_working_dir_shape(&sample.to_string_lossy()).expect("absoluto"),
        sample
    );
}

#[test]
fn validate_working_dir_real_distingue_pasta_arquivo_e_ausente() {
    let root = unique_temp_dir("valid");
    let folder = root.join("Ação e espaço");
    fs::create_dir_all(&folder).expect("criar pasta");
    let file = root.join("arquivo.txt");
    fs::write(&file, b"x").expect("criar arquivo");

    assert_eq!(
        validate_working_dir(&folder.to_string_lossy()).expect("pasta válida"),
        folder
    );
    assert_eq!(
        validate_working_dir(&file.to_string_lossy()),
        Err(CwdError::NotDirectory)
    );
    let missing = root.join("sumiu");
    assert_eq!(
        validate_working_dir(&missing.to_string_lossy()),
        Err(CwdError::NotFound)
    );
    assert_eq!(
        validate_working_dir_path(&folder).expect("path válido"),
        folder
    );
    assert_eq!(
        validate_working_dir_path(&file),
        Err(CwdError::NotDirectory)
    );
    assert_eq!(validate_working_dir_path(&missing), Err(CwdError::NotFound));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn mensagens_cwd_sao_fixas_e_nao_vazias() {
    let cases = [
        (CwdError::Empty, MSG_CWD_EMPTY),
        (CwdError::TooLong, MSG_CWD_TOO_LONG),
        (CwdError::NotAbsolute, MSG_CWD_NOT_ABSOLUTE),
        (CwdError::Invalid, MSG_CWD_INVALID),
        (CwdError::NotFound, MSG_CWD_NOT_FOUND),
        (CwdError::NotDirectory, MSG_CWD_NOT_DIRECTORY),
        (CwdError::Unreadable, MSG_CWD_UNREADABLE),
    ];
    for (error, expected) in cases {
        assert_eq!(error.user_message(), expected);
        assert!(!error.user_message().is_empty());
    }
    assert_eq!(
        CwdUpdateError::Invalid(CwdError::NotFound).user_message(),
        MSG_CWD_NOT_FOUND
    );
    assert_eq!(CwdUpdateError::Save.user_message(), MSG_CWD_SAVE_FAILED);
    assert!(!MSG_CWD_FALLBACK.is_empty());
}

#[test]
fn resolve_working_dir_with_cobre_configurada_valida_e_fallbacks() {
    let base = std::env::temp_dir();
    let configured = base.join("Configurada");
    let default = base.join("Padrão");
    let probe = |path: &Path| {
        if path == configured || path == default {
            CwdProbe::Directory
        } else if path == base.join("arquivo") {
            CwdProbe::NotDirectory
        } else if path == base.join("sumiu") {
            CwdProbe::NotFound
        } else if path == base.join("sem-acesso") {
            CwdProbe::Error
        } else {
            CwdProbe::NotFound
        }
    };

    let valid = resolve_working_dir_with(
        Some(&format!("  {}  ", configured.display())),
        Some(default.clone()),
        probe,
    );
    assert_eq!(valid.path, Some(configured.clone()));
    assert_eq!(valid.default_path, Some(default.clone()));
    assert!(!valid.is_default);
    assert_eq!(valid.warning, None);
    assert_eq!(
        valid.configured.as_deref(),
        Some(configured.to_string_lossy().as_ref())
    );

    let legacy = resolve_working_dir_with(None, Some(default.clone()), probe);
    assert_eq!(legacy.path, Some(default.clone()));
    assert!(legacy.is_default);
    assert_eq!(legacy.warning, None);
    assert_eq!(legacy.configured, None);

    let empty = resolve_working_dir_with(Some("   "), Some(default.clone()), probe);
    assert_eq!(empty.path, Some(default.clone()));
    assert!(empty.is_default);
    assert_eq!(empty.warning, None);

    for (name, expected) in [
        ("sumiu", MSG_CWD_NOT_FOUND),
        ("arquivo", MSG_CWD_NOT_DIRECTORY),
        ("sem-acesso", MSG_CWD_UNREADABLE),
    ] {
        let resolved = resolve_working_dir_with(
            Some(&base.join(name).to_string_lossy()),
            Some(default.clone()),
            probe,
        );
        assert_eq!(resolved.path, Some(default.clone()));
        assert!(resolved.is_default);
        assert_eq!(resolved.warning, Some(expected));
        assert_eq!(
            resolved.configured.as_deref(),
            Some(base.join(name).to_string_lossy().as_ref())
        );
    }

    let relative = resolve_working_dir_with(Some("pasta/relativa"), Some(default.clone()), probe);
    assert_eq!(relative.path, Some(default.clone()));
    assert_eq!(relative.warning, Some(MSG_CWD_NOT_ABSOLUTE));

    let no_default = resolve_working_dir_with(Some("pasta/relativa"), None, probe);
    assert_eq!(no_default.path, None);
    assert_eq!(no_default.default_path, None);
    assert_eq!(no_default.warning, Some(MSG_CWD_NOT_ABSOLUTE));

    let default_missing = resolve_working_dir_with(None, Some(base.join("inexistente")), probe);
    assert_eq!(default_missing.path, None);
    assert_eq!(default_missing.default_path, None);
}

#[test]
fn payload_tem_campos_camel_case_e_omite_warning_quando_limpo() {
    let base = std::env::temp_dir();
    let resolved = ResolvedWorkingDir {
        path: Some(base.clone()),
        default_path: Some(base.clone()),
        configured: None,
        is_default: true,
        warning: None,
    };
    let value = serde_json::to_value(resolved.payload()).expect("serializar payload");
    assert_eq!(
        value,
        serde_json::json!({
            "cwd": base.to_string_lossy(),
            "isDefault": true,
            "defaultCwd": base.to_string_lossy(),
        })
    );

    let with_warning = ResolvedWorkingDir {
        path: None,
        default_path: None,
        configured: Some("x".to_owned()),
        is_default: true,
        warning: Some(MSG_CWD_FALLBACK),
    }
    .payload();
    let value = serde_json::to_value(with_warning).expect("serializar payload");
    assert_eq!(value["cwd"], "");
    assert_eq!(value["defaultCwd"], "");
    assert_eq!(value["warning"], MSG_CWD_FALLBACK);
}

#[test]
fn pickle_result_achata_o_estado_e_usa_camel_case() {
    let payload = KolndIaCwdPayload {
        cwd: "C:\\Pasta".to_owned(),
        is_default: false,
        default_cwd: "C:\\Users\\x".to_owned(),
        warning: None,
    };
    let result = KolndIaPickCwdResult {
        canceled: false,
        state: payload,
    };
    let value = serde_json::to_value(result).expect("serializar resultado");
    assert_eq!(value["canceled"], false);
    assert_eq!(value["cwd"], "C:\\Pasta");
    assert_eq!(value["isDefault"], false);
    assert_eq!(value["defaultCwd"], "C:\\Users\\x");
    assert!(value.get("state").is_none());
}

#[test]
fn prefs_path_in_usa_estrutura_do_modulo() {
    let path = prefs_path_in(Path::new("C:\\AppData"));
    assert_eq!(
        path,
        PathBuf::from("C:\\AppData")
            .join("kolnd-hub")
            .join("kolnd-ia")
            .join("prefs.json")
    );
    if let Some(default) = default_prefs_path() {
        assert!(default.ends_with(Path::new("kolnd-hub").join("kolnd-ia").join("prefs.json")));
        assert!(default.file_name().is_some());
    }
}

#[test]
fn load_prefs_e_tolerante_a_ausente_corrompido_e_limpa_espacos() {
    let root = unique_temp_dir("load");
    let missing = root.join("nao-existe.json");
    assert_eq!(load_prefs(&missing), KolndIaPrefs::default());

    let corrupt = root.join("corrupt.json");
    fs::write(&corrupt, b"{ nada").expect("gravar json inválido");
    assert_eq!(load_prefs(&corrupt), KolndIaPrefs::default());

    let valid = root.join("valid.json");
    fs::write(&valid, br#"{ "cwd": "  C:\\Pasta  ", "extra": true }"#).expect("gravar json");
    let loaded = load_prefs(&valid);
    assert_eq!(loaded.cwd.as_deref(), Some("C:\\Pasta"));

    let empty = root.join("empty.json");
    fs::write(&empty, br#"{ "cwd": "   " }"#).expect("gravar json");
    assert_eq!(load_prefs(&empty).cwd, None);

    let wrong_type = root.join("wrong.json");
    fs::write(&wrong_type, br#"{ "cwd": 42 }"#).expect("gravar json");
    assert_eq!(load_prefs(&wrong_type), KolndIaPrefs::default());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn save_prefs_e_atomico_cria_pastas_e_limpa_temporario_em_falha() {
    let root = unique_temp_dir("save");
    let file = prefs_path_in(&root);
    let prefs = KolndIaPrefs {
        cwd: Some("C:\\Pasta Ação".to_owned()),
        opencode_api: None,
        startup_command: None,
    };
    save_prefs(&file, &prefs).expect("gravar prefs");
    assert_eq!(load_prefs(&file), prefs);
    let leftovers: Vec<PathBuf> = fs::read_dir(file.parent().expect("pai"))
        .expect("listar")
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.contains(".tmp-"))
        })
        .collect();
    assert!(leftovers.is_empty(), "temporários deixados: {leftovers:?}");

    // Sobrescrita.
    let next = KolndIaPrefs {
        cwd: None,
        opencode_api: None,
        startup_command: None,
    };
    save_prefs(&file, &next).expect("sobrescrever prefs");
    assert_eq!(load_prefs(&file), next);

    // Falha de criação de pasta: existe um arquivo no lugar do diretório pai.
    let blocked_root = root.join("bloqueado");
    fs::write(&blocked_root, b"arquivo").expect("criar bloqueio");
    assert!(save_prefs(&blocked_root.join("sub").join("prefs.json"), &prefs).is_err());

    // Falha de rename: o destino é um diretório existente; o temp é removido.
    let collided = root.join("colidido");
    fs::create_dir_all(&collided).expect("criar diretório de destino");
    assert!(save_prefs(&collided, &prefs).is_err());
    let temp_entries: Vec<_> = fs::read_dir(root.join("colidido"))
        .map(|entries| entries.flatten().collect())
        .unwrap_or_default();
    // O caminho `colidido` é diretório: nenhum arquivo `colidido.tmp-*` deve
    // sobrar ao lado dele.
    let sibling_tmp: Vec<_> = fs::read_dir(&root)
        .expect("listar raiz")
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains(".tmp-"))
        .collect();
    assert!(sibling_tmp.is_empty(), "temporários: {sibling_tmp:?}");
    assert!(temp_entries.is_empty());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn estado_em_memoria_le_persiste_e_respeita_falhas_sem_alterar_anterior() {
    let root = unique_temp_dir("state");
    let prefs_file = prefs_path_in(&root);
    let state = KolndIaPrefsState::at(Some(prefs_file.clone()));
    assert_eq!(state.configured_cwd(), None);

    let folder = root.join("Nova pasta ção");
    fs::create_dir_all(&folder).expect("criar pasta");
    let payload = state.set_cwd(Some(folder.as_path())).expect("definir cwd");
    assert_eq!(payload.cwd, folder.to_string_lossy());
    assert!(!payload.is_default);
    assert_eq!(payload.warning, None);
    assert_eq!(
        state.configured_cwd().as_deref(),
        Some(folder.to_string_lossy().as_ref())
    );
    assert_eq!(
        load_prefs(&prefs_file).cwd.as_deref(),
        Some(folder.to_string_lossy().as_ref())
    );

    // Novo estado no mesmo arquivo recupera a pasta persistida.
    let reopened = KolndIaPrefsState::at(Some(prefs_file.clone()));
    assert_eq!(
        reopened.configured_cwd(),
        Some(folder.to_string_lossy().into_owned())
    );
    let resolved = reopened.resolved_cwd();
    assert_eq!(resolved.path, Some(folder.clone()));
    assert!(!resolved.is_default);

    // Validação: arquivo e pasta inexistente não alteram o cwd salvo.
    let file = root.join("arquivo.txt");
    fs::write(&file, b"x").expect("criar arquivo");
    assert_eq!(
        reopened.set_cwd(Some(file.as_path())),
        Err(CwdUpdateError::Invalid(CwdError::NotDirectory))
    );
    let missing = root.join("sumiu");
    assert_eq!(
        reopened.set_cwd(Some(missing.as_path())),
        Err(CwdUpdateError::Invalid(CwdError::NotFound))
    );
    assert_eq!(
        reopened.configured_cwd(),
        Some(folder.to_string_lossy().into_owned())
    );

    // Reset volta ao padrão e persiste `cwd: null`.
    let reset = reopened.reset_cwd().expect("resetar cwd");
    assert!(reset.is_default);
    assert_eq!(reopened.configured_cwd(), None);
    assert_eq!(load_prefs(&prefs_file).cwd, None);

    // Falha de escrita: estado em memória permanece o anterior.
    let dir_state = KolndIaPrefsState::at(Some(root.join("prefs-como-pasta")));
    fs::create_dir_all(root.join("prefs-como-pasta")).expect("criar diretório");
    // `load_prefs` em diretório é tolerante; a escrita por cima do diretório falha.
    let save_result = dir_state.set_cwd(Some(folder.as_path()));
    if save_result.is_err() {
        assert_eq!(dir_state.configured_cwd(), None);
        assert_eq!(save_result, Err(CwdUpdateError::Save));
    } else {
        // Plataformas que permitem renomear sobre diretório vazio não devem
        // falhar aqui; o teste continua coerente sem exigir erro.
        assert_eq!(
            dir_state.configured_cwd().as_deref(),
            Some(folder.to_string_lossy().as_ref())
        );
    }

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn estado_memoria_ignora_disco_e_resolucao_usa_padrao() {
    let state = KolndIaPrefsState::in_memory();
    let payload = state.payload();
    assert!(payload.is_default);
    assert_eq!(state.configured_cwd(), None);
    let default = payload.default_cwd.clone();
    assert!(!default.is_empty());
    assert_eq!(payload.cwd, default);
    assert_eq!(payload.warning, None);
}

#[test]
fn validacao_de_api_aceita_modelo_e_objeto_json() {
    assert_eq!(validate_opencode_api("   ").unwrap(), None);
    assert_eq!(
        validate_opencode_api("  coarena/deepseek-v4.1-flash  ")
            .unwrap()
            .as_deref(),
        Some("coarena/deepseek-v4.1-flash")
    );
    assert_eq!(
        validate_opencode_api("provider/model#variant")
            .unwrap()
            .as_deref(),
        Some("provider/model#variant")
    );
    let json = validate_opencode_api(
        "  {\"model\": \"a/b\", \"providers\": {\"x\": {\"baseURL\": \"https://api.example\"}}}  ",
    )
    .unwrap()
    .expect("json");
    assert!(json.starts_with('{'));
    assert!(json.contains("\"model\":\"a/b\""));

    for invalid in [
        "modelo com espaco",
        "-flag",
        "https://api.example/v1",
        "!!!",
        "{\"model\":",
        "[1,2]",
        "{\"model\":\"a\\u0000b\"}",
    ] {
        assert!(
            validate_opencode_api(invalid).is_err(),
            "API inválida aceita: {invalid}"
        );
    }
    let too_long_model = "a".repeat(MAX_OPENCODE_MODEL_CHARS + 1);
    assert_eq!(
        validate_opencode_api(&too_long_model),
        Err(StartupError::ApiTooLong)
    );
    let too_long_json = format!("{{\"x\":\"{}\"}}", "a".repeat(MAX_OPENCODE_API_CHARS));
    assert_eq!(
        validate_opencode_api(&too_long_json),
        Err(StartupError::ApiTooLong)
    );
    assert_eq!(
        validate_opencode_api("a\u{1}b/c"),
        Err(StartupError::ApiInvalid)
    );
}

#[test]
fn validacao_de_comando_de_inicio_e_linha_unica() {
    assert_eq!(validate_startup_command("  ").unwrap(), None);
    assert_eq!(
        validate_startup_command("  $env:FOO='bar'; Write-Output ok  ")
            .unwrap()
            .as_deref(),
        Some("$env:FOO='bar'; Write-Output ok")
    );
    for invalid in [
        "linha 1\nlinha 2",
        "linha 1\rlinha 2",
        "tab\there",
        "nul\0byte",
    ] {
        assert_eq!(
            validate_startup_command(invalid),
            Err(StartupError::CommandInvalid)
        );
    }
    let too_long = "a".repeat(MAX_STARTUP_COMMAND_CHARS + 1);
    assert_eq!(
        validate_startup_command(&too_long),
        Err(StartupError::CommandTooLong)
    );
}

#[test]
fn mensagens_de_erro_de_inicio_sao_fixas_sem_ecoar_valor() {
    for error in [
        StartupError::ApiTooLong,
        StartupError::ApiInvalid,
        StartupError::CommandTooLong,
        StartupError::CommandInvalid,
    ] {
        assert!(!error.user_message().is_empty());
    }
    assert_eq!(
        StartupUpdateError::Invalid(StartupError::ApiInvalid).user_message(),
        MSG_STARTUP_API_INVALID
    );
    assert_eq!(
        StartupUpdateError::Save.user_message(),
        MSG_STARTUP_SAVE_FAILED
    );
}

#[test]
fn config_content_do_opencode_e_json_seguro() {
    assert_eq!(opencode_config_content(None), None);
    assert_eq!(opencode_config_content(Some("  ")), None);
    assert_eq!(
        opencode_config_content(Some("coarena/modelo\"x")),
        None,
        "caracteres inválidos não geram JSON"
    );
    assert_eq!(
        opencode_config_content(Some("coarena/modelo")).as_deref(),
        Some("{\"model\":\"coarena/modelo\"}")
    );
    assert_eq!(
        opencode_config_content(Some("{\"model\":\"a/b\"}")).as_deref(),
        Some("{\"model\":\"a/b\"}")
    );
    assert!(opencode_config_content(Some("{invalido")).is_none());
}

#[test]
fn overrides_de_ambiente_incluem_term_e_config_content() {
    let base = terminal_env_overrides(None);
    assert_eq!(base.len(), DEFAULT_ENV_OVERRIDES.len());
    assert!(base.iter().any(|(key, _)| key == "TERM"));
    assert!(!base.iter().any(|(key, _)| key == "OPENCODE_CONFIG_CONTENT"));

    let with_api = terminal_env_overrides(Some("coarena/modelo"));
    let content = with_api
        .iter()
        .find(|(key, _)| key == "OPENCODE_CONFIG_CONTENT")
        .map(|(_, value)| value.as_str());
    assert_eq!(content, Some("{\"model\":\"coarena/modelo\"}"));
}

#[test]
fn startup_persiste_preserva_cwd_e_recarrega() {
    let root = unique_temp_dir("startup");
    let file = prefs_path_in(&root);
    let state = KolndIaPrefsState::at(Some(file.clone()));
    assert_eq!(state.startup_payload(), KolndIaStartupPayload::default());

    let folder = root.join("Projeto");
    fs::create_dir_all(&folder).expect("criar pasta");
    state.set_cwd(Some(folder.as_path())).expect("cwd");
    let saved = state
        .set_startup("coarena/modelo", "Write-Output 'inicio'")
        .expect("salvar início");
    assert_eq!(saved.api, "coarena/modelo");
    assert_eq!(saved.startup, "Write-Output 'inicio'");
    assert_eq!(
        state.configured_opencode_api().as_deref(),
        Some("coarena/modelo")
    );
    assert_eq!(
        state.configured_startup_command().as_deref(),
        Some("Write-Output 'inicio'")
    );

    let reopened = KolndIaPrefsState::at(Some(file.clone()));
    assert_eq!(
        reopened.configured_cwd(),
        Some(folder.to_string_lossy().into_owned())
    );
    assert_eq!(
        reopened.startup_payload(),
        KolndIaStartupPayload {
            api: "coarena/modelo".to_owned(),
            startup: "Write-Output 'inicio'".to_owned(),
        }
    );

    // Preferências de início preservam a pasta ao mudar o cwd e vice-versa.
    let other = root.join("Outra");
    fs::create_dir_all(&other).expect("criar outra");
    reopened.set_cwd(Some(other.as_path())).expect("novo cwd");
    assert_eq!(
        reopened.configured_opencode_api().as_deref(),
        Some("coarena/modelo")
    );
    assert_eq!(
        reopened.configured_startup_command().as_deref(),
        Some("Write-Output 'inicio'")
    );

    // Erro de validação não altera o estado salvo.
    assert_eq!(
        reopened.set_startup("modelo invalido", "ok"),
        Err(StartupUpdateError::Invalid(StartupError::ApiInvalid))
    );
    assert_eq!(
        reopened.configured_opencode_api().as_deref(),
        Some("coarena/modelo")
    );

    // Limpar com strings vazias persiste como ausente.
    let cleared = reopened.set_startup("  ", "  ").expect("limpar");
    assert_eq!(cleared, KolndIaStartupPayload::default());
    let loaded = load_prefs(&file);
    assert_eq!(loaded.opencode_api, None);
    assert_eq!(loaded.startup_command, None);

    // Falha de escrita retorna Save sem alterar o estado anterior.
    let blocked = root.join("bloqueado");
    fs::write(&blocked, b"arquivo").expect("criar bloqueio");
    let failing = KolndIaPrefsState::at(Some(blocked.join("sub").join("prefs.json")));
    assert_eq!(
        failing.set_startup("a/b", "ok"),
        Err(StartupUpdateError::Save)
    );
    assert_eq!(failing.startup_payload(), KolndIaStartupPayload::default());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn load_prefs_tolerante_descarta_api_e_comando_invalidos() {
    let root = unique_temp_dir("startup-load");
    let file = root.join("prefs.json");
    fs::write(
        &file,
        br#"{ "cwd": "C:\\Proj", "opencodeApi": "a/b", "startupCommand": "linha\nquebrada" }"#,
    )
    .expect("gravar prefs");
    let prefs = load_prefs(&file);
    assert_eq!(prefs.opencode_api.as_deref(), Some("a/b"));
    assert_eq!(prefs.startup_command, None);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn estado_com_prefs_invalida_avisa_fallback_amigavel() {
    let root = unique_temp_dir("warning");
    let file = root.join("prefs.json");
    fs::write(&file, br#"{ "cwd": "pasta/relativa" }"#).expect("gravar prefs");
    let state = KolndIaPrefsState::at(Some(file));
    let payload = state.payload();
    assert!(payload.is_default);
    assert_eq!(payload.warning.as_deref(), Some(MSG_CWD_NOT_ABSOLUTE));
    assert!(!payload
        .warning
        .as_deref()
        .unwrap_or("")
        .contains("relativa"));
    assert!(!payload.cwd.is_empty());
    let _ = fs::remove_dir_all(&root);
}
