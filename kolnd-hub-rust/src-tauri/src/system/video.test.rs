use super::*;
use serde_json::json;

#[test]
fn escala_por_dpi_usa_degraus_conhecidos() {
    assert_eq!(scale_percent_from_dpi(96), Some(100));
    assert_eq!(scale_percent_from_dpi(120), Some(125));
    assert_eq!(scale_percent_from_dpi(144), Some(150));
    assert_eq!(scale_percent_from_dpi(192), Some(200));
    assert_eq!(scale_percent_from_dpi(216), Some(225));
    assert_eq!(scale_percent_from_dpi(0), None);
    assert_eq!(scale_percent_from_dpi(10_000), None);
    assert_eq!(scale_percent_from_dpi(310), None);
}

#[test]
fn build_video_info_le_adaptadores_e_escala() {
    let raw = json!({
        "appliedDpi": 144,
        "displays": [
            { "name": "NVIDIA GeForce", "width": 1920, "height": 1080, "refresh": 165 },
            { "name": "  ", "width": "2560", "height": 1440, "refresh": 60 },
            { "name": "Sem Modo", "width": null, "height": 0, "refresh": 0 },
            "lixo"
        ]
    });
    let info = build_video_info(&raw);
    assert_eq!(info.scale_percent, Some(150));
    assert_eq!(info.displays.len(), 3);
    assert_eq!(info.displays[0].id, "display-1");
    assert!(info.displays[0].primary);
    assert_eq!(info.displays[0].width, Some(1920));
    assert_eq!(info.displays[0].height, Some(1080));
    assert_eq!(info.displays[0].refresh_hz, Some(165));
    assert_eq!(info.displays[1].name, "Adaptador 2");
    assert_eq!(info.displays[1].width, Some(2560));
    assert!(!info.displays[1].primary);
    assert_eq!(info.displays[2].width, None);
    assert_eq!(info.displays[2].refresh_hz, None);
}

#[test]
fn build_video_info_tolera_objeto_unico_e_nulo() {
    let single = json!({ "displays": { "name": "Unico", "width": 800, "height": 600, "refresh": 60 }, "appliedDpi": "lixo" });
    let info = build_video_info(&single);
    assert_eq!(info.displays.len(), 1);
    assert_eq!(info.scale_percent, None);
    assert!(build_video_info(&json!({})).displays.is_empty());
}

#[test]
fn parse_power_scheme_linha_real_do_powercfg() {
    let line = "Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Equilibrado)";
    let scheme = parse_power_scheme_line(line).unwrap();
    assert_eq!(scheme.id, "381b4222-f694-41f0-9685-ff5bb260df2e");
    assert_eq!(scheme.name, "Equilibrado");
    assert!(parse_power_scheme_line("   ").is_none());
    assert!(parse_power_scheme_line("Power Scheme GUID: xyz").is_none());
}

#[test]
fn parse_power_scheme_aceita_saida_pt_br_real_do_powercfg() {
    let list = "Esquemas de Energia Existentes (* Ativos)\r\n-----------------------------------\r\nGUID do Esquema de Energia: 381b4222-f694-41f0-9685-ff5bb260df2e  (Equilibrado)\r\nGUID do Esquema de Energia: 9d574d07-f10d-4d87-9293-c4bb8c67f933  (Desempenho Máximo) *\r\n";
    let schemes = parse_power_schemes(list);
    assert_eq!(schemes.len(), 2);
    assert_eq!(schemes[0].id, "381b4222-f694-41f0-9685-ff5bb260df2e");
    assert_eq!(schemes[0].name, "Equilibrado");
    assert_eq!(schemes[1].name, "Desempenho Máximo");
    let active = parse_active_scheme(
        "GUID do Esquema de Energia: 9d574d07-f10d-4d87-9293-c4bb8c67f933  (Desempenho Máximo) *",
    )
    .unwrap();
    assert_eq!(active.id, "9d574d07-f10d-4d87-9293-c4bb8c67f933");
    assert_eq!(active.name, "Desempenho Máximo");
    assert!(parse_active_scheme("GUID do Esquema de Energia: (sem guid)").is_none());
}

#[test]
fn guid_de_plano_e_payload_validados() {
    assert!(is_valid_power_guid("381b4222-f694-41f0-9685-ff5bb260df2e"));
    assert!(is_valid_power_guid("381B4222-F694-41F0-9685-FF5BB260DF2E"));
    assert!(!is_valid_power_guid("381b4222f69441f09685ff5bb260df2e"));
    assert!(!is_valid_power_guid("381b4222-f694-41f0-9685-ff5bb260df2z"));
    assert!(!is_valid_power_guid("381b4222_f694-41f0-9685-ff5bb260df2e"));
    assert!(!is_valid_power_guid(""));
    let parsed = validate_power_plan_payload(&json!({
        "id": "381b4222-f694-41f0-9685-ff5bb260df2e"
    }))
    .unwrap();
    assert_eq!(parsed, "381b4222-f694-41f0-9685-ff5bb260df2e");
    assert!(validate_power_plan_payload(&json!({ "id": "calc; del x" })).is_err());
    assert!(validate_power_plan_payload(&json!({ "id": "" })).is_err());
    assert!(validate_power_plan_payload(&json!({ "id": 42 })).is_err());
    assert!(validate_power_plan_payload(
        &json!({ "id": "381b4222-f694-41f0-9685-ff5bb260df2e", "extra": 1 })
    )
    .is_err());
    assert!(validate_power_plan_payload(&json!([])).is_err());
    assert!(set_active_power_scheme("nao-e-guid").is_err());
}

#[test]
fn parse_power_schemes_lista_sem_duplicar_e_ignora_lixo() {
    let text = "\r\nExistentes esquemas de energia:\r\n--------------------------------\r\nPower Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Equilibrado)\r\nPower Scheme GUID: 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c  (Alto desempenho)\r\nlixo\r\nPower Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Equilibrado)\r\n";
    let schemes = parse_power_schemes(text);
    assert_eq!(schemes.len(), 2);
    assert_eq!(schemes[1].name, "Alto desempenho");
    let active = parse_active_scheme(
        "Power Scheme GUID: a1841308-3541-4fab-bc81-f71556f20b4a  (Economia de energia)",
    );
    assert_eq!(active.unwrap().id, "a1841308-3541-4fab-bc81-f71556f20b4a");
}
