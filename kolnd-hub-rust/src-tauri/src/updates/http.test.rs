//! Testes co-localizados das recusas puras do cliente HTTP (sem rede).

use super::*;

#[test]
fn get_text_recusa_url_invalida_ou_http_antes_da_rede() {
    assert_eq!(
        get_text(
            "http://api.github.com/repos/Gui-Kol/kolnd-hub/releases/latest",
            None,
            1024,
            1000
        ),
        Err("Endereço de atualização inválido.".to_owned())
    );
    assert_eq!(
        get_text("não é url", None, 1024, 1000),
        Err("Endereço de atualização inválido.".to_owned())
    );
}

#[test]
#[ignore = "smoke manual: faz um GET real na API pública do GitHub"]
fn smoke_get_ultima_release_no_github() {
    let response = get_text(
        crate::updates::release::UPDATE_LATEST_RELEASE_API_URL,
        Some(crate::updates::API_HEADERS),
        crate::updates::MAX_API_BODY,
        crate::updates::UPDATE_API_TIMEOUT_MS,
    )
    .expect("GET na API do GitHub");
    assert_eq!(response.status, 200);
    let raw: serde_json::Value =
        serde_json::from_str(&response.body).expect("resposta JSON da API");
    assert!(raw
        .get("tag_name")
        .and_then(|value| value.as_str())
        .is_some());
    let release = crate::updates::fetch_latest_release()
        .expect("fetch_latest_release")
        .expect("release mais recente");
    assert!(!release.tag.is_empty());
}

#[test]
#[ignore = "smoke manual: segue o redirecionamento real de um asset do GitHub e lê só o primeiro bloco"]
fn smoke_download_redireciona_para_cdn_do_github() {
    let url =
        "https://github.com/Gui-Kol/kolnd-hub/releases/download/v1.3/Kolnd.Hub.Setup.1.3.0.exe";
    let mut response = open_download(url, 5, 60_000).expect("abrir download com redirecionamento");
    assert!(response.content_length.unwrap_or(0) > 0);
    let mut buffer = [0u8; 1024];
    let read = response
        .reader
        .read(&mut buffer)
        .expect("ler primeiro bloco");
    assert!(read > 0);
}

#[test]
fn open_download_bloqueia_host_fora_da_allowlist_antes_da_rede() {
    for url in [
        "https://evil.example/setup.exe",
        "http://github.com/Gui-Kol/kolnd-hub/releases/download/v1/setup.exe",
        "https://github.com/outro/repo/releases/download/v1/setup.exe",
        "arquivo.exe",
    ] {
        assert_eq!(
            open_download(url, 5, 1000).err().as_deref(),
            Some("O download saiu do GitHub e foi bloqueado."),
            "url: {url}"
        );
    }
}
