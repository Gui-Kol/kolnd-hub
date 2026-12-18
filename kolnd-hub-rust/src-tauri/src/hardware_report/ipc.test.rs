use super::*;
use crate::hardware_report::{
    HardwareReportBenchmark, HardwareReportBenchmarkEntry, HardwareReportBoard, HardwareReportCpu,
    HardwareReportData, HardwareReportDisks, HardwareReportGpu, HardwareReportHealth,
    HardwareReportHub, HardwareReportRam, BIOS_MOTIVO, HARDWARE_REPORT_NOTICE,
};
use serde_json::json;
use std::cell::{Cell, RefCell};

fn empty_data() -> HardwareReportData {
    HardwareReportData {
        aviso: HARDWARE_REPORT_NOTICE.to_owned(),
        gerado_em: "2026-12-18T12:34:56.789Z".to_owned(),
        hub: HardwareReportHub {
            versao: "1.5.0".to_owned(),
        },
        hw_disponivel: false,
        hw_motivo: Some("indisponível".to_owned()),
        cpu: HardwareReportCpu { modelo: None },
        placa_mae: HardwareReportBoard {
            modelo: None,
            bios: None,
            bios_motivo: Some(BIOS_MOTIVO.to_owned()),
        },
        ram: HardwareReportRam {
            descricao: None,
            instalada_gb: None,
            velocidade_mhz: None,
        },
        gpu: HardwareReportGpu {
            modelo: None,
            vendor: None,
            vram_total_mb: None,
            driver_version: None,
            driver_date: None,
        },
        discos: HardwareReportDisks {
            disponivel: false,
            motivo: Some("indisponível".to_owned()),
            itens: Vec::new(),
        },
        benchmark: HardwareReportBenchmark {
            total: 0,
            ultimas: Vec::<HardwareReportBenchmarkEntry>::new(),
        },
        saude: HardwareReportHealth { windows: None },
    }
}

#[test]
fn formato_invalido_e_rejeitado_sem_eco() {
    assert_eq!(
        validate_export_format(None).unwrap(),
        HardwareReportFormat::Txt
    );
    assert_eq!(
        validate_export_format(Some(&Value::Null)).unwrap(),
        HardwareReportFormat::Txt
    );
    assert_eq!(
        validate_export_format(Some(&json!("json"))).unwrap(),
        HardwareReportFormat::Json
    );
    let error = validate_export_format(Some(&json!("SEGREDO-123"))).unwrap_err();
    assert_eq!(error.field, "format");
    assert!(!error.to_string().contains("SEGREDO-123"));
    assert!(validate_export_format(Some(&json!(1))).is_err());
    assert!(validate_export_format(Some(&json!({ "format": "txt" }))).is_err());
}

#[test]
fn perform_export_sucesso_grava_relatorio_sanitizado() {
    let captured_name = RefCell::new(String::new());
    let captured_format = Cell::new(HardwareReportFormat::Txt);
    let captured_path = RefCell::new(PathBuf::new());
    let captured_content = RefCell::new(String::new());

    let result = perform_export(
        HardwareReportFormat::Json,
        "2026-12-18",
        |default_name, format| {
            *captured_name.borrow_mut() = default_name.to_owned();
            captured_format.set(format);
            Ok(Some(PathBuf::from("C:\\saida\\relatorio.json")))
        },
        || {
            let mut data = empty_data();
            data.cpu.modelo = Some("CPU token=SEGREDO-123".to_owned());
            data
        },
        |path, content| {
            *captured_path.borrow_mut() = path.to_path_buf();
            *captured_content.borrow_mut() = content.to_owned();
            Ok(())
        },
    );

    assert!(result.success);
    assert_eq!(result.path.as_deref(), Some("C:\\saida\\relatorio.json"));
    assert!(result.canceled.is_none());
    assert_eq!(
        *captured_name.borrow(),
        "kolnd-hub-hardware-2026-12-18.json"
    );
    assert_eq!(captured_format.get(), HardwareReportFormat::Json);
    assert_eq!(
        *captured_path.borrow(),
        PathBuf::from("C:\\saida\\relatorio.json")
    );
    let content = captured_content.into_inner();
    assert!(content.contains("\"aviso\""));
    assert!(!content.contains("SEGREDO-123"));
    assert!(content.contains("[redigido]"));
    let parsed: Value = serde_json::from_str(&content).unwrap();
    assert_eq!(parsed["aviso"], HARDWARE_REPORT_NOTICE);
}

#[test]
fn perform_export_cancelado_nao_coleta_nem_grava() {
    let collected = Cell::new(false);
    let wrote = Cell::new(false);
    let result = perform_export(
        HardwareReportFormat::Txt,
        "2026-12-18",
        |default_name, format| {
            assert_eq!(default_name, "kolnd-hub-hardware-2026-12-18.txt");
            assert_eq!(format, HardwareReportFormat::Txt);
            Ok(None)
        },
        || {
            collected.set(true);
            empty_data()
        },
        |_, _| {
            wrote.set(true);
            Ok(())
        },
    );
    assert!(!result.success);
    assert_eq!(result.canceled, Some(true));
    assert!(result.path.is_none());
    assert!(!collected.get());
    assert!(!wrote.get());
}

#[test]
fn perform_export_falha_do_dialogo_ou_da_escrita_vira_erro_fixo() {
    let wrote = Cell::new(false);
    let result = perform_export(
        HardwareReportFormat::Txt,
        "2026-12-18",
        |_, _| Err("C:\\caminho\\secreto".to_owned()),
        empty_data,
        |_, _| {
            wrote.set(true);
            Ok(())
        },
    );
    assert!(!result.success);
    assert_eq!(result.error.as_deref(), Some(MSG_EXPORT_FAILED));
    assert!(result.canceled.is_none());
    assert!(!wrote.get());

    let result = perform_export(
        HardwareReportFormat::Txt,
        "2026-12-18",
        |_, _| Ok(Some(PathBuf::from("C:\\saida\\relatorio.txt"))),
        empty_data,
        |_, _| {
            Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "negado",
            ))
        },
    );
    assert!(!result.success);
    assert_eq!(result.error.as_deref(), Some(MSG_EXPORT_FAILED));
    assert!(result.path.is_none());
}

#[test]
fn resultado_serializa_em_camel_case() {
    let success = HardwareReportExportResult::succeeded("C:\\a.txt".to_owned());
    assert_eq!(
        serde_json::to_value(&success).unwrap(),
        json!({ "success": true, "path": "C:\\a.txt" })
    );
    assert_eq!(
        serde_json::to_value(HardwareReportExportResult::canceled()).unwrap(),
        json!({ "success": false, "canceled": true })
    );
    assert_eq!(
        serde_json::to_value(HardwareReportExportResult::failed("erro")).unwrap(),
        json!({ "success": false, "error": "erro" })
    );
}
