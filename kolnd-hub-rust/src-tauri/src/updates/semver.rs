//! Comparação SemVer das tags de release com a versão instalada.
//!
//! Espelha `kolnd-hub/src/shared/updates.ts` (`parseVersionTag`,
//! `compareVersions`, `isReleaseNewerThanInstalled`): tags de duas partes do
//! histórico (`v1.0`…`v1.3`) são normalizadas com patch `0`; build metadata
//! (`+sha`) é descartado; prerelease ordena antes da release correspondente; e
//! qualquer tag fora do formato devolve `None`/`false` (nunca vira banner).

#![allow(dead_code)]

use std::cmp::Ordering;

/// Maior inteiro exato representável em `Number` (JS): acima disso a tag não é
/// confiável e é recusada, como no `Number.isSafeInteger` do Electron.
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// Versão interpretada a partir de uma tag de release.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedVersion {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    /// Identificadores do sufixo prerelease (`beta.1` → `["beta", "1"]`); vazio = estável.
    pub prerelease: Vec<String>,
}

/// Remove a build metadata (`+...`) somente quando ela é válida, como o regex
/// do Electron; um `+` solto ou caractere inválido deixa a tag ser recusada.
fn strip_build_metadata(raw: &str) -> Option<&str> {
    let Some(index) = raw.find('+') else {
        return Some(raw);
    };
    let build = &raw[index + 1..];
    if build.is_empty()
        || !build
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'))
    {
        return None;
    }
    Some(&raw[..index])
}

fn parse_component(raw: &str) -> Option<u64> {
    if raw.is_empty() || !raw.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let value: u64 = raw.parse().ok()?;
    (value <= MAX_SAFE_INTEGER).then_some(value)
}

/// Interpreta uma tag de release (`v1.5.0`, `1.5.0-beta.1`, `v1.3`).
///
/// Tag de duas partes é normalizada com patch `0` (`v1.3` → `1.3.0`). Tag fora
/// do formato devolve `None` — nesse caso o chamador não mostra banner.
pub fn parse_version_tag(tag: &str) -> Option<ParsedVersion> {
    let trimmed = tag.trim();
    let without_build = strip_build_metadata(trimmed)?;
    let without_prefix = without_build.strip_prefix('v').unwrap_or(without_build);

    let (core, prerelease_raw) = match without_prefix.find('-') {
        Some(index) => (&without_prefix[..index], Some(&without_prefix[index + 1..])),
        None => (without_prefix, None),
    };

    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() < 2 || parts.len() > 3 {
        return None;
    }
    let major = parse_component(parts[0])?;
    let minor = parse_component(parts[1])?;
    let patch = match parts.get(2) {
        Some(raw) => parse_component(raw)?,
        None => 0,
    };

    let mut prerelease = Vec::new();
    if let Some(raw) = prerelease_raw {
        if raw.is_empty() {
            return None;
        }
        for identifier in raw.split('.') {
            // Identificador vazio (`1.0.0-a..b`) não é SemVer válido.
            if identifier.is_empty()
                || !identifier
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            {
                return None;
            }
            prerelease.push(identifier.to_owned());
        }
    }

    Some(ParsedVersion {
        major,
        minor,
        patch,
        prerelease,
    })
}

fn is_numeric_identifier(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn compare_numeric_identifiers(left: &str, right: &str) -> Ordering {
    match (left.parse::<u64>(), right.parse::<u64>()) {
        (Ok(a), Ok(b)) => a.cmp(&b),
        // Números gigantes fora de u64: compara pelo comprimento sem zeros à
        // esquerda e depois lexicograficamente (mantém a ordem numérica).
        _ => {
            let trimmed_left = left.trim_start_matches('0');
            let trimmed_right = right.trim_start_matches('0');
            trimmed_left
                .len()
                .cmp(&trimmed_right.len())
                .then_with(|| trimmed_left.cmp(trimmed_right))
        }
    }
}

/// Compara identificadores de prerelease com a precedência do SemVer 2.0.0.
pub fn compare_prerelease(a: &[String], b: &[String]) -> Ordering {
    if a.is_empty() && b.is_empty() {
        return Ordering::Equal;
    }
    // Sem sufixo = versão estável, que ordena DEPOIS de qualquer prerelease.
    if a.is_empty() {
        return Ordering::Greater;
    }
    if b.is_empty() {
        return Ordering::Less;
    }

    for index in 0..a.len().max(b.len()) {
        let (Some(left), Some(right)) = (a.get(index), b.get(index)) else {
            // Menos identificadores ordena antes quando os anteriores são iguais.
            return if a.get(index).is_none() {
                Ordering::Less
            } else {
                Ordering::Greater
            };
        };
        let left_numeric = is_numeric_identifier(left);
        let right_numeric = is_numeric_identifier(right);
        let ordering = match (left_numeric, right_numeric) {
            (true, true) => compare_numeric_identifiers(left, right),
            // Identificador numérico sempre ordena antes do alfanumérico.
            (true, false) => Ordering::Less,
            (false, true) => Ordering::Greater,
            (false, false) => left.cmp(right),
        };
        if ordering != Ordering::Equal {
            return ordering;
        }
    }
    Ordering::Equal
}

/// Compara duas versões já interpretadas pela precedência SemVer.
pub fn compare_versions(a: &ParsedVersion, b: &ParsedVersion) -> Ordering {
    a.major
        .cmp(&b.major)
        .then_with(|| a.minor.cmp(&b.minor))
        .then_with(|| a.patch.cmp(&b.patch))
        .then_with(|| compare_prerelease(&a.prerelease, &b.prerelease))
}

/// `true` quando a tag da release é mais nova que a versão instalada.
///
/// Qualquer lado fora do formato SemVer devolve `false`: na dúvida, não avisa.
pub fn is_release_newer_than_installed(release_tag: &str, installed_version: &str) -> bool {
    let Some(release) = parse_version_tag(release_tag) else {
        return false;
    };
    let Some(installed) = parse_version_tag(installed_version) else {
        return false;
    };
    compare_versions(&release, &installed) == Ordering::Greater
}

// Testes co-localizados (SemVer: parsing, precedência de prerelease e regressão v1.3).
#[cfg(test)]
#[path = "semver.test.rs"]
mod tests;
