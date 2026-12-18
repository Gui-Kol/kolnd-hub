use super::*;
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_DIR: AtomicU64 = AtomicU64::new(0);

fn unique_temp_dir(label: &str) -> PathBuf {
    let id = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "kolnd-residues-{label}-{}-{id}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn make_record(name: &str, publisher: Option<&str>) -> ProgramRecord {
    ProgramRecord {
        id: "abcdef0123456789".to_owned(),
        key_path: "HKLM:\\Software\\Uninstall\\App".to_owned(),
        name: name.to_owned(),
        version: None,
        publisher: publisher.map(str::to_owned),
        install_location: None,
        uninstall: String::new(),
        quiet: String::new(),
        estimated_size_bytes: None,
        scope: "machine".to_owned(),
        architecture: None,
    }
}

#[test]
fn normalize_compara_caminhos_windows_e_preserva_unc() {
    assert_eq!(
        normalize_windows_path_for_compare("C:/Users//Test\\AppData/"),
        "c:\\users\\test\\appdata"
    );
    assert_eq!(
        normalize_windows_path_for_compare("  \\\\server\\share\\App\\ "),
        "\\\\server\\share\\app"
    );
    assert_eq!(
        normalize_windows_path_for_compare("//SERVER//share//App/"),
        "\\\\server\\share\\app"
    );
    assert_eq!(normalize_windows_path_for_compare("C:\\"), "c:");
    assert_eq!(normalize_windows_path_for_compare(""), "");
}

#[test]
fn bloqueia_pastas_do_sistema_mas_nao_nomes_parecidos() {
    assert!(is_blocked_residue_name("Microsoft"));
    assert!(is_blocked_residue_name("WINDOWS"));
    assert!(is_blocked_residue_name("temp"));
    assert!(is_blocked_residue_name("Programs"));
    assert!(is_blocked_residue_name("Common Files"));
    assert!(is_blocked_residue_name("  common   files  "));
    assert!(!is_blocked_residue_name("MyTemp"));
    assert!(!is_blocked_residue_name("ProgramsX"));
    assert!(!is_blocked_residue_name(""));
}

#[test]
fn collect_roots_inclui_programs_e_deduplica() {
    let appdata = Path::new(r"C:\Users\A\AppData\Roaming");
    let local = Path::new(r"C:\Users\A\AppData\Local");
    let programdata = Path::new(r"C:\ProgramData");
    let roots = collect_residue_roots_from(Some(appdata), Some(local), Some(programdata));
    assert_eq!(roots.len(), 4);
    assert!(roots.iter().any(|root| root.ends_with("Programs")));

    let dedup = collect_residue_roots_from(Some(appdata), Some(appdata), None);
    assert_eq!(dedup.len(), 2);
    assert!(dedup.iter().any(|root| root.ends_with("Programs")));

    let relative = collect_residue_roots_from(Some(Path::new("relativo")), None, None);
    assert!(relative.is_empty());
    assert!(collect_residue_roots_from(None, None, None).is_empty());
}

#[test]
fn targets_normalizam_nome_e_editor_sem_duplicar() {
    let targets = residue_targets("  Fancy App™  ", Some("Fancy  App"));
    assert_eq!(targets, vec!["fancy app".to_owned()]);
    let targets = residue_targets("App", Some("Editor"));
    assert_eq!(targets, vec!["app".to_owned(), "editor".to_owned()]);
    assert!(residue_targets("   ", None).is_empty());
}

#[test]
fn find_residues_for_entry_encontra_pastas_diretas_e_ignora_protegidas() {
    let root = unique_temp_dir("find");
    let app_dir = root.join("Fancy App");
    fs::create_dir_all(&app_dir).unwrap();
    fs::write(app_dir.join("data.bin"), b"abc").unwrap();
    fs::create_dir_all(root.join("Outro")).unwrap();
    fs::create_dir_all(root.join("Editor")).unwrap();
    fs::write(root.join("Editor").join("log.txt"), b"12345").unwrap();
    fs::create_dir_all(root.join("Microsoft")).unwrap();
    fs::create_dir_all(root.join("Kolnd Hub")).unwrap();
    fs::write(root.join("arquivo.txt"), b"x").unwrap();

    let record = make_record("Fancy App", Some("Editor"));
    let result = find_residues_for_entry(&record, std::slice::from_ref(&root));
    assert_eq!(result.id, "abcdef0123456789");
    assert_eq!(result.name, "Fancy App");
    let paths: Vec<String> = result
        .residues
        .iter()
        .map(|item| item.path.clone())
        .collect();
    assert_eq!(paths.len(), 2);
    assert!(result
        .residues
        .iter()
        .any(|item| item.path.ends_with("Fancy App")
            && item.size_bytes == Some(3)
            && !item.truncated));
    assert!(result
        .residues
        .iter()
        .any(|item| item.path.ends_with("Editor") && item.size_bytes == Some(5)));

    let empty_targets = make_record("   ", None);
    let empty_result = find_residues_for_entry(&empty_targets, std::slice::from_ref(&root));
    assert!(empty_result.residues.is_empty());

    let missing = find_residues_for_entry(&record, &[root.join("nao-existe")]);
    assert!(missing.residues.is_empty());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn measure_directory_soma_arquivos_e_respeita_tetos() {
    let root = unique_temp_dir("measure");
    fs::write(root.join("a.bin"), b"abc").unwrap();
    fs::write(root.join("b.bin"), b"1234").unwrap();
    let nested = root.join("sub");
    fs::create_dir_all(&nested).unwrap();
    fs::write(nested.join("c.bin"), b"12345").unwrap();

    let (size, truncated) = measure_directory(&root, 3000, 8, 1000);
    assert_eq!(size, 12);
    assert!(!truncated);

    let (_, truncated_entries) = measure_directory(&root, 3000, 8, 1);
    assert!(truncated_entries);

    let (size_depth, truncated_depth) = measure_directory(&root, 3000, 0, 1000);
    assert!(truncated_depth);
    assert!(size_depth <= 7);

    let (missing_size, missing_truncated) =
        measure_directory(&root.join("nao-existe"), 3000, 8, 100);
    assert_eq!(missing_size, 0);
    assert!(missing_truncated);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn validate_residue_path_aplica_allowlist_e_limites() {
    let roots = vec![
        PathBuf::from(r"C:\Users\A\AppData\Local"),
        PathBuf::from(r"C:\Users\A\AppData\Local\Programs"),
        PathBuf::from(r"C:\ProgramData"),
    ];
    assert!(validate_residue_path(r"C:\Users\A\AppData\Local\MyApp", &roots).is_ok());
    assert!(validate_residue_path(r"C:\Users\A\AppData\Local\Programs\Foo", &roots).is_ok());
    assert!(validate_residue_path(r"C:\ProgramData\Bar", &roots).is_ok());

    assert!(validate_residue_path("", &roots)
        .unwrap_err()
        .contains("vazio"));
    assert!(validate_residue_path("MyApp", &roots)
        .unwrap_err()
        .contains("absoluto"));
    assert!(
        validate_residue_path(r"C:\Users\A\AppData\Local\..\App", &roots)
            .unwrap_err()
            .contains("segmentos inválidos")
    );
    assert!(
        validate_residue_path(r"C:\Users\A\AppData\Local\Temp", &roots)
            .unwrap_err()
            .contains("protegida")
    );
    assert!(validate_residue_path(r"C:\Users\A\AppData\Local", &roots)
        .unwrap_err()
        .contains("própria raiz"));
    assert!(
        validate_residue_path(r"C:\Users\A\AppData\Local\Sub\App", &roots)
            .unwrap_err()
            .contains("diretamente")
    );
    assert!(validate_residue_path(r"C:\Windows\App", &roots)
        .unwrap_err()
        .contains("fora das raízes"));
}

#[test]
fn delete_residues_in_apaga_validos_e_relata_erros_por_item() {
    let root = unique_temp_dir("delete");
    let good = root.join("GoodApp");
    fs::create_dir_all(&good).unwrap();
    fs::write(good.join("file.txt"), b"x").unwrap();
    let protected = root.join("Kolnd Hub");
    fs::create_dir_all(&protected).unwrap();
    let file_path = root.join("somente-arquivo.txt");
    fs::write(&file_path, b"x").unwrap();

    let paths = vec![
        good.to_string_lossy().into_owned(),
        good.to_string_lossy().into_owned(),
        protected.to_string_lossy().into_owned(),
        file_path.to_string_lossy().into_owned(),
        root.join("NaoExiste").to_string_lossy().into_owned(),
        root.to_string_lossy().into_owned(),
        "   ".to_owned(),
    ];
    let result = delete_residues_in(&paths, std::slice::from_ref(&root));
    assert!(!result.ok);
    assert_eq!(result.deleted.len(), 1);
    assert!(result.deleted[0].ends_with("GoodApp"));
    assert!(!good.exists());
    assert!(protected.exists());
    assert_eq!(result.errors.len(), 5);
    assert!(result
        .errors
        .iter()
        .any(|err| err.error.contains("protegida")));
    assert!(result.errors.iter().any(|err| err.error.contains("válida")));
    assert!(result
        .errors
        .iter()
        .any(|err| err.error.contains("própria raiz")));

    let ok_result = delete_residues_in(
        &[good.to_string_lossy().into_owned()],
        std::slice::from_ref(&root),
    );
    assert!(!ok_result.ok);
    assert!(ok_result.deleted.is_empty());
    assert_eq!(ok_result.errors.len(), 1);

    let empty = delete_residues_in(&[], std::slice::from_ref(&root));
    assert!(empty.ok);
    assert!(empty.deleted.is_empty());
    assert!(empty.errors.is_empty());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn find_programa_residues_recusa_id_invalido_antes_do_registro() {
    let error = find_programa_residues("zzz").unwrap_err();
    assert_eq!(error, "Programa inválido.");
    assert!(find_programa_residues("").is_err());
    assert!(find_programa_residues(&"a".repeat(65)).is_err());
}
