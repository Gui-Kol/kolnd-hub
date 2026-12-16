//! Testes co-localizados do parser/comparador SemVer das atualizações.

use super::*;

fn version(tag: &str) -> ParsedVersion {
    parse_version_tag(tag).unwrap_or_else(|| panic!("tag de teste inválida: {tag}"))
}

#[test]
fn interpreta_tag_com_sem_v_e_com_prerelease() {
    let stable = version("v1.5.0");
    assert_eq!(stable.major, 1);
    assert_eq!(stable.minor, 5);
    assert_eq!(stable.patch, 0);
    assert!(stable.prerelease.is_empty());

    assert_eq!(version("1.5.0"), stable.clone());
    assert_eq!(
        version("v1.5.0-beta.1").prerelease,
        vec!["beta".to_owned(), "1".to_owned()]
    );
    let rc = version("  v2.0.1-rc.2  ");
    assert_eq!(rc.major, 2);
    assert_eq!(rc.prerelease, vec!["rc".to_owned(), "2".to_owned()]);
}

#[test]
fn normaliza_tag_de_duas_partes_com_patch_zero() {
    for tag in ["v1.3", "1.3", "v1.3.0"] {
        assert_eq!(version(tag), version("v1.3.0"));
        assert_eq!(version(tag).patch, 0);
    }
    let pre = version("v1.3-beta.1");
    assert_eq!(pre.patch, 0);
    assert_eq!(pre.prerelease, vec!["beta".to_owned(), "1".to_owned()]);
}

#[test]
fn recusa_partes_invalidas_e_tags_fora_do_semver() {
    for tag in [
        "v1",
        "v1.3.0.1",
        "v1.3.",
        "release-1",
        "",
        "v1.4.0-a..b",
        "v1.4.0+",
        "-",
        "v1.4.0+",
        "v1.4.0-beta_1",
        "v1.4.0-",
    ] {
        assert!(parse_version_tag(tag).is_none(), "deveria recusar: {tag}");
    }
    assert!(parse_version_tag("v1.99999999999999999999.0").is_none());
}

#[test]
fn ignora_build_metadata() {
    assert_eq!(version("v1.4.0+sha.abc123"), version("v1.4.0"));
    assert_eq!(version("v1.4.0-beta.1+build.5"), version("v1.4.0-beta.1"));
}

#[test]
fn compara_major_minor_patch_numericamente() {
    assert_eq!(
        compare_versions(&version("v1.5.0"), &version("1.4.0")),
        Ordering::Greater
    );
    assert_eq!(
        compare_versions(&version("v1.9.0"), &version("1.10.0")),
        Ordering::Less
    );
    assert_eq!(
        compare_versions(&version("1.4.0"), &version("v1.4.0")),
        Ordering::Equal
    );
}

#[test]
fn prerelease_ordena_antes_da_release_correspondente() {
    assert_eq!(
        compare_versions(&version("v1.5.0-beta.1"), &version("v1.5.0")),
        Ordering::Less
    );
    assert_eq!(
        compare_versions(&version("v1.5.0"), &version("v1.5.0-beta.1")),
        Ordering::Greater
    );
    assert_eq!(
        compare_versions(&version("1.5.0-beta.2"), &version("1.5.0-beta.10")),
        Ordering::Less
    );
    // Numérico ordena antes do alfanumérico e menos identificadores ordena antes.
    assert_eq!(
        compare_versions(&version("1.0.0-1"), &version("1.0.0-alpha")),
        Ordering::Less
    );
    assert_eq!(
        compare_versions(&version("1.0.0-alpha"), &version("1.0.0-alpha.1")),
        Ordering::Less
    );
    assert_eq!(
        compare_versions(&version("1.0.0-alpha.1"), &version("1.0.0-alpha.beta")),
        Ordering::Less
    );
    assert_eq!(
        compare_versions(&version("1.0.0-beta.11"), &version("1.0.0-rc.1")),
        Ordering::Less
    );
}

#[test]
fn is_release_newer_than_installed_cobre_tabela_do_electron() {
    let cases = [
        ("v1.5.0", "1.4.0", true),
        ("1.4.0", "v1.4.0", false),
        ("v1.3.9", "1.4.0", false),
        ("v1.5.0-beta.1", "1.4.0", true),
        ("v1.5.0-beta.1", "v1.5.0", false),
        ("v1.0", "1.4.0", false),
        ("1.4", "v1.4.0", false),
        ("v1.4.0.1", "1.4.0", false),
        ("release-1", "1.4.0", false),
        ("", "1.4.0", false),
        ("v1.5.0", "release-1", false),
        ("v1", "1.4.0", false),
        ("v1.3", "1.2.2", true),
        ("v1.3", "1.3.0", false),
    ];
    for (release_tag, installed, expected) in cases {
        assert_eq!(
            is_release_newer_than_installed(release_tag, installed),
            expected,
            "{release_tag} contra {installed}"
        );
    }
}

#[test]
fn regressao_v13_tag_de_duas_partes_nao_e_atualizacao_para_1_3_0() {
    assert!(is_release_newer_than_installed("v1.3", "1.2.2"));
    assert!(!is_release_newer_than_installed("v1.3", "1.3.0"));
    assert!(!is_release_newer_than_installed("v1.3", "1.4.0"));
}
