use super::*;
use crate::store_schema::{
    parse_iso_timestamp_ms, SaudeAmostraDisco, SaudeAmostraVolume, SaudeNivel,
};
use serde_json::json;

const AT: &str = "2026-12-18T12:00:00.000Z";

fn now_at() -> i64 {
    parse_iso_timestamp_ms(AT).unwrap()
}

fn sample(cpu: Option<f64>, gpu: Option<f64>, discos: Vec<SaudeAmostraDisco>) -> SaudeAmostra {
    SaudeAmostra {
        at: AT.to_owned(),
        cpu_temp_c: cpu,
        gpu_temp_c: gpu,
        ram_used_percent: Some(50.0),
        discos,
    }
}

fn disco(id: &str, desgaste: Option<f64>, volumes: Vec<SaudeAmostraVolume>) -> SaudeAmostraDisco {
    SaudeAmostraDisco {
        id: id.to_owned(),
        saude: SaudeNivel::Ok,
        desgaste,
        temperatura_c: None,
        volumes,
    }
}

fn prefs_enabled() -> Value {
    json!({ "habilitado": true, "estados": {} })
}

fn prefs_from(avaliacao: &SaudeAlertaAvaliacao) -> Value {
    serde_json::to_value(&avaliacao.prefs).unwrap()
}

#[test]
fn desligado_nao_avalia_nem_notifica() {
    let prefs = json!({ "habilitado": false, "estados": { "cpu-temp-alta": { "ativo": true, "ultimoEnvio": "2026-12-17" } } });
    let avaliacao =
        avaliar_saude_alertas(&sample(Some(99.0), Some(99.0), vec![]), &prefs, now_at());
    assert!(!avaliacao.prefs.habilitado);
    assert!(avaliacao.notificar.is_empty());
    // Preferências normalizadas são preservadas (como no Electron).
    assert!(avaliacao.prefs.estados["cpu-temp-alta"].ativo);
}

#[test]
fn cpu_e_gpu_usam_histerese_borda_e_dedupe_diario() {
    let now = now_at();
    let hoje = hoje_local_from_ms(now);
    let prefs = prefs_enabled();

    let primeira = avaliar_saude_alertas(&sample(Some(90.0), Some(60.0), vec![]), &prefs, now);
    assert_eq!(primeira.notificar, vec!["cpu-temp-alta".to_owned()]);
    let estado_cpu = &primeira.prefs.estados["cpu-temp-alta"];
    assert!(estado_cpu.ativo);
    assert_eq!(estado_cpu.ultimo_envio.as_deref(), Some(hoje.as_str()));
    assert!(!primeira.prefs.estados["gpu-temp-alta"].ativo);

    // Mesma condição ativa: não notifica de novo.
    let repetida = avaliar_saude_alertas(
        &sample(Some(92.0), Some(60.0), vec![]),
        &prefs_from(&primeira),
        now,
    );
    assert!(repetida.notificar.is_empty());
    assert!(repetida.prefs.estados["cpu-temp-alta"].ativo);

    // 80..85 mantém o estado (histerese); 77 rearma mantendo ultimoEnvio.
    let histerese = avaliar_saude_alertas(
        &sample(Some(82.0), Some(60.0), vec![]),
        &prefs_from(&primeira),
        now,
    );
    assert!(histerese.notificar.is_empty());
    assert!(histerese.prefs.estados["cpu-temp-alta"].ativo);
    let rearmada = avaliar_saude_alertas(
        &sample(Some(77.0), Some(60.0), vec![]),
        &prefs_from(&histerese),
        now,
    );
    let estado_rearmado = &rearmada.prefs.estados["cpu-temp-alta"];
    assert!(!estado_rearmado.ativo);
    assert_eq!(estado_rearmado.ultimo_envio.as_deref(), Some(hoje.as_str()));

    // Borda de subida no mesmo dia não repete o aviso.
    let mesmo_dia = avaliar_saude_alertas(
        &sample(Some(88.0), Some(60.0), vec![]),
        &prefs_from(&rearmada),
        now + 60_000,
    );
    assert!(mesmo_dia.notificar.is_empty());
    assert!(mesmo_dia.prefs.estados["cpu-temp-alta"].ativo);

    // No dia seguinte, rearma e volta a notificar.
    let amanha = now + 24 * 60 * 60_000;
    let rearmou_amanha = avaliar_saude_alertas(
        &sample(Some(70.0), Some(60.0), vec![]),
        &prefs_from(&mesmo_dia),
        amanha,
    );
    assert!(!rearmou_amanha.prefs.estados["cpu-temp-alta"].ativo);
    let amanha_depois = avaliar_saude_alertas(
        &sample(Some(91.0), Some(86.0), vec![]),
        &prefs_from(&rearmou_amanha),
        amanha + 60_000,
    );
    assert!(amanha_depois
        .notificar
        .contains(&"cpu-temp-alta".to_owned()));
    assert!(amanha_depois
        .notificar
        .contains(&"gpu-temp-alta".to_owned()));
    assert_eq!(
        amanha_depois.prefs.estados["cpu-temp-alta"]
            .ultimo_envio
            .as_deref(),
        Some(hoje_local_from_ms(amanha + 60_000).as_str())
    );
}

#[test]
fn valor_desconhecido_nao_rearma_nem_notifica() {
    let now = now_at();
    let prefs = json!({
        "habilitado": true,
        "estados": {
            "cpu-temp-alta": { "ativo": true, "ultimoEnvio": "2026-12-17" },
            "gpu-temp-alta": { "ativo": true, "ultimoEnvio": "2026-12-17" }
        }
    });
    let avaliacao = avaliar_saude_alertas(&sample(None, None, vec![]), &prefs, now);
    assert!(avaliacao.notificar.is_empty());
    assert!(avaliacao.prefs.estados["cpu-temp-alta"].ativo);
    assert_eq!(
        avaliacao.prefs.estados["cpu-temp-alta"]
            .ultimo_envio
            .as_deref(),
        Some("2026-12-17")
    );
    assert!(avaliacao.prefs.estados["gpu-temp-alta"].ativo);
}

#[test]
fn desgaste_critico_suprime_o_alto_no_mesmo_lote() {
    let now = now_at();
    let hoje = hoje_local_from_ms(now);
    let discos = vec![
        disco("0", Some(95.0), vec![]),
        disco("1", Some(30.0), vec![]),
    ];
    let avaliacao = avaliar_saude_alertas(&sample(None, None, discos), &prefs_enabled(), now);
    assert!(avaliacao
        .notificar
        .contains(&"disco-desgaste-critico".to_owned()));
    assert!(!avaliacao
        .notificar
        .contains(&"disco-desgaste-alto".to_owned()));
    let critico = &avaliacao.prefs.estados["disco-desgaste-critico"];
    assert!(critico.ativo);
    assert_eq!(critico.ultimo_envio.as_deref(), Some(hoje.as_str()));
    // O estado de "alto" fica coerente e com ultimoEnvio de hoje (não reavisa).
    let alto = &avaliacao.prefs.estados["disco-desgaste-alto"];
    assert!(alto.ativo);
    assert_eq!(alto.ultimo_envio.as_deref(), Some(hoje.as_str()));

    // 85 rearma o crítico (< 85? não: 85 fica na histerese), 84 rearma.
    let rearma_critico = avaliar_saude_alertas(
        &sample(None, None, vec![disco("0", Some(84.0), vec![])]),
        &prefs_from(&avaliacao),
        now,
    );
    assert!(!rearma_critico
        .prefs
        .estados
        .get("disco-desgaste-critico")
        .is_some_and(|estado| estado.ativo));
    // "alto" continua ativo para 84 (>= 80).
    assert!(rearma_critico.prefs.estados["disco-desgaste-alto"].ativo);
    assert!(rearma_critico.notificar.is_empty());

    // Abaixo de 75 rearma o alto.
    let rearma_alto = avaliar_saude_alertas(
        &sample(None, None, vec![disco("0", Some(70.0), vec![])]),
        &prefs_from(&rearma_critico),
        now,
    );
    assert!(!rearma_alto.prefs.estados["disco-desgaste-alto"].ativo);

    // Desgaste desconhecido não altera o estado.
    let desconhecido = avaliar_saude_alertas(
        &sample(None, None, vec![disco("0", None, vec![])]),
        &prefs_from(&avaliacao),
        now,
    );
    assert!(desconhecido.prefs.estados["disco-desgaste-critico"].ativo);
}

#[test]
fn volume_livre_baixo_entra_rearma_e_ignora_desconhecido() {
    let now = now_at();
    let volume = |percent: Option<f64>| {
        vec![disco(
            "0",
            None,
            vec![
                SaudeAmostraVolume {
                    letra: "C:".to_owned(),
                    livre_percent: Some(50.0),
                },
                SaudeAmostraVolume {
                    letra: "D:".to_owned(),
                    livre_percent: percent,
                },
            ],
        )]
    };
    let primeira = avaliar_saude_alertas(
        &sample(None, None, volume(Some(5.0))),
        &prefs_enabled(),
        now,
    );
    assert_eq!(primeira.notificar, vec!["disco-livre-baixo".to_owned()]);
    assert!(primeira.prefs.estados["disco-livre-baixo"].ativo);

    // 10 fica na histerese (mantém ativo); 12 rearma.
    let histerese = avaliar_saude_alertas(
        &sample(None, None, volume(Some(10.0))),
        &prefs_from(&primeira),
        now,
    );
    assert!(histerese.prefs.estados["disco-livre-baixo"].ativo);
    let rearma = avaliar_saude_alertas(
        &sample(None, None, volume(Some(12.0))),
        &prefs_from(&histerese),
        now,
    );
    assert!(!rearma.prefs.estados["disco-livre-baixo"].ativo);

    let desconhecido = avaliar_saude_alertas(
        &sample(
            None,
            None,
            vec![disco(
                "0",
                None,
                vec![SaudeAmostraVolume {
                    letra: "D:".to_owned(),
                    livre_percent: None,
                }],
            )],
        ),
        &prefs_from(&primeira),
        now,
    );
    assert!(desconhecido.prefs.estados["disco-livre-baixo"].ativo);
    assert!(desconhecido.notificar.is_empty());

    // Sem discos/volumes fica desconhecido e não cria estado.
    let sem_dados = avaliar_saude_alertas(&sample(None, None, vec![]), &prefs_enabled(), now);
    assert!(sem_dados.notificar.is_empty());
    assert!(!sem_dados.prefs.estados["disco-livre-baixo"].ativo);
}

#[test]
fn textos_gates_e_data_local() {
    assert_eq!(
        rotulo_alerta("cpu-temp-alta"),
        Some("temperatura da CPU acima do limite")
    );
    assert_eq!(rotulo_alerta("desconhecido"), None);
    let tipos = vec!["cpu-temp-alta".to_owned(), "disco-livre-baixo".to_owned()];
    let (titulo, corpo) = texto_alerta_saude(&tipos);
    assert_eq!(titulo, "Kolnd Hub — Saúde");
    assert!(corpo.contains("temperatura da CPU acima do limite"));
    assert!(corpo.contains("pouco espaço livre em um volume"));
    assert!(corpo.contains("Meu PC → Saúde"));
    assert!(texto_alerta_saude(&[]).1.starts_with("Atenção: ."));

    assert_eq!(secao_alerta_saude(&tipos), "discos");
    assert_eq!(secao_alerta_saude(&["cpu-temp-alta".to_owned()]), "visao");
    assert_eq!(secao_alerta_saude(&[]), "visao");

    assert!(deve_notificar_saude(&tipos, false, false, true));
    assert!(!deve_notificar_saude(&[], false, false, true));
    assert!(!deve_notificar_saude(&tipos, true, false, true));
    assert!(!deve_notificar_saude(&tipos, false, true, true));
    assert!(!deve_notificar_saude(&tipos, false, false, false));

    let now = crate::store_schema::now_ms();
    let hoje = hoje_local_from_ms(now);
    assert_eq!(hoje.len(), 10);
    assert_eq!(hoje, crate::usage_log::LocalDateTime::now().date_key());
    let epoch = parse_iso_timestamp_ms("1970-01-01T00:00:00.000Z").unwrap();
    assert_eq!(hoje_local_from_ms(epoch).len(), 10);
    let negativo = hoje_local_from_ms(-86_400_000);
    assert_eq!(negativo.len(), 10);
}
