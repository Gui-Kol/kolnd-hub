use super::*;
use serde_json::json;

#[test]
fn export_diagnostic_copia_relatorio_e_responde_sucesso() {
    let copied = std::cell::RefCell::new(String::new());
    let result = export_diagnostic_with(
        || "relatório de teste".to_owned(),
        |report| {
            *copied.borrow_mut() = report.to_owned();
            Ok(())
        },
    );
    assert!(result.success);
    assert!(result.error.is_none());
    assert_eq!(copied.into_inner(), "relatório de teste");
}

#[test]
fn export_diagnostic_falha_do_clipboard_vira_erro_fixo() {
    let result = export_diagnostic_with(|| "conteúdo confidencial".to_owned(), |_| Err(()));
    assert!(!result.success);
    assert_eq!(result.error.as_deref(), Some(MSG_CLIPBOARD_FAILED));
}

#[test]
fn resultado_serializa_apenas_campos_esperados() {
    let ok = DiagnosticExportResult::ok();
    assert_eq!(
        serde_json::to_value(&ok).unwrap(),
        json!({ "success": true })
    );
    let failed = DiagnosticExportResult::failed("erro");
    assert_eq!(
        serde_json::to_value(&failed).unwrap(),
        json!({ "success": false, "error": "erro" })
    );
}

#[test]
fn clipboard_utf16_termina_em_nulo() {
    let units = clipboard_utf16("ação");
    assert_eq!(units.last(), Some(&0));
    assert_eq!(units.len(), "ação".encode_utf16().count() + 1);
}
