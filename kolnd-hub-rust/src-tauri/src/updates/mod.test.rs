//! Testes co-localizados da avaliação do check e do parser da API do GitHub.

use super::*;
use serde_json::json;

const RELEASE_URL: &str = "https://github.com/Gui-Kol/kolnd-hub/releases/tag/v1.5.0";
const SETUP_URL: &str =
    "https://github.com/Gui-Kol/kolnd-hub/releases/download/v1.5.0/Kolnd.Hub.Setup.1.5.0.exe";
const DIGEST: &str = "sha256:9298462274f3c53a4b2bd3bc746da8e9eeda2ffe8c237a2e0e44caa0e63bb873";

fn payload(tag: &str, digest: Option<&str>) -> String {
    let release = json!({
        "id": 123,
        "tag_name": tag,
        "name": "Kolnd Hub",
        "html_url": RELEASE_URL,
        "published_at": "2026-12-16T10:00:00Z",
        "body": "Notas",
        "assets": [{
            "name": "Kolnd.Hub.Setup.1.5.0.exe",
            "size": 100,
            "browser_download_url": SETUP_URL,
            "digest": digest,
        }],
    });
    release.to_string()
}

fn release_with(tag: &str, digest: Option<&str>) -> ReleaseInfo {
    parse_release_response(200, &payload(tag, digest))
        .unwrap()
        .unwrap()
}

#[test]
fn parse_release_response_trata_404_erro_e_json_invalido() {
    assert_eq!(parse_release_response(404, ""), Ok(None));
    assert_eq!(
        parse_release_response(500, "erro"),
        Err("GitHub respondeu HTTP 500.".to_owned())
    );
    assert_eq!(
        parse_release_response(200, "não é json"),
        Err("Resposta do GitHub em formato inesperado.".to_owned())
    );
    assert_eq!(
        parse_release_response(200, "{\"id\": 0}"),
        Err("Resposta do GitHub em formato inesperado.".to_owned())
    );
    let parsed = parse_release_response(200, &payload("v1.5.0", Some(DIGEST)))
        .unwrap()
        .unwrap();
    assert_eq!(parsed.id, 123);
    assert_eq!(parsed.tag, "v1.5.0");
    assert_eq!(parsed.installer.unwrap().digest.as_deref(), Some(DIGEST));
}

#[test]
fn evaluate_check_result_sem_release_devolve_estado_vazio() {
    let result = evaluate_check_result(None, "1.4.0", true);
    assert!(result.ok);
    assert!(result.release.is_none());
    assert!(!result.update_available);
    assert!(result.can_auto_install);
    assert!(result.error.is_none());
}

#[test]
fn evaluate_check_result_marca_atualizacao_quando_tag_e_maior() {
    let release = release_with("v1.5.0", Some(DIGEST));
    let result = evaluate_check_result(Some(release), "1.4.0", true);
    assert!(result.ok);
    assert!(result.update_available);
    assert!(result.can_auto_install);
    assert_eq!(result.release.unwrap().tag, "v1.5.0");
}

#[test]
fn evaluate_check_result_nao_marca_banner_para_mesma_versao_ou_tag_invalida() {
    let same = release_with("v1.5.0", Some(DIGEST));
    let result = evaluate_check_result(Some(same), "1.5.0", true);
    assert!(!result.update_available);

    let invalid = release_with("release-1", Some(DIGEST));
    let result = evaluate_check_result(Some(invalid), "1.4.0", true);
    assert!(!result.update_available);
    assert!(result.release.is_some());
}

#[test]
fn evaluate_check_result_sem_hash_ou_sem_build_empacotado_desliga_auto_install() {
    let no_hash = release_with("v1.5.0", None);
    let result = evaluate_check_result(Some(no_hash), "1.4.0", true);
    assert!(result.update_available);
    assert!(!result.can_auto_install);

    let ready = release_with("v1.5.0", Some(DIGEST));
    let dev = evaluate_check_result(Some(ready), "1.4.0", false);
    assert!(dev.update_available);
    assert!(!dev.can_auto_install);
}

#[test]
fn network_failure_e_silenciosa_e_tem_mensagem_fixa() {
    let result = UpdateCheckResult::network_failure(true);
    assert!(!result.ok);
    assert!(result.release.is_none());
    assert!(!result.update_available);
    assert!(result.can_auto_install);
    assert_eq!(
        result.error.as_deref(),
        Some("Não foi possível verificar atualizações.")
    );
}

#[test]
fn resultados_serializam_em_camel_case_como_o_renderer_espera() {
    let progress = UpdateProgress {
        received: 10,
        bytes_total: 100,
        percent: 10,
    };
    let value = serde_json::to_value(progress).unwrap();
    assert_eq!(value["bytesTotal"], 100);
    assert_eq!(value["percent"], 10);

    let install = UpdateInstallResult::page_only("https://github.com/x", "sem hash");
    let value = serde_json::to_value(&install).unwrap();
    assert_eq!(value["ok"], false);
    assert_eq!(value["action"], "page");
    assert_eq!(value["pageUrl"], "https://github.com/x");
    assert!(value.get("cancelled").is_none());

    let cancelled = UpdateInstallResult::cancelled();
    let value = serde_json::to_value(&cancelled).unwrap();
    assert_eq!(value["cancelled"], true);
    assert_eq!(value["error"], "Download da atualização cancelado.");

    let check = UpdateCheckResult::network_failure(false);
    let value = serde_json::to_value(&check).unwrap();
    assert_eq!(value["ok"], false);
    assert!(value["release"].is_null());
    assert_eq!(value["updateAvailable"], false);
    assert_eq!(value["canAutoInstall"], false);
}

#[test]
fn is_packaged_build_acompanha_perfil_de_compilacao() {
    assert_eq!(is_packaged_build(), !cfg!(debug_assertions));
}
