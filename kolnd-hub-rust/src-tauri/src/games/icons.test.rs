//! Testes co-localizados de `icons` (caminhos, base64, data URLs, SVG gerado).

use super::*;
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "kolnd-icons-{label}-{}-{nanos}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("criar pasta temporária");
        Self { path }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

const PNG_BYTES: [u8; 12] = [
    0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D,
];
const JPEG_BYTES: [u8; 4] = [0xFF, 0xD8, 0xFF, 0xE0];
const WEBP_BYTES: [u8; 12] = *b"RIFF\x04\x00\x00\x00WEBP";

fn png_data_url() -> String {
    format!("data:image/png;base64,{}", encode_base64(&PNG_BYTES))
}

#[test]
fn normalize_lexical_resolve_pontos_e_parenteses() {
    let relative = Path::new("a/b/./c/../d");
    assert_eq!(normalize_lexical(relative), PathBuf::from("a/b/d"));
    let base = std::env::temp_dir().join("kolnd-x");
    let with_parent = base.join("y").join("..").join("z");
    assert_eq!(normalize_lexical(&with_parent), base.join("z"));
}

#[test]
fn path_is_inside_dir_exige_descendente_estrito() {
    let base = Path::new("/tmp/App/game-icons");
    assert!(path_is_inside_dir(
        base,
        Path::new("/tmp/App/game-icons/a.png")
    ));
    assert!(path_is_inside_dir(
        base,
        Path::new("/tmp/App/game-icons/covers/c.png")
    ));
    assert!(!path_is_inside_dir(base, base));
    assert!(!path_is_inside_dir(
        base,
        Path::new("/tmp/App/game-icons-evil/a.png")
    ));
    assert!(!path_is_inside_dir(base, Path::new("/tmp/App/other/a.png")));
    assert!(!path_is_inside_dir(
        base,
        Path::new("/tmp/App/game-icons/../other/a.png")
    ));
}

#[test]
fn resolve_inside_dir_recusa_relativo_e_escaping() {
    let temp = TempDir::new("resolve");
    let base = temp.path.join("game-icons");
    fs::create_dir_all(&base).expect("criar base");
    let inside = base.join("a.png");
    let text = inside.to_string_lossy().into_owned();
    assert_eq!(resolve_inside_dir(&base, &text), Some(inside));

    assert_eq!(resolve_inside_dir(&base, "a.png"), None);
    assert_eq!(resolve_inside_dir(&base, "   "), None);
    let outside = temp.path.join("outside.png");
    assert_eq!(resolve_inside_dir(&base, &outside.to_string_lossy()), None);
    let escape = base.join("..").join("outside.png");
    assert_eq!(resolve_inside_dir(&base, &escape.to_string_lossy()), None);
}

#[test]
fn safe_file_base_sanitiza_ids_maliciosos() {
    assert_eq!(safe_file_base("steam-1234-abcd"), "steam-1234-abcd");
    assert_eq!(safe_file_base("../../evil"), "evil");
    assert_eq!(safe_file_base("a b/c\\d"), "abcd");
    assert_eq!(safe_file_base("   "), "game");
    assert_eq!(safe_file_base("..."), "game");
}

#[test]
fn nomes_canonicos_e_extensoes() {
    assert_eq!(normalize_image_extension("PNG"), Some(".png"));
    assert_eq!(normalize_image_extension(".jpeg"), Some(".jpeg"));
    assert_eq!(normalize_image_extension("gif"), None);
    assert_eq!(cover_extension("svg"), None);
    assert_eq!(cover_extension("webp"), Some(".webp"));
    assert_eq!(
        canonical_icon_file_name("game-1", "svg"),
        Some("game-1.svg".to_owned())
    );
    assert_eq!(
        canonical_cover_file_name("game-1", "png"),
        Some("game-1.png".to_owned())
    );
    assert_eq!(canonical_cover_file_name("game-1", "svg"), None);
    assert_eq!(canonical_icon_file_name("game-1", "gif"), None);
}

#[test]
fn encode_base64_vetores_conhecidos() {
    assert_eq!(encode_base64(b""), "");
    assert_eq!(encode_base64(b"f"), "Zg==");
    assert_eq!(encode_base64(b"fo"), "Zm8=");
    assert_eq!(encode_base64(b"foo"), "Zm9v");
    assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
}

#[test]
fn decode_base64_aceita_validos_e_recusa_invalidos() {
    assert_eq!(decode_base64("Zg=="), Some(b"f".to_vec()));
    assert_eq!(decode_base64("Zm8="), Some(b"fo".to_vec()));
    assert_eq!(decode_base64("Zm9v"), Some(b"foo".to_vec()));
    assert_eq!(decode_base64("Zm9vYmFy"), Some(b"foobar".to_vec()));
    assert_eq!(decode_base64(""), None);
    assert_eq!(decode_base64("Zg="), None);
    assert_eq!(decode_base64("Zg==="), None);
    assert_eq!(decode_base64("===="), None);
    assert_eq!(decode_base64("Zg==Zg=="), None);
    assert_eq!(decode_base64("Zm9!"), None);
    for bytes in [&PNG_BYTES[..], &JPEG_BYTES[..], &WEBP_BYTES[..]] {
        let encoded = encode_base64(bytes);
        assert_eq!(decode_base64(&encoded), Some(bytes.to_vec()));
    }
}

#[test]
fn parse_raster_data_url_valida_mime_assinatura_e_tamanho() {
    let png = parse_raster_data_url(&png_data_url(), ICON_MAX_BYTES).expect("png válido");
    assert_eq!(png.0, PNG_BYTES);
    assert_eq!(png.1, ".png");

    let jpeg_url = format!("data:image/jpeg;base64,{}", encode_base64(&JPEG_BYTES));
    let jpeg = parse_raster_data_url(&jpeg_url, COVER_MAX_BYTES).expect("jpeg válido");
    assert_eq!(jpeg.1, ".jpg");

    let webp_url = format!("data:image/webp;base64,{}", encode_base64(&WEBP_BYTES));
    let webp = parse_raster_data_url(&webp_url, COVER_MAX_BYTES).expect("webp válido");
    assert_eq!(webp.1, ".webp");

    // Assinatura PNG dentro de data URL JPEG: recusado.
    let mismatched = format!("data:image/jpeg;base64,{}", encode_base64(&PNG_BYTES));
    assert_eq!(parse_raster_data_url(&mismatched, ICON_MAX_BYTES), None);
    // SVG/GIF não são aceitos.
    assert_eq!(
        parse_raster_data_url("data:image/svg+xml;base64,PHN2Zy8+", ICON_MAX_BYTES),
        None
    );
    assert_eq!(
        parse_raster_data_url("http://x/a.png", ICON_MAX_BYTES),
        None
    );
    assert_eq!(
        parse_raster_data_url("data:image/png;base64,", ICON_MAX_BYTES),
        None
    );
    assert_eq!(
        parse_raster_data_url("data:image/png,AAAA", ICON_MAX_BYTES),
        None
    );
    // Teto de tamanho: 4 bytes não cabem em max=1.
    assert_eq!(parse_raster_data_url(&png_data_url(), 4), None);
}

#[test]
fn leitura_de_icone_e_capa_respeita_diretorios_e_teto() {
    let temp = TempDir::new("leitura");
    let icons_dir = temp.path.join("game-icons");
    let covers_dir = icons_dir.join("covers");
    fs::create_dir_all(&covers_dir).expect("criar pastas");
    let icon_path = icons_dir.join("game.png");
    fs::write(&icon_path, PNG_BYTES).expect("escrever ícone");
    let cover_path = covers_dir.join("game.png");
    fs::write(&cover_path, PNG_BYTES).expect("escrever capa");
    let outside = temp.path.join("outside.png");
    fs::write(&outside, PNG_BYTES).expect("escrever fora");

    let icon_text = icon_path.to_string_lossy().into_owned();
    let cover_text = cover_path.to_string_lossy().into_owned();
    let outside_text = outside.to_string_lossy().into_owned();

    let icon_url = read_icon_data_url(&icons_dir, Some(&icon_text)).expect("data url do ícone");
    assert!(icon_url.starts_with("data:image/png;base64,"));
    assert_eq!(read_icon_data_url(&icons_dir, Some(&outside_text)), None);
    assert_eq!(read_icon_data_url(&icons_dir, None), None);

    // Capa só vale dentro da pasta de capas (ícone na raiz de game-icons não serve).
    assert_eq!(read_cover_data_url(&covers_dir, Some(&icon_text)), None);
    let cover_url = read_cover_data_url(&covers_dir, Some(&cover_text)).expect("data url da capa");
    assert!(cover_url.starts_with("data:image/png;base64,"));
    assert_eq!(read_cover_data_url(&covers_dir, Some(&outside_text)), None);

    // Arquivo vazio não vira data URL.
    let empty = icons_dir.join("empty.png");
    fs::write(&empty, b"").expect("escrever vazio");
    assert_eq!(
        read_icon_data_url(&icons_dir, Some(&empty.to_string_lossy())),
        None
    );
}

#[test]
fn write_managed_icon_e_cover_gravam_na_pasta_canonica() {
    let temp = TempDir::new("escrita");
    let icons_dir = temp.path.join("game-icons");
    let covers_dir = icons_dir.join("covers");

    let icon =
        write_managed_icon(&icons_dir, "id/../evil", ".png", &PNG_BYTES).expect("gravar ícone");
    assert!(path_is_inside_dir(&icons_dir, &icon));
    assert_eq!(fs::read(&icon).expect("ler ícone"), PNG_BYTES);
    assert!(icon.exists());

    let cover = write_managed_cover(&covers_dir, "game-1", "png", &PNG_BYTES).expect("gravar capa");
    assert!(path_is_inside_dir(&covers_dir, &cover));
    assert_eq!(fs::read(&cover).expect("ler capa"), PNG_BYTES);

    assert_eq!(write_managed_icon(&icons_dir, "id", ".png", &[]), None);
    assert_eq!(
        write_managed_icon(&icons_dir, "id", ".svg", &PNG_BYTES),
        None
    );
    assert_eq!(
        write_managed_cover(&covers_dir, "id", "svg", &PNG_BYTES),
        None
    );
}

#[test]
fn delete_managed_nunca_apaga_fora_do_diretorio() {
    let temp = TempDir::new("delete");
    let icons_dir = temp.path.join("game-icons");
    let covers_dir = icons_dir.join("covers");
    fs::create_dir_all(&covers_dir).expect("criar pastas");
    let inside = icons_dir.join("a.png");
    let outside = temp.path.join("outside.png");
    let cover = covers_dir.join("c.png");
    fs::write(&inside, PNG_BYTES).expect("escrever");
    fs::write(&outside, PNG_BYTES).expect("escrever");
    fs::write(&cover, PNG_BYTES).expect("escrever");

    delete_managed_icon(&icons_dir, Some(&outside.to_string_lossy()));
    assert!(outside.exists(), "arquivo de fora deve permanecer");

    delete_managed_icon(&icons_dir, Some(&inside.to_string_lossy()));
    assert!(!inside.exists());

    delete_managed_cover(&covers_dir, Some(&inside.to_string_lossy()));
    delete_managed_cover(&covers_dir, Some(&cover.to_string_lossy()));
    assert!(!cover.exists());
}

#[test]
fn svg_gerado_tem_iniciais_seguras_e_e_deterministico() {
    assert_eq!(generated_icon_initials("Cyberpunk 2077"), "C2");
    assert_eq!(generated_icon_initials("  "), "?");
    assert_eq!(generated_icon_initials("half-life"), "H");
    let svg = generated_icon_svg("Jogo <teste> & \"cia\"", "game-1");
    assert!(svg.starts_with("<svg "));
    assert!(svg.contains("JT"));
    assert!(svg.contains("&lt;teste&gt;"));
    assert!(svg.contains("&amp;"));
    assert!(!svg.contains("<teste>"));
    assert_eq!(svg, generated_icon_svg("Jogo <teste> & \"cia\"", "game-1"));
    assert_ne!(svg, generated_icon_svg("Jogo <teste> & \"cia\"", "game-2"));
}

#[test]
fn ensure_generated_icon_grava_svg_na_pasta_de_icones() {
    let temp = TempDir::new("svg");
    let icons_dir = temp.path.join("game-icons");
    let path = ensure_generated_icon(&icons_dir, "steam-10-abc", "Meu Jogo").expect("ícone");
    assert!(path_is_inside_dir(&icons_dir, &path));
    assert_eq!(path.extension().and_then(|e| e.to_str()), Some("svg"));
    let content = fs::read_to_string(&path).expect("ler svg");
    assert!(content.contains("MJ"));
    let again = ensure_generated_icon(&icons_dir, "steam-10-abc", "Meu Jogo").expect("ícone");
    assert_eq!(path, again);
}

#[test]
fn is_extractable_exe_path_exige_absoluto_exe_e_arquivo_existente() {
    let temp = TempDir::new("exe-path");
    let fake_exe = temp.path.join("jogo.exe");
    fs::write(&fake_exe, b"MZ").expect("escrever fake exe");
    assert!(is_extractable_exe_path(&fake_exe));

    let upper = temp.path.join("JOGO.EXE");
    fs::write(&upper, b"MZ").expect("escrever fake exe maiúsculo");
    assert!(is_extractable_exe_path(&upper));

    let text = temp.path.join("jogo.txt");
    fs::write(&text, b"oi").expect("escrever texto");
    assert!(!is_extractable_exe_path(&text));
    assert!(!is_extractable_exe_path(Path::new("jogo.exe")));
    assert!(!is_extractable_exe_path(&temp.path.join("ausente.exe")));
    assert!(!is_extractable_exe_path(&temp.path));
}

#[cfg(windows)]
fn real_exe_for_icon_test() -> Option<PathBuf> {
    let root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    [
        root.join("System32").join("notepad.exe"),
        root.join("System32").join("cmd.exe"),
        root.join("explorer.exe"),
        root.join("System32").join("calc.exe"),
    ]
    .into_iter()
    .find(|path| path.is_file())
}

#[cfg(windows)]
fn png_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if !bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) || bytes.len() < 24 {
        return None;
    }
    if &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    Some((width, height))
}

#[cfg(windows)]
#[test]
fn extract_icon_from_exe_devolve_png_valido_de_executavel_real() {
    let Some(exe) = real_exe_for_icon_test() else {
        panic!("nenhum executável real do Windows encontrado para o teste");
    };
    let png = extract_icon_from_exe(&exe).expect("ícone PNG do executável real");
    assert!(!png.is_empty());
    assert!(png.len() as u64 <= ICON_MAX_BYTES);
    let (width, height) = png_dimensions(&png).expect("PNG com assinatura/IHDR válidos");
    assert_eq!((width, height), (256, 256));
    assert_eq!(png_dimensions(&png), Some((256, 256)));
    assert_eq!(EXTRACTED_ICON_SIZE, 256);
    assert_eq!(width as i32, EXTRACTED_ICON_SIZE);
    assert_eq!(height as i32, EXTRACTED_ICON_SIZE);

    // Extensão errada, caminho relativo ou fracasso não geram ícone.
    let temp = TempDir::new("exe-real");
    let text = temp.path.join("nao-e-exe.txt");
    fs::write(&text, b"nao e executavel").expect("escrever texto");
    assert_eq!(extract_icon_from_exe(&text), None);
    assert_eq!(extract_icon_from_exe(Path::new("notepad.exe")), None);
    assert_eq!(extract_icon_from_exe(&temp.path.join("ausente.exe")), None);
}

#[test]
fn png_dimensions_e_baixa_resolucao_identificam_icones_antigos() {
    use crate::chat::sources::encode_png_rgba;

    let old = encode_png_rgba(128, 128, &vec![0u8; 128 * 128 * 4]).expect("PNG 128");
    assert_eq!(png_dimensions(&old), Some((128, 128)));
    let current = encode_png_rgba(256, 256, &vec![0u8; 256 * 256 * 4]).expect("PNG 256");
    assert_eq!(png_dimensions(&current), Some((256, 256)));

    assert_eq!(png_dimensions(b""), None);
    assert_eq!(png_dimensions(&PNG_BYTES), None);
    let mut bad_ihdr = old.clone();
    bad_ihdr[12] = b'X';
    assert_eq!(png_dimensions(&bad_ihdr), None);

    let temp = TempDir::new("png-dims");
    let old_path = temp.path.join("old.png");
    let current_path = temp.path.join("current.png");
    fs::write(&old_path, &old).expect("gravar PNG 128");
    fs::write(&current_path, &current).expect("gravar PNG 256");
    assert_eq!(file_png_dimensions(&old_path), Some((128, 128)));
    assert!(png_is_lower_resolution_than_target(&old_path));
    assert!(!png_is_lower_resolution_than_target(&current_path));
    assert!(!png_is_lower_resolution_than_target(
        &temp.path.join("ausente.png")
    ));
}
