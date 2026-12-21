use super::*;
use crate::store_schema::SAUDE_HISTORY_MAX_SAMPLES;

#[test]
fn drive_letter_e_normalizada() {
    assert_eq!(normalize_drive_letter("C:"), Some("C:".to_owned()));
    assert_eq!(normalize_drive_letter("c"), Some("C:".to_owned()));
    assert_eq!(normalize_drive_letter("D:\\"), Some("D:".to_owned()));
    assert_eq!(normalize_drive_letter(""), None);
    assert_eq!(normalize_drive_letter("CD:"), None);
    assert_eq!(normalize_drive_letter("1:"), None);
    assert_eq!(normalize_drive_letter("C:\\Windows"), None);
}

#[test]
fn amostra_de_saude_nao_tem_dados_pessoais() {
    let sample = build_health_sample("2026-12-16T12:00:00.000Z", 55.5, Some(42.0), Some("c:"));
    assert_eq!(sample.ram_used_percent, Some(55.5));
    assert_eq!(sample.discos.len(), 1);
    assert_eq!(sample.discos[0].id, "system");
    assert_eq!(sample.discos[0].volumes.len(), 1);
    assert_eq!(sample.discos[0].volumes[0].letra, "C:");
    assert_eq!(sample.discos[0].volumes[0].livre_percent, Some(42.0));
    let json = serde_json::to_value(&sample).unwrap();
    assert!(json.get("cpuTempC").is_some());
    assert!(json.get("discos").is_some());
    assert!(!json.to_string().to_lowercase().contains("usuario"));
}

#[test]
fn amostra_sem_drive_ou_disco_fica_sem_volumes() {
    let sample = build_health_sample("2026-12-16T12:00:00.000Z", 120.0, None, Some("C:"));
    assert!(sample.discos[0].volumes.is_empty());
    assert_eq!(sample.ram_used_percent, Some(100.0));
    let invalid = build_health_sample(
        "2026-12-16T12:00:00.000Z",
        10.0,
        Some(50.0),
        Some("invalido"),
    );
    assert!(invalid.discos[0].volumes.is_empty());
}

#[test]
fn merge_coloca_mais_recente_primeiro_e_deduplica() {
    let old = build_health_sample("2026-12-15T12:00:00.000Z", 40.0, None, None);
    let same_at_old = build_health_sample("2026-12-16T12:00:00.000Z", 10.0, None, None);
    let new_sample = build_health_sample("2026-12-16T12:00:00.000Z", 60.0, None, None);
    let now = crate::store_schema::parse_iso_timestamp_ms("2026-12-16T13:00:00.000Z").unwrap();
    let merged = merge_health_history(&[old.clone(), same_at_old], &new_sample, now);
    assert_eq!(merged.len(), 2);
    assert_eq!(merged[0].at, "2026-12-16T12:00:00.000Z");
    assert_eq!(merged[0].ram_used_percent, Some(60.0));
    assert_eq!(merged[1].at, old.at);
}

#[test]
fn merge_descarta_amostras_antigas_demais() {
    let old_at = "2020-01-01T00:00:00.000Z";
    let old = build_health_sample(old_at, 40.0, None, None);
    let recent = build_health_sample("2026-12-15T12:00:00.000Z", 40.0, None, None);
    let now = crate::store_schema::parse_iso_timestamp_ms("2026-12-16T13:00:00.000Z").unwrap();
    let merged = merge_health_history(
        &[old, recent],
        &build_health_sample("2026-12-16T12:00:00.000Z", 50.0, None, None),
        now,
    );
    assert!(merged.iter().all(|sample| sample.at != old_at));
    assert!(merged.len() <= SAUDE_HISTORY_MAX_SAMPLES);
}

#[test]
fn merge_limita_em_500_amostras() {
    let now = crate::store_schema::parse_iso_timestamp_ms("2026-12-16T13:00:00.000Z").unwrap();
    let mut existing = Vec::new();
    for index in 0..520 {
        let base = now - 1000 - index * 1000;
        let at = crate::system::iso8601_utc(
            std::time::UNIX_EPOCH + std::time::Duration::from_millis(base as u64),
        );
        existing.push(build_health_sample(&at, 30.0, None, None));
    }
    let new_sample = build_health_sample("2026-12-16T12:59:59.999Z", 61.0, None, None);
    let merged = merge_health_history(&existing, &new_sample, now);
    assert_eq!(merged.len(), SAUDE_HISTORY_MAX_SAMPLES);
    assert_eq!(merged[0].ram_used_percent, Some(61.0));
}

#[test]
fn coleta_persiste_no_store_temporario() {
    let path = std::env::temp_dir().join(format!(
        "kolnd-health-test-{}-{}.json",
        std::process::id(),
        crate::store_schema::now_ms()
    ));
    let store = ConfigStore::at(&path);
    let snapshot = collect_health(&store);
    assert_eq!(snapshot.history_count, 1);
    assert!(snapshot.ram_used_percent >= 0.0);
    assert_eq!(snapshot.sample.at, snapshot.at);
    let history = health_history(&store);
    assert_eq!(history.len(), 1);
    let _ = std::fs::remove_file(path);
}
