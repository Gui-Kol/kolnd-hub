use super::*;
use crate::system::benchmark::BenchmarkEntry;
use crate::system::saude::discos::{
    SaudeDisco, SaudeDiscoNivel, SaudeDiscoTipo, SaudeDiscoValor, SaudeDiscoVolume,
    SaudeDiscosOrigem, SaudeDiscosSnapshot,
};
use crate::system::saude::windows::{
    SaudeWindowsLastResult, SaudeWindowsResultStatus, SaudeWindowsStage,
};
use serde_json::json;

fn valor<T>(valor: Option<T>, motivo: Option<&str>) -> SaudeDiscoValor<T> {
    SaudeDiscoValor {
        valor,
        motivo: motivo.map(str::to_owned),
    }
}

fn fake_snapshot() -> SaudeDiscosSnapshot {
    SaudeDiscosSnapshot {
        supported: true,
        at: Some("2026-12-18T12:00:00.000Z".to_owned()),
        source: SaudeDiscosOrigem::Basic,
        disks: vec![SaudeDisco {
            id: "disk-1".to_owned(),
            nome: "Disco NVMe".to_owned(),
            tipo: SaudeDiscoTipo::Nvme,
            tipo_motivo: None,
            saude: SaudeDiscoNivel::Ok,
            saude_detalhe: Some("ok".to_owned()),
            saude_motivo: None,
            tamanho_bytes: valor(Some(1_000_000_000_000), None),
            desgaste: valor(Some(12.5), None),
            horas_ligado: valor(None, Some("Requer administrador")),
            temperatura_c: valor(None, Some("Requer administrador")),
            erros_leitura: valor(Some(0), None),
            erros_escrita: valor(Some(0), None),
            volumes: vec![SaudeDiscoVolume {
                letra: Some("C:".to_owned()),
                rotulo: Some("Nome Pessoal do Volume".to_owned()),
                sistema_arquivos: Some("NTFS".to_owned()),
                tamanho_bytes: valor(Some(1_000_000_000_000), None),
                livre_bytes: valor(Some(425_000_000_000), None),
                livre_percent: valor(Some(42.5), None),
                tipo_unidade: Some("Fixo".to_owned()),
            }],
        }],
        volumes_sem_disco: None,
        error: None,
    }
}

fn fake_hardware() -> HardwareInfo {
    HardwareInfo {
        cpu_name: Some("AMD Ryzen 7 5700X".to_owned()),
        cpu_cores: Some(8),
        cpu_ghz: Some(3.4),
        gpu_name: Some("NVIDIA GeForce RTX 5060 Ti".to_owned()),
        gpu_vram_mb: Some(8151),
        ram_mb: Some(32768),
    }
}

fn fake_entries() -> Vec<BenchmarkEntry> {
    vec![
        BenchmarkEntry {
            kind: "cpu".to_owned(),
            score: 1234.5,
            threads: Some(8),
            captured_at: "2026-12-18T12:00:00.000Z".to_owned(),
            cpu_model: None,
            gpu_model: None,
        },
        BenchmarkEntry {
            kind: "gpu".to_owned(),
            score: 500.0,
            threads: None,
            captured_at: "2026-12-18T12:01:00.000Z".to_owned(),
            cpu_model: None,
            gpu_model: None,
        },
    ]
}

fn fake_windows() -> SaudeWindowsLastResult {
    SaudeWindowsLastResult {
        status: SaudeWindowsResultStatus::Ok,
        stage: SaudeWindowsStage::Sfc,
        at: "2026-12-18T11:00:00.000Z".to_owned(),
        summary: "Nenhum problema encontrado".to_owned(),
    }
}

fn fake_data() -> HardwareReportData {
    build_report_data(
        "1.5.0",
        "2026-12-18T12:34:56.789Z",
        Ok(fake_hardware()),
        Ok(fake_snapshot()),
        &fake_entries(),
        Some(&fake_windows()),
    )
}

#[test]
fn formato_aceita_txt_json_e_ausente() {
    assert_eq!(
        HardwareReportFormat::parse(None),
        Some(HardwareReportFormat::Txt)
    );
    assert_eq!(
        HardwareReportFormat::parse(Some(&Value::Null)),
        Some(HardwareReportFormat::Txt)
    );
    assert_eq!(
        HardwareReportFormat::parse(Some(&json!("txt"))),
        Some(HardwareReportFormat::Txt)
    );
    assert_eq!(
        HardwareReportFormat::parse(Some(&json!("json"))),
        Some(HardwareReportFormat::Json)
    );
    assert_eq!(HardwareReportFormat::parse(Some(&json!("pdf"))), None);
    assert_eq!(HardwareReportFormat::parse(Some(&json!(1))), None);
    assert_eq!(HardwareReportFormat::Txt.as_str(), "txt");
    assert_eq!(HardwareReportFormat::Json.extension(), "json");
    assert_eq!(HardwareReportFormat::Txt.filter_label(), "Texto");
    assert_eq!(HardwareReportFormat::Json.upper_label(), "JSON");
}

#[test]
fn nome_sugerido_usa_data_e_extensao() {
    assert_eq!(
        hardware_report_file_name("2026-12-18", HardwareReportFormat::Txt),
        "kolnd-hub-hardware-2026-12-18.txt"
    );
    assert_eq!(
        hardware_report_file_name("2026-12-18", HardwareReportFormat::Json),
        "kolnd-hub-hardware-2026-12-18.json"
    );
}

#[test]
fn missing_reason_distingue_admin_e_motivo_comum() {
    assert_eq!(missing_reason(None), "não disponível");
    assert_eq!(missing_reason(Some("  ")), "não disponível");
    assert_eq!(
        missing_reason(Some("Requer administrador")),
        "não disponível (requer administrador)"
    );
    assert_eq!(
        missing_reason(Some("sem suporte")),
        "não disponível (sem suporte)"
    );
}

#[test]
fn build_report_data_mapeia_hardware_discos_benchmark_e_saude() {
    let data = fake_data();
    assert_eq!(data.aviso, HARDWARE_REPORT_NOTICE);
    assert!(data.hw_disponivel);
    assert!(data.hw_motivo.is_none());
    assert_eq!(data.hub.versao, "1.5.0");
    assert_eq!(data.cpu.modelo.as_deref(), Some("AMD Ryzen 7 5700X"));
    assert_eq!(data.placa_mae.bios_motivo.as_deref(), Some(BIOS_MOTIVO));
    assert_eq!(data.ram.instalada_gb, Some(32.0));
    assert_eq!(
        data.gpu.modelo.as_deref(),
        Some("NVIDIA GeForce RTX 5060 Ti")
    );
    assert_eq!(data.gpu.vendor.as_deref(), Some("nvidia"));
    assert_eq!(data.gpu.vram_total_mb, Some(8151));
    assert!(data.discos.disponivel);
    let disk = &data.discos.itens[0];
    assert_eq!(disk.tipo, "nvme");
    assert_eq!(disk.saude, "ok");
    assert_eq!(disk.desgaste, Some(12.5));
    assert_eq!(disk.horas_ligado, None);
    assert_eq!(
        disk.motivos,
        vec!["não disponível (requer administrador)".to_owned()]
    );
    assert_eq!(disk.volumes.len(), 1);
    assert_eq!(disk.volumes[0].letra.as_deref(), Some("C:"));
    assert_eq!(disk.volumes[0].livre_percent, Some(42.5));
    assert_eq!(data.benchmark.total, 2);
    assert_eq!(data.benchmark.ultimas.len(), 2);
    assert_eq!(data.benchmark.ultimas[0].kind, "cpu");
    assert_eq!(data.benchmark.ultimas[0].threads, Some(8));
    let saude = data.saude.windows.as_ref().unwrap();
    assert_eq!(saude.status, "ok");
    assert_eq!(saude.stage, "sfc");
    assert_eq!(saude.summary, "Nenhum problema encontrado");
}

#[test]
fn build_report_data_lida_com_hardware_e_discos_indisponiveis() {
    let data = build_report_data(
        "1.5.0",
        "2026-12-18T12:34:56.789Z",
        Err("tempo esgotado".to_owned()),
        Err("sem permissão".to_owned()),
        &[],
        None,
    );
    assert!(!data.hw_disponivel);
    assert_eq!(data.hw_motivo.as_deref(), Some("tempo esgotado"));
    assert!(data.cpu.modelo.is_none());
    assert!(!data.discos.disponivel);
    assert_eq!(
        data.discos.motivo.as_deref(),
        Some("não disponível (sem permissão)")
    );
    assert!(data.discos.itens.is_empty());
    assert!(data.benchmark.ultimas.is_empty());
    assert!(data.saude.windows.is_none());

    let unsupported = SaudeDiscosSnapshot {
        supported: false,
        at: None,
        source: SaudeDiscosOrigem::Basic,
        disks: Vec::new(),
        volumes_sem_disco: None,
        error: None,
    };
    let data = build_report_data(
        "1.5.0",
        "2026-12-18T12:34:56.789Z",
        Ok(fake_hardware()),
        Ok(unsupported),
        &[],
        None,
    );
    assert_eq!(
        data.discos.motivo.as_deref(),
        Some("disponível apenas no Windows")
    );
}

#[test]
fn vendor_de_gpu_e_derivado_do_nome() {
    assert_eq!(
        vendor_from_gpu_name("NVIDIA GeForce RTX 5060 Ti").as_deref(),
        Some("nvidia")
    );
    assert_eq!(
        vendor_from_gpu_name("AMD Radeon RX 7800 XT").as_deref(),
        Some("amd")
    );
    assert_eq!(
        vendor_from_gpu_name("Intel(R) Arc(TM) A770").as_deref(),
        Some("intel")
    );
    assert_eq!(
        vendor_from_gpu_name("Matrox G200").as_deref(),
        Some("other")
    );
}

#[test]
fn render_txt_tem_todas_as_secoes_e_formata_valores() {
    let data = fake_data();
    let text = render_hardware_report_txt(&data);
    assert!(text.starts_with("Kolnd Hub — Relatório de hardware\n"));
    assert!(text.contains("Gerado em: 2026-12-18T12:34:56.789Z"));
    assert!(text.contains(HARDWARE_REPORT_NOTICE));
    assert!(text.contains("Versão do Kolnd Hub: 1.5.0"));
    assert!(text.contains("Hardware: disponível"));
    assert!(text.contains("Modelo: AMD Ryzen 7 5700X"));
    assert!(text.contains("BIOS: não disponível nesta versão"));
    assert!(text.contains("Instalada: 32 GB"));
    assert!(text.contains("Velocidade: não disponível"));
    assert!(text.contains("Modelo: NVIDIA GeForce RTX 5060 Ti"));
    assert!(text.contains("Fabricante: nvidia"));
    assert!(text.contains("VRAM: 8151 MB"));
    assert!(text.contains("Driver: não disponível"));
    assert!(text.contains("1. Disco NVMe (nvme, saúde: ok)"));
    assert!(text.contains("Tamanho: 931.3 GB"));
    assert!(text.contains("Desgaste: 12.5%"));
    assert!(text.contains("Horas ligado: não disponível"));
    assert!(text.contains("Temperatura: não disponível"));
    assert!(text.contains("Volumes: C: — 42.5% livre"));
    assert!(text.contains("Observações: não disponível (requer administrador)"));
    assert!(text.contains("Execuções registradas: 2 (exibindo as 2 mais recentes)"));
    assert!(text.contains("- 2026-12-18T12:00:00.000Z: CPU=1234.5, threads=8"));
    assert!(text.contains("- 2026-12-18T12:01:00.000Z: GPU=500"));
    assert!(text.contains("Status: ok"));
    assert!(text.contains("Estágio: sfc"));
    assert!(text.ends_with('\n'));
    assert!(!text.contains("Nome Pessoal do Volume"));
}

#[test]
fn render_txt_trata_estados_vazios_e_ausentes() {
    let data = build_report_data(
        "1.5.0",
        "2026-12-18T12:34:56.789Z",
        Err("motivo".to_owned()),
        Err("indisponível".to_owned()),
        &[],
        None,
    );
    let text = render_hardware_report_txt(&data);
    assert!(text.contains("Hardware: não disponível (motivo)"));
    assert!(text.contains("Discos: não disponível (não disponível (indisponível))"));
    assert!(text.contains("Nenhuma execução registrada."));
    assert!(text.contains("Nenhum resultado registrado."));
}

#[test]
fn format_bytes_e_numeros_tem_fallback() {
    assert_eq!(format_bytes(None), "não disponível");
    assert_eq!(format_bytes(Some(512)), "512 bytes");
    assert_eq!(format_bytes(Some(5 * 1024 * 1024)), "5 MB");
    assert_eq!(format_bytes(Some(2 * 1024 * 1024 * 1024)), "2.0 GB");
    assert_eq!(number_or(Some(f64::NAN), " GB"), "não disponível");
    assert_eq!(number_or(Some(1.5), "%"), "1.5%");
    assert_eq!(percent_or(None), "—");
    assert_eq!(percent_or(Some(10.0)), "10%");
    assert_eq!(integer_or(None, " h"), "não disponível");
    assert_eq!(integer_or(Some(3), " h"), "3 h");
}

#[test]
fn json_serializa_com_aviso_primeiro_e_camel_case() {
    let mut data = fake_data();
    data.aviso = "texto adulterado".to_owned();
    let text = serialize_hardware_report_json(&data);
    assert!(text.starts_with("{\n  \"aviso\": \"Relatório sanitizado:"));
    assert!(text.ends_with('\n'));
    let parsed: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(parsed["aviso"], HARDWARE_REPORT_NOTICE);
    assert_eq!(parsed["geradoEm"], "2026-12-18T12:34:56.789Z");
    assert_eq!(parsed["hwDisponivel"], true);
    assert_eq!(parsed["cpu"]["modelo"], "AMD Ryzen 7 5700X");
    assert_eq!(
        parsed["discos"]["itens"][0]["volumes"][0]["livrePercent"],
        42.5
    );
    assert_eq!(parsed["benchmark"]["ultimas"][0]["threads"], 8);
    assert_eq!(parsed["saude"]["windows"]["stage"], "sfc");
}

#[test]
fn redact_personal_data_remove_caminhos_hostname_usuario_e_padroes() {
    let known = KnownPersonalData {
        hostname: Some("DESKTOP-ABC123".to_owned()),
        username: Some("Joao Silva".to_owned()),
        paths: vec![
            r"C:\Users\Joao Silva\AppData\Roaming".to_owned(),
            r"D:\Projetos".to_owned(),
        ],
    };
    let text = [
        r"C:\Users\Fulano\Documentos\arquivo.txt",
        r"\\?\\C:\\Users\\Outro",
        r"C:\Users\Joao Silva\AppData\Roaming\kolnd",
        r"D:\Projetos\app",
        "host DESKTOP-ABC123 pronto",
        "por Joao Silva",
        "ip 192.168.0.10 e invalido 999.1.1.1",
        "v6 2001:db8::1 e hora 12:34:56",
        "mac AA:BB:CC:DD:EE:FF",
        "email fulano@exemplo.com",
        "guid 123e4567-e89b-42d3-a456-426614174000",
        "key ABCDE-12345-FGHIJ-67890-KLMNO",
        "hostname: MEU-PC",
        "serial=XYZ999",
        "token: segredo123",
        "product key: AAAAA-BBBBB-CCCCC-DDDDD-EEEEE",
    ]
    .join("\n");
    let redacted = redact_personal_data(&text, &known);
    assert!(!redacted.contains("Fulano"));
    assert!(!redacted.contains("Joao Silva"));
    assert!(!redacted.contains("DESKTOP-ABC123"));
    assert!(!redacted.contains("D:\\Projetos"));
    assert!(!redacted.contains("192.168.0.10"));
    assert!(redacted.contains("999.1.1.1"));
    assert!(!redacted.contains("2001:db8::1"));
    assert!(redacted.contains("12:34:56"));
    assert!(!redacted.contains("AA:BB:CC:DD:EE:FF"));
    assert!(!redacted.contains("fulano@exemplo.com"));
    assert!(!redacted.contains("123e4567-e89b-42d3-a456-426614174000"));
    assert!(!redacted.contains("ABCDE-12345-FGHIJ-67890-KLMNO"));
    assert!(!redacted.contains("MEU-PC"));
    assert!(!redacted.contains("XYZ999"));
    assert!(!redacted.contains("segredo123"));
    assert!(!redacted.contains("AAAAA-BBBBB-CCCCC-DDDDD-EEEEE"));
    assert!(redacted.contains("[caminho-pessoal]"));
    assert!(redacted.contains("[redigido]"));
    assert!(redacted.contains("[ip-redigido]"));
    assert!(redacted.contains("[mac-redigido]"));
    assert!(redacted.contains("[email-redigido]"));
    assert!(redacted.contains("[guid-redigido]"));
}

#[test]
fn redact_personal_data_preserva_json_valido_e_texto_vazio() {
    assert_eq!(redact_personal_data("", &KnownPersonalData::default()), "");
    let known = KnownPersonalData {
        hostname: Some("MEUPC".to_owned()),
        username: Some("usuario".to_owned()),
        paths: vec![r"C:\Users\usuario".to_owned()],
    };
    let payload = json!({
        "caminho": r"C:\Users\usuario\AppData",
        "host": "MEUPC",
        "obs": "token: abcdef12",
        "hora": "12:34:56"
    });
    let text = serde_json::to_string_pretty(&payload).unwrap();
    let redacted = redact_personal_data(&text, &known);
    assert!(!redacted.contains("usuario"));
    assert!(!redacted.contains("MEUPC"));
    assert!(!redacted.contains("abcdef12"));
    assert!(redacted.contains("12:34:56"));
    let parsed: Value = serde_json::from_str(&redacted).unwrap();
    assert_eq!(parsed["caminho"], "[caminho-pessoal]");
    assert_eq!(parsed["host"], "[redigido]");
    assert_eq!(parsed["obs"], "token: [redigido]");
}

#[test]
fn build_hardware_report_aplica_as_duas_camadas_e_mantem_json_valido() {
    let mut data = fake_data();
    data.cpu.modelo = Some("CPU do usuario token=SEGREDO-123".to_owned());
    data.saude.windows.as_mut().unwrap().summary =
        "C:\\Users\\Fulano\\arquivo contato@exemplo.com".to_owned();
    let known = KnownPersonalData {
        hostname: None,
        username: Some("Fulano".to_owned()),
        paths: vec![r"C:\Users\Fulano".to_owned()],
    };
    let txt = build_hardware_report_with_known(HardwareReportFormat::Txt, &data, &known);
    assert!(!txt.contains("SEGREDO-123"));
    assert!(!txt.contains("Fulano"));
    assert!(!txt.contains("contato@exemplo.com"));
    assert!(txt.contains("[redigido]"));
    assert!(txt.contains("[caminho-pessoal]"));
    assert!(txt.contains("[email-redigido]"));

    let json_text = build_hardware_report_with_known(HardwareReportFormat::Json, &data, &known);
    let parsed: Value = serde_json::from_str(&json_text).unwrap();
    assert!(!json_text.contains("SEGREDO-123"));
    assert!(!json_text.contains("Fulano"));
    assert_eq!(parsed["aviso"], HARDWARE_REPORT_NOTICE);
}

#[test]
fn collect_com_closures_fake_nao_executa_coleta_real() {
    let data = collect_hardware_report_data_with(
        "1.5.0",
        "2026-12-18T12:34:56.789Z",
        fake_hardware,
        fake_snapshot,
        fake_entries,
        || Some(fake_windows()),
        1_000,
    );
    assert!(data.hw_disponivel);
    assert!(data.discos.disponivel);
    assert_eq!(data.benchmark.total, 2);
    assert!(data.saude.windows.is_some());
}

#[test]
fn collect_aplica_timeout_e_marca_indisponivel() {
    let data = collect_hardware_report_data_with(
        "1.5.0",
        "2026-12-18T12:34:56.789Z",
        || {
            std::thread::sleep(Duration::from_millis(150));
            fake_hardware()
        },
        fake_snapshot,
        Vec::new,
        || None,
        20,
    );
    assert!(!data.hw_disponivel);
    assert_eq!(data.hw_motivo.as_deref(), Some("tempo esgotado"));
    assert!(data.discos.disponivel);
}

#[test]
fn ipv6_valido_reconhece_completo_e_comprimido() {
    assert!(is_valid_ipv6("2001:0db8:85a3:0000:0000:8a2e:0370:7334"));
    assert!(is_valid_ipv6("2001:db8::1"));
    assert!(is_valid_ipv6("::1"));
    assert!(!is_valid_ipv6("2001:db8:::1"));
    assert!(!is_valid_ipv6("2001:db8::1::2"));
    assert!(!is_valid_ipv6("12345::1"));
    assert!(!is_valid_ipv6("12:34:56"));
    assert!(!is_valid_ipv6("sem dois pontos"));
}

#[test]
fn known_personal_data_le_ambiente_sem_panicar() {
    let known = collect_known_personal_data();
    // Só garante que a coleta é tolerante (variáveis podem existir ou não).
    assert!(known.paths.iter().all(|path| !path.trim().is_empty()));
}
