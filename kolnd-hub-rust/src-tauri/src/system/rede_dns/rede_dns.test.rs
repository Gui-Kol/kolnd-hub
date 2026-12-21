//! Testes co-localizados de Rede/DNS: funções puras, scripts, persistência do
//! backup e orquestração por `RedeDnsPlatform` fake (sem PowerShell/UAC/rede).

use super::*;
use serde_json::json;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

struct FakePlatform {
    supported: AtomicBool,
    readings: Mutex<VecDeque<Option<RedeDnsLeituraJson>>>,
    fallback_read: Mutex<Option<RedeDnsLeituraJson>>,
    gateway: Mutex<Option<RedeDnsGateway>>,
    tcp_results: Mutex<VecDeque<Option<u64>>>,
    tcp_default: Mutex<Option<u64>>,
    dns_results: Mutex<VecDeque<Option<u64>>>,
    dns_default: Mutex<Option<u64>>,
    dns_delay_ms: Mutex<u64>,
    elevated_results: Mutex<VecDeque<Result<(), String>>>,
    elevated_default: Mutex<Result<(), String>>,
    scripts: Mutex<Vec<String>>,
}

impl FakePlatform {
    fn new() -> Self {
        Self {
            supported: AtomicBool::new(true),
            readings: Mutex::new(VecDeque::new()),
            fallback_read: Mutex::new(None),
            gateway: Mutex::new(None),
            tcp_results: Mutex::new(VecDeque::new()),
            tcp_default: Mutex::new(Some(12)),
            dns_results: Mutex::new(VecDeque::new()),
            dns_default: Mutex::new(Some(18)),
            dns_delay_ms: Mutex::new(0),
            elevated_results: Mutex::new(VecDeque::new()),
            elevated_default: Mutex::new(Ok(())),
            scripts: Mutex::new(Vec::new()),
        }
    }

    fn push_read(&self, reading: Option<RedeDnsLeituraJson>) {
        self.readings.lock().unwrap().push_back(reading);
    }

    fn set_fallback_read(&self, reading: Option<RedeDnsLeituraJson>) {
        *self.fallback_read.lock().unwrap() = reading;
    }

    fn scripts(&self) -> Vec<String> {
        self.scripts.lock().unwrap().clone()
    }

    fn push_elevated(&self, result: Result<(), String>) {
        self.elevated_results.lock().unwrap().push_back(result);
    }
}

impl RedeDnsPlatform for FakePlatform {
    fn is_supported(&self) -> bool {
        self.supported.load(Ordering::SeqCst)
    }

    fn read_network(&self) -> Option<RedeDnsLeituraJson> {
        let mut queue = self.readings.lock().unwrap();
        if let Some(next) = queue.pop_front() {
            return next;
        }
        drop(queue);
        self.fallback_read.lock().unwrap().clone()
    }

    fn measure_gateway(&self, _gateway: &str) -> Option<RedeDnsGateway> {
        self.gateway.lock().unwrap().clone()
    }

    fn tcp_probe(&self, _host: &str, _port: u16, _timeout_ms: u64) -> Option<u64> {
        let mut queue = self.tcp_results.lock().unwrap();
        if let Some(next) = queue.pop_front() {
            return next;
        }
        drop(queue);
        *self.tcp_default.lock().unwrap()
    }

    fn dns_probe(&self, _servers: &[String], _domain: &str, _timeout_ms: u64) -> Option<u64> {
        let delay = *self.dns_delay_ms.lock().unwrap();
        if delay > 0 {
            thread::sleep(Duration::from_millis(delay));
        }
        let mut queue = self.dns_results.lock().unwrap();
        if let Some(next) = queue.pop_front() {
            return next;
        }
        drop(queue);
        *self.dns_default.lock().unwrap()
    }

    fn run_elevated(&self, script: &str) -> Result<(), String> {
        self.scripts.lock().unwrap().push(script.to_owned());
        let mut queue = self.elevated_results.lock().unwrap();
        if let Some(next) = queue.pop_front() {
            return next;
        }
        drop(queue);
        self.elevated_default.lock().unwrap().clone()
    }
}

fn adapter(
    index: u32,
    alias: &str,
    descricao: &str,
    enderecos: &[&str],
    virtual_: bool,
) -> RedeDnsAdaptador {
    RedeDnsAdaptador {
        index,
        alias: alias.to_owned(),
        descricao: descricao.to_owned(),
        enderecos: enderecos.iter().map(|value| (*value).to_owned()).collect(),
        is_virtual: virtual_,
        motivo_ignorado: virtual_.then(|| "adaptador virtual (vpn) — ignorado".to_owned()),
    }
}

fn leitura(adapters: Vec<RedeDnsAdaptador>, routes: Vec<RedeDnsRota>) -> RedeDnsLeituraJson {
    RedeDnsLeituraJson { adapters, routes }
}

fn route(interface_index: u32, next_hop: &str, metric: i64) -> RedeDnsRota {
    RedeDnsRota {
        interface_index,
        next_hop: next_hop.to_owned(),
        metric,
        destination_prefix: "0.0.0.0/0".to_owned(),
    }
}

fn temp_dir() -> PathBuf {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!(
        "kolnd-hub-rede-dns-test-{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn state_with(fake: Arc<FakePlatform>) -> Arc<RedeDnsState> {
    RedeDnsState::with_platform(fake, RedeDnsBackupStore::in_memory())
}

// ── IPv4 e adaptadores virtuais ──────────────────────────────────────────

#[test]
fn validacao_ipv4_estrita() {
    for valid in [
        "0.0.0.0",
        "255.255.255.255",
        "192.168.0.1",
        "8.8.8.8",
        "01.02.03.04",
    ] {
        assert!(is_valid_ipv4(valid), "{valid} deveria ser válido");
    }
    for invalid in [
        "",
        "1.2.3",
        "1.2.3.4.5",
        "256.1.1.1",
        "1.2.3.-1",
        "1.2.3.a",
        " 1.2.3.4",
        "1.2.3.4 ",
        "1.2.3.4/24",
        "::1",
        "1..3.4",
        "0000.1.1.1",
        "1.2.3.4:53",
        "1.2.3.1234",
    ] {
        assert!(!is_valid_ipv4(invalid), "{invalid} deveria ser inválido");
    }
}

#[test]
fn classificacao_adaptador_virtual_espelha_electron() {
    let zt = classificar_adaptador_virtual("ZeroTier One [abc]", "").unwrap();
    assert!(zt.contains("ZeroTier"));
    let zt_space = classificar_adaptador_virtual("zero tier", "").unwrap();
    assert!(zt_space.contains("ZeroTier"));
    assert!(
        classificar_adaptador_virtual("vEthernet (Default Switch)", "")
            .unwrap()
            .contains("vethernet")
    );
    assert!(
        classificar_adaptador_virtual("Hyper-V Virtual Ethernet", "")
            .unwrap()
            .contains("hyper-v")
    );
    assert!(classificar_adaptador_virtual("Minha VPN", "")
        .unwrap()
        .contains("vpn"));
    assert!(classificar_adaptador_virtual("OpenVPN TAP-Windows6", "")
        .unwrap()
        .contains("vpn"));
    assert!(classificar_adaptador_virtual("Tailscale Tunnel", "")
        .unwrap()
        .contains("tailscale"));
    assert!(classificar_adaptador_virtual("WireGuard Tunnel", "")
        .unwrap()
        .contains("wireguard"));
    assert!(classificar_adaptador_virtual("TAP Adapter", "")
        .unwrap()
        .contains("tap"));
    assert!(
        classificar_adaptador_virtual("Loopback Pseudo-Interface 1", "")
            .unwrap()
            .contains("loopback")
    );
    assert_eq!(
        classificar_adaptador_virtual("Intel(R) Wi-Fi 6 AX201", "Wireless"),
        None
    );
    assert_eq!(classificar_adaptador_virtual("   ", ""), None);
    let motivo = classificar_adaptador_virtual("ZeroTier One", "").unwrap();
    assert!(motivo.contains("ignorado"));
}

// ── Normalização de leitura, rotas e ping ────────────────────────────────

#[test]
fn normaliza_adaptadores_ordenados_deduplicados_e_com_fallback() {
    let raw = json!([
        {
            "InterfaceIndex": 12,
            "InterfaceAlias": "  Ethernet  ",
            "InterfaceDescription": "Realtek PCIe",
            "ServerAddresses": ["8.8.8.8", " 1.1.1.1 ", "8.8.8.8", "lixo", "9.9.9.9", "4.4.4.4", "2.2.2.2"]
        },
        {
            "InterfaceIndex": "12",
            "InterfaceAlias": "Duplicado",
            "ServerAddresses": ["1.1.1.1"]
        },
        { "InterfaceIndex": 3 },
        {
            "InterfaceIndex": 20,
            "InterfaceAlias": "ZeroTier One",
            "InterfaceDescription": "Virtual",
            "ServerAddresses": "10.0.0.1"
        },
        { "InterfaceIndex": -1, "InterfaceAlias": "Inválido" },
        { "InterfaceIndex": 100_001, "InterfaceAlias": "Fora do teto" },
        { "InterfaceIndex": 7.5, "InterfaceAlias": "Fracionário" },
        "texto",
        null
    ]);
    let adapters = normalize_rede_dns_adapters(&raw);
    assert_eq!(adapters.len(), 3);
    assert_eq!(adapters[0].index, 3);
    assert_eq!(adapters[0].alias, "Adaptador 3");
    assert_eq!(adapters[0].descricao, "");
    assert!(adapters[0].enderecos.is_empty());
    assert!(!adapters[0].is_virtual);
    assert_eq!(adapters[1].index, 12);
    assert_eq!(adapters[1].alias, "Ethernet");
    assert_eq!(
        adapters[1].enderecos,
        vec!["8.8.8.8", "1.1.1.1", "9.9.9.9", "4.4.4.4"]
    );
    assert_eq!(adapters[2].index, 20);
    assert!(adapters[2].is_virtual);
    assert_eq!(adapters[2].enderecos, vec!["10.0.0.1"]);
    assert!(adapters[2]
        .motivo_ignorado
        .as_deref()
        .unwrap()
        .contains("ZeroTier"));

    let value = serde_json::to_value(&adapters[2]).unwrap();
    assert_eq!(value["virtual"], json!(true));
    assert!(value.get("motivoIgnorado").is_some());
    let fisico = serde_json::to_value(&adapters[0]).unwrap();
    assert!(fisico.get("motivoIgnorado").is_none());
    assert_eq!(fisico["virtual"], json!(false));
}

#[test]
fn normaliza_objeto_unico_teto_e_texto_longo() {
    let long_alias = "A".repeat(300);
    let raw = json!({
        "InterfaceIndex": 1,
        "InterfaceAlias": long_alias,
        "InterfaceDescription": "Desc",
        "ServerAddresses": null
    });
    let adapters = normalize_rede_dns_adapters(&raw);
    assert_eq!(adapters.len(), 1);
    assert_eq!(adapters[0].alias.chars().count(), REDE_DNS_MAX_TEXTO);
    assert!(adapters[0].enderecos.is_empty());

    let many: Vec<Value> = (0..80)
        .map(|index| json!({ "InterfaceIndex": 100 + index }))
        .collect();
    let adapters = normalize_rede_dns_adapters(&Value::Array(many));
    assert_eq!(adapters.len(), REDE_DNS_MAX_ADAPTADORES);

    let parsed = parse_rede_dns_adapters_json("\u{feff}[{\"InterfaceIndex\":2}]").unwrap();
    assert_eq!(parsed.len(), 1);
    assert_eq!(parsed[0].index, 2);
    assert!(parse_rede_dns_adapters_json("não é json").is_none());
}

#[test]
fn normaliza_rotas_e_parse_com_envelope_ou_cru() {
    let raw = json!([
        { "InterfaceIndex": 5, "NextHop": "192.168.0.1", "RouteMetric": "25.6", "DestinationPrefix": "0.0.0.0/0" },
        { "InterfaceIndex": "5", "NextHop": "10.0.0.1", "RouteMetric": -3 },
        { "InterfaceIndex": 6, "NextHop": "0.0.0.0", "RouteMetric": 1 },
        { "InterfaceIndex": 6, "NextHop": "inválido", "RouteMetric": 1 },
        { "InterfaceIndex": 7, "NextHop": "172.16.0.1", "RouteMetric": null, "DestinationPrefix": "prefixo-longo-demais-que-sera-truncado-em-quarenta-caracteres" },
        { "NextHop": "1.1.1.1" },
        "lixo"
    ]);
    let routes = normalize_rede_dns_routes(&raw);
    assert_eq!(routes.len(), 3);
    assert_eq!(routes[0].metric, 26);
    assert_eq!(routes[0].destination_prefix, "0.0.0.0/0");
    assert_eq!(routes[1].metric, 0);
    assert_eq!(routes[1].destination_prefix, "0.0.0.0/0");
    assert_eq!(routes[2].metric, 0);
    assert_eq!(routes[2].destination_prefix.chars().count(), 40);
    assert!(parse_rede_dns_routes_json("[]").unwrap().is_empty());
    assert!(parse_rede_dns_routes_json("").is_none());

    let envelope = json!({
        "adapters": [{ "InterfaceIndex": 2, "InterfaceAlias": "Wi-Fi", "ServerAddresses": ["1.1.1.1"] }],
        "routes": [{ "InterfaceIndex": 2, "NextHop": "192.168.1.1", "RouteMetric": 10 }]
    });
    let lido = parse_rede_dns_read_json(&envelope.to_string()).unwrap();
    assert_eq!(lido.adapters.len(), 1);
    assert_eq!(lido.routes.len(), 1);
    assert_eq!(lido.routes[0].next_hop, "192.168.1.1");

    let raw_array = json!([{ "InterfaceIndex": 9, "InterfaceAlias": "Ethernet" }]);
    let lido = parse_rede_dns_read_json(&raw_array.to_string()).unwrap();
    assert_eq!(lido.adapters.len(), 1);
    assert!(lido.routes.is_empty());

    assert!(parse_rede_dns_read_json("   ").is_none());
    let too_long = format!("[{}]", "0".repeat(REDE_DNS_MAX_JSON_CHARS));
    assert!(parse_rede_dns_read_json(&too_long).is_none());
}

#[test]
fn gateway_e_adaptador_principal() {
    let adapters = vec![
        adapter(10, "ZeroTier", "", &[], true),
        adapter(9, "Wi-Fi", "", &["1.1.1.1"], false),
        adapter(4, "Ethernet", "", &["8.8.8.8"], false),
    ];
    let routes = vec![
        route(10, "10.0.0.1", 1),
        route(9, "192.168.1.1", 30),
        route(9, "192.168.1.254", 10),
        route(4, "192.168.0.1", 5),
        route(999, "1.1.1.1", 1),
    ];
    assert_eq!(
        escolher_gateway(&routes, 9).as_deref(),
        Some("192.168.1.254")
    );
    assert_eq!(escolher_gateway(&routes, 4).as_deref(), Some("192.168.0.1"));
    assert_eq!(escolher_gateway(&routes, 77), None);

    // Prefere adaptador físico com gateway padrão, mesmo com índice maior.
    let principal = escolher_adaptador_principal(&adapters, &routes).unwrap();
    assert_eq!(principal.index, 4);

    // Sem rotas: empate pelo menor índice físico.
    let principal = escolher_adaptador_principal(&adapters, &[]).unwrap();
    assert_eq!(principal.index, 4);

    // Só virtuais → nenhum.
    let apenas_virtuais = vec![adapter(1, "vEthernet", "", &[], true)];
    assert!(escolher_adaptador_principal(&apenas_virtuais, &[]).is_none());

    // Empate de métrica mantém a primeira rota.
    let empate = vec![route(1, "10.0.0.1", 5), route(1, "10.0.0.2", 5)];
    assert_eq!(escolher_gateway(&empate, 1).as_deref(), Some("10.0.0.1"));
}

#[test]
fn resumo_de_ping_aceita_propriedades_e_timeout() {
    let vazio = resumir_rede_dns_ping(&json!([]));
    assert_eq!(vazio.enviados, 0);
    assert_eq!(vazio.recebidos, 0);
    assert_eq!(vazio.perda_percent, None);

    let raw = json!([
        { "StatusCode": 0, "Latency": 10 },
        { "Status": "Success", "ResponseTime": 20.4 },
        { "Status": "0", "RoundtripTime": "30" },
        { "Status": "Timeout", "Latency": 50 },
        { "Status": "Timeout" },
    ]);
    let resumo = resumir_rede_dns_ping(&raw);
    assert_eq!(resumo.enviados, 5);
    assert_eq!(resumo.recebidos, 3);
    assert_eq!(resumo.perda_percent, Some(40.0));
    assert_eq!(resumo.latencia_media_ms, Some(20.1));
    assert_eq!(resumo.jitter_ms, Some(10.0));

    let parse = parse_rede_dns_ping_json("[{\"Status\":\"Success\",\"Latency\":5}]").unwrap();
    assert_eq!(parse.enviados, 1);
    assert_eq!(parse.latencia_media_ms, Some(5.0));
    assert!(parse_rede_dns_ping_json("inválido").is_none());

    let so_falhas =
        resumir_rede_dns_ping(&json!([{ "Status": "Timeout" }, { "Status": "Timeout" }]));
    assert_eq!(so_falhas.recebidos, 0);
    assert_eq!(so_falhas.latencia_media_ms, None);
    assert_eq!(so_falhas.perda_percent, Some(100.0));

    let uma = resumir_rede_dns_ping(&json!({ "Status": "Success", "Latency": 7.5 }));
    assert_eq!(uma.enviados, 1);
    assert_eq!(uma.jitter_ms, None);
}

// ── Estatística, ranking e backup ────────────────────────────────────────

#[test]
fn mediana_percentil_e_resumo_candidato() {
    assert_eq!(calcular_mediana(&[]), None);
    assert_eq!(calcular_mediana(&[f64::NAN, f64::INFINITY]), None);
    assert_eq!(calcular_mediana(&[3.0, 1.0, 2.0]), Some(2.0));
    assert_eq!(calcular_mediana(&[4.0, 1.0, 3.0, 2.0]), Some(2.5));
    let original = vec![3.0, 1.0];
    let _ = calcular_mediana(&original);
    assert_eq!(original, vec![3.0, 1.0]);

    assert_eq!(calcular_percentil(&[], 0.95), None);
    assert_eq!(calcular_percentil(&[1.0, 9.0, 2.0], 0.95), Some(9.0));
    assert_eq!(calcular_percentil(&[1.0, 2.0, 3.0, 4.0], 0.5), Some(2.0));
    assert_eq!(calcular_percentil(&[5.0], 2.0), Some(5.0));
    assert_eq!(calcular_percentil(&[5.0], -1.0), Some(5.0));
    assert_eq!(calcular_percentil(&[5.0], f64::NAN), Some(5.0));

    let resultado = resumir_rede_dns_candidato(RedeDnsMedicaoCandidato {
        id: "cloudflare".to_owned(),
        nome: "Cloudflare".to_owned(),
        servidores: vec![
            "1".to_owned(),
            "2".to_owned(),
            "3".to_owned(),
            "4".to_owned(),
            "5".to_owned(),
        ],
        latencias_ms: vec![10.0, 20.0, -1.0, f64::NAN, 15.0],
        falhas: 1,
    });
    assert_eq!(resultado.servidores.len(), REDE_DNS_MAX_SERVIDORES);
    assert_eq!(resultado.consultas, 4);
    assert_eq!(resultado.sucesso, 0.75);
    assert_eq!(resultado.mediana_ms, Some(15.0));
    assert_eq!(resultado.p95_ms, Some(20.0));

    let zero = resumir_rede_dns_candidato(RedeDnsMedicaoCandidato {
        id: "x".to_owned(),
        nome: "X".to_owned(),
        servidores: vec![],
        latencias_ms: vec![],
        falhas: 0,
    });
    assert_eq!(zero.consultas, 0);
    assert_eq!(zero.sucesso, 0.0);
    assert_eq!(zero.mediana_ms, None);
    assert_eq!(zero.p95_ms, None);
}

fn resultado(id: &str, sucesso: f64, mediana: Option<f64>) -> RedeDnsResultado {
    RedeDnsResultado {
        id: id.to_owned(),
        nome: id.to_owned(),
        servidores: vec![],
        mediana_ms: mediana,
        p95_ms: mediana,
        sucesso,
        consultas: 9,
    }
}

#[test]
fn ranking_ordena_por_sucesso_mediana_e_falha_por_ultimo() {
    let ranking = rankear_dns(&[
        resultado("falha1", 0.0, None),
        resultado("google", 0.777, Some(30.0)),
        resultado("cloudflare", 1.0, Some(12.0)),
        resultado("quad9", 1.0, Some(15.0)),
        resultado("falha2", 0.5, None),
        resultado("empate", 1.0, Some(12.0)),
    ]);
    let ids: Vec<&str> = ranking
        .resultados
        .iter()
        .map(|item| item.id.as_str())
        .collect();
    assert_eq!(
        ids,
        vec![
            "cloudflare",
            "empate",
            "quad9",
            "google",
            "falha1",
            "falha2"
        ]
    );
    assert_eq!(ranking.melhor.as_deref(), Some("cloudflare"));

    let vazio = rankear_dns(&[]);
    assert!(vazio.resultados.is_empty());
    assert_eq!(vazio.melhor, None);

    let todas_falhas = rankear_dns(&[resultado("a", 0.0, None), resultado("b", 0.0, Some(5.0))]);
    assert_eq!(todas_falhas.melhor, None);
    assert_eq!(todas_falhas.resultados[0].id, "a");
}

#[test]
fn mesmos_servidores_ignora_ordem_e_duplicatas() {
    let a = vec!["1.1.1.1".to_owned(), "8.8.8.8".to_owned()];
    let b = vec![
        " 8.8.8.8 ".to_owned(),
        "1.1.1.1".to_owned(),
        "8.8.8.8".to_owned(),
    ];
    assert!(mesmos_servidores(&a, &b));
    assert!(mesmos_servidores(&[], &[]));
    assert!(!mesmos_servidores(&a, &["1.1.1.1".to_owned()]));
}

#[test]
fn normaliza_backup_e_prefs() {
    let valid = json!({
        "adapterIndex": 7,
        "adapterAlias": " Wi-Fi ",
        "servers": ["1.1.1.1", "1.1.1.1", "8.8.8.8"],
        "at": "2026-12-18T12:00:00.000Z"
    });
    let backup = normalize_rede_dns_backup(&valid).unwrap();
    assert_eq!(backup.adapter_index, 7);
    assert_eq!(backup.adapter_alias, "Wi-Fi");
    assert_eq!(backup.servers, vec!["1.1.1.1", "8.8.8.8"]);
    assert_eq!(backup.at, "2026-12-18T12:00:00.000Z");

    let sem_alias = json!({
        "adapterIndex": 4,
        "servers": [],
        "at": "2026-12-18 12:00"
    });
    let backup = normalize_rede_dns_backup(&sem_alias).unwrap();
    assert_eq!(backup.adapter_alias, "Adaptador 4");
    assert!(backup.servers.is_empty());

    assert_eq!(normalize_rede_dns_backup(&Value::Null), None);
    assert_eq!(normalize_rede_dns_backup(&json!("texto")), None);
    for invalid in [
        json!({ "adapterIndex": "7", "servers": [], "at": "2026-12-18T12:00:00Z" }),
        json!({ "adapterIndex": 7, "servers": "1.1.1.1", "at": "2026-12-18T12:00:00Z" }),
        json!({ "adapterIndex": 7, "servers": ["1.1.1.1"], "at": "ontem" }),
        json!({ "adapterIndex": 7, "servers": ["1.1.1.1"], "at": "2026-13-18T12:00:00Z" }),
        json!({ "adapterIndex": 7, "servers": ["1.1.1.1"], "at": "2026-12-18T25:00:00Z" }),
        json!({ "adapterIndex": 7, "servers": ["999.1.1.1"], "at": "2026-12-18T12:00:00Z" }),
        json!({ "adapterIndex": 7, "servers": ["1.1.1.1", "1.1.1.2", "1.1.1.3", "1.1.1.4", "1.1.1.5"], "at": "2026-12-18T12:00:00Z" }),
        json!({ "adapterIndex": 100_001, "servers": [], "at": "2026-12-18T12:00:00Z" }),
        json!({ "adapterIndex": 7, "servers": null, "at": "2026-12-18T12:00:00Z" }),
        json!({ "adapterIndex": 7, "servers": [], "at": "x".repeat(41) }),
    ] {
        assert_eq!(normalize_rede_dns_backup(&invalid), None, "{invalid}");
    }

    let prefs = normalize_rede_dns_prefs(&json!({ "backup": valid }));
    assert!(prefs.backup.is_some());
    assert_eq!(
        normalize_rede_dns_prefs(&json!("lixo")),
        RedeDnsPrefs::default()
    );
    assert_eq!(
        normalize_rede_dns_prefs(&json!({ "backup": "inválido" })),
        RedeDnsPrefs::default()
    );
}

#[test]
fn servidores_de_apply_normalizam_deduplicam_e_limitam() {
    let ok = normalize_apply_servers(&[
        "1.1.1.1".to_owned(),
        "1.1.1.1".to_owned(),
        "8.8.8.8".to_owned(),
    ])
    .unwrap();
    assert_eq!(ok, vec!["1.1.1.1", "8.8.8.8"]);
    assert_eq!(normalize_apply_servers(&[]), None);
    assert_eq!(normalize_apply_servers(&["lixo".to_owned()]), None);
    let cinco = (1..=5)
        .map(|octet| format!("1.1.1.{octet}"))
        .collect::<Vec<_>>();
    assert_eq!(normalize_apply_servers(&cinco), None);
}

// ── Scripts PowerShell fixos ─────────────────────────────────────────────

#[test]
fn scripts_de_leitura_e_ping_sao_fixos_e_validados() {
    let read_script = build_rede_dns_read_script();
    assert!(read_script.contains("$ErrorActionPreference = \"SilentlyContinue\""));
    assert!(read_script.contains("Get-DnsClientServerAddress -AddressFamily IPv4"));
    assert!(read_script.contains("Get-NetRoute -DestinationPrefix \"0.0.0.0/0\""));
    assert!(read_script.contains("[ordered]@{ adapters = @($adapters); routes = @($routes) }"));
    assert!(!read_script.contains("shell"));

    assert_eq!(build_rede_dns_ping_script("inválido"), None);
    assert_eq!(build_rede_dns_ping_script("1.2.3.4; Remove-Item"), None);
    let ping = build_rede_dns_ping_script("192.168.0.1").unwrap();
    assert!(ping.contains("Test-Connection -Target '192.168.0.1' -Count 4"));
    assert!(ping.contains("while ($out.Count -lt 4)"));
    assert!(ping.contains("$r.RoundtripTime"));
}

#[test]
fn script_elevado_e_launcher_respeitam_limites_e_escapam_valores() {
    let params = RedeDnsApplyParams {
        adapter_index: 12,
        servers: vec![
            "1.1.1.1".to_owned(),
            "1.1.1.1".to_owned(),
            "8.8.8.8".to_owned(),
        ],
    };
    let script = build_rede_dns_elevated_script(&params).unwrap();
    assert!(script.contains("$ErrorActionPreference = \"Stop\""));
    assert!(script.contains(
        "Set-DnsClientServerAddress -InterfaceIndex 12 -ServerAddresses @('1.1.1.1','8.8.8.8') -ErrorAction Stop"
    ));

    let reset = build_rede_dns_elevated_script(&RedeDnsApplyParams {
        adapter_index: 3,
        servers: vec![],
    })
    .unwrap();
    assert!(reset.contains(
        "Set-DnsClientServerAddress -InterfaceIndex 3 -ResetServerAddresses -ErrorAction Stop"
    ));

    assert!(build_rede_dns_elevated_script(&RedeDnsApplyParams {
        adapter_index: 1,
        servers: vec!["1.1.1.1'; Calc".to_owned()],
    })
    .is_none());
    assert!(build_rede_dns_elevated_script(&RedeDnsApplyParams {
        adapter_index: 100_001,
        servers: vec!["1.1.1.1".to_owned()],
    })
    .is_none());
    assert!(build_rede_dns_elevated_script(&RedeDnsApplyParams {
        adapter_index: 1,
        servers: vec![
            "1.0.0.1".to_owned(),
            "1.0.0.2".to_owned(),
            "1.0.0.3".to_owned(),
            "1.0.0.4".to_owned(),
            "1.0.0.5".to_owned(),
        ],
    })
    .is_none());

    let inner = encode_powershell_script(&script);
    let launcher = build_rede_dns_launcher(&inner);
    assert!(launcher
        .contains("Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden"));
    assert!(launcher.contains(&format!("'-EncodedCommand','{inner}'")));
    assert!(launcher.contains("NativeErrorCode -eq 1223"));
    assert!(launcher.contains("exit $p.ExitCode"));
    assert!(check_rede_dns_launcher_length(&launcher).is_none());
    let grande = "x".repeat(REDE_DNS_MAX_LAUNCHER_LENGTH + 1);
    assert!(check_rede_dns_launcher_length(&grande)
        .unwrap()
        .contains("longo demais"));
}

#[test]
fn consulta_dns_bruta_monta_pacote_e_valida_resposta() {
    let query = build_dns_query(0x1234, "example.com").unwrap();
    assert_eq!(&query[0..2], &[0x12, 0x34]);
    assert_eq!(&query[2..4], &[0x01, 0x00]);
    assert_eq!(&query[4..6], &[0x00, 0x01]);
    assert_eq!(&query[12..], b"\x07example\x03com\x00\x00\x01\x00\x01");
    assert!(build_dns_query(1, "").is_none());
    assert!(build_dns_query(1, "a..b").is_none());
    assert!(build_dns_query(1, &format!("{}.com", "a".repeat(64))).is_none());
    assert!(build_dns_query(1, &vec!["a"; 130].join(".")).is_none());

    let resposta = [0x12, 0x34, 0x81, 0x80, 0x00, 0x01, 0x00, 0x01, 0, 0, 0, 0];
    assert!(dns_response_ok(0x1234, &resposta));
    assert!(!dns_response_ok(0x1235, &resposta), "id diferente");
    assert!(!dns_response_ok(0x1234, &resposta[..11]), "curto demais");
    let mut sem_resposta = resposta;
    sem_resposta[2] = 0x01;
    assert!(!dns_response_ok(0x1234, &sem_resposta));
    let mut nxdomain = resposta;
    nxdomain[3] = 0x83;
    assert!(!dns_response_ok(0x1234, &nxdomain));
    let mut sem_answers = resposta;
    sem_answers[7] = 0;
    assert!(!dns_response_ok(0x1234, &sem_answers));
}

#[test]
fn plataforma_real_nao_executa_rede_ou_powershell_em_entradas_invalidas() {
    let platform = SystemRedeDnsPlatform;
    assert_eq!(platform.is_supported(), cfg!(windows));
    assert_eq!(platform.measure_gateway("inválido"), None);
    assert_eq!(platform.tcp_probe("host inválido", 443, 10), None);
    assert_eq!(platform.dns_probe(&[], "example.com", 10), None);
    assert_eq!(
        platform.dns_probe(&["inválido".to_owned()], "example.com", 10),
        None
    );
    let huge_script = "x".repeat(REDE_DNS_MAX_LAUNCHER_LENGTH);
    let error = platform.run_elevated(&huge_script).unwrap_err();
    assert!(error.contains("longo demais"));
}

// ── Persistência do backup ───────────────────────────────────────────────

#[test]
fn store_do_backup_grava_le_limpa_e_tolera_corrupcao() {
    let dir = temp_dir();
    let path = dir.join(REDE_DNS_STORE_FILE);
    let store = RedeDnsBackupStore::at(Some(path.clone()));
    assert_eq!(store.backup(), None);

    let backup = RedeDnsBackup {
        adapter_index: 7,
        adapter_alias: "Wi-Fi".to_owned(),
        servers: vec!["8.8.8.8".to_owned()],
        at: "2026-12-18T12:00:00.000Z".to_owned(),
    };
    store.set_backup(Some(backup.clone())).unwrap();
    assert_eq!(store.backup(), Some(backup.clone()));
    let raw = fs::read_to_string(&path).unwrap();
    assert!(raw.contains("\"adapterIndex\": 7"));
    assert!(raw.contains("\"servers\""));

    let reaberto = RedeDnsBackupStore::at(Some(path.clone()));
    assert_eq!(reaberto.backup(), Some(backup));

    store.set_backup(None).unwrap();
    assert_eq!(store.backup(), None);
    assert!(fs::read_to_string(&path)
        .unwrap()
        .contains("\"backup\": null"));
    assert_eq!(RedeDnsBackupStore::at(Some(path.clone())).backup(), None);

    fs::write(&path, "{lixo").unwrap();
    assert_eq!(RedeDnsBackupStore::at(Some(path.clone())).backup(), None);
    fs::write(
        &path,
        "{\"backup\":{\"adapterIndex\":7,\"servers\":[\"x\"],\"at\":\"2026-12-18T12:00:00Z\"}}",
    )
    .unwrap();
    assert_eq!(RedeDnsBackupStore::at(Some(path)).backup(), None);
    let _ = fs::remove_dir_all(&dir);
}

// ── Status ───────────────────────────────────────────────────────────────

#[test]
fn status_sucesso_sem_suporte_e_falha_de_leitura() {
    let fake = Arc::new(FakePlatform::new());
    fake.push_read(Some(leitura(
        vec![adapter(3, "Wi-Fi", "Intel", &["1.1.1.1"], false)],
        vec![],
    )));
    let state = state_with(fake.clone());
    let status = state.status();
    assert!(status.supported);
    assert!(status.at.is_some());
    assert_eq!(status.adapters.len(), 1);
    assert_eq!(status.backup, None);
    assert_eq!(status.error, None);
    let value = serde_json::to_value(&status).unwrap();
    assert_eq!(value["adapters"][0]["virtual"], json!(false));
    assert_eq!(value["backup"], Value::Null);
    assert!(value.get("error").is_none());

    fake.supported.store(false, Ordering::SeqCst);
    let status = state.status();
    assert!(!status.supported);
    assert!(status.adapters.is_empty());
    assert!(status.at.is_none());

    let fake = Arc::new(FakePlatform::new());
    fake.push_read(None);
    let state = state_with(fake);
    let status = state.status();
    assert!(status.supported);
    assert_eq!(
        status.error.as_deref(),
        Some("Não foi possível ler os adaptadores de rede agora.")
    );
    assert!(status.at.is_none());
}

// ── Teste de conexão ─────────────────────────────────────────────────────

#[test]
fn teste_completo_retorna_gateway_internet_e_ranking() {
    let fake = Arc::new(FakePlatform::new());
    fake.push_read(Some(leitura(
        vec![
            adapter(9, "ZeroTier One", "", &[], true),
            adapter(7, "Wi-Fi", "Intel", &["9.9.9.9"], false),
            adapter(4, "Ethernet", "Realtek", &["8.8.8.8"], false),
        ],
        vec![
            route(9, "10.0.0.1", 1),
            route(7, "192.168.1.1", 25),
            route(4, "192.168.0.1", 10),
        ],
    )));
    *fake.gateway.lock().unwrap() = Some(RedeDnsGateway {
        endereco: "192.168.0.1".to_owned(),
        latencia_ms: Some(4.2),
        perda_percent: Some(0.0),
        jitter_ms: Some(1.1),
    });
    *fake.tcp_default.lock().unwrap() = Some(30);
    *fake.dns_default.lock().unwrap() = Some(18);
    let state = state_with(fake.clone());

    let teste = state.test_connection();
    assert!(teste.supported);
    assert!(teste.at.is_some());
    assert_eq!(teste.adapters.len(), 3);
    assert_eq!(teste.principal, Some(4));
    assert_eq!(teste.error, None);
    let conexao = teste.conexao.clone().unwrap();
    assert_eq!(conexao.gateway.unwrap().endereco, "192.168.0.1");
    assert_eq!(conexao.internet.latencia_ms, Some(30.0));
    assert_eq!(conexao.internet.perda_percent, Some(0.0));
    assert_eq!(conexao.internet.amostras, 4);
    let dns = conexao.dns.unwrap();
    assert_eq!(dns.provedor, "Cloudflare");
    assert_eq!(dns.mediana_ms, Some(18.0));
    assert_eq!(dns.sucesso, 1.0);
    assert_eq!(dns.consultas, 9);
    assert_eq!(teste.melhor.as_deref(), Some("cloudflare"));
    // 4 fixos + DNS atual do adaptador principal (8.8.8.8).
    assert_eq!(teste.ranking.len(), 5);
    assert!(teste.ranking.iter().any(|item| item.id == "atual"));
    let value = serde_json::to_value(&teste).unwrap();
    assert!(value.get("error").is_none());
    assert_eq!(value["conexao"]["gateway"]["latenciaMs"], json!(4.2));
}

#[test]
fn teste_com_adaptador_sem_dns_nao_adiciona_candidato_atual() {
    let fake = Arc::new(FakePlatform::new());
    fake.push_read(Some(leitura(
        vec![adapter(2, "Ethernet", "", &[], false)],
        vec![],
    )));
    *fake.gateway.lock().unwrap() = None;
    fake.tcp_results
        .lock()
        .unwrap()
        .extend([Some(10), None, Some(20), None]);
    *fake.dns_default.lock().unwrap() = None;
    let state = state_with(fake);

    let teste = state.test_connection();
    assert_eq!(teste.principal, Some(2));
    let conexao = teste.conexao.clone().unwrap();
    assert!(conexao.gateway.is_none());
    assert_eq!(conexao.internet.amostras, 4);
    assert_eq!(conexao.internet.perda_percent, Some(50.0));
    assert_eq!(conexao.internet.latencia_ms, Some(15.0));
    assert!(conexao.dns.is_none());
    assert_eq!(teste.ranking.len(), 4);
    assert_eq!(teste.melhor, None);
}

#[test]
fn teste_sem_leitura_sem_adaptador_fisico_e_timeout() {
    let fake = Arc::new(FakePlatform::new());
    fake.push_read(None);
    let state = state_with(fake);
    let teste = state.test_connection();
    assert_eq!(
        teste.error.as_deref(),
        Some("Não foi possível ler os adaptadores de rede agora.")
    );
    assert!(teste.at.is_none());

    let fake = Arc::new(FakePlatform::new());
    fake.push_read(Some(leitura(
        vec![adapter(1, "ZeroTier", "", &[], true)],
        vec![],
    )));
    let state = state_with(fake);
    let teste = state.test_connection();
    assert_eq!(
        teste.error.as_deref(),
        Some("Nenhum adaptador de rede físico foi encontrado.")
    );
    assert!(teste.at.is_some());
    assert_eq!(teste.principal, None);
    assert_eq!(teste.adapters.len(), 1);

    let fake = Arc::new(FakePlatform::new());
    fake.push_read(Some(leitura(
        vec![adapter(1, "Ethernet", "", &[], false)],
        vec![],
    )));
    *fake.dns_delay_ms.lock().unwrap() = 2;
    let state = state_with(fake);
    let teste = state.test_connection_with_timeout(0);
    assert!(teste.supported);
    assert!(teste.at.is_none());
    assert!(teste.error.as_deref().unwrap().contains("foi interrompido"));

    let fake = Arc::new(FakePlatform::new());
    fake.supported.store(false, Ordering::SeqCst);
    let state = state_with(fake);
    let teste = state.test_connection();
    assert!(!teste.supported);
    assert_eq!(teste.error, None);
    assert!(teste.ranking.is_empty());
}

// ── Aplicar ──────────────────────────────────────────────────────────────

fn params(adapter_index: u32, servers: &[&str]) -> RedeDnsApplyParams {
    RedeDnsApplyParams {
        adapter_index,
        servers: servers.iter().map(|value| (*value).to_owned()).collect(),
    }
}

#[test]
fn aplicar_sucesso_grava_backup_scripts_e_confirma_dns() {
    let fake = Arc::new(FakePlatform::new());
    let inicial = leitura(
        vec![
            adapter(9, "ZeroTier", "", &[], true),
            adapter(7, "Wi-Fi", "Intel", &["8.8.8.8", "1.1.1.1"], false),
        ],
        vec![],
    );
    let depois = leitura(
        vec![adapter(7, "Wi-Fi", "Intel", &["1.0.0.1", "1.1.1.1"], false)],
        vec![],
    );
    fake.push_read(Some(inicial));
    fake.push_read(Some(depois));
    let state = state_with(fake.clone());

    let resultado = state.aplicar(&params(7, &["1.1.1.1", "1.0.0.1", "1.1.1.1"]));
    assert!(resultado.success);
    assert_eq!(resultado.error, None);
    assert_eq!(
        resultado.servers,
        Some(vec!["1.1.1.1".to_owned(), "1.0.0.1".to_owned()])
    );
    assert!(resultado.at.is_some());
    let backup = resultado.backup.clone().unwrap().unwrap();
    assert_eq!(backup.adapter_index, 7);
    assert_eq!(backup.adapter_alias, "Wi-Fi");
    assert_eq!(backup.servers, vec!["8.8.8.8", "1.1.1.1"]);
    assert_eq!(state.status().backup, Some(backup));

    let scripts = fake.scripts();
    assert_eq!(scripts.len(), 1);
    assert!(scripts[0].contains("-InterfaceIndex 7 -ServerAddresses @('1.1.1.1','1.0.0.1')"));

    let value = serde_json::to_value(&resultado).unwrap();
    assert_eq!(value["success"], json!(true));
    assert_eq!(value["backup"]["adapterIndex"], json!(7));
    assert_eq!(value["servers"], json!(["1.1.1.1", "1.0.0.1"]));
    assert!(value.get("error").is_none());
}

#[test]
fn aplicar_recusa_plataforma_parametros_leitura_adaptador_e_virtual() {
    let sem_suporte = Arc::new(FakePlatform::new());
    sem_suporte.supported.store(false, Ordering::SeqCst);
    let state = state_with(sem_suporte);
    let resultado = state.aplicar(&params(7, &["1.1.1.1"]));
    assert!(!resultado.success);
    assert_eq!(
        resultado.error.as_deref(),
        Some("A alteração de DNS só está disponível no Windows.")
    );

    let fake = Arc::new(FakePlatform::new());
    let state = state_with(fake.clone());
    for invalido in [
        params(7, &[]),
        params(7, &["inválido"]),
        params(7, &["1.1.1.1", "1.1.1.2", "1.1.1.3", "1.1.1.4", "1.1.1.5"]),
        params(100_001, &["1.1.1.1"]),
    ] {
        let resultado = state.aplicar(&invalido);
        assert_eq!(
            resultado.error.as_deref(),
            Some("Parâmetros inválidos para alterar o DNS.")
        );
    }
    assert!(fake.scripts().is_empty());

    let fake = Arc::new(FakePlatform::new());
    fake.push_read(None);
    let state = state_with(fake);
    let resultado = state.aplicar(&params(7, &["1.1.1.1"]));
    assert_eq!(
        resultado.error.as_deref(),
        Some("Não foi possível ler os adaptadores de rede agora.")
    );

    let fake = Arc::new(FakePlatform::new());
    fake.push_read(Some(leitura(
        vec![adapter(3, "Ethernet", "", &[], false)],
        vec![],
    )));
    let state = state_with(fake);
    let resultado = state.aplicar(&params(7, &["1.1.1.1"]));
    assert_eq!(
        resultado.error.as_deref(),
        Some("O adaptador escolhido não existe mais.")
    );

    let fake = Arc::new(FakePlatform::new());
    fake.push_read(Some(leitura(
        vec![adapter(5, "ZeroTier One", "VPN", &[], true)],
        vec![],
    )));
    let state = state_with(fake.clone());
    let resultado = state.aplicar(&params(5, &["1.1.1.1"]));
    assert!(resultado
        .error
        .as_deref()
        .unwrap()
        .contains("nunca recebe alteração de DNS"));
    assert!(fake.scripts().is_empty());
}

#[test]
fn aplicar_falha_na_elevacao_limpa_backup_e_confirmacao_invalida_mantem() {
    // Falha (por exemplo, UAC cancelado) limpa o backup gravado.
    let fake = Arc::new(FakePlatform::new());
    fake.push_read(Some(leitura(
        vec![adapter(7, "Wi-Fi", "", &["8.8.8.8"], false)],
        vec![],
    )));
    fake.push_elevated(Err(
        "A permissão de administrador (UAC) foi cancelada.".to_owned()
    ));
    let state = state_with(fake.clone());
    let resultado = state.aplicar(&params(7, &["1.1.1.1"]));
    assert!(!resultado.success);
    assert_eq!(
        resultado.error.as_deref(),
        Some("A permissão de administrador (UAC) foi cancelada.")
    );
    assert_eq!(resultado.backup, None);
    assert_eq!(state.status().backup, None);

    // Releitura falha depois de aplicar: mantém backup e orienta Desfazer.
    let fake = Arc::new(FakePlatform::new());
    fake.push_read(Some(leitura(
        vec![adapter(7, "Wi-Fi", "", &["8.8.8.8"], false)],
        vec![],
    )));
    fake.push_read(None);
    let state = state_with(fake);
    let resultado = state.aplicar(&params(7, &["1.1.1.1"]));
    assert!(!resultado.success);
    assert!(resultado
        .error
        .as_deref()
        .unwrap()
        .contains("não foi possível reler"));
    assert!(resultado.backup.unwrap().is_some());
    assert!(state.status().backup.is_some());

    // Servidores divergentes: mantém backup e explica.
    let fake = Arc::new(FakePlatform::new());
    fake.push_read(Some(leitura(
        vec![adapter(7, "Wi-Fi", "", &["8.8.8.8"], false)],
        vec![],
    )));
    fake.push_read(Some(leitura(
        vec![adapter(7, "Wi-Fi", "", &["9.9.9.9"], false)],
        vec![],
    )));
    let state = state_with(fake);
    let resultado = state.aplicar(&params(7, &["1.1.1.1"]));
    assert!(!resultado.success);
    assert!(resultado
        .error
        .as_deref()
        .unwrap()
        .contains("não confirmou os servidores"));
    assert!(resultado.backup.unwrap().is_some());

    // Adaptador sumiu na releitura.
    let fake = Arc::new(FakePlatform::new());
    fake.push_read(Some(leitura(
        vec![adapter(7, "Wi-Fi", "", &["8.8.8.8"], false)],
        vec![],
    )));
    fake.push_read(Some(leitura(vec![], vec![])));
    let state = state_with(fake);
    let resultado = state.aplicar(&params(7, &["1.1.1.1"]));
    assert!(!resultado.success);
    assert!(resultado.backup.unwrap().is_some());
}

#[test]
fn aplicar_e_desfazer_recusam_reentrancia() {
    let fake = Arc::new(FakePlatform::new());
    fake.push_read(Some(leitura(
        vec![adapter(7, "Wi-Fi", "", &["8.8.8.8"], false)],
        vec![],
    )));
    let state = state_with(fake);
    let guard = state.begin_operation(RedeDnsOperacao::Apply).unwrap();
    let resultado = state.aplicar(&params(7, &["1.1.1.1"]));
    assert_eq!(
        resultado.error.as_deref(),
        Some("Já existe uma alteração de DNS em andamento.")
    );
    assert!(state.begin_operation(RedeDnsOperacao::Undo).is_err());
    assert!(state.begin_operation(RedeDnsOperacao::Apply).is_err());
    drop(guard);
    let undo_guard = state.begin_operation(RedeDnsOperacao::Undo).unwrap();
    assert!(state.begin_operation(RedeDnsOperacao::Apply).is_err());
    drop(undo_guard);
    // O backup nem chegou a ser gravado no caso bloqueado.
    assert_eq!(state.status().backup, None);
}

// ── Desfazer ─────────────────────────────────────────────────────────────

#[test]
fn desfazer_sem_backup_invalido_e_sem_suporte() {
    let fake = Arc::new(FakePlatform::new());
    let state = state_with(fake);
    let resultado = state.desfazer();
    assert_eq!(
        resultado.error.as_deref(),
        Some("Não há alteração de DNS para desfazer.")
    );

    let sem_suporte = Arc::new(FakePlatform::new());
    sem_suporte.supported.store(false, Ordering::SeqCst);
    let state = state_with(sem_suporte);
    let resultado = state.desfazer();
    assert_eq!(
        resultado.error.as_deref(),
        Some("A alteração de DNS só está disponível no Windows.")
    );

    let fake = Arc::new(FakePlatform::new());
    let state = RedeDnsState::with_platform(fake, RedeDnsBackupStore::in_memory());
    state
        .store
        .set_backup(Some(RedeDnsBackup {
            adapter_index: 7,
            adapter_alias: "Wi-Fi".to_owned(),
            servers: vec!["inválido".to_owned()],
            at: "2026-12-18T12:00:00.000Z".to_owned(),
        }))
        .unwrap();
    let resultado = state.desfazer();
    assert_eq!(
        resultado.error.as_deref(),
        Some("O backup de DNS salvo está inválido.")
    );
}

#[test]
fn desfazer_restaura_confirma_e_limpa_backup() {
    let fake = Arc::new(FakePlatform::new());
    fake.push_read(Some(leitura(
        vec![adapter(7, "Wi-Fi", "", &["8.8.8.8"], false)],
        vec![],
    )));
    let state = state_with(fake.clone());
    state
        .store
        .set_backup(Some(RedeDnsBackup {
            adapter_index: 7,
            adapter_alias: "Wi-Fi".to_owned(),
            servers: vec!["8.8.8.8".to_owned()],
            at: "2026-12-18T12:00:00.000Z".to_owned(),
        }))
        .unwrap();

    let resultado = state.desfazer();
    assert!(resultado.success);
    assert_eq!(resultado.error, None);
    assert_eq!(resultado.backup, Some(None));
    assert_eq!(resultado.servers, Some(vec!["8.8.8.8".to_owned()]));
    assert!(resultado.at.is_some());
    assert_eq!(state.status().backup, None);
    let scripts = fake.scripts();
    assert_eq!(scripts.len(), 1);
    assert!(scripts[0].contains("-ServerAddresses @('8.8.8.8')"));
    let value = serde_json::to_value(&resultado).unwrap();
    assert_eq!(value["backup"], Value::Null);
    assert_eq!(value["success"], json!(true));

    // Backup com lista vazia restaura automático sem reler o adaptador.
    let fake = Arc::new(FakePlatform::new());
    let state = state_with(fake.clone());
    state
        .store
        .set_backup(Some(RedeDnsBackup {
            adapter_index: 2,
            adapter_alias: "Ethernet".to_owned(),
            servers: vec![],
            at: "2026-12-18T12:00:00.000Z".to_owned(),
        }))
        .unwrap();
    let resultado = state.desfazer();
    assert!(resultado.success);
    assert_eq!(resultado.servers, Some(vec![]));
    assert_eq!(state.status().backup, None);
    assert!(fake.scripts()[0].contains("-ResetServerAddresses"));
}

#[test]
fn desfazer_falhas_mantem_backup() {
    let fake = Arc::new(FakePlatform::new());
    fake.push_elevated(Err("Falha elevada.".to_owned()));
    let state = state_with(fake);
    let backup = RedeDnsBackup {
        adapter_index: 7,
        adapter_alias: "Wi-Fi".to_owned(),
        servers: vec!["8.8.8.8".to_owned()],
        at: "2026-12-18T12:00:00.000Z".to_owned(),
    };
    state.store.set_backup(Some(backup.clone())).unwrap();
    let resultado = state.desfazer();
    assert!(!resultado.success);
    assert_eq!(resultado.error.as_deref(), Some("Falha elevada."));
    assert_eq!(resultado.backup, Some(Some(backup.clone())));
    assert_eq!(state.status().backup, Some(backup.clone()));

    let fake = Arc::new(FakePlatform::new());
    fake.push_read(Some(leitura(
        vec![adapter(7, "Wi-Fi", "", &["1.2.3.4"], false)],
        vec![],
    )));
    let state = state_with(fake);
    state.store.set_backup(Some(backup.clone())).unwrap();
    let resultado = state.desfazer();
    assert!(!resultado.success);
    assert!(resultado
        .error
        .as_deref()
        .unwrap()
        .contains("não confirmou a restauração"));
    assert_eq!(state.status().backup, Some(backup.clone()));

    let fake = Arc::new(FakePlatform::new());
    fake.push_read(None);
    let state = state_with(fake);
    state.store.set_backup(Some(backup.clone())).unwrap();
    let resultado = state.desfazer();
    assert!(!resultado.success);
    assert!(resultado
        .error
        .as_deref()
        .unwrap()
        .contains("não confirmou a restauração"));
    assert_eq!(state.status().backup, Some(backup));
}

#[test]
fn desfazer_sucesso_avisa_quando_backup_nao_pode_ser_limpo() {
    let dir = temp_dir();
    let path = dir.join(REDE_DNS_STORE_FILE);
    let backup = RedeDnsBackup {
        adapter_index: 2,
        adapter_alias: "Ethernet".to_owned(),
        servers: vec![],
        at: "2026-12-18T12:00:00.000Z".to_owned(),
    };
    let fake = Arc::new(FakePlatform::new());
    let store = RedeDnsBackupStore::at(Some(path.clone()));
    store.set_backup(Some(backup.clone())).unwrap();
    let state = RedeDnsState::with_platform(fake, store);
    // Transforma o destino em diretório para a gravação falhar no rename.
    fs::remove_file(&path).unwrap();
    fs::create_dir_all(&path).unwrap();
    let resultado = state.desfazer();
    assert!(resultado.success);
    assert_eq!(
        resultado.error.as_deref(),
        Some("O DNS foi restaurado, mas não foi possível limpar o backup salvo.")
    );
    assert_eq!(resultado.backup, Some(Some(backup.clone())));
    assert_eq!(resultado.servers, Some(vec![]));
    assert_eq!(resultado.at, None);
    assert_eq!(state.store.backup(), Some(backup));
    let _ = fs::remove_dir_all(&dir);
}
