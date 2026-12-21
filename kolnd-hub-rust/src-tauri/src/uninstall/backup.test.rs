//! Testes co-localizados do backup de dados (cópia, destino e trava de origem).

use super::*;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-backup-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

fn create_source(appdata: &Path) {
    let source = appdata.join("kolnd-hub");
    fs::create_dir_all(source.join("logs")).unwrap();
    fs::write(source.join("config.json"), "{\"theme\":\"dark\"}").unwrap();
    fs::write(source.join("logs").join("kolnd-hub.log"), "linha").unwrap();
}

#[test]
fn backup_stamp_deriva_aaaammdd_hhmmss_do_iso() {
    assert_eq!(backup_stamp("2026-12-16T12:34:56.789Z"), "20261216-123456");
    assert_eq!(backup_stamp("2026-01-02T03:04:05Z"), "20260102-030405");
    assert_eq!(backup_stamp("invalido"), "00000000-000000");
    assert_eq!(backup_stamp(""), "00000000-000000");
}

#[test]
fn copy_dir_recursive_copia_arquivos_e_subpastas() {
    let base = temp_dir("copia");
    let src = base.join("origem");
    fs::create_dir_all(src.join("sub")).unwrap();
    fs::write(src.join("a.txt"), "um").unwrap();
    fs::write(src.join("sub").join("b.txt"), "dois").unwrap();
    let dst = base.join("destino");
    copy_dir_recursive(&src, &dst).unwrap();
    assert_eq!(fs::read_to_string(dst.join("a.txt")).unwrap(), "um");
    assert_eq!(
        fs::read_to_string(dst.join("sub").join("b.txt")).unwrap(),
        "dois"
    );
    // Origem preservada.
    assert!(src.join("a.txt").exists());
}

#[test]
fn unique_destination_nunca_sobrescreve() {
    let base = temp_dir("unico");
    let target = base.join("KolndHub-Backup-20261216-120000");
    assert_eq!(unique_destination(&target), target);
    fs::create_dir_all(&target).unwrap();
    let second = base.join("KolndHub-Backup-20261216-120000-2");
    assert_eq!(unique_destination(&target), second);
    fs::create_dir_all(&second).unwrap();
    assert_eq!(
        unique_destination(&target),
        base.join("KolndHub-Backup-20261216-120000-3")
    );
}

#[test]
fn is_same_or_inside_compara_caixa_e_barras() {
    assert!(is_same_or_inside(
        Path::new("c:\\users\\x\\kolnd-hub\\logs"),
        Path::new("C:\\Users\\x\\kolnd-hub")
    ));
    assert!(is_same_or_inside(
        Path::new("C:/Users/x/kolnd-hub/"),
        Path::new("C:\\Users\\x\\kolnd-hub")
    ));
    assert!(!is_same_or_inside(
        Path::new("C:\\Users\\x\\kolnd-hub-backup"),
        Path::new("C:\\Users\\x\\kolnd-hub")
    ));
    assert!(!is_same_or_inside(Path::new("C:\\x"), Path::new("")));
}

#[test]
fn backup_sem_destino_usa_documentos_com_stamp_e_sufixo() {
    let base = temp_dir("documentos");
    let appdata = base.join("appdata");
    create_source(&appdata);
    let docs = base.join("Documentos");
    fs::create_dir_all(&docs).unwrap();
    let stamp = "20261216-120000";

    let first = backup_kolnd_hub_data(&appdata, None, Some(&docs), stamp);
    assert!(first.success);
    assert!(first.error.is_none());
    let first_path = PathBuf::from(first.path.unwrap());
    assert_eq!(first_path, docs.join("KolndHub-Backup-20261216-120000"));
    assert_eq!(
        fs::read_to_string(first_path.join("config.json")).unwrap(),
        "{\"theme\":\"dark\"}"
    );
    assert!(first_path.join("logs").join("kolnd-hub.log").exists());
    assert!(appdata.join("kolnd-hub").join("config.json").exists());

    let second = backup_kolnd_hub_data(&appdata, None, Some(&docs), stamp);
    assert!(second.success);
    assert_eq!(
        PathBuf::from(second.path.unwrap()),
        docs.join("KolndHub-Backup-20261216-120000-2")
    );

    let no_docs = backup_kolnd_hub_data(&appdata, None, None, stamp);
    assert!(!no_docs.success);
    assert!(no_docs.error.unwrap().contains("Documentos"));
}

#[test]
fn backup_com_destino_escolhido_cria_pasta_ou_usa_subpasta() {
    let base = temp_dir("escolhido");
    let appdata = base.join("appdata");
    create_source(&appdata);
    let stamp = "20261216-120000";

    // Destino inexistente vira o próprio destino.
    let novo = base.join("Backups").join("MeuHub");
    let result = backup_kolnd_hub_data(&appdata, Some(&novo), None, stamp);
    assert!(result.success);
    assert_eq!(PathBuf::from(result.path.unwrap()), novo);
    assert_eq!(
        fs::read_to_string(novo.join("config.json")).unwrap(),
        "{\"theme\":\"dark\"}"
    );

    // Pasta existente recebe subpasta com o stamp.
    let escolhida = base.join("Escolhida");
    fs::create_dir_all(&escolhida).unwrap();
    let result = backup_kolnd_hub_data(&appdata, Some(&escolhida), None, stamp);
    assert!(result.success);
    assert_eq!(
        PathBuf::from(result.path.unwrap()),
        escolhida.join("KolndHub-Backup-20261216-120000")
    );

    // Arquivo existente no destino → erro.
    let arquivo = base.join("arquivo.txt");
    fs::write(&arquivo, "x").unwrap();
    let result = backup_kolnd_hub_data(&appdata, Some(&arquivo), None, stamp);
    assert!(!result.success);
    assert!(result.error.unwrap().contains("precisa ser uma pasta"));
}

#[test]
fn backup_recusa_destino_dentro_da_origem_e_origem_ausente() {
    let base = temp_dir("guardas");
    let appdata = base.join("appdata");
    create_source(&appdata);
    let source = appdata.join("kolnd-hub");
    let inside = source.join("backup-aqui");
    let result = backup_kolnd_hub_data(&appdata, Some(&inside), None, "20261216-120000");
    assert!(!result.success);
    assert!(result
        .error
        .unwrap()
        .contains("dentro de %APPDATA%\\kolnd-hub"));
    assert!(!inside.exists());

    let sem_origem = base.join("sem-origem");
    fs::create_dir_all(&sem_origem).unwrap();
    let docs = base.join("docs");
    fs::create_dir_all(&docs).unwrap();
    let result = backup_kolnd_hub_data(&sem_origem, None, Some(&docs), "20261216-120000");
    assert!(!result.success);
    assert!(result.error.unwrap().contains("não existe"));
}
