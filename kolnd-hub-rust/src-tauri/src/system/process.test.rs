use super::*;

#[cfg(windows)]
#[test]
fn executa_comando_simples_e_captura_saida() {
    let output = run_process_str("cmd", &["/C", "echo ola-mundo"], 5_000);
    assert!(!output.timed_out);
    assert!(!output.spawn_error);
    assert_eq!(output.code, Some(0));
    assert!(output.stdout.contains("ola-mundo"));
    assert!(output.success());
    assert!(output.combined().contains("ola-mundo"));
}

#[cfg(windows)]
#[test]
fn devolve_codigo_de_saida_nao_zero() {
    let output = run_process_str("cmd", &["/C", "exit 3"], 5_000);
    assert_eq!(output.code, Some(3));
    assert!(!output.success());
}

#[cfg(windows)]
#[test]
fn mata_processo_no_timeout() {
    let output = run_process_str("cmd", &["/C", "ping -n 6 127.0.0.1 >nul"], 250);
    assert!(output.timed_out);
    assert_eq!(output.code, None);
    assert!(!output.success());
}

use std::sync::atomic::AtomicBool;
use std::sync::Arc;

#[cfg(windows)]
#[test]
fn cancelamento_interrompe_processo() {
    let cancel = Arc::new(AtomicBool::new(true));
    let output = run_process_cancellable(
        "cmd",
        &["/C".to_owned(), "ping -n 6 127.0.0.1 >nul".to_owned()],
        5_000,
        &cancel,
    );
    assert!(output.cancelled);
    assert!(!output.timed_out);
    assert_eq!(output.code, None);
    assert!(!output.success());
}

#[test]
fn decode_process_output_preserva_utf8_e_decodifica_oem() {
    assert_eq!(decode_process_output("Ação".as_bytes()), "Ação");
    assert_eq!(decode_process_output(&[]), "");
    #[cfg(windows)]
    {
        // CP850: "Desempenho Mximo" com 0xA0 = á.
        let raw = b"Desempenho M\xA0ximo";
        assert_eq!(decode_process_output(raw), "Desempenho Máximo");
    }
}

#[test]
fn executavel_inexistente_vira_spawn_error() {
    let output = run_process_str("kolnd-executavel-que-nao-existe-xyz", &[], 500);
    assert!(output.spawn_error);
    assert!(output.code.is_none());
    assert!(!output.success());
    assert!(!output.stderr.is_empty());
}
