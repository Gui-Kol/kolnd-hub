//! Alertas de saúde: avaliação pura com histerese, borda de subida e dedupe
//! diário, além dos textos/gates agregados (sem nome de disco/PC/usuário).
//!
//! Porta fiel de `avaliarSaudeAlertas`/`saudeAlerts.ts` do Electron. Valor
//! ausente (`None`) nunca vira 0, nunca rearma e nunca notifica. O estado
//! avalia as mesmas amostras normalizadas do histórico local.

#![allow(dead_code)]

use crate::store_schema::{
    normalize_saude_alertas, SaudeAlertaEstado, SaudeAlertasPrefs, SaudeAmostra,
};
use serde_json::Value;
use std::collections::BTreeMap;

/// Limites de entrada e histerese (entra no limite, rearma abaixo dele).
pub const CPU_TEMP_ALTA_ENTRA: f64 = 85.0;
pub const CPU_TEMP_ALTA_REARMA: f64 = 80.0;
pub const GPU_TEMP_ALTA_ENTRA: f64 = 85.0;
pub const GPU_TEMP_ALTA_REARMA: f64 = 80.0;
pub const DISCO_DESGASTE_ALTO_ENTRA: f64 = 80.0;
pub const DISCO_DESGASTE_ALTO_REARMA: f64 = 75.0;
pub const DISCO_DESGASTE_CRITICO_ENTRA: f64 = 90.0;
pub const DISCO_DESGASTE_CRITICO_REARMA: f64 = 85.0;
pub const DISCO_LIVRE_BAIXO_ENTRA: f64 = 10.0;
pub const DISCO_LIVRE_BAIXO_REARMA: f64 = 12.0;

pub const ALERTA_TIPO_CPU: &str = "cpu-temp-alta";
pub const ALERTA_TIPO_GPU: &str = "gpu-temp-alta";
pub const ALERTA_TIPO_DISCO_ALTO: &str = "disco-desgaste-alto";
pub const ALERTA_TIPO_DISCO_CRITICO: &str = "disco-desgaste-critico";
pub const ALERTA_TIPO_DISCO_LIVRE: &str = "disco-livre-baixo";

/// Resultado da avaliação: prefs novas + tipos que devem virar notificação.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SaudeAlertaAvaliacao {
    pub prefs: SaudeAlertasPrefs,
    pub notificar: Vec<String>,
}

/// Rótulo pt-BR de um tipo de alerta (usado no texto agregado).
pub fn rotulo_alerta(tipo: &str) -> Option<&'static str> {
    match tipo {
        ALERTA_TIPO_CPU => Some("temperatura da CPU acima do limite"),
        ALERTA_TIPO_GPU => Some("temperatura da GPU acima do limite"),
        ALERTA_TIPO_DISCO_ALTO => Some("desgaste alto em um disco"),
        ALERTA_TIPO_DISCO_CRITICO => Some("desgaste crítico em um disco"),
        ALERTA_TIPO_DISCO_LIVRE => Some("pouco espaço livre em um volume"),
        _ => None,
    }
}

/// Título/corpo agregados; nunca inclui nome de disco, PC, usuário ou serial.
pub fn texto_alerta_saude(tipos: &[String]) -> (String, String) {
    let partes: Vec<&str> = tipos
        .iter()
        .filter_map(|tipo| rotulo_alerta(tipo))
        .collect();
    (
        "Kolnd Hub — Saúde".to_owned(),
        format!(
            "Atenção: {}. Abra Meu PC → Saúde para ver os detalhes.",
            partes.join("; ")
        ),
    )
}

/// Qualquer alerta de disco leva à seção Discos; só CPU/GPU leva à Visão geral.
pub fn secao_alerta_saude(tipos: &[String]) -> &'static str {
    if tipos.iter().any(|tipo| tipo.starts_with("disco")) {
        "discos"
    } else {
        "visao"
    }
}

/// Gate puro antes de exibir a notificação.
pub fn deve_notificar_saude(
    tipos: &[String],
    uninstall_in_progress: bool,
    focus_suppressed: bool,
    supported: bool,
) -> bool {
    !tipos.is_empty() && supported && !uninstall_in_progress && !focus_suppressed
}

/// `YYYY-MM-DD` local de um instante em epoch ms.
pub fn hoje_local_from_ms(now_ms_value: i64) -> String {
    #[cfg(windows)]
    {
        if let Some(key) = local_date_key_windows(now_ms_value) {
            return key;
        }
    }
    utc_date_key_from_ms(now_ms_value)
}

#[cfg(windows)]
fn local_date_key_windows(now_ms_value: i64) -> Option<String> {
    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[repr(C)]
    struct SystemTime {
        year: u16,
        month: u16,
        day_of_week: u16,
        day: u16,
        hour: u16,
        minute: u16,
        second: u16,
        milliseconds: u16,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn FileTimeToLocalFileTime(input: *const FileTime, output: *mut FileTime) -> i32;
        fn FileTimeToSystemTime(input: *const FileTime, output: *mut SystemTime) -> i32;
    }

    // 1601-01-01 → 1970-01-01 em intervalos de 100 ns.
    const EPOCH_DIFF: i64 = 116_444_736_000_000_000;
    let file_time = now_ms_value
        .saturating_mul(10_000)
        .saturating_add(EPOCH_DIFF);
    if file_time < 0 {
        return None;
    }
    let value = file_time as u64;
    let utc = FileTime {
        low: value as u32,
        high: (value >> 32) as u32,
    };
    let mut local = FileTime { low: 0, high: 0 };
    let mut system_time = SystemTime {
        year: 0,
        month: 0,
        day_of_week: 0,
        day: 0,
        hour: 0,
        minute: 0,
        second: 0,
        milliseconds: 0,
    };
    // SAFETY: ponteiros válidos para structs #[repr(C)] durante a chamada.
    let ok = unsafe {
        FileTimeToLocalFileTime(&utc, &mut local) != 0
            && FileTimeToSystemTime(&local, &mut system_time) != 0
    };
    if !ok {
        return None;
    }
    Some(format!(
        "{:04}-{:02}-{:02}",
        system_time.year, system_time.month, system_time.day
    ))
}

fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}

fn utc_date_key_from_ms(now_ms_value: i64) -> String {
    let total_secs = now_ms_value.div_euclid(1_000);
    let days = total_secs.div_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}")
}

/// Resolve a condição de um limite com histerese:
/// `Some(Some(true))` entra, `Some(Some(false))` rearma, `Some(None)` mantém.
fn condicao_entra_rearma(valor: Option<f64>, entra: f64, rearma: f64) -> Option<bool> {
    match valor {
        None => None,
        Some(number) if number >= entra => Some(true),
        Some(number) if number < rearma => Some(false),
        Some(_) => None,
    }
}

/// Maior valor não nulo lido nos discos da amostra.
fn maior_disco(
    amostra: &SaudeAmostra,
    ler: impl Fn(&crate::store_schema::SaudeAmostraDisco) -> Option<f64>,
) -> Option<f64> {
    let mut maior: Option<f64> = None;
    for disco in &amostra.discos {
        let Some(valor) = ler(disco) else {
            continue;
        };
        if !valor.is_finite() {
            continue;
        }
        if maior.is_none_or(|atual| valor > atual) {
            maior = Some(valor);
        }
    }
    maior
}

/// Menor percentual livre não nulo nos volumes da amostra.
fn menor_livre_percent(amostra: &SaudeAmostra) -> Option<f64> {
    let mut menor: Option<f64> = None;
    for disco in &amostra.discos {
        for volume in &disco.volumes {
            let Some(valor) = volume.livre_percent.filter(|number| number.is_finite()) else {
                continue;
            };
            if menor.is_none_or(|atual| valor < atual) {
                menor = Some(valor);
            }
        }
    }
    menor
}

fn estado_de(estados: &BTreeMap<String, SaudeAlertaEstado>, tipo: &str) -> SaudeAlertaEstado {
    estados.get(tipo).cloned().unwrap_or(SaudeAlertaEstado {
        ativo: false,
        ultimo_envio: None,
    })
}

fn aplicar_condicao(
    tipo: &str,
    condicao: Option<bool>,
    estados: &mut BTreeMap<String, SaudeAlertaEstado>,
    notificar: &mut Vec<String>,
    hoje: &str,
) -> bool {
    let estado = estado_de(estados, tipo);
    match condicao {
        None => {
            estados.insert(tipo.to_owned(), estado.clone());
            estado.ativo
        }
        Some(false) => {
            estados.insert(
                tipo.to_owned(),
                SaudeAlertaEstado {
                    ativo: false,
                    ultimo_envio: estado.ultimo_envio.clone(),
                },
            );
            false
        }
        Some(true) => {
            if estado.ativo {
                estados.insert(tipo.to_owned(), estado);
                return true;
            }
            let deve_enviar = estado.ultimo_envio.as_deref() != Some(hoje);
            estados.insert(
                tipo.to_owned(),
                SaudeAlertaEstado {
                    ativo: true,
                    ultimo_envio: if deve_enviar {
                        Some(hoje.to_owned())
                    } else {
                        estado.ultimo_envio.clone()
                    },
                },
            );
            if deve_enviar {
                notificar.push(tipo.to_owned());
            }
            true
        }
    }
}

/// Avalia alertas com histerese, borda de subida e dedupe diário.
///
/// - `condicao == None` (valor desconhecido): estado fica como está.
/// - Entrada só na borda de subida e no máximo 1 aviso por tipo por dia local.
/// - Desgaste "alto" não notifica enquanto "crítico" está ativo/entrou no lote.
pub fn avaliar_saude_alertas(
    amostra: &SaudeAmostra,
    prefs_input: &Value,
    now_ms_value: i64,
) -> SaudeAlertaAvaliacao {
    let prefs = normalize_saude_alertas(prefs_input);
    if !prefs.habilitado {
        return SaudeAlertaAvaliacao {
            prefs,
            notificar: Vec::new(),
        };
    }
    let hoje = hoje_local_from_ms(now_ms_value);
    let mut estados = prefs.estados.clone();
    let mut notificar: Vec<String> = Vec::new();

    let cpu = amostra.cpu_temp_c;
    aplicar_condicao(
        ALERTA_TIPO_CPU,
        condicao_entra_rearma(cpu, CPU_TEMP_ALTA_ENTRA, CPU_TEMP_ALTA_REARMA),
        &mut estados,
        &mut notificar,
        &hoje,
    );
    let gpu = amostra.gpu_temp_c;
    aplicar_condicao(
        ALERTA_TIPO_GPU,
        condicao_entra_rearma(gpu, GPU_TEMP_ALTA_ENTRA, GPU_TEMP_ALTA_REARMA),
        &mut estados,
        &mut notificar,
        &hoje,
    );

    let desgaste = maior_disco(amostra, |disco| disco.desgaste);
    let critico_ativo = aplicar_condicao(
        ALERTA_TIPO_DISCO_CRITICO,
        condicao_entra_rearma(
            desgaste,
            DISCO_DESGASTE_CRITICO_ENTRA,
            DISCO_DESGASTE_CRITICO_REARMA,
        ),
        &mut estados,
        &mut notificar,
        &hoje,
    );
    let alto_ativo = aplicar_condicao(
        ALERTA_TIPO_DISCO_ALTO,
        condicao_entra_rearma(
            desgaste,
            DISCO_DESGASTE_ALTO_ENTRA,
            DISCO_DESGASTE_ALTO_REARMA,
        ),
        &mut estados,
        &mut notificar,
        &hoje,
    );

    if critico_ativo && alto_ativo {
        if let Some(indice) = notificar
            .iter()
            .position(|tipo| tipo == ALERTA_TIPO_DISCO_ALTO)
        {
            notificar.remove(indice);
            let estado_alto = estado_de(&estados, ALERTA_TIPO_DISCO_ALTO);
            estados.insert(
                ALERTA_TIPO_DISCO_ALTO.to_owned(),
                SaudeAlertaEstado {
                    ativo: estado_alto.ativo,
                    ultimo_envio: Some(hoje.clone()),
                },
            );
        }
    }

    let livre = menor_livre_percent(amostra);
    let condicao_livre = match livre {
        None => None,
        Some(valor) if valor < DISCO_LIVRE_BAIXO_ENTRA => Some(true),
        Some(valor) if valor >= DISCO_LIVRE_BAIXO_REARMA => Some(false),
        Some(_) => None,
    };
    aplicar_condicao(
        ALERTA_TIPO_DISCO_LIVRE,
        condicao_livre,
        &mut estados,
        &mut notificar,
        &hoje,
    );

    SaudeAlertaAvaliacao {
        prefs: SaudeAlertasPrefs {
            habilitado: true,
            estados,
        },
        notificar,
    }
}

#[cfg(test)]
#[path = "alertas.test.rs"]
mod tests;
