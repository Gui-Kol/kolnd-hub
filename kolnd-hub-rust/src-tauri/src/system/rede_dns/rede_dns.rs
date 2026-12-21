//! Lógica de negócio de Rede e DNS (teste de conexão, status, aplicar/desfazer).
//!
//! O acesso ao sistema fica atrás de `RedeDnsPlatform`, permitindo testar todo
//! o fluxo sem executar PowerShell, UAC ou rede real. Os scripts PowerShell são
//! fixos (sem texto livre do usuário) e os parâmetros são validados antes de
//! qualquer montagem de comando.

#![allow(dead_code)]

use crate::logger;
use crate::system::saude::tendencia::write_json_atomic;
use crate::system::{encode_powershell_script, now_iso, process, ps_quote, run_powershell};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::net::{SocketAddr, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

pub const REDE_DNS_TEST_TIMEOUT_MS: u64 = 45_000;
pub const REDE_DNS_APPLY_TIMEOUT_MS: u64 = 30_000;
pub const REDE_DNS_READ_TIMEOUT_MS: u64 = 15_000;
pub const REDE_DNS_PING_TIMEOUT_MS: u64 = 12_000;
pub const REDE_DNS_TCP_TIMEOUT_MS: u64 = 1_500;
pub const REDE_DNS_DNS_TIMEOUT_MS: u64 = 2_000;
/// Teto defensivo da linha de comando do Windows (~32.767 caracteres).
pub const REDE_DNS_MAX_LAUNCHER_LENGTH: usize = 30_000;
/// Teto de servidores DNS aceitos por adaptador (IPv4).
pub const REDE_DNS_MAX_SERVIDORES: usize = 4;
/// Teto defensivo de adaptadores listados.
pub const REDE_DNS_MAX_ADAPTADORES: usize = 48;
/// Endpoints neutros de conectividade TCP (IPs, nunca domínios do usuário).
pub const REDE_DNS_TCP_ALVOS: [&str; 2] = ["1.1.1.1", "8.8.8.8"];
/// Total de conexões TCP (alternando entre os dois endpoints neutros).
pub const REDE_DNS_TCP_AMOSTRAS: usize = 4;
/// Domínios neutros usados só para medir tempo de resolução.
pub const REDE_DNS_DOMINIOS_NEUTROS: [&str; 3] = ["example.com", "cloudflare.com", "wikipedia.org"];
/// Amostras por domínio em cada candidato (3 × 3 domínios = 9 consultas).
pub const REDE_DNS_AMOSTRAS_POR_DOMINIO: usize = 3;
pub const REDE_DNS_MAX_TEXTO: usize = 160;
pub const REDE_DNS_MAX_JSON_CHARS: usize = 2_000_000;
pub const REDE_DNS_STORE_FILE: &str = "rede-dns.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsCandidatoFixo {
    pub id: String,
    pub nome: String,
    pub servidores: Vec<String>,
}

pub fn candidatos_fixos() -> Vec<RedeDnsCandidatoFixo> {
    [
        ("cloudflare", "Cloudflare", ["1.1.1.1", "1.0.0.1"]),
        ("google", "Google", ["8.8.8.8", "8.8.4.4"]),
        ("quad9", "Quad9", ["9.9.9.9", "149.112.112.112"]),
        ("opendns", "OpenDNS", ["208.67.222.222", "208.67.220.220"]),
    ]
    .into_iter()
    .map(|(id, nome, servers)| RedeDnsCandidatoFixo {
        id: id.to_owned(),
        nome: nome.to_owned(),
        servidores: servers.iter().map(|value| (*value).to_owned()).collect(),
    })
    .collect()
}

/// Adaptador IPv4 lido de `Get-DnsClientServerAddress`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsAdaptador {
    pub index: u32,
    pub alias: String,
    pub descricao: String,
    /// Servidores IPv4 configurados; [] = automático (DHCP/sem estático).
    pub enderecos: Vec<String>,
    /// true = ZeroTier/Hyper-V/VPN/loopback; nunca recebe alteração.
    #[serde(rename = "virtual")]
    pub is_virtual: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motivo_ignorado: Option<String>,
}

/// Rota padrão IPv4 (`0.0.0.0/0`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsRota {
    pub interface_index: u32,
    pub next_hop: String,
    pub metric: i64,
    pub destination_prefix: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsLeituraJson {
    pub adapters: Vec<RedeDnsAdaptador>,
    pub routes: Vec<RedeDnsRota>,
}

/// Resumo de conectividade por ICMP (gateway).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsPingResumo {
    pub enviados: u32,
    pub recebidos: u32,
    pub perda_percent: Option<f64>,
    pub latencia_media_ms: Option<f64>,
    pub jitter_ms: Option<f64>,
}

/// Resultado medido de um candidato a resolvedor DNS.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsResultado {
    pub id: String,
    pub nome: String,
    pub servidores: Vec<String>,
    pub mediana_ms: Option<f64>,
    pub p95_ms: Option<f64>,
    pub sucesso: f64,
    pub consultas: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsRanking {
    pub resultados: Vec<RedeDnsResultado>,
    pub melhor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsGateway {
    pub endereco: String,
    pub latencia_ms: Option<f64>,
    pub perda_percent: Option<f64>,
    pub jitter_ms: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsInternet {
    pub latencia_ms: Option<f64>,
    pub perda_percent: Option<f64>,
    pub amostras: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsDnsCard {
    pub provedor: String,
    pub mediana_ms: Option<f64>,
    pub p95_ms: Option<f64>,
    pub sucesso: f64,
    pub consultas: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsConexao {
    pub gateway: Option<RedeDnsGateway>,
    pub internet: RedeDnsInternet,
    pub dns: Option<RedeDnsDnsCard>,
}

/// Retorno de `rede-dns:test`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsTeste {
    pub supported: bool,
    pub at: Option<String>,
    pub adapters: Vec<RedeDnsAdaptador>,
    pub principal: Option<u32>,
    pub conexao: Option<RedeDnsConexao>,
    pub ranking: Vec<RedeDnsResultado>,
    pub melhor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Backup local da configuração anterior do adaptador.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsBackup {
    pub adapter_index: u32,
    pub adapter_alias: String,
    /// [] = adaptador estava em automático (DHCP); desfazer faz ResetServerAddresses.
    pub servers: Vec<String>,
    pub at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsPrefs {
    pub backup: Option<RedeDnsBackup>,
}

/// Retorno de `rede-dns:status`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsStatus {
    pub supported: bool,
    pub at: Option<String>,
    pub adapters: Vec<RedeDnsAdaptador>,
    pub backup: Option<RedeDnsBackup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Parâmetros aceitos por `rede-dns:apply` (validados antes do PowerShell).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsApplyParams {
    pub adapter_index: u32,
    pub servers: Vec<String>,
}

/// Retorno de `rede-dns:apply` e `rede-dns:undo`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeDnsAcaoResultado {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// `Some(None)` serializa `backup: null`; `None` omite o campo.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backup: Option<Option<RedeDnsBackup>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub servers: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RedeDnsMedicaoCandidato {
    pub id: String,
    pub nome: String,
    pub servidores: Vec<String>,
    pub latencias_ms: Vec<f64>,
    pub falhas: u32,
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

fn round3(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

fn as_record(value: &Value) -> Option<&Map<String, Value>> {
    value.as_object()
}

fn to_array(value: Option<&Value>) -> Vec<&Value> {
    match value {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => items.iter().collect(),
        Some(other) => vec![other],
    }
}

fn as_text_value(value: Option<&Value>, max_len: usize) -> Option<String> {
    let text = value?.as_str()?.trim();
    if text.is_empty() {
        return None;
    }
    Some(text.chars().take(max_len).collect())
}

fn as_number_value(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(number) => number.as_f64().filter(|value| value.is_finite()),
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                None
            } else {
                trimmed
                    .parse::<f64>()
                    .ok()
                    .filter(|value| value.is_finite())
            }
        }
        _ => None,
    }
}

fn as_index_value(value: Option<&Value>) -> Option<u32> {
    let number = as_number_value(value)?;
    if number.fract() != 0.0 || !(0.0..=100_000.0).contains(&number) {
        return None;
    }
    Some(number as u32)
}

/// Índice do IPC/backup: precisa ser número de verdade (nunca string numérica).
fn as_strict_index(value: Option<&Value>) -> Option<u32> {
    let Value::Number(number) = value? else {
        return None;
    };
    let parsed = number.as_f64()?;
    if !parsed.is_finite() || parsed.fract() != 0.0 || !(0.0..=100_000.0).contains(&parsed) {
        return None;
    }
    Some(parsed as u32)
}

fn parse_digits(bytes: &[u8]) -> Option<u32> {
    if bytes.is_empty() || !bytes.iter().all(u8::is_ascii_digit) {
        return None;
    }
    let text = std::str::from_utf8(bytes).ok()?;
    text.parse::<u32>().ok()
}

/// Validação básica de timestamp ISO 8601 (`YYYY-MM-DDTHH:MM[:SS...]`).
fn is_iso_timestamp(text: &str) -> bool {
    let bytes = text.as_bytes();
    if bytes.len() < 16 {
        return false;
    }
    if bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    if !matches!(bytes[10], b'T' | b't' | b' ') || bytes[13] != b':' {
        return false;
    }
    let Some(year) = parse_digits(&bytes[0..4]) else {
        return false;
    };
    let Some(month) = parse_digits(&bytes[5..7]) else {
        return false;
    };
    let Some(day) = parse_digits(&bytes[8..10]) else {
        return false;
    };
    let Some(hour) = parse_digits(&bytes[11..13]) else {
        return false;
    };
    let Some(minute) = parse_digits(&bytes[14..16]) else {
        return false;
    };
    if year < 1970 || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return false;
    }
    if hour > 23 || minute > 59 {
        return false;
    }
    // Segundos e fração/timezone opcionais; o restante precisa ser numérico
    // ou separadores aceitos por `Date.parse` (Z, +HH:MM, .mmm).
    for byte in &bytes[16..] {
        if !(byte.is_ascii_digit() || matches!(byte, b':' | b'.' | b'Z' | b'z' | b'+' | b'-')) {
            return false;
        }
    }
    true
}

fn as_iso_timestamp(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?.trim();
    if text.is_empty() || text.len() > 40 || !is_iso_timestamp(text) {
        return None;
    }
    Some(text.to_owned())
}

/// IPv4 estrito: quatro octetos 0–255, sem espaços, sem prefixo/IPv6.
pub fn is_valid_ipv4(value: &str) -> bool {
    let parts: Vec<&str> = value.split('.').collect();
    if parts.len() != 4 {
        return false;
    }
    parts.iter().all(|part| {
        if part.is_empty() || part.len() > 3 || !part.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
        part.parse::<u32>().is_ok_and(|octet| octet <= 255)
    })
}

const VIRTUAL_TOKENS: [&str; 9] = [
    "zerotier",
    "zero tier",
    "hyper-v",
    "vethernet",
    "vpn",
    "tailscale",
    "wireguard",
    "tap",
    "loopback",
];

/// Classifica um adaptador virtual a partir de alias/descrição (equivalente à
/// regex do Electron). Devolve o motivo exibido na UI, ou `None` se físico.
pub fn classificar_adaptador_virtual(alias: &str, descricao: &str) -> Option<String> {
    let texto = format!(
        "{} {}",
        as_text_value(Some(&Value::String(alias.to_owned())), REDE_DNS_MAX_TEXTO)
            .unwrap_or_default(),
        as_text_value(
            Some(&Value::String(descricao.to_owned())),
            REDE_DNS_MAX_TEXTO
        )
        .unwrap_or_default()
    )
    .trim()
    .to_lowercase();
    if texto.is_empty() {
        return None;
    }
    let token = VIRTUAL_TOKENS
        .iter()
        .find(|token| texto.contains(**token))?;
    let rotulo = if *token == "zerotier" || *token == "zero tier" {
        "ZeroTier".to_owned()
    } else {
        (*token).to_owned()
    };
    Some(format!("adaptador virtual ({rotulo}) — ignorado"))
}

/// Normaliza registros de `Get-DnsClientServerAddress -AddressFamily IPv4`.
/// Aceita objeto único ou lista; índice inválido/duplicado é descartado.
pub fn normalize_rede_dns_adapters(raw: &Value) -> Vec<RedeDnsAdaptador> {
    let mut por_indice: BTreeMap<u32, RedeDnsAdaptador> = BTreeMap::new();
    for item in to_array(Some(raw))
        .into_iter()
        .take(REDE_DNS_MAX_ADAPTADORES)
    {
        let Some(record) = as_record(item) else {
            continue;
        };
        let Some(index) = as_index_value(record.get("InterfaceIndex")) else {
            continue;
        };
        if por_indice.contains_key(&index) {
            continue;
        }
        let alias = as_text_value(record.get("InterfaceAlias"), REDE_DNS_MAX_TEXTO)
            .unwrap_or_else(|| format!("Adaptador {index}"));
        let descricao = as_text_value(record.get("InterfaceDescription"), REDE_DNS_MAX_TEXTO)
            .unwrap_or_default();
        let mut enderecos: Vec<String> = Vec::new();
        for value in to_array(record.get("ServerAddresses")) {
            let Some(text) = value.as_str().map(str::trim) else {
                continue;
            };
            if is_valid_ipv4(text) && !enderecos.iter().any(|server| server == text) {
                enderecos.push(text.to_owned());
            }
            if enderecos.len() >= REDE_DNS_MAX_SERVIDORES {
                break;
            }
        }
        let motivo = classificar_adaptador_virtual(&alias, &descricao);
        por_indice.insert(
            index,
            RedeDnsAdaptador {
                index,
                alias,
                descricao,
                enderecos,
                is_virtual: motivo.is_some(),
                motivo_ignorado: motivo,
            },
        );
    }
    por_indice.into_values().collect()
}

/// Parse tolerante do JSON de adaptadores (None quando o texto não é JSON).
pub fn parse_rede_dns_adapters_json(text: &str) -> Option<Vec<RedeDnsAdaptador>> {
    let data = parse_json(text)?;
    Some(normalize_rede_dns_adapters(&data))
}

/// Normaliza rotas padrão: só entra `NextHop` IPv4 válido e diferente de 0.0.0.0.
pub fn normalize_rede_dns_routes(raw: &Value) -> Vec<RedeDnsRota> {
    let mut out = Vec::new();
    for item in to_array(Some(raw))
        .into_iter()
        .take(REDE_DNS_MAX_ADAPTADORES * 4)
    {
        let Some(record) = as_record(item) else {
            continue;
        };
        let Some(interface_index) = as_index_value(record.get("InterfaceIndex")) else {
            continue;
        };
        let next_hop = record
            .get("NextHop")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default();
        if !is_valid_ipv4(next_hop) || next_hop == "0.0.0.0" {
            continue;
        }
        let metric = as_number_value(record.get("RouteMetric"))
            .map(|value| value.round().max(0.0) as i64)
            .unwrap_or(0);
        let destination_prefix = as_text_value(record.get("DestinationPrefix"), 40)
            .unwrap_or_else(|| "0.0.0.0/0".to_owned());
        out.push(RedeDnsRota {
            interface_index,
            next_hop: next_hop.to_owned(),
            metric,
            destination_prefix,
        });
    }
    out
}

/// Parse tolerante do JSON de rotas.
pub fn parse_rede_dns_routes_json(text: &str) -> Option<Vec<RedeDnsRota>> {
    let data = parse_json(text)?;
    Some(normalize_rede_dns_routes(&data))
}

fn parse_json(text: &str) -> Option<Value> {
    if text.trim().is_empty() || text.len() > REDE_DNS_MAX_JSON_CHARS {
        return None;
    }
    let cleaned = text.strip_prefix('\u{feff}').unwrap_or(text);
    serde_json::from_str(cleaned).ok()
}

/// Parse do JSON combinado `{ adapters, routes }` do script de leitura. Aceita
/// também adaptadores "crus" (sem envelope) por compatibilidade.
pub fn parse_rede_dns_read_json(text: &str) -> Option<RedeDnsLeituraJson> {
    let data = parse_json(text)?;
    if let Some(record) = as_record(&data) {
        if record.contains_key("adapters") || record.contains_key("routes") {
            let adapters = record
                .get("adapters")
                .map(normalize_rede_dns_adapters)
                .unwrap_or_default();
            let routes = record
                .get("routes")
                .map(normalize_rede_dns_routes)
                .unwrap_or_default();
            return Some(RedeDnsLeituraJson { adapters, routes });
        }
    }
    Some(RedeDnsLeituraJson {
        adapters: normalize_rede_dns_adapters(&data),
        routes: Vec::new(),
    })
}

/// Gateway de menor métrica para o adaptador; None quando não há rota padrão.
pub fn escolher_gateway(routes: &[RedeDnsRota], interface_index: u32) -> Option<String> {
    let mut melhor: Option<&RedeDnsRota> = None;
    for route in routes {
        if route.interface_index != interface_index {
            continue;
        }
        if melhor.is_none_or(|current| route.metric < current.metric) {
            melhor = Some(route);
        }
    }
    melhor.map(|route| route.next_hop.clone())
}

/// Adaptador físico principal: prefere um com gateway padrão; empate resolve
/// pelo menor `InterfaceIndex`.
pub fn escolher_adaptador_principal(
    adapters: &[RedeDnsAdaptador],
    routes: &[RedeDnsRota],
) -> Option<RedeDnsAdaptador> {
    let fisicos: Vec<&RedeDnsAdaptador> = adapters.iter().filter(|a| !a.is_virtual).collect();
    if fisicos.is_empty() {
        return None;
    }
    let com_gateway: Vec<&RedeDnsAdaptador> = fisicos
        .iter()
        .copied()
        .filter(|adapter| escolher_gateway(routes, adapter.index).is_some())
        .collect();
    let pool = if com_gateway.is_empty() {
        fisicos
    } else {
        com_gateway
    };
    pool.into_iter()
        .min_by_key(|adapter| adapter.index)
        .cloned()
}

/// Resumo de `Test-Connection` a partir de propriedades (nunca texto localizado).
pub fn resumir_rede_dns_ping(raw: &Value) -> RedeDnsPingResumo {
    let itens: Vec<&Map<String, Value>> = to_array(Some(raw))
        .into_iter()
        .filter_map(as_record)
        .take(16)
        .collect();
    let enviados = itens.len() as u32;
    if enviados == 0 {
        return RedeDnsPingResumo {
            enviados: 0,
            recebidos: 0,
            perda_percent: None,
            latencia_media_ms: None,
            jitter_ms: None,
        };
    }

    let mut latencias: Vec<f64> = Vec::new();
    for item in &itens {
        let status_raw = item.get("StatusCode").or_else(|| item.get("Status"));
        let status = match status_raw {
            Some(Value::String(text)) => text.trim().to_owned(),
            Some(Value::Number(number)) => number.to_string(),
            _ => String::new(),
        };
        let status_ok =
            status == "0" || status.eq_ignore_ascii_case("success") || status.is_empty();
        let latencia = as_number_value(item.get("Latency"))
            .or_else(|| as_number_value(item.get("ResponseTime")))
            .or_else(|| as_number_value(item.get("RoundtripTime")));
        if let Some(value) = latencia {
            if status_ok && value >= 0.0 {
                latencias.push(value);
            }
        }
    }

    let recebidos = latencias.len() as u32;
    let perda_percent = round1(((enviados - recebidos) as f64 / enviados as f64) * 100.0);
    let latencia_media_ms = if recebidos == 0 {
        None
    } else {
        Some(round1(latencias.iter().sum::<f64>() / recebidos as f64))
    };
    let jitter_ms = if latencias.len() >= 2 {
        let total: f64 = latencias
            .windows(2)
            .map(|pair| (pair[1] - pair[0]).abs())
            .sum();
        Some(round1(total / (latencias.len() - 1) as f64))
    } else {
        None
    };

    RedeDnsPingResumo {
        enviados,
        recebidos,
        perda_percent: Some(perda_percent),
        latencia_media_ms,
        jitter_ms,
    }
}

/// Parse tolerante do JSON do ping.
pub fn parse_rede_dns_ping_json(text: &str) -> Option<RedeDnsPingResumo> {
    let data = parse_json(text)?;
    Some(resumir_rede_dns_ping(&data))
}

/// Mediana de números finitos; None para lista vazia. Não muta a entrada.
pub fn calcular_mediana(valores: &[f64]) -> Option<f64> {
    let mut validos: Vec<f64> = valores
        .iter()
        .copied()
        .filter(|value| value.is_finite())
        .collect();
    if validos.is_empty() {
        return None;
    }
    validos.sort_by(f64::total_cmp);
    let meio = validos.len() / 2;
    if validos.len() % 2 == 1 {
        Some(validos[meio])
    } else {
        Some((validos[meio - 1] + validos[meio]) / 2.0)
    }
}

/// Percentil por posto mais próximo (nearest-rank). `p` em 0–1.
pub fn calcular_percentil(valores: &[f64], p: f64) -> Option<f64> {
    let mut validos: Vec<f64> = valores
        .iter()
        .copied()
        .filter(|value| value.is_finite())
        .collect();
    if validos.is_empty() {
        return None;
    }
    validos.sort_by(f64::total_cmp);
    let fracao = if p.is_finite() {
        p.clamp(0.0, 1.0)
    } else {
        0.95
    };
    let posto = ((fracao * validos.len() as f64).ceil() as usize).max(1);
    Some(validos[posto.min(validos.len()) - 1])
}

/// Transforma as amostras de um candidato em mediana/p95/sucesso.
pub fn resumir_rede_dns_candidato(medicao: RedeDnsMedicaoCandidato) -> RedeDnsResultado {
    let latencias: Vec<f64> = medicao
        .latencias_ms
        .into_iter()
        .filter(|value| value.is_finite() && *value >= 0.0)
        .collect();
    let falhas = medicao.falhas;
    let consultas = (latencias.len() as u32).saturating_add(falhas);
    let mediana = calcular_mediana(&latencias);
    let p95 = calcular_percentil(&latencias, 0.95);
    let sucesso = if consultas == 0 {
        0.0
    } else {
        round3(latencias.len() as f64 / consultas as f64)
    };
    let mut servidores = medicao.servidores;
    servidores.truncate(REDE_DNS_MAX_SERVIDORES);
    RedeDnsResultado {
        id: medicao.id,
        nome: medicao.nome,
        servidores,
        mediana_ms: mediana.map(round1),
        p95_ms: p95.map(round1),
        sucesso,
        consultas,
    }
}

fn candidato_falhou(resultado: &RedeDnsResultado) -> bool {
    resultado.sucesso <= 0.0 || resultado.mediana_ms.is_none()
}

/// Ranking puro e determinístico: sucesso desc, mediana asc; falha total por
/// último. Empates preservam a ordem de entrada.
pub fn rankear_dns(resultados: &[RedeDnsResultado]) -> RedeDnsRanking {
    let mut ordenados = resultados.to_vec();
    ordenados.sort_by(|a, b| {
        let falha_a = candidato_falhou(a);
        let falha_b = candidato_falhou(b);
        if falha_a != falha_b {
            return if falha_a {
                std::cmp::Ordering::Greater
            } else {
                std::cmp::Ordering::Less
            };
        }
        if falha_a && falha_b {
            return std::cmp::Ordering::Equal;
        }
        if b.sucesso != a.sucesso {
            return b
                .sucesso
                .partial_cmp(&a.sucesso)
                .unwrap_or(std::cmp::Ordering::Equal);
        }
        let mediana_a = a.mediana_ms.unwrap_or(f64::INFINITY);
        let mediana_b = b.mediana_ms.unwrap_or(f64::INFINITY);
        mediana_a
            .partial_cmp(&mediana_b)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let melhor = ordenados
        .iter()
        .find(|resultado| !candidato_falhou(resultado))
        .map(|resultado| resultado.id.clone());
    RedeDnsRanking {
        resultados: ordenados,
        melhor,
    }
}

/// Dois conjuntos de servidores DNS são iguais (ordem e duplicatas ignoradas).
pub fn mesmos_servidores(a: &[String], b: &[String]) -> bool {
    fn normalizar(lista: &[String]) -> Vec<String> {
        let mut out: Vec<String> = lista
            .iter()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .collect();
        out.sort();
        out.dedup();
        out
    }
    let left = normalizar(a);
    let right = normalizar(b);
    left == right
}

/// Backup vazio/ausente → None; qualquer campo inválido invalida o objeto.
pub fn normalize_rede_dns_backup(input: &Value) -> Option<RedeDnsBackup> {
    if input.is_null() {
        return None;
    }
    let record = as_record(input)?;
    let adapter_index = as_strict_index(record.get("adapterIndex"))?;
    let at = as_iso_timestamp(record.get("at"))?;
    let raw_servers = record.get("servers")?.as_array()?;
    let mut servers: Vec<String> = Vec::new();
    for item in raw_servers {
        let text = item.as_str()?;
        if !is_valid_ipv4(text) {
            return None;
        }
        if !servers.iter().any(|server| server == text) {
            servers.push(text.to_owned());
        }
    }
    if servers.len() > REDE_DNS_MAX_SERVIDORES {
        return None;
    }
    let adapter_alias = as_text_value(record.get("adapterAlias"), REDE_DNS_MAX_TEXTO)
        .unwrap_or_else(|| format!("Adaptador {adapter_index}"));
    Some(RedeDnsBackup {
        adapter_index,
        adapter_alias,
        servers,
        at,
    })
}

/// Normaliza a chave persistida; entrada inválida nunca derruba a leitura.
pub fn normalize_rede_dns_prefs(input: &Value) -> RedeDnsPrefs {
    let Some(record) = as_record(input) else {
        return RedeDnsPrefs::default();
    };
    let backup = record.get("backup").and_then(normalize_rede_dns_backup);
    RedeDnsPrefs { backup }
}

/// Normaliza os servidores de `apply`: aceita só IPv4 válidos, deduplica na
/// ordem de entrada e exige 1–4 servidores (lista vazia só no reset interno).
pub fn normalize_apply_servers(servers: &[String]) -> Option<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for server in servers {
        if !is_valid_ipv4(server) {
            return None;
        }
        if !out.iter().any(|value| value == server) {
            out.push(server.clone());
        }
    }
    if out.is_empty() || out.len() > REDE_DNS_MAX_SERVIDORES {
        return None;
    }
    Some(out)
}

// ── Scripts PowerShell fixos ─────────────────────────────────────────────

fn script_header() -> Vec<String> {
    [
        "$ErrorActionPreference = \"SilentlyContinue\"",
        "$ProgressPreference = \"SilentlyContinue\"",
        "try {",
        "  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)",
        "  $OutputEncoding = [Console]::OutputEncoding",
        "} catch {}",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect()
}

/// Script fixo de leitura (sem UAC): adaptadores IPv4 + rotas padrão.
pub fn build_rede_dns_read_script() -> String {
    let mut lines = script_header();
    lines.extend(
        [
            "$adapters = @(Get-DnsClientServerAddress -AddressFamily IPv4 | ForEach-Object {",
            "  [pscustomobject]@{ InterfaceIndex = $_.InterfaceIndex; InterfaceAlias = [string]$_.InterfaceAlias; InterfaceDescription = [string]$_.InterfaceDescription; ServerAddresses = @($_.ServerAddresses) }",
            "})",
            "$routes = @(Get-NetRoute -DestinationPrefix \"0.0.0.0/0\" -ErrorAction SilentlyContinue | ForEach-Object {",
            "  [pscustomobject]@{ InterfaceIndex = $_.InterfaceIndex; NextHop = [string]$_.NextHop; RouteMetric = $_.RouteMetric; DestinationPrefix = [string]$_.DestinationPrefix }",
            "})",
            "[ordered]@{ adapters = @($adapters); routes = @($routes) } | ConvertTo-Json -Depth 4 -Compress",
        ]
        .into_iter()
        .map(str::to_owned),
    );
    lines.join("\n")
}

/// Script fixo de ping do gateway. `Test-Connection -Count 4` é chamado uma
/// vez; lê só propriedades e completa com Timeout até 4 entradas.
pub fn build_rede_dns_ping_script(gateway: &str) -> Option<String> {
    if !is_valid_ipv4(gateway) {
        return None;
    }
    let mut lines = script_header();
    lines.extend([
        "$out = @()".to_owned(),
        format!(
            "$respostas = @(Test-Connection -Target '{}' -Count 4 -ErrorAction SilentlyContinue)",
            ps_quote(gateway)
        ),
        "foreach ($r in $respostas) {".to_owned(),
        "  if ($null -eq $r) { continue }".to_owned(),
        "  $lat = $null".to_owned(),
        "  if ($null -ne $r.Latency) { $lat = $r.Latency } elseif ($null -ne $r.ResponseTime) { $lat = $r.ResponseTime } elseif ($null -ne $r.RoundtripTime) { $lat = $r.RoundtripTime }".to_owned(),
        "  $status = ''".to_owned(),
        "  if ($null -ne $r.StatusCode) { $status = [string]$r.StatusCode } elseif ($null -ne $r.Status) { $status = [string]$r.Status }".to_owned(),
        "  $out += [pscustomobject]@{ Status = $status; Latency = $lat }".to_owned(),
        "}".to_owned(),
        "while ($out.Count -lt 4) { $out += [pscustomobject]@{ Status = 'Timeout'; Latency = $null } }".to_owned(),
        "$out | ConvertTo-Json -Depth 3 -Compress".to_owned(),
    ]);
    Some(lines.join("\n"))
}

/// Script interno FIXO executado elevado (índice inteiro e IPv4 válidos).
/// Lista vazia de servidores restaura o automático (DHCP).
pub fn build_rede_dns_elevated_script(options: &RedeDnsApplyParams) -> Option<String> {
    if options.adapter_index > 100_000 {
        return None;
    }
    let mut servers: Vec<String> = Vec::new();
    for server in &options.servers {
        if !is_valid_ipv4(server) {
            return None;
        }
        if !servers.iter().any(|value| value == server) {
            servers.push(server.clone());
        }
    }
    if servers.len() > REDE_DNS_MAX_SERVIDORES {
        return None;
    }
    if servers.is_empty() {
        let reset = format!(
            "Set-DnsClientServerAddress -InterfaceIndex {} -ResetServerAddresses -ErrorAction Stop",
            options.adapter_index
        );
        return Some(
            [
                "$ErrorActionPreference = \"Stop\"".to_owned(),
                "$ProgressPreference = \"SilentlyContinue\"".to_owned(),
                reset,
            ]
            .join("\n"),
        );
    }
    let quoted: Vec<String> = servers
        .iter()
        .map(|server| format!("'{}'", ps_quote(server)))
        .collect();
    Some(
        [
            "$ErrorActionPreference = \"Stop\"".to_owned(),
            "$ProgressPreference = \"SilentlyContinue\"".to_owned(),
            format!(
                "Set-DnsClientServerAddress -InterfaceIndex {} -ServerAddresses @({}) -ErrorAction Stop",
                options.adapter_index,
                quoted.join(",")
            ),
        ]
        .join("\n"),
    )
}

/// Comando NÃO elevado que abre UM UAC e espera o script interno.
pub fn build_rede_dns_launcher(encoded_inner: &str) -> String {
    [
        "$ErrorActionPreference = 'Stop'".to_owned(),
        "try {".to_owned(),
        format!(
            "  $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','{encoded_inner}'"
        ),
        "  if ($null -eq $p) { exit 1 }".to_owned(),
        "  exit $p.ExitCode".to_owned(),
        "} catch {".to_owned(),
        "  $code = 1".to_owned(),
        "  try { if ($_.Exception.NativeErrorCode -eq 1223) { $code = 1223 } } catch {}".to_owned(),
        "  exit $code".to_owned(),
        "}".to_owned(),
    ]
    .join("\n")
}

/// Devolve a mensagem pt-BR quando o launcher passa do teto; None quando ok.
pub fn check_rede_dns_launcher_length(launcher: &str) -> Option<&'static str> {
    if launcher.chars().count() <= REDE_DNS_MAX_LAUNCHER_LENGTH {
        None
    } else {
        Some("O script de DNS ficou longo demais para o Windows; a alteração foi cancelada.")
    }
}

// ── Plataforma real ──────────────────────────────────────────────────────

/// Operações de sistema usadas pelo serviço (injetáveis nos testes).
pub trait RedeDnsPlatform: Send + Sync {
    fn is_supported(&self) -> bool;
    fn read_network(&self) -> Option<RedeDnsLeituraJson>;
    fn measure_gateway(&self, gateway: &str) -> Option<RedeDnsGateway>;
    fn tcp_probe(&self, host: &str, port: u16, timeout_ms: u64) -> Option<u64>;
    fn dns_probe(&self, servers: &[String], domain: &str, timeout_ms: u64) -> Option<u64>;
    fn run_elevated(&self, script: &str) -> Result<(), String>;
}

/// Plataforma real: PowerShell fixo (somente leitura), TCP/UDP puros e UAC
/// único via `Start-Process -Verb RunAs`.
pub struct SystemRedeDnsPlatform;

impl RedeDnsPlatform for SystemRedeDnsPlatform {
    fn is_supported(&self) -> bool {
        cfg!(windows)
    }

    fn read_network(&self) -> Option<RedeDnsLeituraJson> {
        let script = build_rede_dns_read_script();
        let output = run_powershell(&script, REDE_DNS_READ_TIMEOUT_MS);
        if output.timed_out {
            logger::warn("rede-dns", "leitura de adaptadores excedeu o tempo limite");
            return None;
        }
        match parse_rede_dns_read_json(output.stdout.trim()) {
            Some(leitura) => Some(leitura),
            None => {
                logger::warn("rede-dns", "leitura de adaptadores sem JSON válido");
                None
            }
        }
    }

    fn measure_gateway(&self, gateway: &str) -> Option<RedeDnsGateway> {
        let script = build_rede_dns_ping_script(gateway)?;
        let output = run_powershell(&script, REDE_DNS_PING_TIMEOUT_MS);
        let resumo = if output.timed_out {
            None
        } else {
            parse_rede_dns_ping_json(output.stdout.trim())
        };
        Some(RedeDnsGateway {
            endereco: gateway.to_owned(),
            latencia_ms: resumo.as_ref().and_then(|r| r.latencia_media_ms),
            perda_percent: resumo.as_ref().and_then(|r| r.perda_percent),
            jitter_ms: resumo.as_ref().and_then(|r| r.jitter_ms),
        })
    }

    fn tcp_probe(&self, host: &str, port: u16, timeout_ms: u64) -> Option<u64> {
        let addr: SocketAddr = format!("{host}:{port}").parse().ok()?;
        let start = Instant::now();
        match TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms.max(1))) {
            Ok(stream) => {
                drop(stream);
                Some(start.elapsed().as_millis() as u64)
            }
            Err(_) => None,
        }
    }

    fn dns_probe(&self, servers: &[String], domain: &str, timeout_ms: u64) -> Option<u64> {
        if servers.is_empty() {
            return None;
        }
        let start = Instant::now();
        for server in servers {
            if !is_valid_ipv4(server) {
                continue;
            }
            let elapsed = start.elapsed().as_millis() as u64;
            let remaining = timeout_ms.saturating_sub(elapsed);
            if remaining == 0 {
                break;
            }
            if dns_query_a(server, domain, remaining).is_some() {
                return Some(start.elapsed().as_millis() as u64);
            }
        }
        None
    }

    fn run_elevated(&self, script: &str) -> Result<(), String> {
        let encoded_inner = encode_powershell_script(script);
        let launcher = build_rede_dns_launcher(&encoded_inner);
        if let Some(error) = check_rede_dns_launcher_length(&launcher) {
            return Err(error.to_owned());
        }
        let args = vec![
            "-NoProfile".to_owned(),
            "-NonInteractive".to_owned(),
            "-ExecutionPolicy".to_owned(),
            "Bypass".to_owned(),
            "-Command".to_owned(),
            launcher,
        ];
        let result = process::run_process("powershell.exe", &args, REDE_DNS_APPLY_TIMEOUT_MS);
        if result.timed_out {
            return Err(
                "A alteração de DNS demorou mais de 30 segundos e foi interrompida.".to_owned(),
            );
        }
        if result.code == Some(1223) {
            return Err("A permissão de administrador (UAC) foi cancelada.".to_owned());
        }
        if result.code != Some(0) {
            let code = result
                .code
                .map(|value| value.to_string())
                .unwrap_or_else(|| "desconhecido".to_owned());
            return Err(format!(
                "O Windows recusou a alteração de DNS (código {code})."
            ));
        }
        Ok(())
    }
}

static DNS_QUERY_SEQ: AtomicU16 = AtomicU16::new(1);

fn build_dns_query(id: u16, domain: &str) -> Option<Vec<u8>> {
    if domain.is_empty() || domain.len() > 253 {
        return None;
    }
    let mut packet = Vec::with_capacity(32 + domain.len());
    packet.extend_from_slice(&id.to_be_bytes());
    packet.extend_from_slice(&0x0100u16.to_be_bytes()); // RD
    packet.extend_from_slice(&1u16.to_be_bytes()); // QDCOUNT
    packet.extend_from_slice(&0u16.to_be_bytes()); // ANCOUNT
    packet.extend_from_slice(&0u16.to_be_bytes()); // NSCOUNT
    packet.extend_from_slice(&0u16.to_be_bytes()); // ARCOUNT
    for label in domain.split('.') {
        if label.is_empty() || label.len() > 63 {
            return None;
        }
        packet.push(label.len() as u8);
        packet.extend_from_slice(label.as_bytes());
    }
    packet.push(0);
    packet.extend_from_slice(&1u16.to_be_bytes()); // QTYPE A
    packet.extend_from_slice(&1u16.to_be_bytes()); // QCLASS IN
    Some(packet)
}

fn dns_response_ok(id: u16, response: &[u8]) -> bool {
    if response.len() < 12 {
        return false;
    }
    if u16::from_be_bytes([response[0], response[1]]) != id {
        return false;
    }
    let flags_hi = response[2];
    let flags_lo = response[3];
    let is_response = flags_hi & 0x80 != 0;
    let rcode = flags_lo & 0x0F;
    let answers = u16::from_be_bytes([response[6], response[7]]);
    is_response && rcode == 0 && answers > 0
}

/// Consulta DNS A crua via UDP; `Some(())` quando a resposta é positiva.
fn dns_query_a(server: &str, domain: &str, timeout_ms: u64) -> Option<()> {
    let id = DNS_QUERY_SEQ.fetch_add(1, Ordering::Relaxed);
    let packet = build_dns_query(id, domain)?;
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    let timeout = Duration::from_millis(timeout_ms.max(1));
    socket.set_read_timeout(Some(timeout)).ok()?;
    let target = format!("{server}:53");
    socket.send_to(&packet, &target).ok()?;
    let mut buffer = [0u8; 512];
    let (size, _) = socket.recv_from(&mut buffer).ok()?;
    if dns_response_ok(id, &buffer[..size]) {
        Some(())
    } else {
        None
    }
}

// ── Persistência do backup ───────────────────────────────────────────────

/// `%APPDATA%\kolnd-hub\system` (None sem `%APPDATA%`).
pub fn default_rede_dns_dir() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(Path::new(&appdata).join("kolnd-hub").join("system"))
}

/// `%APPDATA%\kolnd-hub\system\rede-dns.json` (best-effort).
pub fn default_rede_dns_store_path() -> Option<PathBuf> {
    Some(default_rede_dns_dir()?.join(REDE_DNS_STORE_FILE))
}

/// Store local do backup do DNS anterior (fora do `ConfigStore`).
#[derive(Debug)]
pub struct RedeDnsBackupStore {
    path: Option<PathBuf>,
    backup: Mutex<Option<RedeDnsBackup>>,
}

impl RedeDnsBackupStore {
    pub fn in_memory() -> Self {
        Self {
            path: None,
            backup: Mutex::new(None),
        }
    }

    pub fn at(path: Option<PathBuf>) -> Self {
        let backup = path.as_deref().and_then(load_rede_dns_backup_file);
        Self {
            path,
            backup: Mutex::new(backup),
        }
    }

    pub fn open_default() -> Self {
        Self::at(default_rede_dns_store_path())
    }

    pub fn backup(&self) -> Option<RedeDnsBackup> {
        self.backup
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .clone()
    }

    pub fn set_backup(&self, backup: Option<RedeDnsBackup>) -> Result<(), String> {
        let mut guard = self.backup.lock().unwrap_or_else(|err| err.into_inner());
        if let Some(path) = &self.path {
            let prefs = RedeDnsPrefs {
                backup: backup.clone(),
            };
            write_json_atomic(path, &prefs)
                .map_err(|_| "não foi possível gravar o arquivo local".to_owned())?;
        }
        *guard = backup;
        Ok(())
    }
}

fn load_rede_dns_backup_file(path: &Path) -> Option<RedeDnsBackup> {
    let text = fs::read_to_string(path).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    normalize_rede_dns_prefs(&value).backup
}

// ── Estado e operações ───────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RedeDnsOperacao {
    Apply,
    Undo,
}

#[derive(Debug, Default)]
struct RedeDnsBusy {
    apply: bool,
    undo: bool,
}

struct RedeDnsOperationGuard<'a> {
    state: &'a RedeDnsState,
    kind: RedeDnsOperacao,
}

impl Drop for RedeDnsOperationGuard<'_> {
    fn drop(&mut self) {
        let mut busy = self
            .state
            .busy
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        match self.kind {
            RedeDnsOperacao::Apply => busy.apply = false,
            RedeDnsOperacao::Undo => busy.undo = false,
        }
    }
}

pub struct RedeDnsState {
    platform: Arc<dyn RedeDnsPlatform>,
    store: RedeDnsBackupStore,
    busy: Mutex<RedeDnsBusy>,
}

impl RedeDnsState {
    pub fn new(platform: Arc<dyn RedeDnsPlatform>, store: RedeDnsBackupStore) -> Self {
        Self {
            platform,
            store,
            busy: Mutex::new(RedeDnsBusy::default()),
        }
    }

    pub fn open_default() -> Arc<Self> {
        Arc::new(Self::new(
            Arc::new(SystemRedeDnsPlatform),
            RedeDnsBackupStore::open_default(),
        ))
    }

    pub fn with_platform(
        platform: Arc<dyn RedeDnsPlatform>,
        store: RedeDnsBackupStore,
    ) -> Arc<Self> {
        Arc::new(Self::new(platform, store))
    }

    fn begin_operation(&self, kind: RedeDnsOperacao) -> Result<RedeDnsOperationGuard<'_>, String> {
        let mut busy = self.busy.lock().unwrap_or_else(|err| err.into_inner());
        if busy.apply || busy.undo {
            return Err("Já existe uma alteração de DNS em andamento.".to_owned());
        }
        match kind {
            RedeDnsOperacao::Apply => busy.apply = true,
            RedeDnsOperacao::Undo => busy.undo = true,
        }
        drop(busy);
        Ok(RedeDnsOperationGuard { state: self, kind })
    }

    fn snapshot_erro_teste(mensagem: &str) -> RedeDnsTeste {
        RedeDnsTeste {
            supported: true,
            at: None,
            adapters: Vec::new(),
            principal: None,
            conexao: None,
            ranking: Vec::new(),
            melhor: None,
            error: Some(mensagem.to_owned()),
        }
    }

    fn falha_aplicar(mensagem: &str) -> RedeDnsAcaoResultado {
        RedeDnsAcaoResultado {
            success: false,
            error: Some(mensagem.to_owned()),
            backup: None,
            servers: None,
            at: None,
        }
    }

    fn limpar_backup(&self) {
        if let Err(error) = self.store.set_backup(None) {
            logger::warn(
                "rede-dns",
                &format!("não foi possível limpar o backup: {error}"),
            );
        }
    }

    /// Teste completo (gateway + Internet + DNS) com teto global de ~45 s.
    pub fn test_connection(self: &Arc<Self>) -> RedeDnsTeste {
        self.test_connection_with_timeout(REDE_DNS_TEST_TIMEOUT_MS)
    }

    pub fn test_connection_with_timeout(self: &Arc<Self>, timeout_ms: u64) -> RedeDnsTeste {
        if !self.platform.is_supported() {
            return RedeDnsTeste {
                supported: false,
                at: None,
                adapters: Vec::new(),
                principal: None,
                conexao: None,
                ranking: Vec::new(),
                melhor: None,
                error: None,
            };
        }
        let this = Arc::clone(self);
        let (sender, receiver) = mpsc::channel();
        let _ = thread::spawn(move || {
            let _ = sender.send(this.execute_test());
        });
        match receiver.recv_timeout(Duration::from_millis(timeout_ms.max(1))) {
            Ok(result) => result,
            Err(_) => {
                let seconds = (timeout_ms as f64 / 1000.0).round() as u64;
                Self::snapshot_erro_teste(&format!(
                    "O teste de conexão demorou mais de {seconds} segundos e foi interrompido."
                ))
            }
        }
    }

    fn execute_test(&self) -> RedeDnsTeste {
        let Some(leitura) = self.platform.read_network() else {
            return Self::snapshot_erro_teste("Não foi possível ler os adaptadores de rede agora.");
        };
        let Some(principal) = escolher_adaptador_principal(&leitura.adapters, &leitura.routes)
        else {
            return RedeDnsTeste {
                supported: true,
                at: Some(now_iso()),
                adapters: leitura.adapters,
                principal: None,
                conexao: None,
                ranking: Vec::new(),
                melhor: None,
                error: Some("Nenhum adaptador de rede físico foi encontrado.".to_owned()),
            };
        };

        let gateway_endereco = escolher_gateway(&leitura.routes, principal.index);
        let (gateway, internet, resultados) = std::thread::scope(|scope| {
            let gateway_handle = gateway_endereco.clone().map(|endereco| {
                let platform = Arc::clone(&self.platform);
                scope.spawn(move || platform.measure_gateway(&endereco))
            });
            let internet_handle = {
                let platform = Arc::clone(&self.platform);
                scope.spawn(move || medir_internet(&platform))
            };
            let dns_handle = {
                let platform = Arc::clone(&self.platform);
                let principal_ref = &principal;
                scope.spawn(move || medir_candidatos_dns(&platform, principal_ref))
            };
            let gateway = gateway_handle.and_then(|handle| handle.join().unwrap_or(None));
            let internet = internet_handle.join().unwrap_or(RedeDnsInternet {
                latencia_ms: None,
                perda_percent: None,
                amostras: 0,
            });
            let resultados = dns_handle.join().unwrap_or_default();
            (gateway, internet, resultados)
        });

        let ranking = rankear_dns(&resultados);
        let melhor_resultado = ranking
            .melhor
            .as_deref()
            .and_then(|melhor| ranking.resultados.iter().find(|item| item.id == melhor));
        let conexao = RedeDnsConexao {
            gateway,
            internet,
            dns: melhor_resultado.map(|melhor| RedeDnsDnsCard {
                provedor: melhor.nome.clone(),
                mediana_ms: melhor.mediana_ms,
                p95_ms: melhor.p95_ms,
                sucesso: melhor.sucesso,
                consultas: melhor.consultas,
            }),
        };

        let fisicos = leitura
            .adapters
            .iter()
            .filter(|adapter| !adapter.is_virtual)
            .count();
        let com_sucesso = resultados.iter().filter(|item| item.sucesso > 0.0).count();
        logger::info(
            "rede-dns",
            &format!(
                "teste concluído: {fisicos} adaptador(es) físico(s), {com_sucesso} resolvedor(es) com sucesso"
            ),
        );

        RedeDnsTeste {
            supported: true,
            at: Some(now_iso()),
            adapters: leitura.adapters,
            principal: Some(principal.index),
            conexao: Some(conexao),
            ranking: ranking.resultados,
            melhor: ranking.melhor,
            error: None,
        }
    }

    /// Status para a UI: backup + adaptadores (leitura rápida, sem UAC).
    pub fn status(&self) -> RedeDnsStatus {
        let backup = self.store.backup();
        if !self.platform.is_supported() {
            return RedeDnsStatus {
                supported: false,
                at: None,
                adapters: Vec::new(),
                backup,
                error: None,
            };
        }
        match self.platform.read_network() {
            None => RedeDnsStatus {
                supported: true,
                at: None,
                adapters: Vec::new(),
                backup,
                error: Some("Não foi possível ler os adaptadores de rede agora.".to_owned()),
            },
            Some(leitura) => RedeDnsStatus {
                supported: true,
                at: Some(now_iso()),
                adapters: leitura.adapters,
                backup,
                error: None,
            },
        }
    }

    /// Aplica os servidores escolhidos em UM adaptador físico. O backup do DNS
    /// anterior é gravado ANTES do UAC; falha/cancelamento limpa esse backup.
    pub fn aplicar(&self, params: &RedeDnsApplyParams) -> RedeDnsAcaoResultado {
        if !self.platform.is_supported() {
            return Self::falha_aplicar("A alteração de DNS só está disponível no Windows.");
        }
        if params.adapter_index > 100_000 {
            return Self::falha_aplicar("Parâmetros inválidos para alterar o DNS.");
        }
        let Some(servers) = normalize_apply_servers(&params.servers) else {
            return Self::falha_aplicar("Parâmetros inválidos para alterar o DNS.");
        };
        let _guard = match self.begin_operation(RedeDnsOperacao::Apply) {
            Ok(guard) => guard,
            Err(message) => return Self::falha_aplicar(&message),
        };

        let Some(leitura) = self.platform.read_network() else {
            return Self::falha_aplicar("Não foi possível ler os adaptadores de rede agora.");
        };
        let Some(adapter) = leitura
            .adapters
            .iter()
            .find(|item| item.index == params.adapter_index)
        else {
            return Self::falha_aplicar("O adaptador escolhido não existe mais.");
        };
        if adapter.is_virtual {
            return Self::falha_aplicar(
                "Este adaptador é virtual (ZeroTier, Hyper-V ou VPN) e nunca recebe alteração de DNS.",
            );
        }

        let backup = RedeDnsBackup {
            adapter_index: adapter.index,
            adapter_alias: adapter.alias.clone(),
            servers: adapter.enderecos.clone(),
            at: now_iso(),
        };
        if let Err(error) = self.store.set_backup(Some(backup.clone())) {
            return Self::falha_aplicar(&format!(
                "Não foi possível salvar o backup do DNS atual: {error}"
            ));
        }

        let script_params = RedeDnsApplyParams {
            adapter_index: params.adapter_index,
            servers: servers.clone(),
        };
        let Some(script) = build_rede_dns_elevated_script(&script_params) else {
            self.limpar_backup();
            return Self::falha_aplicar("Parâmetros inválidos para montar a alteração de DNS.");
        };

        if let Err(error) = self.platform.run_elevated(&script) {
            self.limpar_backup();
            return Self::falha_aplicar(&error);
        }

        let depois = self.platform.read_network();
        let atual = depois.as_ref().and_then(|leitura| {
            leitura
                .adapters
                .iter()
                .find(|item| item.index == params.adapter_index)
        });
        let (Some(_), Some(atual)) = (depois.as_ref(), atual) else {
            return RedeDnsAcaoResultado {
                success: false,
                error: Some(
                    "O Windows aplicou a alteração, mas não foi possível reler o adaptador para confirmar. Use Desfazer se o DNS não estiver funcionando.".to_owned(),
                ),
                backup: Some(Some(backup)),
                servers: None,
                at: None,
            };
        };
        if !mesmos_servidores(&atual.enderecos, &servers) {
            return RedeDnsAcaoResultado {
                success: false,
                error: Some(
                    "O Windows não confirmou os servidores de DNS escolhidos. Use Desfazer para voltar à configuração anterior.".to_owned(),
                ),
                backup: Some(Some(backup)),
                servers: None,
                at: None,
            };
        }

        logger::info(
            "rede-dns",
            &format!(
                "DNS aplicado no adaptador {} ({} servidor(es))",
                params.adapter_index,
                servers.len()
            ),
        );
        RedeDnsAcaoResultado {
            success: true,
            error: None,
            backup: Some(Some(backup)),
            servers: Some(servers),
            at: Some(now_iso()),
        }
    }

    /// Restaura o backup gravado (mesmo caminho elevado) e limpa o backup.
    pub fn desfazer(&self) -> RedeDnsAcaoResultado {
        if !self.platform.is_supported() {
            return Self::falha_aplicar("A alteração de DNS só está disponível no Windows.");
        }
        let _guard = match self.begin_operation(RedeDnsOperacao::Undo) {
            Ok(guard) => guard,
            Err(message) => return Self::falha_aplicar(&message),
        };
        let Some(backup) = self.store.backup() else {
            return Self::falha_aplicar("Não há alteração de DNS para desfazer.");
        };

        let script_params = RedeDnsApplyParams {
            adapter_index: backup.adapter_index,
            servers: backup.servers.clone(),
        };
        let Some(script) = build_rede_dns_elevated_script(&script_params) else {
            return Self::falha_aplicar("O backup de DNS salvo está inválido.");
        };
        if let Err(error) = self.platform.run_elevated(&script) {
            return RedeDnsAcaoResultado {
                success: false,
                error: Some(error),
                backup: Some(Some(backup)),
                servers: None,
                at: None,
            };
        }

        if !backup.servers.is_empty() {
            let depois = self.platform.read_network();
            let atual = depois.as_ref().and_then(|leitura| {
                leitura
                    .adapters
                    .iter()
                    .find(|item| item.index == backup.adapter_index)
            });
            let confirmado = depois.is_some()
                && atual.is_some_and(|atual| mesmos_servidores(&atual.enderecos, &backup.servers));
            if !confirmado {
                return RedeDnsAcaoResultado {
                    success: false,
                    error: Some(
                        "O Windows não confirmou a restauração do DNS anterior. O backup foi mantido; tente Desfazer novamente.".to_owned(),
                    ),
                    backup: Some(Some(backup)),
                    servers: None,
                    at: None,
                };
            }
        }

        if let Err(_error) = self.store.set_backup(None) {
            logger::warn(
                "rede-dns",
                "DNS restaurado, mas o backup não pôde ser limpo",
            );
            return RedeDnsAcaoResultado {
                success: true,
                error: Some(
                    "O DNS foi restaurado, mas não foi possível limpar o backup salvo.".to_owned(),
                ),
                backup: Some(Some(backup.clone())),
                servers: Some(backup.servers),
                at: None,
            };
        }

        logger::info(
            "rede-dns",
            &format!(
                "DNS anterior restaurado no adaptador {} ({} servidor(es))",
                backup.adapter_index,
                backup.servers.len()
            ),
        );
        RedeDnsAcaoResultado {
            success: true,
            error: None,
            backup: Some(None),
            servers: Some(backup.servers),
            at: Some(now_iso()),
        }
    }
}

fn medir_internet(platform: &Arc<dyn RedeDnsPlatform>) -> RedeDnsInternet {
    let alvos: Vec<&str> = (0..REDE_DNS_TCP_AMOSTRAS)
        .map(|index| REDE_DNS_TCP_ALVOS[index % REDE_DNS_TCP_ALVOS.len()])
        .collect();
    let amostras: Vec<Option<u64>> = std::thread::scope(|scope| {
        let handles: Vec<_> = alvos
            .iter()
            .map(|host| {
                let platform = Arc::clone(platform);
                let host = (*host).to_owned();
                scope.spawn(move || platform.tcp_probe(&host, 443, REDE_DNS_TCP_TIMEOUT_MS))
            })
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().ok().flatten())
            .collect()
    });
    let total = amostras.len();
    if total == 0 {
        return RedeDnsInternet {
            latencia_ms: None,
            perda_percent: None,
            amostras: 0,
        };
    }
    let sucessos: Vec<f64> = amostras
        .iter()
        .filter_map(|value| value.map(|ms| ms as f64))
        .collect();
    let mediana = calcular_mediana(&sucessos);
    RedeDnsInternet {
        latencia_ms: mediana.map(round1),
        perda_percent: Some(round1(
            ((total - sucessos.len()) as f64 / total as f64) * 100.0,
        )),
        amostras: total as u32,
    }
}

fn medir_candidato_dns(
    platform: &Arc<dyn RedeDnsPlatform>,
    candidato: &RedeDnsCandidatoFixo,
) -> RedeDnsResultado {
    let mut latencias_ms: Vec<f64> = Vec::new();
    let mut falhas: u32 = 0;
    for dominio in REDE_DNS_DOMINIOS_NEUTROS {
        for _ in 0..REDE_DNS_AMOSTRAS_POR_DOMINIO {
            match platform.dns_probe(&candidato.servidores, dominio, REDE_DNS_DNS_TIMEOUT_MS) {
                Some(latencia) => latencias_ms.push(latencia as f64),
                None => falhas += 1,
            }
        }
    }
    resumir_rede_dns_candidato(RedeDnsMedicaoCandidato {
        id: candidato.id.clone(),
        nome: candidato.nome.clone(),
        servidores: candidato.servidores.clone(),
        latencias_ms,
        falhas,
    })
}

fn medir_candidatos_dns(
    platform: &Arc<dyn RedeDnsPlatform>,
    principal: &RedeDnsAdaptador,
) -> Vec<RedeDnsResultado> {
    let mut candidatos = candidatos_fixos();
    if !principal.enderecos.is_empty() {
        candidatos.push(RedeDnsCandidatoFixo {
            id: "atual".to_owned(),
            nome: "DNS atual do adaptador".to_owned(),
            servidores: principal.enderecos.clone(),
        });
    }
    let total_consultas = (REDE_DNS_DOMINIOS_NEUTROS.len() * REDE_DNS_AMOSTRAS_POR_DOMINIO) as u32;
    std::thread::scope(|scope| {
        let handles: Vec<_> = candidatos
            .into_iter()
            .map(|candidato| {
                let platform = Arc::clone(platform);
                let fallback = candidato.clone();
                let handle = scope.spawn(move || medir_candidato_dns(&platform, &candidato));
                (handle, fallback)
            })
            .collect();
        handles
            .into_iter()
            .map(|(handle, fallback)| {
                handle.join().unwrap_or_else(|_| {
                    resumir_rede_dns_candidato(RedeDnsMedicaoCandidato {
                        id: fallback.id,
                        nome: fallback.nome,
                        servidores: fallback.servidores,
                        latencias_ms: Vec::new(),
                        falhas: total_consultas,
                    })
                })
            })
            .collect()
    })
}

// Testes co-localizados: funções puras, scripts e orquestração com plataforma
// fake (nenhum PowerShell/UAC/rede reais são executados).
#[cfg(test)]
#[path = "rede_dns.test.rs"]
mod tests;
