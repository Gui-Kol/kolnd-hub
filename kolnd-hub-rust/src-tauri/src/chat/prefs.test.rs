//! Testes co-localizados da normalização de lastPath e da sessão do Chat (Task 19).

use super::*;
use std::sync::atomic::AtomicU32;

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-chat-prefs-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

#[test]
fn normaliza_pathname_relativo_e_url_do_golive() {
    assert_eq!(normalize_chat_last_path("/rooms/42"), "/rooms/42");
    assert_eq!(normalize_chat_last_path("rooms/42"), "/rooms/42");
    assert_eq!(normalize_chat_last_path("  /groups  "), "/groups");
    assert_eq!(
        normalize_chat_last_path("https://golive.nemtudo.me/rooms/7?token=abc#top"),
        "/rooms/7"
    );
    assert_eq!(
        normalize_chat_last_path("https://GOLIVE.NEMTUDO.ME/sala/1#hash"),
        "/sala/1"
    );
    // Porta padrão (443) é aceita e some.
    assert_eq!(
        normalize_chat_last_path("https://golive.nemtudo.me:443/rooms/1"),
        "/rooms/1"
    );
    // Dot segments são resolvidos antes de validar o primeiro segmento.
    assert_eq!(normalize_chat_last_path("/groups/../logout"), "");
}

#[test]
fn recusa_raiz_vazio_host_errado_esquema_porta_e_credenciais() {
    for raw in [
        "",
        "   ",
        "/",
        "https://golive.nemtudo.me/",
        "https://golive.nemtudo.me",
        "https://golive.nemtudo.me.evil.com/rooms/1",
        "https://evil.com/rooms/1",
        "https://apigolive.nemtudo.me/rooms/1",
        "https://discord.com/rooms/1",
        "http://golive.nemtudo.me/rooms/1",
        "https://golive.nemtudo.me:8443/rooms/1",
        "https://user:pass@golive.nemtudo.me/rooms/1",
        "//evil.com/rooms/1",
        "javascript:alert(1)",
        "?token=abc",
        "#hash",
    ] {
        assert_eq!(normalize_chat_last_path(raw), "", "entrada: {raw}");
    }
}

#[test]
fn nunca_persiste_login_oauth_ou_convite() {
    for raw in [
        "/login",
        "/login/callback?code=123",
        "/oauth/authorize",
        "/oauth2",
        "/auth/discord",
        "/callback",
        "/logout",
        "/invite/abc123",
        "/LOGIN/",
        "/Invite/xyz",
        "https://golive.nemtudo.me/oauth?state=segredo",
    ] {
        assert_eq!(normalize_chat_last_path(raw), "", "entrada: {raw}");
    }
    // Convite/OAuth na query não contamina um caminho válido.
    assert_eq!(
        normalize_chat_last_path("/rooms/42?invite=abc#oauth"),
        "/rooms/42"
    );
}

#[test]
fn respeita_limite_de_300_caracteres() {
    let path_300 = format!("/{}", "a".repeat(CHAT_LAST_PATH_MAX_LENGTH - 1));
    assert_eq!(path_300.chars().count(), 300);
    assert_eq!(normalize_chat_last_path(&path_300), path_300);

    let path_301 = format!("/{}", "a".repeat(CHAT_LAST_PATH_MAX_LENGTH));
    assert_eq!(path_301.chars().count(), 301);
    assert_eq!(normalize_chat_last_path(&path_301), "");
}

#[test]
fn url_inicial_do_golive_usa_last_path_ou_login() {
    assert_eq!(
        golive_start_url("/rooms/42"),
        "https://golive.nemtudo.me/rooms/42"
    );
    assert_eq!(
        golive_start_url("https://golive.nemtudo.me/rooms/42?x=1"),
        "https://golive.nemtudo.me/rooms/42"
    );
    assert_eq!(golive_start_url(""), "https://golive.nemtudo.me/login");
    assert_eq!(
        golive_start_url("/login"),
        "https://golive.nemtudo.me/login"
    );
    assert_eq!(
        golive_start_url("/oauth?state=1"),
        "https://golive.nemtudo.me/login"
    );
    assert_eq!(
        golive_start_url("https://evil.com/rooms"),
        "https://golive.nemtudo.me/login"
    );
}

#[test]
fn entrada_do_golive_abre_login_e_retoma_ultima_sala_por_next() {
    assert_eq!(golive_login_gate_url(""), "https://golive.nemtudo.me/login");
    assert_eq!(
        golive_login_gate_url("/login"),
        "https://golive.nemtudo.me/login"
    );
    assert_eq!(
        golive_login_gate_url("/oauth?state=1"),
        "https://golive.nemtudo.me/login"
    );
    assert_eq!(
        golive_login_gate_url("https://evil.com/rooms"),
        "https://golive.nemtudo.me/login"
    );
    assert_eq!(
        golive_login_gate_url("/rooms/42"),
        "https://golive.nemtudo.me/login?next=%2Frooms%2F42"
    );
    // Query/hash (convite/token) nunca entram no parâmetro `next`.
    let gate = golive_login_gate_url("https://golive.nemtudo.me/rooms/42?token=abc#x");
    assert_eq!(gate, "https://golive.nemtudo.me/login?next=%2Frooms%2F42");
    assert!(!gate.contains("token"));
}

#[test]
fn payload_serializa_lastpath_em_camel_case() {
    let payload = ChatPrefsPayload {
        last_path: "/rooms/42".to_owned(),
    };
    assert_eq!(
        serde_json::to_value(&payload).unwrap(),
        serde_json::json!({ "lastPath": "/rooms/42" })
    );
}

#[test]
fn sessao_lembra_ultimo_caminho_e_persiste_localmente() {
    let dir = temp_dir("persist");
    let path = session_path_in(&dir);
    let state = ChatPrefsState::at(&path);
    assert_eq!(state.last_path(), "");

    assert_eq!(
        state.remember_url("https://golive.nemtudo.me/rooms/42?token=abc#x"),
        Some("/rooms/42".to_owned())
    );
    assert_eq!(state.last_path(), "/rooms/42");

    // Mesmo caminho não é reescrito nem retorna mudança.
    assert_eq!(
        state.remember_url("https://golive.nemtudo.me/rooms/42"),
        None
    );

    // Login/OAuth/convite e host errado nunca apagam a última sala válida.
    assert_eq!(
        state.remember_url("https://golive.nemtudo.me/login?state=1"),
        None
    );
    assert_eq!(
        state.remember_url("https://apigolive.nemtudo.me/oauth"),
        None
    );
    assert_eq!(
        state.remember_url("https://golive.nemtudo.me/invite/abc"),
        None
    );
    assert_eq!(state.last_path(), "/rooms/42");

    // Novo caminho válido atualiza e grava no arquivo de sessão próprio.
    assert_eq!(
        state.remember_url("https://golive.nemtudo.me/groups"),
        Some("/groups".to_owned())
    );
    let raw = fs::read_to_string(&path).expect("ler chat-session.json");
    let stored: Value = serde_json::from_str(&raw).expect("JSON válido");
    assert_eq!(stored, serde_json::json!({ "lastPath": "/groups" }));
    assert!(!raw.contains("token"));
    assert!(!raw.contains("https://"));

    // Recarregar do disco restaura o caminho normalizado.
    let reloaded = ChatPrefsState::at(&path);
    assert_eq!(reloaded.last_path(), "/groups");

    // Nenhum temporário sobrou.
    let leftovers: Vec<_> = fs::read_dir(path.parent().unwrap())
        .unwrap()
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains(".tmp-"))
        .collect();
    assert!(leftovers.is_empty(), "temporários: {leftovers:?}");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn leitura_tolerante_ignora_lixo_do_arquivo() {
    let dir = temp_dir("tolerant");
    let path = session_path_in(&dir);
    fs::create_dir_all(path.parent().unwrap()).unwrap();

    fs::write(&path, "{ isto não é json").unwrap();
    assert_eq!(ChatPrefsState::at(&path).last_path(), "");

    fs::write(&path, "{\"lastPath\":\"/invite/segredo\"}").unwrap();
    assert_eq!(ChatPrefsState::at(&path).last_path(), "");

    fs::write(&path, "{\"lastPath\":\"/rooms/9?token=abc#x\"}").unwrap();
    assert_eq!(ChatPrefsState::at(&path).last_path(), "/rooms/9");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn clear_zera_em_memoria_e_no_disco() {
    let dir = temp_dir("clear");
    let path = session_path_in(&dir);
    let state = ChatPrefsState::at(&path);
    assert!(!state.clear());

    assert_eq!(
        state.remember_last_path("/rooms/1"),
        Some("/rooms/1".to_owned())
    );
    assert!(state.clear());
    assert_eq!(state.last_path(), "");
    let reloaded = ChatPrefsState::at(&path);
    assert_eq!(reloaded.last_path(), "");

    // Em memória (sem arquivo) continua funcionando.
    let memory = ChatPrefsState::in_memory();
    assert_eq!(
        memory.remember_last_path("/rooms/5"),
        Some("/rooms/5".to_owned())
    );
    assert_eq!(memory.last_path(), "/rooms/5");
    assert_eq!(memory.remember_last_path("/login"), None);
    assert!(memory.clear());
    assert_eq!(memory.last_path(), "");
    let _ = fs::remove_dir_all(&dir);
}
