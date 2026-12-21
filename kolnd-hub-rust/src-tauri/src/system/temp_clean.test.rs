use super::*;
use std::fs::{self, File};
use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::SystemTime;

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn make_root() -> PathBuf {
    let id = COUNTER.fetch_add(1, Ordering::Relaxed);
    let root = std::env::temp_dir().join(format!("kolnd-temp-test-{}-{}", std::process::id(), id));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    root
}

fn write_file(path: &Path, content: &[u8], age_hours: u64) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    let mut file = File::create(path).unwrap();
    file.write_all(content).unwrap();
    let modified = SystemTime::now() - Duration::from_secs(age_hours * 3600);
    file.set_modified(modified).unwrap();
}

#[test]
fn is_old_enough_exige_mais_de_24h() {
    let now = SystemTime::now();
    assert!(is_old_enough(
        Some(now - Duration::from_secs(25 * 3600)),
        now
    ));
    assert!(!is_old_enough(
        Some(now - Duration::from_secs(23 * 3600)),
        now
    ));
    assert!(!is_old_enough(None, now));
    assert!(!is_old_enough(Some(now), now));
}

#[test]
fn preview_lista_somente_arquivos_antigos() {
    let root = make_root();
    write_file(&root.join("velho.tmp"), b"12345", 48);
    write_file(&root.join("sub").join("tambem.tmp"), b"ab", 48);
    write_file(&root.join("novo.tmp"), b"999999", 1);
    let preview = preview_temp_in(std::slice::from_ref(&root), SystemTime::now());
    assert_eq!(preview.total_files, 2);
    assert_eq!(preview.total_bytes, 7);
    assert!(preview.error.is_none());
    assert!(!preview.truncated);
    let names: Vec<String> = preview.files.iter().map(|file| file.name.clone()).collect();
    assert!(names.iter().any(|name| name == "velho.tmp"));
    assert!(names.contains(&"sub\\tambem.tmp".to_owned()));
    assert!(!names.iter().any(|name| name == "novo.tmp"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn clean_remove_antigos_preserva_novos_e_a_raiz() {
    let root = make_root();
    let old = root.join("velho.tmp");
    let recent = root.join("novo.tmp");
    let nested = root.join("sub").join("velho2.tmp");
    write_file(&old, b"12345", 48);
    write_file(&recent, b"999999", 1);
    write_file(&nested, b"ab", 48);
    let result = clean_temp_in(std::slice::from_ref(&root), SystemTime::now());
    assert!(result.ok);
    assert_eq!(result.files_removed, 2);
    assert_eq!(result.bytes_freed, 7);
    assert!(!old.exists());
    assert!(!nested.exists());
    assert!(recent.exists());
    assert!(root.exists());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn raizes_inacessiveis_devolvem_erro_amigavel() {
    let missing = std::env::temp_dir().join("kolnd-pasta-que-nao-existe-xyz");
    let preview = preview_temp_in(std::slice::from_ref(&missing), SystemTime::now());
    assert!(preview.error.is_some());
    assert!(preview.files.is_empty());
    let clean = clean_temp_in(&[missing], SystemTime::now());
    assert!(!clean.ok);
    assert!(clean.error.is_some());
}

#[test]
fn resolve_temp_roots_nao_duplica() {
    let roots = resolve_temp_roots();
    assert!(!roots.is_empty());
    let mut seen: Vec<String> = roots
        .iter()
        .map(|root| root.to_string_lossy().to_ascii_lowercase())
        .collect();
    let total = seen.len();
    seen.sort();
    seen.dedup();
    assert_eq!(seen.len(), total);
}
