//! Testes co-localizados da validação de IPC: regras genéricas, validadores
//! dedicados, handlers representativos (lógica pura) e invariantes de fluxo.

use super::*;
use crate::ipc::{
    handle_validate_category, handle_validate_clipboard_text, handle_validate_exe_path,
    handle_validate_external_url, handle_validate_flag, handle_validate_game_id,
    handle_validate_launch, run_destructive_command, run_normal_command, IpcError, IpcErrorCode,
    IpcFlowState, IpcResponse,
};
use serde_json::json;

const STRICT_ALLOWED: [&str; 2] = ["a", "b"];
const STRICT_REQUIRED: [&str; 1] = ["a"];

// ── Validadores genéricos ────────────────────────────────────────────────

#[test]
fn bounded_string_valida_tipo_vazio_e_tamanho() {
    let rule = BoundedString::new("campo", 5);
    assert_eq!(rule.validate(&json!("abc")).unwrap(), "abc");
    // O limite mede o texto sem espaços nas pontas, como isValidId/isValidExePath.
    assert_eq!(rule.validate(&json!("  abcde  ")).unwrap(), "  abcde  ");

    assert_eq!(
        rule.validate(&json!(42)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        rule.validate(&json!("")).unwrap_err().failure,
        ValidationFailure::Empty
    );
    assert_eq!(
        rule.validate(&json!("   ")).unwrap_err().failure,
        ValidationFailure::Empty
    );
    assert_eq!(
        rule.validate(&json!("abcdef")).unwrap_err().failure,
        ValidationFailure::TooLong
    );
}

#[test]
fn strict_bool_recusa_valores_nao_booleanos() {
    let rule = StrictBool::new("flag");
    assert!(rule.validate(&json!(true)).unwrap());
    assert!(!rule.validate(&json!(false)).unwrap());
    assert_eq!(
        rule.validate(&json!(1)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        rule.validate(&json!("true")).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        rule.validate(&json!(null)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn whitelist_aceita_apenas_valores_listados() {
    const ALLOWED: [&str; 2] = ["um", "dois"];
    let rule = Whitelist {
        field: "enum",
        allowed: &ALLOWED,
    };
    assert_eq!(rule.validate(&json!("um")).unwrap(), "um");
    assert_eq!(
        rule.validate(&json!("tres")).unwrap_err().failure,
        ValidationFailure::NotAllowed
    );
    assert_eq!(
        rule.validate(&json!(2)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn strict_object_rejeita_chave_desconhecida_e_campo_ausente() {
    let rule = StrictObject {
        field: "payload",
        allowed: &STRICT_ALLOWED,
        required: &STRICT_REQUIRED,
    };
    let valid = rule.validate(&json!({ "a": 1, "b": "x" })).unwrap();
    assert_eq!(valid.get("a"), Some(&json!(1)));
    assert_eq!(
        rule.validate(&json!({ "a": 1, "extra": true }))
            .unwrap_err()
            .failure,
        ValidationFailure::UnknownField
    );
    assert_eq!(
        rule.validate(&json!({ "b": "x" })).unwrap_err().failure,
        ValidationFailure::MissingField
    );
    assert_eq!(
        rule.validate(&json!(["a"])).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
}

// ── Validadores dedicados ────────────────────────────────────────────────

#[test]
fn validate_id_aceita_limite_e_rejeita_lixo() {
    assert_eq!(validate_id(&json!("jogo-1")).unwrap(), "jogo-1");
    let max = "x".repeat(GAME_ID_MAX_LENGTH);
    assert_eq!(validate_id(&json!(max)).unwrap().len(), GAME_ID_MAX_LENGTH);
    assert_eq!(
        validate_id(&json!("x".repeat(GAME_ID_MAX_LENGTH + 1)))
            .unwrap_err()
            .failure,
        ValidationFailure::TooLong
    );
    assert_eq!(
        validate_id(&json!("   ")).unwrap_err().failure,
        ValidationFailure::Empty
    );
    assert_eq!(
        validate_id(&json!({"id": "jogo"})).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn validate_exe_path_aceita_limite_e_rejeita_lixo() {
    assert_eq!(
        validate_exe_path(&json!("C:\\Games\\Jogo\\jogo.exe")).unwrap(),
        "C:\\Games\\Jogo\\jogo.exe"
    );
    let max = "x".repeat(EXE_PATH_MAX_LENGTH);
    assert_eq!(
        validate_exe_path(&json!(max)).unwrap().len(),
        EXE_PATH_MAX_LENGTH
    );
    assert_eq!(
        validate_exe_path(&json!("x".repeat(EXE_PATH_MAX_LENGTH + 1)))
            .unwrap_err()
            .failure,
        ValidationFailure::TooLong
    );
    assert_eq!(
        validate_exe_path(&json!("")).unwrap_err().failure,
        ValidationFailure::Empty
    );
    assert_eq!(
        validate_exe_path(&json!(null)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn url_externa_aceita_somente_https_http_mailto() {
    assert!(is_allowed_external_url("https://exemplo.com"));
    assert!(is_allowed_external_url("HTTP://exemplo.com"));
    assert!(is_allowed_external_url("mailto:suporte@exemplo.com"));
    assert!(is_allowed_external_url("http://localhost:1420/"));
    assert!(is_allowed_external_url(
        "https://user:pass@exemplo.com/path?q=1#frag"
    ));
    assert!(is_allowed_external_url("https://[::1]:8080/"));

    assert!(!is_allowed_external_url(""));
    assert!(!is_allowed_external_url("não é url"));
    assert!(!is_allowed_external_url("file:///C:/Windows"));
    assert!(!is_allowed_external_url("javascript:alert(1)"));
    assert!(!is_allowed_external_url("data:text/html,x"));
    assert!(!is_allowed_external_url("ftp://exemplo.com"));
    assert!(!is_allowed_external_url("steam://run/123"));
    assert!(!is_allowed_external_url("//exemplo.com"));
    assert!(!is_allowed_external_url("1http://exemplo.com"));
    assert!(!is_allowed_external_url("https://"));
    assert!(!is_allowed_external_url("http:///path"));
    assert!(!is_allowed_external_url("http://:80"));
    assert!(!is_allowed_external_url("https://exemplo.com com espaço"));
    assert!(!is_allowed_external_url("https://exemplo.com\n"));
    assert!(!is_allowed_external_url("mailto:"));
    assert!(!is_allowed_external_url(&format!(
        "https://exemplo.com/{}",
        "a".repeat(URL_MAX_LENGTH)
    )));
}

#[test]
fn allowed_url_scheme_normaliza_em_minusculas() {
    assert_eq!(allowed_url_scheme("HTTPS://exemplo.com"), Some("https"));
    assert_eq!(allowed_url_scheme("Http://exemplo.com"), Some("http"));
    assert_eq!(allowed_url_scheme("MAILTO:a@b.com"), Some("mailto"));
    assert_eq!(allowed_url_scheme("file:///C:/x"), None);
}

#[test]
fn validate_external_url_estrutura_erros_sem_ecoar_conteudo() {
    assert_eq!(
        validate_external_url(&json!("https://exemplo.com")).unwrap(),
        "https://exemplo.com"
    );

    let not_allowed = validate_external_url(&json!("file:///C:/segredo.txt")).unwrap_err();
    assert_eq!(not_allowed.failure, ValidationFailure::NotAllowed);
    assert!(!not_allowed.to_string().contains("segredo"));

    assert_eq!(
        validate_external_url(&json!(42)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        validate_external_url(&json!("")).unwrap_err().failure,
        ValidationFailure::Empty
    );
    let long = format!("https://exemplo.com/{}", "a".repeat(URL_MAX_LENGTH));
    assert_eq!(
        validate_external_url(&json!(long)).unwrap_err().failure,
        ValidationFailure::TooLong
    );
}

#[test]
fn validate_app_category_aceita_allowlist_e_secoes_custom() {
    for category in ["ai", "gaming", "streaming", "dev", "custom-abc123"] {
        assert_eq!(validate_app_category(&json!(category)).unwrap(), category);
    }
    for invalid in [
        "categoria-invalida",
        "custom-",
        "custom-ABC",
        "custom-a_b",
        "custom-1234567890123456789012345",
        "",
    ] {
        assert_eq!(
            validate_app_category(&json!(invalid)).unwrap_err().failure,
            ValidationFailure::NotAllowed,
            "categoria deveria ser recusada: {invalid}"
        );
    }
    assert_eq!(
        validate_app_category(&json!(7)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn validate_importance_level_usa_whitelist() {
    for level in IMPORTANCE_LEVELS {
        assert_eq!(validate_importance_level(&json!(level)).unwrap(), level);
    }
    assert_eq!(
        validate_importance_level(&json!("urgente"))
            .unwrap_err()
            .failure,
        ValidationFailure::NotAllowed
    );
}

#[test]
fn validate_bool_e_strict() {
    assert!(validate_bool(&json!(true), "ativo").unwrap());
    assert!(!validate_bool(&json!(false), "ativo").unwrap());
    let err = validate_bool(&json!("true"), "ativo").unwrap_err();
    assert_eq!(err.field, "ativo");
    assert_eq!(err.failure, ValidationFailure::InvalidType);
}

#[test]
fn validate_strict_object_generico() {
    let ok = validate_strict_object(
        &json!({ "a": true }),
        "payload",
        &STRICT_ALLOWED,
        &STRICT_REQUIRED,
    )
    .unwrap();
    assert_eq!(ok.len(), 1);
    assert_eq!(
        validate_strict_object(
            &json!({ "a": true, "c": 1 }),
            "payload",
            &STRICT_ALLOWED,
            &STRICT_REQUIRED,
        )
        .unwrap_err()
        .failure,
        ValidationFailure::UnknownField
    );
}

#[test]
fn validate_clipboard_text_limita_8kb_e_aceita_vazio() {
    assert_eq!(validate_clipboard_text(&json!("")).unwrap(), "");
    let max = "x".repeat(CLIPBOARD_MAX_LENGTH);
    assert_eq!(
        validate_clipboard_text(&json!(max)).unwrap().len(),
        CLIPBOARD_MAX_LENGTH
    );
    assert_eq!(
        validate_clipboard_text(&json!("x".repeat(CLIPBOARD_MAX_LENGTH + 1)))
            .unwrap_err()
            .failure,
        ValidationFailure::TooLong
    );
    assert_eq!(
        validate_clipboard_text(&json!(42)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn validate_launch_args_objeto_estrito() {
    let valid = validate_launch_args(&json!({
        "appId": "app-1",
        "command": "C:\\App\\app.exe",
        "cwd": "C:\\App"
    }))
    .unwrap();
    assert_eq!(valid.app_id, "app-1");
    assert_eq!(valid.command, "C:\\App\\app.exe");
    assert_eq!(valid.cwd, "C:\\App");

    let sem_cwd = validate_launch_args(&json!({
        "appId": "app-1",
        "command": "app.exe"
    }))
    .unwrap();
    assert_eq!(sem_cwd.cwd, "");

    let cwd_null = validate_launch_args(&json!({
        "appId": "app-1",
        "command": "app.exe",
        "cwd": null
    }))
    .unwrap();
    assert_eq!(cwd_null.cwd, "");

    // Nenhum campo extra (ex.: shell) é aceito por acidente.
    assert_eq!(
        validate_launch_args(&json!({
            "appId": "app-1",
            "command": "app.exe",
            "shell": true
        }))
        .unwrap_err()
        .failure,
        ValidationFailure::UnknownField
    );
    assert_eq!(
        validate_launch_args(&json!({ "appId": "app-1" }))
            .unwrap_err()
            .failure,
        ValidationFailure::MissingField
    );
    assert_eq!(
        validate_launch_args(&json!({ "appId": "  ", "command": "app.exe" }))
            .unwrap_err()
            .failure,
        ValidationFailure::Empty
    );
    assert_eq!(
        validate_launch_args(&json!({
            "appId": "x".repeat(APP_ID_MAX_LENGTH + 1),
            "command": "app.exe"
        }))
        .unwrap_err()
        .failure,
        ValidationFailure::TooLong
    );
    assert_eq!(
        validate_launch_args(&json!({
            "appId": "app-1",
            "command": "x".repeat(COMMAND_MAX_LENGTH + 1)
        }))
        .unwrap_err()
        .failure,
        ValidationFailure::TooLong
    );
    assert_eq!(
        validate_launch_args(&json!({
            "appId": "app-1",
            "command": "app.exe",
            "cwd": "x".repeat(CWD_MAX_LENGTH + 1)
        }))
        .unwrap_err()
        .failure,
        ValidationFailure::TooLong
    );
    assert_eq!(
        validate_launch_args(&json!({
            "appId": "app-1",
            "command": "app.exe",
            "cwd": 123
        }))
        .unwrap_err()
        .failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        validate_launch_args(&json!(["app-1", "app.exe"]))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidType
    );
}

// ── Handlers representativos e resposta estruturada ──────────────────────

#[test]
fn handlers_de_validacao_devolvem_ok_com_valor_seguro() {
    assert_eq!(
        handle_validate_external_url(&json!("https://exemplo.com")),
        IpcResponse::ok("https://exemplo.com".to_owned())
    );
    assert_eq!(
        handle_validate_game_id(&json!("jogo-1")),
        IpcResponse::ok("jogo-1".to_owned())
    );
    assert_eq!(
        handle_validate_exe_path(&json!("C:\\Jogo\\jogo.exe")),
        IpcResponse::ok("C:\\Jogo\\jogo.exe".to_owned())
    );
    assert_eq!(
        handle_validate_category(&json!("gaming")),
        IpcResponse::ok("gaming".to_owned())
    );
    assert_eq!(handle_validate_flag(&json!(true)), IpcResponse::ok(true));
    assert_eq!(
        handle_validate_clipboard_text(&json!("abc")),
        IpcResponse::ok(3)
    );
    let launch = handle_validate_launch(&json!({
        "appId": "app-1",
        "command": "app.exe",
        "cwd": "C:\\App"
    }));
    assert!(launch.success);
    assert_eq!(
        launch.data.unwrap(),
        LaunchArgs {
            app_id: "app-1".to_owned(),
            command: "app.exe".to_owned(),
            cwd: "C:\\App".to_owned(),
        }
    );
    assert!(launch.error.is_none());
}

#[test]
fn handlers_de_validacao_devolvem_erro_estruturado_sem_panico() {
    let url = handle_validate_external_url(&json!("javascript:alert(1)"));
    assert!(!url.success);
    assert!(url.data.is_none());
    let err = url.error.unwrap();
    assert_eq!(err.code, IpcErrorCode::NotAllowed);
    assert!(err.message.contains("url"));

    let id = handle_validate_game_id(&json!(null));
    assert_eq!(id.error.unwrap().code, IpcErrorCode::InvalidArgument);

    let exe = handle_validate_exe_path(&json!(""));
    assert_eq!(exe.error.unwrap().code, IpcErrorCode::InvalidArgument);

    let category = handle_validate_category(&json!("hack"));
    assert_eq!(category.error.unwrap().code, IpcErrorCode::NotAllowed);

    let flag = handle_validate_flag(&json!("sim"));
    assert_eq!(flag.error.unwrap().code, IpcErrorCode::InvalidArgument);

    let launch = handle_validate_launch(&json!({ "appId": "app-1" }));
    assert_eq!(launch.error.unwrap().code, IpcErrorCode::InvalidArgument);

    let clipboard = handle_validate_clipboard_text(&json!("x".repeat(CLIPBOARD_MAX_LENGTH + 1)));
    assert_eq!(clipboard.error.unwrap().code, IpcErrorCode::InvalidArgument);
}

#[test]
fn resposta_serializa_campos_condicionais() {
    let ok = serde_json::to_value(handle_validate_game_id(&json!("jogo-1"))).unwrap();
    assert_eq!(ok["success"], json!(true));
    assert_eq!(ok["data"], json!("jogo-1"));
    assert!(ok.get("error").is_none());

    let fail = serde_json::to_value(handle_validate_external_url(&json!("file:///C:/x"))).unwrap();
    assert_eq!(fail["success"], json!(false));
    assert!(fail.get("data").is_none());
    assert_eq!(fail["error"]["code"], json!("not_allowed"));
    assert!(fail["error"]["message"].is_string());
}

// ── Invariantes de fluxo ─────────────────────────────────────────────────

#[test]
fn flow_trava_comandos_normais_e_recusa_reentrancia() {
    let flow = IpcFlowState::new();
    assert!(flow.ensure_unlocked().is_ok());

    let guard = flow
        .try_begin_destructive()
        .expect("adquirir lock destrutivo");
    assert!(flow.is_destructive_in_progress());
    assert_eq!(
        flow.ensure_unlocked().unwrap_err().code,
        IpcErrorCode::Locked
    );

    let mut executed = false;
    let response = run_normal_command(&flow, || {
        executed = true;
        IpcResponse::done()
    });
    assert!(!response.success);
    assert!(!executed);
    assert_eq!(response.error.unwrap().code, IpcErrorCode::Locked);

    let busy = flow
        .try_begin_destructive()
        .expect_err("reentrância deve ser recusada");
    assert_eq!(busy.code, IpcErrorCode::Busy);

    drop(guard);
    assert!(!flow.is_destructive_in_progress());
    assert!(flow.ensure_unlocked().is_ok());

    let normal = run_normal_command(&flow, IpcResponse::done);
    assert_eq!(normal, IpcResponse::done());
}

#[test]
fn run_destructive_command_libera_lock_mesmo_em_falha() {
    let flow = IpcFlowState::new();
    let ok = run_destructive_command(&flow, || {
        assert!(flow.is_destructive_in_progress());
        IpcResponse::ok(7)
    });
    assert_eq!(ok, IpcResponse::ok(7));
    assert!(!flow.is_destructive_in_progress());

    let failed = run_destructive_command(&flow, || {
        IpcResponse::<()>::fail(IpcError::new(IpcErrorCode::InvalidArgument, "falhou"))
    });
    assert!(!failed.success);
    assert!(!flow.is_destructive_in_progress());

    // Com outro fluxo destrutivo ativo, a nova entrada é recusada.
    let guard = flow.try_begin_destructive().expect("adquirir lock");
    let mut executed = false;
    let rejected = run_destructive_command(&flow, || {
        executed = true;
        IpcResponse::done()
    });
    assert!(!rejected.success);
    assert!(!executed);
    assert_eq!(rejected.error.unwrap().code, IpcErrorCode::Busy);
    drop(guard);
    assert!(!flow.is_destructive_in_progress());
}
