//! Testes co-localizados do resolvedor de executável/ícone de apps.

use super::*;
use std::path::Path;

fn env_from<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
    move |name| {
        pairs
            .iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| (*value).to_owned())
    }
}

#[test]
fn first_command_token_respeita_aspas_e_escapes() {
    assert_eq!(
        first_command_token("  \"C:\\Program Files\\App\\app.exe\" --flag 1"),
        Some("C:\\Program Files\\App\\app.exe".to_owned())
    );
    assert_eq!(
        first_command_token("'C:\\Jogos\\jogo.exe' -x"),
        Some("C:\\Jogos\\jogo.exe".to_owned())
    );
    assert_eq!(
        first_command_token("\"C:\\a\\\"b.exe\" rest"),
        Some("C:\\a\"b.exe".to_owned())
    );
    assert_eq!(
        first_command_token("C:\\Jogos\\jogo.exe --arg"),
        Some("C:\\Jogos\\jogo.exe".to_owned())
    );
    // Barra invertida fora de aspas não escapa.
    assert_eq!(
        first_command_token("C:\\Pasta\\app.exe"),
        Some("C:\\Pasta\\app.exe".to_owned())
    );
    assert_eq!(first_command_token("   "), None);
    assert_eq!(first_command_token(""), None);
    assert_eq!(first_command_token("\"\""), None);
}

#[test]
fn resolve_preview_exe_aceita_relativo_cwd_env_e_aspas() {
    let base = Path::new("C:\\Hub");
    let home = Path::new("C:\\Users\\Teste");
    let lookup = env_from(&[("ProgramFiles", "C:\\Program Files")]);

    assert_eq!(
        resolve_preview_exe_with(
            "\"Absolem.exe\" --hidden",
            "resources/programs/Absolem",
            base,
            Some(home),
            &lookup
        ),
        Ok(PathBuf::from(
            "C:\\Hub\\resources\\programs\\Absolem\\Absolem.exe"
        ))
    );
    assert_eq!(
        resolve_preview_exe_with(
            "\"%ProgramFiles%\\KLOUD_GAMES\\KLOUD_GAMES.exe\"",
            "",
            base,
            Some(home),
            &lookup
        ),
        Ok(PathBuf::from(
            "C:\\Program Files\\KLOUD_GAMES\\KLOUD_GAMES.exe"
        ))
    );
    assert_eq!(
        resolve_preview_exe_with("~/jogo.exe", "", base, Some(home), &lookup),
        Ok(PathBuf::from("C:\\Users\\Teste\\jogo.exe"))
    );
    assert_eq!(
        resolve_preview_exe_with(
            "D:\\Jogos\\.\\app.exe",
            "ignorado",
            base,
            Some(home),
            &lookup
        ),
        Ok(PathBuf::from("D:\\Jogos\\app.exe"))
    );
}

#[test]
fn resolve_preview_exe_rejeita_comando_vazio_ou_nao_exe() {
    let base = Path::new("C:\\Hub");
    let lookup = env_from(&[]);
    assert_eq!(
        resolve_preview_exe_with("   ", "", base, None, &lookup),
        Err(PreviewIconError::EmptyCommand)
    );
    assert_eq!(
        resolve_preview_exe_with("\"C:\\x\\script.bat\"", "", base, None, &lookup),
        Err(PreviewIconError::NotExe)
    );
    assert_eq!(
        resolve_preview_exe_with("C:\\x\\app", "", base, None, &lookup),
        Err(PreviewIconError::NotExe)
    );
    assert_eq!(
        PreviewIconError::NotExe.to_string(),
        "O comando não aponta para um arquivo .exe."
    );
    assert_eq!(
        PreviewIconError::EmptyCommand.to_string(),
        "O comando não contém um executável."
    );
}

#[cfg(windows)]
#[test]
fn exe_icon_data_url_nao_panica_e_devolve_png_quando_ha_icone() {
    let exe = std::env::current_exe().expect("executável de teste");
    if let Some(url) = exe_icon_data_url(&exe) {
        assert!(url.starts_with("data:image/png;base64,"));
        assert!(url.len() > "data:image/png;base64,".len());
    }
    assert_eq!(exe_icon_data_url(Path::new("C:\\nao-existe-xyz.exe")), None);
}

#[cfg(not(windows))]
#[test]
fn exe_icon_data_url_fora_do_windows_devolve_none() {
    assert_eq!(exe_icon_data_url(Path::new("app.exe")), None);
}
