use super::*;
use serde_json::json;

#[test]
fn build_network_info_le_adaptadores_e_dns() {
    let raw = json!({
        "adapters": [
            {
                "name": "Wi-Fi",
                "dhcp": true,
                "dns": ["1.1.1.1", "8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "lixo"]
            },
            {
                "name": "",
                "dhcp": false,
                "dns": ["10.0.0.1"]
            }
        ]
    });
    let info = build_network_info(&raw);
    assert_eq!(info.adapters.len(), 2);
    assert_eq!(info.adapters[0].id, "adapter-1");
    assert_eq!(info.adapters[0].name, "Wi-Fi");
    assert!(info.adapters[0].dhcp_enabled);
    assert_eq!(
        info.adapters[0].dns_servers,
        vec!["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"]
    );
    assert_eq!(info.adapters[1].name, "Adaptador 2");
    assert!(!info.adapters[1].dhcp_enabled);
    assert_eq!(info.adapters[1].dns_servers, vec!["10.0.0.1"]);
}

#[test]
fn build_network_info_tolera_objeto_unico_e_lixo() {
    let single = json!({ "adapters": { "name": "Ethernet", "dns": "9.9.9.9" } });
    let info = build_network_info(&single);
    assert_eq!(info.adapters.len(), 1);
    assert_eq!(info.adapters[0].dns_servers, vec!["9.9.9.9"]);
    assert!(build_network_info(&json!({})).adapters.is_empty());
    assert!(build_network_info(&json!("lixo")).adapters.is_empty());
}

#[test]
fn dns_servers_invalidos_sao_descartados() {
    let raw = json!({
        "adapters": [{
            "name": "Placa",
            "dns": ["", "sem-ip", "123", "1.2.3.4; rm -rf", "8.8.4.4", null, 42]
        }]
    });
    let info = build_network_info(&raw);
    assert_eq!(info.adapters[0].dns_servers, vec!["8.8.4.4"]);
}
