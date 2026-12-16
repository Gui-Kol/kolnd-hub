//! Testes co-localizados de allowlist/normalização de URL e parser de release.

use super::*;
use serde_json::json;

const RELEASE_URL: &str = "https://github.com/Gui-Kol/kolnd-hub/releases/tag/v1.0";
const SETUP_URL: &str =
    "https://github.com/Gui-Kol/kolnd-hub/releases/download/v1.0/Kolnd.Hub.Setup.1.0.Estavel.exe";
const PORTABLE_URL: &str =
    "https://github.com/Gui-Kol/kolnd-hub/releases/download/v1.0/Kolnd.Hub.1.0.Estavel.portable.zip";
const DIGEST: &str = "sha256:9298462274f3c53a4b2bd3bc746da8e9eeda2ffe8c237a2e0e44caa0e63bb873";

fn asset(partial: Value) -> Value {
    let mut base = json!({
        "name": "Kolnd Hub Setup 1.5.0.exe",
        "size": 100,
        "browser_download_url": SETUP_URL,
        "digest": null,
    });
    if let (Some(target), Some(patch)) = (base.as_object_mut(), partial.as_object()) {
        for (key, value) in patch {
            target.insert(key.clone(), value.clone());
        }
    }
    base
}

fn release(partial: Value) -> Value {
    let mut base = json!({
        "id": 123,
        "tag_name": "v1.5.0",
        "name": "Kolnd Hub v1.5.0",
        "html_url": RELEASE_URL,
        "published_at": "2026-11-17T10:00:00Z",
        "body": "Notas",
        "assets": [asset(json!({}))],
    });
    if let (Some(target), Some(patch)) = (base.as_object_mut(), partial.as_object()) {
        for (key, value) in patch {
            target.insert(key.clone(), value.clone());
        }
    }
    base
}

fn info(installer: Option<ReleaseAsset>) -> ReleaseInfo {
    ReleaseInfo {
        id: 123,
        tag: "v1.5.0".to_owned(),
        name: "Kolnd Hub v1.5.0".to_owned(),
        page_url: RELEASE_URL.to_owned(),
        published_at: None,
        notes: String::new(),
        installer,
    }
}

#[test]
fn parse_https_url_normaliza_host_e_caminho() {
    let parsed = parse_https_url("HTTPS://GitHub.com/Gui-Kol/kolnd-hub/releases?x=1#frag").unwrap();
    assert_eq!(parsed.host, "github.com");
    assert_eq!(parsed.port, 443);
    assert_eq!(parsed.path_and_query, "/Gui-Kol/kolnd-hub/releases?x=1");

    let parsed = parse_https_url("https://api.github.com").unwrap();
    assert_eq!(parsed.path_and_query, "/");
    let parsed = parse_https_url("https://api.github.com?per_page=30").unwrap();
    assert_eq!(parsed.path_and_query, "/?per_page=30");
    let parsed = parse_https_url("https://example.com:8443/a/b").unwrap();
    assert_eq!(parsed.port, 8443);
}

#[test]
fn parse_https_url_recusa_entradas_invalidas() {
    for raw in [
        "",
        "http://github.com/x",
        "ftp://github.com/x",
        "https://",
        "https://user@github.com/x",
        "https://github.com/a b",
        "https://github.com/a\n",
        "https://github.com:abc/x",
        "https://github.com:0/x",
        "https://.github.com/x",
        "https://github..com/x",
        "https://exa_mple.com/x",
    ] {
        assert!(parse_https_url(raw).is_none(), "deveria recusar: {raw:?}");
    }
    let long = format!("https://github.com/{}", "a".repeat(2100));
    assert!(parse_https_url(&long).is_none());
}

#[test]
fn allowlist_de_download_aceita_repositorio_oficial_e_cdn_github() {
    assert!(is_allowed_release_download_url(SETUP_URL));
    assert!(is_allowed_release_download_url(
        "https://objects.githubusercontent.com/github-production-release-asset/1/setup.exe"
    ));
    assert!(is_allowed_release_download_url(
        "https://release-assets.githubusercontent.com/foo.exe"
    ));
}

#[test]
fn allowlist_de_download_recusa_http_outro_host_e_outro_repositorio() {
    assert!(!is_allowed_release_download_url(
        &SETUP_URL.replace("https:", "http:")
    ));
    assert!(!is_allowed_release_download_url(
        "https://github.com/outro/repo/releases/download/v1/a.exe"
    ));
    assert!(!is_allowed_release_download_url(
        "https://evil.example/setup.exe"
    ));
    assert!(!is_allowed_release_download_url("arquivo.exe"));
    assert!(!is_allowed_release_download_url(
        "https://githubusercontent.com/foo.exe"
    ));
    assert!(!is_allowed_release_download_url(
        "https://evilgithubusercontent.com/foo.exe"
    ));
    assert!(!is_allowed_release_download_url(
        "https://github.com.evil.example/Gui-Kol/kolnd-hub/releases/download/v1/a.exe"
    ));
    // Página/release listing não é download.
    assert!(!is_allowed_release_download_url(RELEASE_URL));
}

#[test]
fn pagina_da_release_so_no_repositorio_oficial_por_https() {
    assert!(is_allowed_release_page_url(RELEASE_URL));
    assert!(!is_allowed_release_page_url(
        &RELEASE_URL.replace("https:", "http:")
    ));
    assert!(!is_allowed_release_page_url(
        "https://github.com/outro/repo/releases/tag/v1"
    ));
    assert!(!is_allowed_release_page_url("javascript:alert(1)"));
}

#[test]
fn resolve_redirect_url_aceita_absoluto_relativo_e_scheme_relativo() {
    let base = "https://github.com/Gui-Kol/kolnd-hub/releases/download/v1/setup.exe";
    assert_eq!(
        resolve_redirect_url(base, "https://objects.githubusercontent.com/a/b").as_deref(),
        Some("https://objects.githubusercontent.com/a/b")
    );
    assert_eq!(
        resolve_redirect_url(base, "//objects.githubusercontent.com/a/b").as_deref(),
        Some("https://objects.githubusercontent.com/a/b")
    );
    assert_eq!(
        resolve_redirect_url(base, "/Gui-Kol/kolnd-hub/releases/download/v1/outro.exe").as_deref(),
        Some("https://github.com/Gui-Kol/kolnd-hub/releases/download/v1/outro.exe")
    );
    assert_eq!(
        resolve_redirect_url(base, "outro.exe").as_deref(),
        Some("https://github.com/Gui-Kol/kolnd-hub/releases/download/v1/outro.exe")
    );
    assert_eq!(
        resolve_redirect_url("https://github.com/a/b.exe", "?token=1").as_deref(),
        Some("https://github.com/a/b.exe?token=1")
    );
}

#[test]
fn resolve_redirect_url_recusa_esquema_ou_destino_invalido() {
    let base = "https://github.com/Gui-Kol/kolnd-hub/releases/download/v1/setup.exe";
    for location in [
        "",
        "   ",
        "http://github.com/a",
        "javascript:alert(1)",
        "https://",
        "https://evil.example/a b",
        "data:text/html,x",
    ] {
        assert!(
            resolve_redirect_url(base, location).is_none(),
            "deveria recusar: {location:?}"
        );
    }
}

#[test]
fn pick_installer_prefere_setup_e_ignora_portable_zip() {
    let assets = json!([
        {
            "name": "Kolnd.Hub.1.0.Estavel.portable.zip",
            "size": 100,
            "browser_download_url": PORTABLE_URL,
            "digest": null
        },
        asset(json!({"name": "Kolnd.Hub.Setup.1.0.Estavel.exe"})),
        asset(json!({"name": "outra-ferramenta.exe"})),
    ]);
    let picked = pick_installer_asset(Some(&assets)).unwrap();
    assert_eq!(picked.name, "Kolnd.Hub.Setup.1.0.Estavel.exe");
    assert_eq!(picked.size, 100);
}

#[test]
fn pick_installer_cai_para_qualquer_exe_valido() {
    let assets = json!([
        asset(json!({"name": "portable-win.exe"})),
        asset(json!({"name": "KH-v1.1.0-beta-setup.exe"})),
    ]);
    let picked = pick_installer_asset(Some(&assets)).unwrap();
    assert_eq!(picked.name, "KH-v1.1.0-beta-setup.exe");

    let only_plain = json!([asset(json!({"name": "Kolnd.Hub.1.4.0.exe"}))]);
    assert_eq!(
        pick_installer_asset(Some(&only_plain)).unwrap().name,
        "Kolnd.Hub.1.4.0.exe"
    );
}

#[test]
fn pick_installer_recusa_sem_exe_asset_grande_ou_url_fora_do_github() {
    assert!(pick_installer_asset(None).is_none());
    let empty = json!([]);
    assert!(pick_installer_asset(Some(&empty)).is_none());
    let zip = json!([asset(json!({"name": "pacote.zip"}))]);
    assert!(pick_installer_asset(Some(&zip)).is_none());
    let too_big = json!([asset(json!({"size": MAX_INSTALLER_BYTES + 1}))]);
    assert!(pick_installer_asset(Some(&too_big)).is_none());
    let evil = json!([asset(json!({
        "browser_download_url": "https://evil.example/setup.exe"
    }))]);
    assert!(pick_installer_asset(Some(&evil)).is_none());
}

#[test]
fn asset_mantem_digest_sha256_valido_e_ignora_malformado() {
    let valid = json!([asset(json!({"digest": DIGEST}))]);
    let picked = pick_installer_asset(Some(&valid)).unwrap();
    assert_eq!(picked.digest.as_deref(), Some(DIGEST));
    assert_eq!(picked.digest_hex(), DIGEST.strip_prefix("sha256:"));

    let uppercase = json!([asset(json!({"digest": DIGEST.to_uppercase()}))]);
    let picked = pick_installer_asset(Some(&uppercase)).unwrap();
    assert_eq!(picked.digest.as_deref(), Some(DIGEST));
    assert_eq!(picked.digest_hex(), DIGEST.strip_prefix("sha256:"));

    let malformed = json!([asset(json!({"digest": "md5:abc"}))]);
    assert!(pick_installer_asset(Some(&malformed))
        .unwrap()
        .digest
        .is_none());
}

#[test]
fn parse_release_normaliza_release_completa() {
    let parsed = parse_release(&release(json!({}))).unwrap();
    assert_eq!(parsed.id, 123);
    assert_eq!(parsed.tag, "v1.5.0");
    assert_eq!(parsed.name, "Kolnd Hub v1.5.0");
    assert_eq!(parsed.page_url, RELEASE_URL);
    assert_eq!(parsed.published_at.as_deref(), Some("2026-11-17T10:00:00Z"));
    assert_eq!(parsed.installer.unwrap().name, "Kolnd Hub Setup 1.5.0.exe");
}

#[test]
fn parse_release_usa_tag_como_nome_e_aceita_campos_ausentes() {
    let parsed = parse_release(&release(json!({
        "name": "  ",
        "published_at": 42,
        "body": null
    })))
    .unwrap();
    assert_eq!(parsed.name, "v1.5.0");
    assert!(parsed.published_at.is_none());
    assert_eq!(parsed.notes, "");
}

#[test]
fn parse_release_trunca_notas() {
    let big = "x".repeat(5000);
    let parsed = parse_release(&release(json!({"body": big}))).unwrap();
    assert_eq!(parsed.notes.chars().count(), 4000);
}

#[test]
fn parse_release_rejeita_id_tag_pagina_e_formato_invalidos() {
    assert!(parse_release(&Value::Null).is_none());
    assert!(parse_release(&json!("texto")).is_none());
    assert!(parse_release(&release(json!({"id": 0}))).is_none());
    assert!(parse_release(&release(json!({"id": 1.5}))).is_none());
    assert!(parse_release(&release(json!({"id": -1}))).is_none());
    assert!(parse_release(&release(json!({"tag_name": "   "}))).is_none());
    assert!(parse_release(&release(json!({"tag_name": "x".repeat(65)}))).is_none());
    assert!(parse_release(&release(json!({
        "html_url": "https://github.com/outro/repo/releases/tag/v1"
    })))
    .is_none());
    let no_assets = parse_release(&release(json!({"assets": []}))).unwrap();
    assert!(no_assets.installer.is_none());
}

#[test]
fn regressao_v13_payload_real_do_github() {
    let payload = json!({
        "id": 462789737,
        "tag_name": "v1.3",
        "html_url": "https://github.com/Gui-Kol/kolnd-hub/releases/tag/v1.3",
        "assets": [
            {
                "name": "Kolnd.Hub.Setup.1.3.0.exe",
                "size": 221495380,
                "browser_download_url": "https://github.com/Gui-Kol/kolnd-hub/releases/download/v1.3/Kolnd.Hub.Setup.1.3.0.exe",
                "digest": DIGEST,
            }
        ]
    });
    let parsed = parse_release(&payload).unwrap();
    assert_eq!(parsed.id, 462789737);
    assert_eq!(parsed.tag, "v1.3");
    assert_eq!(
        parsed.page_url,
        "https://github.com/Gui-Kol/kolnd-hub/releases/tag/v1.3"
    );
    let installer = parsed.installer.clone().unwrap();
    assert_eq!(installer.name, "Kolnd.Hub.Setup.1.3.0.exe");
    assert_eq!(installer.size, 221495380);
    assert_eq!(installer.digest.as_deref(), Some(DIGEST));
    assert!(is_release_installable(&parsed, true));
    assert_eq!(release_install_blocker(&parsed), None);
}

#[test]
fn blocker_e_installable_cobrem_hash_build_e_asset() {
    let digest = Some(DIGEST.to_owned());
    let ready = info(Some(ReleaseAsset {
        name: "setup.exe".to_owned(),
        size: 100,
        download_url: SETUP_URL.to_owned(),
        digest,
    }));
    assert!(is_release_installable(&ready, true));
    assert!(!is_release_installable(&ready, false));
    assert_eq!(release_install_blocker(&ready), None);

    let no_hash = info(Some(ReleaseAsset {
        name: "setup.exe".to_owned(),
        size: 100,
        download_url: SETUP_URL.to_owned(),
        digest: None,
    }));
    assert!(!is_release_installable(&no_hash, true));
    assert!(release_install_blocker(&no_hash)
        .unwrap()
        .contains("SHA-256"));

    let no_installer = info(None);
    assert!(!is_release_installable(&no_installer, true));
    assert!(release_install_blocker(&no_installer)
        .unwrap()
        .contains("instalador"));
}

#[test]
fn update_release_api_url_monta_url_por_id() {
    assert_eq!(
        update_release_api_url(42),
        "https://api.github.com/repos/Gui-Kol/kolnd-hub/releases/42"
    );
    assert_eq!(
        UPDATE_LATEST_RELEASE_API_URL,
        "https://api.github.com/repos/Gui-Kol/kolnd-hub/releases/latest"
    );
}

#[test]
fn validate_release_id_aceita_inteiro_positivo_e_recusa_resto() {
    assert_eq!(validate_release_id(&json!(42)).unwrap(), 42);
    assert_eq!(validate_release_id(&json!(462789737)).unwrap(), 462789737);
    assert!(validate_release_id(&json!(0)).is_err());
    assert!(validate_release_id(&json!(-5)).is_err());
    assert!(validate_release_id(&json!(1.5)).is_err());
    assert!(validate_release_id(&json!("42")).is_err());
    assert!(validate_release_id(&json!(null)).is_err());
    assert!(validate_release_id(&json!(9_007_199_254_740_992u64)).is_err());
}

#[test]
fn validate_release_page_url_une_validacao_generica_e_allowlist() {
    assert_eq!(
        validate_release_page_url(&json!(RELEASE_URL)).unwrap(),
        RELEASE_URL
    );
    assert!(
        validate_release_page_url(&json!("https://github.com/outro/repo/releases/tag/v1")).is_err()
    );
    assert!(validate_release_page_url(&json!("javascript:alert(1)")).is_err());
    assert!(validate_release_page_url(&json!(42)).is_err());
}
