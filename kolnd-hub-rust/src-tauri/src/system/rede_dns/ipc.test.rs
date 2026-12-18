//! Testes co-localizados dos comandos IPC de Rede/DNS: validação Task 04 do
//! payload de aplicar, contrato de erro sem eco e execução fora da thread.

use super::*;
use serde_json::json;

#[test]
fn apply_aceita_objeto_estrito_com_index_e_ipv4() {
    let params = validate_apply_payload(Some(&json!({
        "adapterIndex": 7,
        "servers": ["1.1.1.1", "1.1.1.1", "8.8.8.8"]
    })))
    .unwrap();
    assert_eq!(params.adapter_index, 7);
    assert_eq!(params.servers, vec!["1.1.1.1", "8.8.8.8"]);

    let limite = validate_apply_payload(Some(&json!({
        "adapterIndex": 100_000,
        "servers": ["1.1.1.1", "1.1.1.2", "1.1.1.3", "1.1.1.4"]
    })))
    .unwrap();
    assert_eq!(limite.adapter_index, 100_000);
    assert_eq!(limite.servers.len(), 4);

    let zero = validate_apply_payload(Some(&json!({
        "adapterIndex": 0,
        "servers": ["255.255.255.255"]
    })))
    .unwrap();
    assert_eq!(zero.adapter_index, 0);

    // Duplicatas são removidas antes do limite de 4 servidores.
    let duplicados = validate_apply_payload(Some(&json!({
        "adapterIndex": 3,
        "servers": ["1.1.1.1", "1.1.1.1", "1.1.1.1", "1.1.1.1", "1.1.1.1"]
    })))
    .unwrap();
    assert_eq!(duplicados.servers, vec!["1.1.1.1"]);
}

#[test]
fn apply_rejeita_payloads_invalidos_sem_ecoar_valores() {
    let secrets = "SEGREDO-123";
    for invalid in [
        json!(null),
        json!("texto"),
        json!(true),
        json!(1),
        json!([]),
        json!({}),
        json!({ "adapterIndex": 7 }),
        json!({ "servers": ["1.1.1.1"] }),
        json!({ "adapterIndex": 7, "servers": ["1.1.1.1"], "extra": true }),
        json!({ "adapter_index": 7, "servers": ["1.1.1.1"] }),
        json!({ "adapterIndex": "7", "servers": ["1.1.1.1"] }),
        json!({ "adapterIndex": 7.5, "servers": ["1.1.1.1"] }),
        json!({ "adapterIndex": -1, "servers": ["1.1.1.1"] }),
        json!({ "adapterIndex": 100_001, "servers": ["1.1.1.1"] }),
        json!({ "adapterIndex": null, "servers": ["1.1.1.1"] }),
        json!({ "adapterIndex": 7, "servers": "1.1.1.1" }),
        json!({ "adapterIndex": 7, "servers": null }),
        json!({ "adapterIndex": 7, "servers": [] }),
        json!({ "adapterIndex": 7, "servers": ["inválido"] }),
        json!({ "adapterIndex": 7, "servers": [secrets] }),
        json!({ "adapterIndex": 7, "servers": ["1.1.1.1", 2] }),
        json!({ "adapterIndex": 7, "servers": ["1.1.1.1", "1.1.1.2", "1.1.1.3", "1.1.1.4", "1.1.1.5"] }),
        json!({ "adapterIndex": 7, "servers": [format!("1.1.1.1 {secrets}")] }),
    ] {
        let error = validate_apply_payload(Some(&invalid)).unwrap_err();
        let text = error.to_string();
        assert!(!text.is_empty());
        assert!(
            !text.contains(secrets),
            "não pode ecoar o valor cru: {text}"
        );
        assert!(!text.contains("extra"));
    }
    assert!(validate_apply_payload(None).is_err());
}

#[test]
fn apply_rejeita_string_com_espacos_e_prefixo_cidr() {
    for server in [
        " 1.1.1.1",
        "1.1.1.1 ",
        "1.1.1.1/24",
        "1.1.1",
        "1.1.1.1.1",
        "::1",
        "300.1.1.1",
    ] {
        let payload = json!({ "adapterIndex": 7, "servers": [server] });
        let error = validate_apply_payload(Some(&payload)).unwrap_err();
        assert_eq!(error.field, "servers");
    }
}

#[test]
fn blocking_executa_fora_da_thread_chamadora() {
    let caller = std::thread::current().id();
    let worker = tauri::async_runtime::block_on(blocking("rede-dns:test", || {
        Ok(std::thread::current().id())
    }));
    assert!(worker.success);
    assert_ne!(
        worker.data.unwrap(),
        caller,
        "o trabalho de Rede/DNS não pode rodar na thread do handler IPC"
    );
}

#[test]
fn blocking_propaga_erro_estruturado() {
    let response: IpcResponse<()> =
        tauri::async_runtime::block_on(blocking("rede-dns:test", || {
            Err(IpcError::busy("ocupado"))
        }));
    assert!(!response.success);
    let error = response.error.unwrap();
    assert_eq!(error.code, IpcErrorCode::Busy);
    assert_eq!(error.message, "ocupado");
}

#[test]
fn blocking_mantem_executor_async_livre() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    tauri::async_runtime::block_on(async {
        let ticks = Arc::new(AtomicUsize::new(0));
        let ticks_task = Arc::clone(&ticks);
        let ticker = tauri::async_runtime::spawn(async move {
            for _ in 0..10 {
                let _ = tauri::async_runtime::spawn_blocking(|| {
                    std::thread::sleep(Duration::from_millis(2));
                })
                .await;
                ticks_task.fetch_add(1, Ordering::SeqCst);
            }
        });
        let _ = blocking("rede-dns:test", || {
            std::thread::sleep(Duration::from_millis(60));
            Ok(())
        })
        .await;
        assert!(
            ticks.load(Ordering::SeqCst) > 0,
            "o runtime async deve continuar despachando durante o trabalho"
        );
        let _ = ticker.await;
    });
}
