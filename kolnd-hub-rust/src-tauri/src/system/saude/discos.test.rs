use super::*;
use serde_json::json;
use std::sync::atomic::AtomicUsize;

#[test]
fn letra_normalizada_e_classificacao_de_tipo() {
    assert_eq!(
        normalize_disco_letra(Some(&json!("C"))),
        Some("C:".to_owned())
    );
    assert_eq!(
        normalize_disco_letra(Some(&json!(" c: "))),
        Some("C:".to_owned())
    );
    assert_eq!(normalize_disco_letra(Some(&json!(""))), None);
    assert_eq!(normalize_disco_letra(Some(&json!("CD:"))), None);
    assert_eq!(normalize_disco_letra(Some(&json!("1:"))), None);
    assert_eq!(normalize_disco_letra(Some(&json!(null))), None);
    assert_eq!(normalize_disco_letra(None), None);

    let (tipo, motivo) = classify_tipo(Some(&json!("Unspecified")), Some(&json!("NVMe")));
    assert_eq!(tipo, SaudeDiscoTipo::Nvme);
    assert_eq!(motivo, None);
    assert_eq!(
        classify_tipo(Some(&json!("SSD")), Some(&json!("SATA"))).0,
        SaudeDiscoTipo::Ssd
    );
    assert_eq!(
        classify_tipo(Some(&json!("HDD")), None).0,
        SaudeDiscoTipo::Hdd
    );
    let (desconhecido, motivo) = classify_tipo(Some(&json!("Unspecified")), Some(&json!("USB")));
    assert_eq!(desconhecido, SaudeDiscoTipo::Desconhecido);
    assert_eq!(
        motivo.as_deref(),
        Some("tipo de mídia não informado pelo driver")
    );
}

#[test]
fn saude_operacional_segue_as_regras_do_electron() {
    let (nivel, detalhe, motivo) = classify_saude(Some(&json!("Healthy")), Some(&json!("OK")));
    assert_eq!(nivel, SaudeDiscoNivel::Ok);
    assert_eq!(detalhe.as_deref(), Some("Healthy · OK"));
    assert_eq!(motivo, None);

    let (nivel, detalhe, _) =
        classify_saude(Some(&json!("Predictive Failure")), Some(&json!(null)));
    assert_eq!(nivel, SaudeDiscoNivel::Atencao);
    assert_eq!(detalhe.as_deref(), Some("Predictive Failure"));

    let (nivel, detalhe, _) = classify_saude(
        Some(&json!("Unhealthy")),
        Some(&json!(["Degraded", "Error"])),
    );
    assert_eq!(nivel, SaudeDiscoNivel::Critico);
    assert_eq!(detalhe.as_deref(), Some("Unhealthy · Degraded, Error"));

    let (nivel, _, _) = classify_saude(Some(&json!("Warning")), None);
    assert_eq!(nivel, SaudeDiscoNivel::Atencao);

    let (nivel, _, _) = classify_saude(Some(&json!("OK")), None);
    assert_eq!(nivel, SaudeDiscoNivel::Ok);

    // "broken" contém "ok" no meio, mas não é o token isolado.
    let (nivel, detalhe, motivo) = classify_saude(Some(&json!("broken")), None);
    assert_eq!(nivel, SaudeDiscoNivel::Desconhecido);
    assert_eq!(detalhe.as_deref(), Some("broken"));
    assert_eq!(motivo.as_deref(), Some("saúde não informada pelo driver"));

    let (nivel, detalhe, motivo) = classify_saude(None, Some(&json!([123, " "])));
    assert_eq!(nivel, SaudeDiscoNivel::Desconhecido);
    assert_eq!(detalhe, None);
    assert!(motivo.is_some());
}

fn raw_basic() -> Value {
    json!({
        "physical": [
            {
                "DeviceId": "0",
                "FriendlyName": " SSD NVMe ",
                "MediaType": "Unspecified",
                "BusType": "NVMe",
                "HealthStatus": "Healthy",
                "OperationalStatus": "OK",
                "Size": 1_000_000_000_000u64
            },
            {
                "DeviceId": 1,
                "FriendlyName": "",
                "MediaType": "HDD",
                "BusType": "SATA",
                "HealthStatus": "Warning",
                "OperationalStatus": ["Degraded", "Other"],
                "Size": "500"
            }
        ],
        "disks": [
            {
                "Number": 0,
                "FriendlyName": "Disk0",
                "HealthStatus": "Healthy",
                "OperationalStatus": "OK",
                "Size": 999,
                "DriveLetters": ["C", " d: "]
            },
            {
                "Number": 1,
                "FriendlyName": "Disk1",
                "HealthStatus": "Healthy",
                "OperationalStatus": "OK",
                "Size": 500,
                "DriveLetters": ["E:"]
            }
        ],
        "volumes": [
            {
                "DriveLetter": "C",
                "FileSystemLabel": "Sistema",
                "FileSystem": "NTFS",
                "Size": 1000,
                "SizeRemaining": 500,
                "DriveType": "Fixed"
            },
            {
                "DriveLetter": "D:",
                "FileSystemLabel": "Dados",
                "FileSystem": "NTFS",
                "Size": 200,
                "SizeRemaining": 150,
                "DriveType": "Fixed"
            },
            {
                "DriveLetter": null,
                "FileSystemLabel": "",
                "FileSystem": "FAT32",
                "Size": 0,
                "SizeRemaining": 0,
                "DriveType": "Removable"
            },
            {
                "DriveLetter": "Z:",
                "FileSystemLabel": "SemDon",
                "FileSystem": "NTFS",
                "Size": 100,
                "SizeRemaining": 50,
                "DriveType": "Fixed"
            }
        ],
        "reliability": []
    })
}

#[test]
fn normaliza_basico_com_volumes_e_volumes_sem_disco() {
    let normalized = normalize_saude_discos_data(&raw_basic(), SaudeDiscosOrigem::Basic);
    assert_eq!(normalized.disks.len(), 2);
    let disco0 = &normalized.disks[0];
    assert_eq!(disco0.id, "0");
    assert_eq!(disco0.nome, "SSD NVMe");
    assert_eq!(disco0.tipo, SaudeDiscoTipo::Nvme);
    assert_eq!(disco0.saude, SaudeDiscoNivel::Ok);
    assert_eq!(disco0.saude_detalhe.as_deref(), Some("Healthy · OK"));
    assert_eq!(disco0.tamanho_bytes.valor, Some(1_000_000_000_000));
    assert_eq!(disco0.desgaste.valor, None);
    assert_eq!(
        disco0.desgaste.motivo.as_deref(),
        Some("requer administrador")
    );
    assert_eq!(
        disco0.horas_ligado.motivo.as_deref(),
        Some("requer administrador")
    );
    assert_eq!(disco0.volumes.len(), 2);
    assert_eq!(disco0.volumes[0].letra.as_deref(), Some("C:"));
    assert_eq!(disco0.volumes[0].livre_percent.valor, Some(50.0));
    assert_eq!(disco0.volumes[0].rotulo.as_deref(), Some("Sistema"));
    assert_eq!(disco0.volumes[0].sistema_arquivos.as_deref(), Some("NTFS"));
    assert_eq!(disco0.volumes[0].tipo_unidade.as_deref(), Some("Fixed"));
    assert_eq!(disco0.volumes[1].letra.as_deref(), Some("D:"));
    assert_eq!(disco0.volumes[1].livre_percent.valor, Some(75.0));

    let disco1 = &normalized.disks[1];
    assert_eq!(disco1.id, "1");
    assert_eq!(disco1.nome, "Disk1");
    assert_eq!(disco1.tipo, SaudeDiscoTipo::Hdd);
    assert_eq!(disco1.saude, SaudeDiscoNivel::Atencao);
    assert_eq!(
        disco1.saude_detalhe.as_deref(),
        Some("Warning · Degraded, Other")
    );
    assert_eq!(disco1.tamanho_bytes.valor, Some(500));
    assert!(disco1.volumes.is_empty(), "E: não está na lista de volumes");

    // Volumes sem disco: sem letra e o Z: não associado a nenhum disco.
    assert_eq!(normalized.volumes_sem_disco.len(), 2);
    let sem_letra = &normalized.volumes_sem_disco[0];
    assert_eq!(sem_letra.letra, None);
    assert_eq!(
        sem_letra.livre_percent.motivo.as_deref(),
        Some("volume sem tamanho utilizável")
    );
    assert_eq!(sem_letra.tamanho_bytes.valor, Some(0));
    let sem_dono = &normalized.volumes_sem_disco[1];
    assert_eq!(sem_dono.letra.as_deref(), Some("Z:"));
    assert_eq!(sem_dono.livre_percent.valor, Some(50.0));
}

#[test]
fn fallback_sem_physical_usa_discos() {
    let raw = json!({
        "disks": [
            {
                "Number": 3,
                "FriendlyName": "Disco X",
                "HealthStatus": "Healthy",
                "OperationalStatus": "OK",
                "Size": 100,
                "DriveLetters": ["F:"]
            },
            {
                "Number": null,
                "FriendlyName": "",
                "HealthStatus": "Unknown",
                "Size": null
            }
        ],
        "volumes": [
            {"DriveLetter": "F:", "Size": 10, "SizeRemaining": 5},
            {"DriveLetter": "G:", "Size": 10, "SizeRemaining": null}
        ],
        "reliability": []
    });
    let normalized = normalize_saude_discos_data(&raw, SaudeDiscosOrigem::Admin);
    assert_eq!(normalized.disks.len(), 2);
    let disco = &normalized.disks[0];
    assert_eq!(disco.id, "3");
    assert_eq!(disco.nome, "Disco X");
    assert_eq!(disco.tipo, SaudeDiscoTipo::Desconhecido);
    assert_eq!(
        disco.tipo_motivo.as_deref(),
        Some("tipo de mídia não informado pelo driver")
    );
    assert_eq!(disco.saude, SaudeDiscoNivel::Ok);
    assert_eq!(disco.volumes.len(), 1);
    assert_eq!(
        disco.desgaste.motivo.as_deref(),
        Some("contador de confiabilidade indisponível")
    );
    assert_eq!(
        disco.horas_ligado.motivo.as_deref(),
        Some("contador de confiabilidade indisponível")
    );
    assert_eq!(disco.tamanho_bytes.valor, Some(100));

    let fallback = &normalized.disks[1];
    assert_eq!(fallback.id, "disco-2");
    assert_eq!(fallback.nome, "Disco sem nome");
    assert_eq!(
        fallback.tamanho_bytes.motivo.as_deref(),
        Some("tamanho não informado pelo driver")
    );

    assert_eq!(normalized.volumes_sem_disco.len(), 1);
    assert_eq!(
        normalized.volumes_sem_disco[0]
            .livre_percent
            .motivo
            .as_deref(),
        Some("espaço livre não informado")
    );

    // Raw não-objeto é tolerado (lista vazia).
    let vazio = normalize_saude_discos_data(&json!("lixo"), SaudeDiscosOrigem::Basic);
    assert!(vazio.disks.is_empty());
    assert!(vazio.volumes_sem_disco.is_empty());
}

#[test]
fn normaliza_contadores_smart_e_horas_ligado() {
    let raw = json!({
        "physical": [
            {"DeviceId": "0", "FriendlyName": "NVMe", "MediaType": "SSD", "BusType": "NVMe", "HealthStatus": "Healthy", "OperationalStatus": "OK", "Size": 1000},
            {"DeviceId": "1", "FriendlyName": "D1", "MediaType": "SSD", "BusType": "SATA", "HealthStatus": "Healthy", "OperationalStatus": "OK", "Size": 1000},
            {"DeviceId": "2", "FriendlyName": "D2", "MediaType": "HDD", "BusType": "SATA", "HealthStatus": "Healthy", "OperationalStatus": "OK", "Size": 1000},
            {"DeviceId": "3", "FriendlyName": "D3", "MediaType": "HDD", "BusType": "SATA", "HealthStatus": "Healthy", "OperationalStatus": "OK", "Size": 1000}
        ],
        "reliability": [
            {"DeviceId": "0", "Wear": 12.6, "PowerOnHours": 0, "PowerOnHoursAlt": 1234, "Temperature": 45, "ReadErrorsTotal": 0, "WriteErrorsTotal": 2.4},
            {"DeviceId": "1", "Wear": 0, "PowerOnHours": 0, "PowerOnHoursAlt": 0, "Temperature": 40},
            {"DeviceId": "2", "PowerOnHours": 0},
            {"DeviceId": "3", "Wear": "55", "PowerOnHours": "77", "Temperature": "abc"}
        ]
    });
    let normalized = normalize_saude_discos_data(&raw, SaudeDiscosOrigem::Admin);

    let d0 = &normalized.disks[0];
    assert_eq!(d0.desgaste.valor, Some(13.0));
    assert_eq!(d0.horas_ligado.valor, Some(1234));
    assert_eq!(d0.temperatura_c.valor, Some(45.0));
    assert_eq!(d0.erros_leitura.valor, Some(0));
    assert_eq!(d0.erros_escrita.valor, Some(2));

    let d1 = &normalized.disks[1];
    assert_eq!(d1.desgaste.valor, Some(0.0));
    assert_eq!(
        d1.horas_ligado.motivo.as_deref(),
        Some("horas ligado vieram 0, mas há desgaste/temperatura")
    );

    let d2 = &normalized.disks[2];
    assert_eq!(
        d2.desgaste.motivo.as_deref(),
        Some("o driver não expõe desgaste")
    );
    assert_eq!(d2.horas_ligado.valor, Some(0));
    assert_eq!(
        d2.temperatura_c.motivo.as_deref(),
        Some("o driver não expõe temperatura")
    );

    let d3 = &normalized.disks[3];
    assert_eq!(d3.desgaste.valor, Some(55.0));
    assert_eq!(d3.horas_ligado.valor, Some(77));
    assert_eq!(
        d3.temperatura_c.motivo.as_deref(),
        Some("o driver não expõe temperatura")
    );

    // Com physical sem reliability, o motivo é o contador indisponível.
    let sem_counter = json!({
        "physical": [{"DeviceId": "9", "FriendlyName": "X", "HealthStatus": "Healthy", "OperationalStatus": "OK", "Size": 1}],
        "reliability": []
    });
    let normalized = normalize_saude_discos_data(&sem_counter, SaudeDiscosOrigem::Admin);
    assert_eq!(
        normalized.disks[0].desgaste.motivo.as_deref(),
        Some("contador de confiabilidade indisponível")
    );
}

#[test]
fn parse_json_e_snapshot_exigem_run_id_e_data() {
    assert!(parse_json_object("").is_none());
    assert!(parse_json_object("[]").is_none());
    assert!(parse_json_object("{invalido").is_none());
    let bom = format!("\u{feff}{}", json!({"a": 1}));
    assert_eq!(parse_json_object(&bom).unwrap().get("a"), Some(&json!(1)));

    let text = json!({
        "runId": "run-1",
        "at": "2026-12-18T12:00:00.000Z",
        "physical": []
    })
    .to_string();
    let parsed = parse_snapshot(&text, "run-1").unwrap();
    assert_eq!(parsed.run_id, "run-1");
    assert_eq!(parsed.at, "2026-12-18T12:00:00.000Z");
    assert!(parsed.data.contains_key("physical"));

    assert!(parse_snapshot(&text, "outro").is_none());
    assert!(parse_snapshot(&text, "  ").is_none());
    let sem_at = json!({"runId": "run-1", "at": "curto"}).to_string();
    assert!(parse_snapshot(&sem_at, "run-1").is_none());
    let run_longo = "x".repeat(81);
    let longo = json!({"runId": run_longo, "at": "2026-12-18T12:00:00.000Z"}).to_string();
    assert!(parse_snapshot(&longo, &run_longo).is_none());
}

#[test]
fn scripts_discos_e_launcher_tem_os_comandos_esperados() {
    let basic = build_basic_script();
    assert!(basic.contains("Get-PhysicalDisk"));
    assert!(basic.contains("Get-Disk"));
    assert!(basic.contains("Get-Volume"));
    assert!(basic.contains("ConvertTo-Json"));
    assert!(basic.contains("UTF8Encoding($false)"));

    let elevated = build_elevated_script(
        "run-'1'",
        r"C:\ProgramData\Kolnd Hub\saude-discos\snapshot.json",
    );
    assert!(elevated.contains("$runId = 'run-''1'''"));
    assert!(elevated.contains("Get-StorageReliabilityCounter"));
    assert!(elevated.contains("class NvmeSmart"));
    assert!(elevated.contains("Move-Item -LiteralPath $tmp -Destination $snapshot -Force"));
    assert!(elevated.contains("icacls $dir"));

    let encoded = encode_powershell_script(&elevated);
    let launcher = build_launcher(&encoded);
    assert!(launcher.contains("-Verb RunAs"));
    assert!(launcher.contains(&encoded));
    assert!(launcher.contains("1223"));
    assert!(check_launcher_length(&launcher).is_none());
    assert!(check_launcher_length(&"a".repeat(SAUDE_DISCOS_MAX_LAUNCHER_LENGTH + 1)).is_some());
    assert_eq!(
        check_launcher_length(&"a".repeat(SAUDE_DISCOS_MAX_LAUNCHER_LENGTH)),
        None
    );
}

struct FakeDiscosReader {
    supported: bool,
    basic_calls: AtomicUsize,
    admin_calls: AtomicUsize,
    basic: Mutex<SaudeDiscosSnapshot>,
    admin: Mutex<SaudeDiscosSnapshot>,
}

impl SaudeDiscosReader for FakeDiscosReader {
    fn is_supported(&self) -> bool {
        self.supported
    }

    fn read_basic(&self) -> SaudeDiscosSnapshot {
        self.basic_calls.fetch_add(1, Ordering::SeqCst);
        self.basic.lock().unwrap().clone()
    }

    fn read_admin(&self) -> SaudeDiscosSnapshot {
        self.admin_calls.fetch_add(1, Ordering::SeqCst);
        self.admin.lock().unwrap().clone()
    }
}

fn snapshot_with(source: SaudeDiscosOrigem, at: &str, error: Option<&str>) -> SaudeDiscosSnapshot {
    SaudeDiscosSnapshot {
        supported: true,
        at: Some(at.to_owned()),
        source,
        disks: Vec::new(),
        volumes_sem_disco: None,
        error: error.map(str::to_owned),
    }
}

fn fake_service(
    supported: bool,
    basic: SaudeDiscosSnapshot,
    admin: SaudeDiscosSnapshot,
) -> (SaudeDiscosService, Arc<FakeDiscosReader>) {
    let reader = Arc::new(FakeDiscosReader {
        supported,
        basic_calls: AtomicUsize::new(0),
        admin_calls: AtomicUsize::new(0),
        basic: Mutex::new(basic),
        admin: Mutex::new(admin),
    });
    (SaudeDiscosService::with_reader(reader.clone()), reader)
}

#[test]
fn servico_cache_respeita_ttl_origem_e_atualizacao() {
    let (service, reader) = fake_service(
        true,
        snapshot_with(SaudeDiscosOrigem::Basic, "2026-12-18T12:00:00.000Z", None),
        snapshot_with(SaudeDiscosOrigem::Admin, "2026-12-18T12:00:01.000Z", None),
    );
    let first = service.get(false, 1_000);
    assert_eq!(first.source, SaudeDiscosOrigem::Basic);
    assert_eq!(reader.basic_calls.load(Ordering::SeqCst), 1);
    // Dentro do TTL reaproveita o cache.
    let cached = service.get(false, 30_000);
    assert_eq!(cached.source, SaudeDiscosOrigem::Basic);
    assert_eq!(reader.basic_calls.load(Ordering::SeqCst), 1);

    // Elevated não usa cache basic: chama leitura elevada uma vez.
    let admin = service.get(true, 31_000);
    assert_eq!(admin.source, SaudeDiscosOrigem::Admin);
    assert_eq!(reader.admin_calls.load(Ordering::SeqCst), 1);
    let admin_cached = service.get(true, 40_000);
    assert_eq!(admin_cached.source, SaudeDiscosOrigem::Admin);
    assert_eq!(reader.admin_calls.load(Ordering::SeqCst), 1);
    // Cache admin também responde à leitura básica (mesmo contrato do Electron).
    let basic_from_cache = service.get(false, 45_000);
    assert_eq!(basic_from_cache.source, SaudeDiscosOrigem::Admin);
    assert_eq!(reader.basic_calls.load(Ordering::SeqCst), 1);

    // TTL expirado (>= 60 s) faz nova leitura básica.
    let _ = service.get(false, 31_000 + SAUDE_DISCOS_CACHE_TTL_MS);
    assert_eq!(reader.basic_calls.load(Ordering::SeqCst), 2);

    // Refresh ignora o TTL e força leitura básica.
    let refreshed = service.refresh(32_000);
    assert_eq!(refreshed.source, SaudeDiscosOrigem::Basic);
    assert_eq!(reader.basic_calls.load(Ordering::SeqCst), 3);
}

#[test]
fn servico_nao_suportado_e_erro_sem_cache() {
    let (unsupported, reader) = fake_service(
        false,
        snapshot_with(SaudeDiscosOrigem::Basic, "x", None),
        snapshot_with(SaudeDiscosOrigem::Admin, "x", None),
    );
    let snap = unsupported.get(false, 1);
    assert!(!snap.supported);
    assert!(snap.disks.is_empty());
    assert!(snap.at.is_none());
    let refreshed = unsupported.refresh(1);
    assert!(!refreshed.supported);
    assert_eq!(reader.basic_calls.load(Ordering::SeqCst), 0);

    let (with_error, reader_error) = fake_service(
        true,
        snapshot_with(
            SaudeDiscosOrigem::Basic,
            "2026-12-18T12:00:00.000Z",
            Some("falhou"),
        ),
        snapshot_with(SaudeDiscosOrigem::Admin, "x", Some("sem admin")),
    );
    assert_eq!(with_error.get(false, 1).error.as_deref(), Some("falhou"));
    // Erro não entra no cache: chama de novo.
    assert_eq!(with_error.get(false, 2).error.as_deref(), Some("falhou"));
    assert_eq!(reader_error.basic_calls.load(Ordering::SeqCst), 2);
    // Admin com erro não entra no cache e não é confundido com admin válido.
    assert_eq!(with_error.get(true, 3).error.as_deref(), Some("sem admin"));
    assert_eq!(reader_error.admin_calls.load(Ordering::SeqCst), 1);

    let paths_in = saude_discos_dir_in(Path::new(r"C:\ProgramData"));
    assert!(paths_in.ends_with("Kolnd Hub/saude-discos"));
    assert!(saude_discos_snapshot_path_in(Path::new(r"C:\ProgramData"))
        .ends_with("Kolnd Hub/saude-discos/snapshot.json"));
    assert!(default_saude_discos_snapshot_path().ends_with("snapshot.json"));
}

#[test]
fn snapshot_from_data_serializa_camel_case_e_omite_campos_opcionais() {
    let raw = raw_basic();
    let snapshot = snapshot_from_data(
        &raw,
        SaudeDiscosOrigem::Basic,
        "2026-12-18T12:00:00.000Z".to_owned(),
    );
    let value = serde_json::to_value(&snapshot).unwrap();
    assert_eq!(value["supported"], json!(true));
    assert_eq!(value["source"], json!("basic"));
    assert!(value["volumesSemDisco"].is_array());
    assert!(value.get("error").is_none());
    assert_eq!(
        value["disks"][0]["tamanhoBytes"]["valor"],
        json!(1_000_000_000_000u64)
    );
    assert_eq!(value["disks"][0]["saude"], json!("ok"));

    let unsupported = unsupported_snapshot();
    assert_eq!(
        serde_json::to_value(&unsupported).unwrap().get("error"),
        None
    );
    let erro = snapshot_error("sem discos", true);
    assert_eq!(
        serde_json::to_value(&erro).unwrap()["error"],
        json!("sem discos")
    );
}
