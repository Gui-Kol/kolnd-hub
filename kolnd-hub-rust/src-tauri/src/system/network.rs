//! Rede/DNS (somente leitura): adaptadores ativos e servidores DNS informados
//! pelo Windows (`Win32_NetworkAdapterConfiguration`). Nenhum IP local, MAC ou
//! nome de rede é gravado em log/store — o resultado fica só na tela local e,
//! se logado, apenas a contagem de adaptadores.

#![allow(dead_code)]

use crate::logger;
use crate::system::run_powershell;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const NETWORK_QUERY_TIMEOUT_MS: u64 = 15_000;
pub const MAX_ADAPTERS: usize = 16;
pub const MAX_DNS_SERVERS: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsAdapter {
    pub id: String,
    pub name: String,
    pub dhcp_enabled: bool,
    pub dns_servers: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkInfo {
    pub adapters: Vec<DnsAdapter>,
}

fn sanitize_dns_server(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    let valid = trimmed
        .chars()
        .all(|ch| ch.is_ascii_hexdigit() || matches!(ch, '.' | ':' | '%'));
    if !valid || !trimmed.contains('.') && !trimmed.contains(':') {
        return None;
    }
    Some(trimmed.to_owned())
}

fn parse_dns_list(value: Option<&Value>) -> Vec<String> {
    let mut servers = Vec::new();
    let rows: Vec<&Value> = match value {
        Some(Value::Array(items)) => items.iter().collect(),
        Some(Value::String(_)) => value.into_iter().collect(),
        _ => Vec::new(),
    };
    for row in rows {
        if let Some(server) = row.as_str().and_then(sanitize_dns_server) {
            if !servers.contains(&server) {
                servers.push(server);
            }
        }
        if servers.len() >= MAX_DNS_SERVERS {
            break;
        }
    }
    servers
}

/// Normaliza o JSON do PowerShell em adaptadores com DNS (tolerante a lixo).
pub fn build_network_info(raw: &Value) -> NetworkInfo {
    let rows: Vec<&Value> = match raw.get("adapters") {
        Some(Value::Array(items)) => items.iter().collect(),
        Some(Value::Object(_)) => raw.get("adapters").into_iter().collect(),
        _ => Vec::new(),
    };
    let mut adapters = Vec::new();
    for (index, row) in rows.iter().enumerate() {
        if adapters.len() >= MAX_ADAPTERS {
            break;
        }
        let Some(map) = row.as_object() else {
            continue;
        };
        let name = map
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty() && name.len() <= 200)
            .map(str::to_owned)
            .unwrap_or_else(|| format!("Adaptador {}", index + 1));
        let dns_servers = parse_dns_list(map.get("dns"));
        let dhcp_enabled = map.get("dhcp").and_then(Value::as_bool).unwrap_or(false);
        adapters.push(DnsAdapter {
            id: format!("adapter-{}", index + 1),
            name,
            dhcp_enabled,
            dns_servers,
        });
    }
    NetworkInfo { adapters }
}

fn network_script() -> &'static str {
    r#"$ErrorActionPreference = 'SilentlyContinue'
$adapters = Get-CimInstance Win32_NetworkAdapterConfiguration | Where-Object { $_.IPEnabled -eq $true } | ForEach-Object {
  [pscustomobject]@{
    name = $_.Description
    dhcp = [bool]$_.DHCPEnabled
    dns = @($_.DNSServerSearchOrder)
  }
}
[pscustomobject]@{ adapters = @($adapters) } | ConvertTo-Json -Depth 4 -Compress
"#
}

/// Lê adaptadores e DNS (somente leitura, sem log de valores).
pub fn query_network_info() -> NetworkInfo {
    let output = run_powershell(network_script(), NETWORK_QUERY_TIMEOUT_MS);
    let info = if output.timed_out || output.spawn_error {
        NetworkInfo {
            adapters: Vec::new(),
        }
    } else {
        serde_json::from_str::<Value>(output.stdout.trim())
            .map(|parsed| build_network_info(&parsed))
            .unwrap_or(NetworkInfo {
                adapters: Vec::new(),
            })
    };
    logger::info(
        "system",
        &format!(
            "rede: {} adaptador(es) ativo(s) lido(s)",
            info.adapters.len()
        ),
    );
    info
}

// Testes co-localizados (normalização de adaptadores/DNS, sem rede real).
#[cfg(test)]
#[path = "network.test.rs"]
mod tests;
