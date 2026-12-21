//! Testes co-localizados dos utilitários de caminho.

use super::*;

fn env_from<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
    move |name| {
        pairs
            .iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| (*value).to_owned())
    }
}

#[test]
fn expand_env_vars_substitui_conhecidas_e_preserva_desconhecidas() {
    let lookup = env_from(&[("ProgramFiles", "C:\\Program Files"), ("EMPTY", "")]);
    assert_eq!(
        expand_env_vars_with("%ProgramFiles%\\App\\app.exe", &lookup),
        "C:\\Program Files\\App\\app.exe"
    );
    assert_eq!(
        expand_env_vars_with("%DESCONHECIDA%\\x", &lookup),
        "%DESCONHECIDA%\\x"
    );
    assert_eq!(expand_env_vars_with("%EMPTY%x", &lookup), "x");
    assert_eq!(
        expand_env_vars_with("sem-variavel", &lookup),
        "sem-variavel"
    );
    assert_eq!(expand_env_vars_with("100%", &lookup), "100%");
    assert_eq!(expand_env_vars_with("%%A%%", &lookup), "%%A%%");
    // Múltiplas variáveis na mesma string.
    let lookup = env_from(&[("A", "1"), ("B", "2")]);
    assert_eq!(expand_env_vars_with("%A%-%B%", &lookup), "1-2");
}

#[test]
fn expand_home_cobre_til_barra_e_ignora_outros() {
    let home = Path::new("C:\\Users\\Teste");
    assert_eq!(expand_home_with("~", Some(home)), "C:\\Users\\Teste");
    assert_eq!(
        expand_home_with("  ~/Jogos/app.exe  ", Some(home)),
        "C:\\Users\\Teste\\Jogos/app.exe"
    );
    assert_eq!(
        expand_home_with("~\\Jogos", Some(home)),
        "C:\\Users\\Teste\\Jogos"
    );
    assert_eq!(expand_home_with("~user\\x", Some(home)), "~user\\x");
    assert_eq!(expand_home_with("  relativo ", None), "relativo");
}

#[test]
fn expand_path_segue_ordem_trim_home_depois_env() {
    let home = Path::new("C:\\Home");
    let lookup = env_from(&[("X", "final")]);
    assert_eq!(
        expand_path_with(" ~/sub/%X% ", Some(home), &lookup),
        "C:\\Home\\sub/final"
    );
    let lookup = env_from(&[("HOME", "C:\\Outro")]);
    assert_eq!(expand_path_with("~", Some(home), &lookup), "C:\\Home");
}

#[test]
fn resolve_path_normaliza_relativo_e_absoluto_sem_tocar_no_disco() {
    let base = Path::new("C:\\Base");
    let home = Path::new("C:\\Users\\Teste");
    let lookup = env_from(&[("APPDATA", "C:\\Dados")]);
    assert_eq!(
        resolve_path_with(base, "resources/./programs/../app.exe", Some(home), &lookup),
        PathBuf::from("C:\\Base\\resources\\app.exe")
    );
    assert_eq!(
        resolve_path_with(base, "%APPDATA%\\kolnd-hub\\x", Some(home), &lookup),
        PathBuf::from("C:\\Dados\\kolnd-hub\\x")
    );
    assert_eq!(
        resolve_path_with(base, "D:\\Jogos\\..\\Jogo\\game.exe", Some(home), &lookup),
        PathBuf::from("D:\\Jogo\\game.exe")
    );
    assert_eq!(
        resolve_path_with(base, "", Some(home), &lookup),
        PathBuf::from("C:\\Base")
    );
    // Base com `..` fica presa na raiz.
    assert_eq!(
        resolve_path_with(Path::new("C:\\Base"), "..\\..\\x", None, |_| None),
        PathBuf::from("C:\\x")
    );
}

#[test]
fn app_base_dir_e_default_home_sao_absolutos_quando_disponiveis() {
    assert!(!app_base_dir().as_os_str().is_empty());
    if let Some(home) = default_home_dir() {
        assert!(home.is_absolute(), "home esperado absoluto: {home:?}");
    }
}
