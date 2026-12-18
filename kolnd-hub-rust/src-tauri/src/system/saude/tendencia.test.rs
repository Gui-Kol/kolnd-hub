use super::*;
use crate::store_schema::parse_iso_timestamp_ms;
use crate::system::saude::discos::{
    SaudeDisco, SaudeDiscoNivel, SaudeDiscoTipo, SaudeDiscoValor, SaudeDiscoVolume,
    SaudeDiscosSnapshot,
};
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "kolnd-hub-saude-tendencia-test-{}-{}-{}",
        name,
        std::process::id(),
        TEMP_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

const AT: &str = "2026-12-18T12:00:00.000Z";

fn sample(at: &str, cpu_temp: Option<f64>, ram: Option<f64>) -> SaudeAmostra {
    SaudeAmostra {
        at: at.to_owned(),
        cpu_temp_c: cpu_temp,
        gpu_temp_c: None,
        ram_used_percent: ram,
        discos: vec![SaudeAmostraDisco {
            id: "0".to_owned(),
            saude: SaudeNivel::Ok,
            desgaste: Some(12.0),
            temperatura_c: Some(40.0),
            volumes: vec![SaudeAmostraVolume {
                letra: "C:".to_owned(),
                livre_percent: Some(50.0),
            }],
        }],
    }
}

#[test]
fn append_persiste_normaliza_e_recarrega() {
    let dir = temp_dir("append");
    let state = SaudeTendenciaState::at(&dir);
    let now = parse_iso_timestamp_ms(AT).unwrap();
    assert!(state.append_sample(sample(AT, Some(60.0), Some(50.0)), now));
    assert!(state.append_sample(
        sample("2026-12-18T13:00:00.000Z", Some(70.0), Some(60.0)),
        now
    ));

    let history = state.history_at(now + 3_600_000);
    assert_eq!(history.len(), 2);
    assert_eq!(history[0].at, "2026-12-18T13:00:00.000Z");
    assert_eq!(history[1].cpu_temp_c, Some(60.0));
    assert!(history_json_exists(&dir));

    let reloaded = SaudeTendenciaState::at(&dir);
    let history = reloaded.history_at(now + 3_600_000);
    assert_eq!(history.len(), 2);
    assert_eq!(history[0].ram_used_percent, Some(60.0));

    // Amostra inválida (sem `at` válido) é recusada.
    let mut invalid = sample(AT, Some(1.0), None);
    invalid.at = "curto".to_owned();
    assert!(!reloaded.append_sample(invalid, now));
    assert_eq!(reloaded.history_at(now + 3_600_000).len(), 2);

    // Amostra antiga (>30 dias) não entra podada.
    let antiga = sample("2020-01-01T00:00:00.000Z", Some(50.0), None);
    assert!(reloaded.append_sample(antiga, now));
    assert_eq!(reloaded.history_at(now).len(), 2);
    let _ = fs::remove_dir_all(&dir);
}

fn history_json_exists(dir: &Path) -> bool {
    history_path_in(dir).exists()
}

#[test]
fn clear_apaga_historico_e_preserva_alertas() {
    let dir = temp_dir("clear");
    let state = SaudeTendenciaState::at(&dir);
    let now = parse_iso_timestamp_ms(AT).unwrap();
    assert!(state.append_sample(sample(AT, Some(60.0), Some(50.0)), now));
    assert!(state.set_alertas_habilitado(true).success);
    assert!(state.clear_history());
    assert!(state.history_at(now).is_empty());
    assert!(
        !history_path_in(&dir).exists()
            || load_history_file(&history_path_in(&dir), now).is_empty()
    );
    assert!(state.alertas().habilitado);
    let reloaded = SaudeTendenciaState::at(&dir);
    assert!(reloaded.history_at(now).is_empty());
    assert!(reloaded.alertas().habilitado);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn alertas_toggle_preserva_estados_e_persiste() {
    let dir = temp_dir("alertas");
    let state = SaudeTendenciaState::at(&dir);
    assert!(!state.alertas().habilitado);
    assert!(state.alertas().estados.is_empty());

    let mut prefs = state.alertas();
    prefs.habilitado = true;
    prefs.estados.insert(
        "cpu-temp-alta".to_owned(),
        SaudeAlertaEstado {
            ativo: true,
            ultimo_envio: Some("2026-12-17".to_owned()),
        },
    );
    assert!(state.save_alertas_prefs(&prefs));
    assert!(state.alertas().habilitado);
    assert!(state.alertas().estados["cpu-temp-alta"].ativo);

    // Desligar mantém o estado.
    let off = state.set_alertas_habilitado(false);
    assert!(off.success);
    assert_eq!(off.error, None);
    assert!(!state.alertas().habilitado);
    assert!(state.alertas().estados["cpu-temp-alta"].ativo);

    // Ligar zera `ativo` preservando `ultimoEnvio`.
    let on = state.set_alertas_habilitado(true);
    assert!(on.success);
    let alertas = state.alertas();
    assert!(alertas.habilitado);
    let estado = &alertas.estados["cpu-temp-alta"];
    assert!(!estado.ativo);
    assert_eq!(estado.ultimo_envio.as_deref(), Some("2026-12-17"));

    let reloaded = SaudeTendenciaState::at(&dir);
    assert!(reloaded.alertas().habilitado);
    assert_eq!(
        reloaded.alertas().estados["cpu-temp-alta"]
            .ultimo_envio
            .as_deref(),
        Some("2026-12-17")
    );
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn arquivos_corrompidos_sao_tolerados() {
    let dir = temp_dir("corrupt");
    fs::write(history_path_in(&dir), "{corrompido").unwrap();
    fs::write(alertas_path_in(&dir), "não é json").unwrap();
    let state = SaudeTendenciaState::at(&dir);
    let now = parse_iso_timestamp_ms(AT).unwrap();
    assert!(state.history_at(now).is_empty());
    assert_eq!(state.alertas(), SaudeAlertasPrefs::default());

    // JSON válido mas com lixo dentro: normalizador garante defaults/descarte.
    fs::write(
        history_path_in(&dir),
        r#"[{"at":"x"},{"at":"2026-12-18T12:00:00.000Z","cpuTempC":"20","discos":"x"}]"#,
    )
    .unwrap();
    fs::write(
        alertas_path_in(&dir),
        r#"{"habilitado":true,"estados":{"cpu-temp-alta":{"ativo":true,"ultimoEnvio":"x"},"desconhecido":{"ativo":true}}}"#,
    )
    .unwrap();
    let state = SaudeTendenciaState::at(&dir);
    let history = state.history_at(now);
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].cpu_temp_c, Some(20.0));
    let alertas = state.alertas();
    assert!(alertas.habilitado);
    assert!(alertas.estados["cpu-temp-alta"].ativo);
    assert_eq!(alertas.estados["cpu-temp-alta"].ultimo_envio, None);
    assert!(!alertas.estados.contains_key("desconhecido"));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn memoria_sem_diretorio_nao_persiste() {
    let state = SaudeTendenciaState::in_memory();
    let now = parse_iso_timestamp_ms(AT).unwrap();
    assert!(state.dir().is_none());
    assert!(!state.append_sample(sample(AT, Some(60.0), Some(50.0)), now));
    assert!(!state.clear_history());
    let result = state.set_alertas_habilitado(true);
    assert!(!result.success);
    assert!(result.error.as_deref().unwrap().contains("Armazenamento"));
    assert!(!state.save_alertas_prefs(&SaudeAlertasPrefs::default()));
    assert!(!state.avaliar_alertas_agora(now));
    assert_eq!(state.history_at(now).len(), 0);

    let value = serde_json::to_value(result).unwrap();
    assert_eq!(value["success"], false);
    let sucesso = SaudeAlertasSetResult {
        success: true,
        error: None,
    };
    assert_eq!(
        serde_json::to_value(&sucesso).unwrap(),
        serde_json::json!({"success": true})
    );
}

fn snapshot_admin() -> SaudeDiscosSnapshot {
    SaudeDiscosSnapshot {
        supported: true,
        at: Some(AT.to_owned()),
        source: SaudeDiscosOrigem::Admin,
        disks: vec![SaudeDisco {
            id: "0".to_owned(),
            nome: "NVMe".to_owned(),
            tipo: SaudeDiscoTipo::Nvme,
            tipo_motivo: None,
            saude: SaudeDiscoNivel::Atencao,
            saude_detalhe: None,
            saude_motivo: None,
            tamanho_bytes: SaudeDiscoValor {
                valor: Some(1000),
                motivo: None,
            },
            desgaste: SaudeDiscoValor {
                valor: Some(82.0),
                motivo: None,
            },
            horas_ligado: SaudeDiscoValor {
                valor: Some(1234),
                motivo: None,
            },
            temperatura_c: SaudeDiscoValor {
                valor: Some(45.0),
                motivo: None,
            },
            erros_leitura: SaudeDiscoValor {
                valor: None,
                motivo: Some("sem leitura".to_owned()),
            },
            erros_escrita: SaudeDiscoValor {
                valor: None,
                motivo: Some("sem leitura".to_owned()),
            },
            volumes: vec![
                SaudeDiscoVolume {
                    letra: Some("C:".to_owned()),
                    rotulo: Some("Sistema".to_owned()),
                    sistema_arquivos: Some("NTFS".to_owned()),
                    tamanho_bytes: SaudeDiscoValor {
                        valor: Some(1000),
                        motivo: None,
                    },
                    livre_bytes: SaudeDiscoValor {
                        valor: Some(500),
                        motivo: None,
                    },
                    livre_percent: SaudeDiscoValor {
                        valor: Some(50.0),
                        motivo: None,
                    },
                    tipo_unidade: Some("Fixed".to_owned()),
                },
                SaudeDiscoVolume {
                    letra: None,
                    rotulo: Some("Sem letra".to_owned()),
                    sistema_arquivos: None,
                    tamanho_bytes: SaudeDiscoValor {
                        valor: Some(10),
                        motivo: None,
                    },
                    livre_bytes: SaudeDiscoValor {
                        valor: Some(5),
                        motivo: None,
                    },
                    livre_percent: SaudeDiscoValor {
                        valor: Some(50.0),
                        motivo: None,
                    },
                    tipo_unidade: None,
                },
            ],
        }],
        volumes_sem_disco: None,
        error: None,
    }
}

#[test]
fn snapshot_admin_registra_amostra_sem_dados_pessoais() {
    let dir = temp_dir("admin");
    let state = SaudeTendenciaState::at(&dir);
    let now = parse_iso_timestamp_ms(AT).unwrap();
    let snapshot = snapshot_admin();
    assert!(state.registrar_snapshot_admin(&snapshot, now));
    let history = state.history_at(now);
    assert_eq!(history.len(), 1);
    let amostra = &history[0];
    assert_eq!(amostra.at, AT);
    assert_eq!(amostra.cpu_temp_c, None);
    assert_eq!(amostra.ram_used_percent, None);
    assert_eq!(amostra.discos.len(), 1);
    assert_eq!(amostra.discos[0].id, "0");
    assert_eq!(amostra.discos[0].saude, SaudeNivel::Atencao);
    assert_eq!(amostra.discos[0].desgaste, Some(82.0));
    assert_eq!(amostra.discos[0].temperatura_c, Some(45.0));
    assert_eq!(
        amostra.discos[0].volumes.len(),
        1,
        "volume sem letra não entra"
    );
    assert_eq!(amostra.discos[0].volumes[0].letra, "C:");
    assert_eq!(amostra.discos[0].volumes[0].livre_percent, Some(50.0));
    let json = serde_json::to_string(amostra).unwrap();
    assert!(!json.contains("Sistema"));
    assert!(!json.contains("NVMe"));

    // Snapshot básico, com erro ou não suportado não grava.
    let mut basic = snapshot.clone();
    basic.source = SaudeDiscosOrigem::Basic;
    assert!(!state.registrar_snapshot_admin(&basic, now));
    let mut erro = snapshot.clone();
    erro.error = Some("falhou".to_owned());
    assert!(!state.registrar_snapshot_admin(&erro, now));
    let mut sem_at = snapshot.clone();
    sem_at.at = None;
    assert!(!state.registrar_snapshot_admin(&sem_at, now));
    let mut sem_suporte = snapshot.clone();
    sem_suporte.supported = false;
    assert!(!state.registrar_snapshot_admin(&sem_suporte, now));
    assert_eq!(state.history_at(now).len(), 1);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn avaliacao_imediata_usa_amostra_recente_e_ignora_antiga() {
    let dir = temp_dir("imediato");
    let state = SaudeTendenciaState::at(&dir);
    let now = parse_iso_timestamp_ms(AT).unwrap();
    // Sem histórico -> nada a avaliar.
    assert!(!state.avaliar_alertas_agora(now));
    assert!(state.set_alertas_habilitado(true).success);
    assert!(!state.avaliar_alertas_agora(now));

    assert!(state.append_sample(sample(AT, Some(90.0), Some(50.0)), now));
    assert!(state.avaliar_alertas_agora(now + 60_000));
    let alertas = state.alertas();
    let estado = &alertas.estados["cpu-temp-alta"];
    assert!(estado.ativo);
    let hoje = hoje_local_from_ms(now + 60_000);
    assert_eq!(estado.ultimo_envio.as_deref(), Some(hoje.as_str()));
    assert!(alertas.estados.contains_key("disco-desgaste-alto"));
    assert!(!alertas.estados["gpu-temp-alta"].ativo);

    // Amostra mais recente antiga (>60 min) não avalia.
    let later = now + 2 * 60 * 60_000;
    let dir_antiga = temp_dir("imediato-antigo");
    let antiga = SaudeTendenciaState::at(&dir_antiga);
    assert!(antiga.append_sample(sample(AT, Some(95.0), None), now));
    assert!(antiga.set_alertas_habilitado(true).success);
    assert!(!antiga.avaliar_alertas_agora(later));

    // Desligado não avalia.
    assert!(state.set_alertas_habilitado(false).success);
    assert!(!state.avaliar_alertas_agora(now + 120_000));
    let _ = fs::remove_dir_all(&dir);
    let _ = fs::remove_dir_all(&dir_antiga);
}

#[test]
fn data_local_hoje_tem_formato_aaaa_mm_dd() {
    let now = crate::store_schema::now_ms();
    let hoje = hoje_local_ms(now);
    assert_eq!(hoje.len(), 10);
    assert_eq!(&hoje[4..5], "-");
    assert_eq!(&hoje[7..8], "-");
    assert_eq!(hoje, crate::usage_log::LocalDateTime::now().date_key());
    let paths = saude_data_dir_in(Path::new(r"C:\Users\X\AppData\Roaming"));
    assert!(paths.ends_with("kolnd-hub/saude"));
    assert!(history_path_in(&paths).ends_with("history.json"));
    assert!(alertas_path_in(&paths).ends_with("alertas.json"));
    assert!(windows_last_path_in(&paths).ends_with("windows-last.json"));
}
