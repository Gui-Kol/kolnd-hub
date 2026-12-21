//! Ícones e capas da biblioteca de jogos.
//!
//! Regra de segurança (mesma do Electron): caminhos de ícone e capa gravados no
//! store só podem apontar para dentro da pasta de dados do app
//! (`%APPDATA%\kolnd-hub\game-icons`). Qualquer caminho relativo, com `..` para
//! fora ou de outro diretório é recusado antes de qualquer leitura/escrita no
//! disco — defesa contra leitura arbitrária de arquivos via IPC comprometido.
//!
//! Capas vivem em `game-icons\covers` (subpasta da pasta canônica de ícones):
//! nada é baixado da internet; o único caminho de entrada é o seletor local.
//! Leitura para a UI devolve data URL em memória (PNG/JPG/WebP/SVG para ícones;
//! PNG/JPG/WebP para capas), com teto de tamanho.

#![allow(dead_code)]

use std::fs;
use std::path::{Component, Path, PathBuf};

/// Nome da pasta de dados do app dentro de `%APPDATA%`.
pub const APP_DATA_DIR_NAME: &str = "kolnd-hub";
/// Pasta canônica de ícones dentro da pasta de dados do app.
pub const GAME_ICONS_DIR_NAME: &str = "game-icons";
/// Subpasta canônica de capas dentro de `game-icons`.
pub const GAME_COVERS_DIR_NAME: &str = "covers";

/// Teto de tamanho para um ícone (4 MB).
pub const ICON_MAX_BYTES: u64 = 4 * 1024 * 1024;
/// Teto de tamanho para uma capa (8 MB).
pub const COVER_MAX_BYTES: u64 = 8 * 1024 * 1024;

/// Extensões de ícone aceitas (inclui o SVG do fallback gerado).
pub const ICON_EXTENSIONS: [&str; 5] = [".png", ".jpg", ".jpeg", ".webp", ".svg"];
/// Extensões de capa aceitas.
pub const COVER_EXTENSIONS: [&str; 4] = [".png", ".jpg", ".jpeg", ".webp"];

/// Caminho da pasta de ícones a partir de uma raiz de dados do app (`%APPDATA%`).
pub fn game_icons_dir_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir
        .join(APP_DATA_DIR_NAME)
        .join(GAME_ICONS_DIR_NAME)
}

/// `%APPDATA%\kolnd-hub\game-icons` (best-effort; `None` quando `%APPDATA%` falta).
pub fn default_game_icons_dir() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(game_icons_dir_in(Path::new(&appdata)))
}

/// Pasta de capas a partir da pasta canônica de ícones (`game-icons\covers`).
pub fn game_covers_dir_in(icons_dir: &Path) -> PathBuf {
    icons_dir.join(GAME_COVERS_DIR_NAME)
}

/// `%APPDATA%\kolnd-hub\game-icons\covers` (best-effort).
pub fn default_game_covers_dir() -> Option<PathBuf> {
    default_game_icons_dir().map(|dir| game_covers_dir_in(&dir))
}

/// Normaliza um caminho lexicalmente (`a/./b/../c` → `a/c`) sem tocar no disco.
/// Caminhos absolutos com `..` acima da raiz ficam presos na raiz.
pub fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    let mut normal_depth = 0usize;
    let absolute = path.is_absolute();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => out.push(prefix.as_os_str()),
            Component::RootDir => {
                out.push(component.as_os_str());
                normal_depth = 0;
            }
            Component::CurDir => {}
            Component::ParentDir => {
                if normal_depth > 0 {
                    out.pop();
                    normal_depth -= 1;
                } else if !absolute {
                    out.push("..");
                }
            }
            Component::Normal(part) => {
                out.push(part);
                normal_depth += 1;
            }
        }
    }
    out
}

fn comparable_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    #[cfg(windows)]
    {
        raw.replace('/', "\\").to_lowercase()
    }
    #[cfg(not(windows))]
    {
        raw.into_owned()
    }
}

/// `true` quando `target` é um descendente estrito de `base_dir` (comparação
/// lexical, sem seguir links). Recusa o próprio diretório e prefixos parciais
/// como `game-icons-evil`.
pub fn path_is_inside_dir(base_dir: &Path, target: &Path) -> bool {
    let base = normalize_lexical(base_dir);
    let target = normalize_lexical(target);
    let base_text = comparable_path(&base);
    let target_text = comparable_path(&target);
    if target_text == base_text || !target_text.starts_with(&base_text) {
        return false;
    }
    #[cfg(windows)]
    let separator = '\\';
    #[cfg(not(windows))]
    let separator = '/';
    if base_text.ends_with(separator) {
        true
    } else {
        target_text
            .as_bytes()
            .get(base_text.len())
            .is_some_and(|byte| *byte == separator as u8)
    }
}

/// Valida um caminho absoluto dentro de `base_dir` e devolve a forma normalizada.
pub fn resolve_inside_dir(base_dir: &Path, candidate: &str) -> Option<PathBuf> {
    let trimmed = candidate.trim();
    if trimmed.is_empty() {
        return None;
    }
    let raw = Path::new(trimmed);
    if !raw.is_absolute() {
        return None;
    }
    let normalized = normalize_lexical(raw);
    if !path_is_inside_dir(base_dir, &normalized) {
        return None;
    }
    Some(normalized)
}

/// Aceita apenas caminhos absolutos dentro da pasta de ícones do app.
pub fn resolve_icon_inside_game_icons(icon_path: &str, icons_dir: &Path) -> Option<PathBuf> {
    resolve_inside_dir(icons_dir, icon_path)
}

/// Aceita apenas caminhos absolutos dentro da pasta de capas do app.
pub fn resolve_cover_inside_game_covers(cover_path: &str, covers_dir: &Path) -> Option<PathBuf> {
    resolve_inside_dir(covers_dir, cover_path)
}

/// Nome-base seguro derivado do id do jogo (defesa em profundidade contra
/// `id` malicioso com `..`/separadores — nunca usa o id cru em nomes de arquivo).
pub fn safe_file_base(id: &str) -> String {
    let sanitized: String = id
        .trim()
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-'))
        .take(100)
        .collect();
    if sanitized.is_empty() {
        "game".to_owned()
    } else {
        sanitized
    }
}

/// Normaliza uma extensão de imagem para a forma canônica com ponto.
pub fn normalize_image_extension(value: &str) -> Option<&'static str> {
    let lowered = value.trim().trim_start_matches('.').to_ascii_lowercase();
    match lowered.as_str() {
        "png" => Some(".png"),
        "jpg" => Some(".jpg"),
        "jpeg" => Some(".jpeg"),
        "webp" => Some(".webp"),
        "svg" => Some(".svg"),
        _ => None,
    }
}

/// Extensão canônica aceita para capa (`png`/`jpg`/`jpeg`/`webp`), ou `None`.
pub fn cover_extension(value: &str) -> Option<&'static str> {
    let ext = normalize_image_extension(value)?;
    if COVER_EXTENSIONS.contains(&ext) {
        Some(ext)
    } else {
        None
    }
}

/// Nome do arquivo canônico de ícone (`<base-segura-do-id><ext>`).
pub fn canonical_icon_file_name(id: &str, ext: &str) -> Option<String> {
    let ext = normalize_image_extension(ext)?;
    Some(format!("{}{}", safe_file_base(id), ext))
}

/// Nome do arquivo canônico de capa (`<base-segura-do-id><ext>`).
pub fn canonical_cover_file_name(id: &str, ext: &str) -> Option<String> {
    let ext = cover_extension(ext)?;
    Some(format!("{}{}", safe_file_base(id), ext))
}

/// Caminho canônico de ícone dentro de `icons_dir`.
pub fn canonical_icon_path(icons_dir: &Path, id: &str, ext: &str) -> Option<PathBuf> {
    canonical_icon_file_name(id, ext).map(|name| icons_dir.join(name))
}

/// Caminho canônico de capa dentro de `covers_dir`.
pub fn canonical_cover_path(covers_dir: &Path, id: &str, ext: &str) -> Option<PathBuf> {
    canonical_cover_file_name(id, ext).map(|name| covers_dir.join(name))
}

/// Extensão (minúscula, com ponto) de um caminho de imagem, ou `None`.
pub fn image_extension_of(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_string_lossy().to_ascii_lowercase();
    let normalized = normalize_image_extension(&ext)?;
    Some(normalized.to_owned())
}

/// MIME canônico por extensão aceita (`png`/`jpg`/`jpeg`/`webp`/`svg`).
pub fn image_mime_for_path(path: &Path) -> Option<&'static str> {
    match image_extension_of(path)?.as_str() {
        ".jpg" | ".jpeg" => Some("image/jpeg"),
        ".webp" => Some("image/webp"),
        ".svg" => Some("image/svg+xml"),
        ".png" => Some("image/png"),
        _ => None,
    }
}

/// Codificador base64 padrão (RFC 4648) sem dependência externa.
pub fn encode_base64(input: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut index = 0usize;
    while index + 3 <= input.len() {
        let a = usize::from(input[index]);
        let b = usize::from(input[index + 1]);
        let c = usize::from(input[index + 2]);
        out.push(char::from(ALPHABET[a >> 2]));
        out.push(char::from(ALPHABET[((a & 0b11) << 4) | (b >> 4)]));
        out.push(char::from(ALPHABET[((b & 0b1111) << 2) | (c >> 6)]));
        out.push(char::from(ALPHABET[c & 0b11_1111]));
        index += 3;
    }
    let remaining = input.len() - index;
    if remaining == 1 {
        let a = usize::from(input[index]);
        out.push(char::from(ALPHABET[a >> 2]));
        out.push(char::from(ALPHABET[(a & 0b11) << 4]));
        out.push('=');
        out.push('=');
    } else if remaining == 2 {
        let a = usize::from(input[index]);
        let b = usize::from(input[index + 1]);
        out.push(char::from(ALPHABET[a >> 2]));
        out.push(char::from(ALPHABET[((a & 0b11) << 4) | (b >> 4)]));
        out.push(char::from(ALPHABET[(b & 0b1111) << 2]));
        out.push('=');
    }
    out
}

/// Lê uma imagem do disco e devolve data URL, respeitando extensão e tamanho.
/// Qualquer falha vira `None` (a UI cai no fallback visual).
pub fn read_image_data_url(
    path: &Path,
    max_bytes: u64,
    allowed_extensions: &[&str],
) -> Option<String> {
    let extension = image_extension_of(path)?;
    if !allowed_extensions.contains(&extension.as_str()) {
        return None;
    }
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    let size = metadata.len();
    if size == 0 || size > max_bytes {
        return None;
    }
    let mime = image_mime_for_path(path)?;
    let bytes = fs::read(path).ok()?;
    if bytes.is_empty() || bytes.len() as u64 > max_bytes {
        return None;
    }
    Some(format!("data:{mime};base64,{}", encode_base64(&bytes)))
}

/// Data URL do ícone persistido do jogo, somente se o caminho estiver dentro de
/// `icons_dir`. Caminho ausente/inválido/ilegível → `None`.
pub fn read_icon_data_url(icons_dir: &Path, icon_path: Option<&str>) -> Option<String> {
    let resolved = resolve_icon_inside_game_icons(icon_path?, icons_dir)?;
    read_image_data_url(&resolved, ICON_MAX_BYTES, &ICON_EXTENSIONS)
}

/// Lado (em pixels) do ícone extraído do `.exe` (256×256, compatível com o
/// Electron). Ícones menores ficam pixelados quando ampliados na biblioteca.
pub const EXTRACTED_ICON_SIZE: i32 = 256;

/// Aceita apenas caminhos absolutos, existentes, com extensão `.exe` (sem NUL).
/// O caminho nunca vem cru do renderer: o handler re-resolve o `exePath` do
/// store a partir do id opaco do jogo antes de chamar esta função.
pub fn is_extractable_exe_path(exe_path: &Path) -> bool {
    if !exe_path.is_absolute() {
        return false;
    }
    let Some(extension) = exe_path.extension().and_then(|ext| ext.to_str()) else {
        return false;
    };
    if !extension.eq_ignore_ascii_case("exe") {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        if exe_path.as_os_str().encode_wide().any(|unit| unit == 0) {
            return false;
        }
    }
    exe_path.is_file()
}

/// Extrai o primeiro ícone embutido no executável e devolve os bytes em PNG
/// (RGBA 8-bit, no máximo `EXTRACTED_ICON_SIZE`×`EXTRACTED_ICON_SIZE`).
/// Usa apenas Win32 via FFI (`ExtractIconExW`, com fallback `SHGetFileInfoW`),
/// sem dependências externas e sem rede. Fora do Windows devolve `None`.
pub fn extract_icon_from_exe(exe_path: &Path) -> Option<Vec<u8>> {
    if !is_extractable_exe_path(exe_path) {
        return None;
    }
    extract_icon_from_exe_platform(exe_path)
}

#[cfg(windows)]
fn extract_icon_from_exe_platform(exe_path: &Path) -> Option<Vec<u8>> {
    win::extract_icon_png(exe_path)
}

#[cfg(not(windows))]
fn extract_icon_from_exe_platform(_exe_path: &Path) -> Option<Vec<u8>> {
    None
}

#[cfg(windows)]
mod win {
    use super::EXTRACTED_ICON_SIZE;
    use crate::chat::sources::{bgra_to_rgba_icon, encode_png_rgba};
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr;

    type Hicon = *mut c_void;
    type Hbitmap = *mut c_void;
    type Hdc = *mut c_void;

    const SHGFI_ICON: u32 = 0x0000_0100;
    const SHGFI_LARGEICON: u32 = 0x0000_0000;
    const DI_NORMAL: u32 = 0x0003;
    const DIB_RGB_COLORS: u32 = 0;

    #[repr(C)]
    struct ShFileInfoW {
        h_icon: Hicon,
        i_icon: i32,
        dw_attributes: u32,
        sz_display_name: [u16; 260],
        sz_type_name: [u16; 80],
    }

    #[repr(C)]
    struct BitmapInfoHeader {
        bi_size: u32,
        bi_width: i32,
        bi_height: i32,
        bi_planes: u16,
        bi_bit_count: u16,
        bi_compression: u32,
        bi_size_image: u32,
        bi_x_pels_per_meter: i32,
        bi_y_pels_per_meter: i32,
        bi_clr_used: u32,
        bi_clr_important: u32,
    }

    #[repr(C)]
    struct BitmapInfo {
        bmi_header: BitmapInfoHeader,
        bmi_colors: [u32; 1],
    }

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ExtractIconExW(
            file: *const u16,
            icon_index: i32,
            icon_large: *mut Hicon,
            icon_small: *mut Hicon,
            icons: u32,
        ) -> u32;
        fn SHGetFileInfoW(
            path: *const u16,
            file_attributes: u32,
            file_info: *mut ShFileInfoW,
            file_info_size: u32,
            flags: u32,
        ) -> usize;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        // API documentada de extração de ícones em tamanho arbitrário (256×256
        // quando o executável traz esse recurso); preferida a `ExtractIconExW`,
        // que devolve o ícone "large" padrão (32×32) e fica borrado ao ampliar.
        fn PrivateExtractIconsW(
            file_name: *const u16,
            icon_index: i32,
            cx_icon: i32,
            cy_icon: i32,
            icon: *mut Hicon,
            icon_id: *mut u32,
            icons: u32,
            flags: u32,
        ) -> u32;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn DestroyIcon(icon: Hicon) -> i32;
        fn GetDC(hwnd: *mut c_void) -> Hdc;
        fn ReleaseDC(hwnd: *mut c_void, hdc: Hdc) -> i32;
        fn DrawIconEx(
            hdc: Hdc,
            x: i32,
            y: i32,
            icon: Hicon,
            width: i32,
            height: i32,
            step: u32,
            flicker: *mut c_void,
            flags: u32,
        ) -> i32;
    }

    #[link(name = "gdi32")]
    unsafe extern "system" {
        fn CreateCompatibleDC(hdc: Hdc) -> Hdc;
        fn DeleteDC(hdc: Hdc) -> i32;
        fn CreateDIBSection(
            hdc: Hdc,
            bmi: *const BitmapInfo,
            usage: u32,
            bits: *mut *mut c_void,
            section: *mut c_void,
            offset: u32,
        ) -> Hbitmap;
        fn SelectObject(hdc: Hdc, obj: *mut c_void) -> *mut c_void;
        fn DeleteObject(obj: *mut c_void) -> i32;
    }

    fn render_hicon_png(icon: Hicon) -> Option<Vec<u8>> {
        if icon.is_null() {
            return None;
        }
        // SAFETY: handles GDI criados/liberados neste bloco; `DrawIconEx` lê o
        // HICON recebido e escreve no DIB de tamanho fixo `EXTRACTED_ICON_SIZE`.
        unsafe {
            let screen_dc = GetDC(ptr::null_mut());
            if screen_dc.is_null() {
                return None;
            }
            let mem_dc = CreateCompatibleDC(screen_dc);
            if mem_dc.is_null() {
                ReleaseDC(ptr::null_mut(), screen_dc);
                return None;
            }
            let bmi = BitmapInfo {
                bmi_header: BitmapInfoHeader {
                    bi_size: std::mem::size_of::<BitmapInfoHeader>() as u32,
                    bi_width: EXTRACTED_ICON_SIZE,
                    bi_height: -EXTRACTED_ICON_SIZE, // top-down
                    bi_planes: 1,
                    bi_bit_count: 32,
                    bi_compression: 0, // BI_RGB
                    bi_size_image: 0,
                    bi_x_pels_per_meter: 0,
                    bi_y_pels_per_meter: 0,
                    bi_clr_used: 0,
                    bi_clr_important: 0,
                },
                bmi_colors: [0],
            };
            let mut bits: *mut c_void = ptr::null_mut();
            let dib = CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &mut bits, ptr::null_mut(), 0);
            if dib.is_null() || bits.is_null() {
                if !dib.is_null() {
                    DeleteObject(dib);
                }
                DeleteDC(mem_dc);
                ReleaseDC(ptr::null_mut(), screen_dc);
                return None;
            }
            let old = SelectObject(mem_dc, dib);
            let drawn = DrawIconEx(
                mem_dc,
                0,
                0,
                icon,
                EXTRACTED_ICON_SIZE,
                EXTRACTED_ICON_SIZE,
                0,
                ptr::null_mut(),
                DI_NORMAL,
            ) != 0;
            SelectObject(mem_dc, old);
            let result = if drawn {
                let size = EXTRACTED_ICON_SIZE as usize;
                let len = size * size * 4;
                // SAFETY: o DIB foi criado com exatamente `len` bytes e é lido
                // enquanto ainda está selecionado/ativo.
                let bgra = std::slice::from_raw_parts(bits as *const u8, len);
                let rgba = bgra_to_rgba_icon(bgra);
                encode_png_rgba(
                    EXTRACTED_ICON_SIZE as u32,
                    EXTRACTED_ICON_SIZE as u32,
                    &rgba,
                )
            } else {
                None
            };
            DeleteObject(dib);
            DeleteDC(mem_dc);
            ReleaseDC(ptr::null_mut(), screen_dc);
            result
        }
    }

    pub fn extract_icon_png(exe_path: &Path) -> Option<Vec<u8>> {
        if !exe_path.is_file() {
            return None;
        }
        let path_wide: Vec<u16> = exe_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        // Primeiro o ícone embutido no PE no tamanho final (256×256) via
        // `PrivateExtractIconsW`, que escolhe a melhor imagem do recurso.
        let mut sized: Hicon = ptr::null_mut();
        let mut sized_id: u32 = 0;
        // SAFETY: `path_wide` é UTF-16 terminado em NUL, os out-params são
        // locais e informamos exatamente 1 ícone a extrair.
        let extracted = unsafe {
            PrivateExtractIconsW(
                path_wide.as_ptr(),
                0,
                EXTRACTED_ICON_SIZE,
                EXTRACTED_ICON_SIZE,
                &mut sized,
                &mut sized_id,
                1,
                0,
            )
        };
        if extracted > 0 && !sized.is_null() {
            let rendered = render_hicon_png(sized);
            // SAFETY: HICON devolvido por PrivateExtractIconsW pertence ao chamador.
            unsafe {
                DestroyIcon(sized);
            }
            if rendered.is_some() {
                return rendered;
            }
        }

        // Segundo: ícone embutido no PE (o mesmo que o Explorer usa).
        let mut large: Hicon = ptr::null_mut();
        // SAFETY: `path_wide` é UTF-16 terminado em NUL e o out-param é local.
        let extracted =
            unsafe { ExtractIconExW(path_wide.as_ptr(), 0, &mut large, ptr::null_mut(), 1) };
        if extracted > 0 && !large.is_null() {
            let rendered = render_hicon_png(large);
            // SAFETY: HICON devolvido por ExtractIconExW pertence ao chamador.
            unsafe {
                DestroyIcon(large);
            }
            if rendered.is_some() {
                return rendered;
            }
        }

        // Fallback: ícone do shell para o arquivo (inclui o genérico de .exe).
        // SAFETY: struct POD local zerada; todos os campos são escalares/arrays.
        let mut info: ShFileInfoW = unsafe { std::mem::zeroed() };
        // SAFETY: struct local zerada, caminho válido e tamanho real informado.
        let ok = unsafe {
            SHGetFileInfoW(
                path_wide.as_ptr(),
                0,
                &mut info,
                std::mem::size_of::<ShFileInfoW>() as u32,
                SHGFI_ICON | SHGFI_LARGEICON,
            )
        };
        if ok == 0 || info.h_icon.is_null() {
            return None;
        }
        let rendered = render_hicon_png(info.h_icon);
        // SAFETY: HICON devolvido por SHGetFileInfoW pertence ao chamador.
        unsafe {
            DestroyIcon(info.h_icon);
        }
        rendered
    }
}

/// Data URL da capa persistida do jogo, somente se o caminho estiver dentro de
/// `covers_dir`. Caminho ausente/inválido/ilegível → `None`.
pub fn read_cover_data_url(covers_dir: &Path, cover_path: Option<&str>) -> Option<String> {
    let resolved = resolve_cover_inside_game_covers(cover_path?, covers_dir)?;
    read_image_data_url(&resolved, COVER_MAX_BYTES, &COVER_EXTENSIONS)
}

/// Apaga um arquivo gerenciado (ícone) somente quando ele pertence a `icons_dir`.
/// Best-effort: nunca lança e nunca remove nada fora da pasta do app.
pub fn delete_managed_icon(icons_dir: &Path, icon_path: Option<&str>) {
    if let Some(resolved) = icon_path.and_then(|raw| resolve_icon_inside_game_icons(raw, icons_dir))
    {
        let _ = fs::remove_file(resolved);
    }
}

/// Apaga um arquivo gerenciado (capa) somente quando ele pertence a `covers_dir`.
/// Best-effort: nunca lança e nunca remove nada fora da pasta do app.
pub fn delete_managed_cover(covers_dir: &Path, cover_path: Option<&str>) {
    if let Some(resolved) =
        cover_path.and_then(|raw| resolve_cover_inside_game_covers(raw, covers_dir))
    {
        let _ = fs::remove_file(resolved);
    }
}

/// Decodificador base64 padrão (RFC 4648) estrito, sem dependência externa.
/// `None` para entrada vazia, tamanho inválido, caracteres fora do alfabeto ou
/// padding mal posicionado.
pub fn decode_base64(input: &str) -> Option<Vec<u8>> {
    let bytes = input.as_bytes();
    if bytes.is_empty() || !bytes.len().is_multiple_of(4) {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    let mut index = 0usize;
    while index < bytes.len() {
        let chunk = &bytes[index..index + 4];
        let is_last = index + 4 == bytes.len();
        let mut vals = [0u8; 4];
        let mut pad = 0usize;
        for (position, byte) in chunk.iter().copied().enumerate() {
            vals[position] = match byte {
                b'A'..=b'Z' => byte - b'A',
                b'a'..=b'z' => byte - b'a' + 26,
                b'0'..=b'9' => byte - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                b'=' => {
                    if !is_last || position < 2 {
                        return None;
                    }
                    pad += 1;
                    0
                }
                _ => return None,
            };
        }
        if pad == 1 && chunk[3] != b'=' {
            return None;
        }
        if pad == 2 && (chunk[2] != b'=' || chunk[3] != b'=') {
            return None;
        }
        out.push((vals[0] << 2) | (vals[1] >> 4));
        if pad < 2 {
            out.push((vals[1] << 4) | (vals[2] >> 2));
        }
        if pad < 1 {
            out.push((vals[2] << 6) | vals[3]);
        }
        index += 4;
    }
    Some(out)
}

fn has_png_signature(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A])
}

/// Dimensões (largura, altura) de um PNG válido pelo bloco IHDR.
/// `None` para assinatura inválida, arquivo curto ou IHDR ausente.
pub fn png_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if !has_png_signature(bytes) || bytes.len() < 24 || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    if width == 0 || height == 0 {
        return None;
    }
    Some((width, height))
}

/// Dimensões de um PNG em disco lendo somente o cabeçalho (24 bytes).
pub fn file_png_dimensions(path: &Path) -> Option<(u32, u32)> {
    use std::io::Read;
    let mut file = fs::File::open(path).ok()?;
    let mut header = [0u8; 24];
    file.read_exact(&mut header).ok()?;
    png_dimensions(&header)
}

/// `true` quando o arquivo é um PNG menor que o lado extraído atual (ícones
/// 128×128 gravados por versões antigas) e deve ser reextraído do `.exe`.
pub fn png_is_lower_resolution_than_target(path: &Path) -> bool {
    let target = EXTRACTED_ICON_SIZE.max(0) as u32;
    file_png_dimensions(path).is_some_and(|(width, height)| width < target || height < target)
}

fn has_jpeg_signature(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0xFF, 0xD8, 0xFF])
}

fn has_webp_signature(bytes: &[u8]) -> bool {
    bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP"
}

/// Interpreta um data URL `data:image/(png|jpeg|webp);base64,...` vindo do
/// renderer, validando o teto de tamanho e a assinatura real do arquivo (não
/// confia só na extensão/mime declarados). Devolve os bytes e a extensão
/// canônica (`.png`, `.jpg` ou `.webp`).
pub fn parse_raster_data_url(data_url: &str, max_bytes: u64) -> Option<(Vec<u8>, &'static str)> {
    // Limite pré-decodificação (base64 cresce ~4/3; folga para o cabeçalho).
    let max_encoded = max_bytes.saturating_mul(2).min(usize::MAX as u64) as usize;
    if data_url.is_empty() || data_url.len() > max_encoded {
        return None;
    }
    let rest = data_url.strip_prefix("data:")?;
    let (meta, payload) = rest.split_once(',')?;
    let mime = meta.strip_suffix(";base64")?;
    if payload.is_empty() {
        return None;
    }
    let (expected_ext, signature_ok): (&'static str, fn(&[u8]) -> bool) = match mime {
        "image/png" => (".png", has_png_signature),
        "image/jpeg" | "image/jpg" => (".jpg", has_jpeg_signature),
        "image/webp" => (".webp", has_webp_signature),
        _ => return None,
    };
    let bytes = decode_base64(payload)?;
    if bytes.is_empty() || bytes.len() as u64 > max_bytes {
        return None;
    }
    if !signature_ok(&bytes) {
        return None;
    }
    Some((bytes, expected_ext))
}

/// Grava bytes de ícone em `<icons_dir>/<base-segura-do-id><ext>`, sempre dentro
/// da pasta canônica de ícones. `None` para bytes vazios/grandes/extensão fora
/// da allowlist ou falha de escrita.
pub fn write_managed_icon(icons_dir: &Path, id: &str, ext: &str, bytes: &[u8]) -> Option<PathBuf> {
    if bytes.is_empty() || bytes.len() as u64 > ICON_MAX_BYTES {
        return None;
    }
    let ext = normalize_image_extension(ext)?;
    if !matches!(ext, ".png" | ".jpg" | ".jpeg" | ".webp") {
        return None;
    }
    let target = canonical_icon_path(icons_dir, id, ext)?;
    if !path_is_inside_dir(icons_dir, &target) {
        return None;
    }
    fs::create_dir_all(icons_dir).ok()?;
    fs::write(&target, bytes).ok()?;
    Some(target)
}

/// Grava bytes de capa em `<covers_dir>/<base-segura-do-id><ext>`, sempre
/// dentro da pasta canônica de capas do app.
pub fn write_managed_cover(
    covers_dir: &Path,
    id: &str,
    ext: &str,
    bytes: &[u8],
) -> Option<PathBuf> {
    if bytes.is_empty() || bytes.len() as u64 > COVER_MAX_BYTES {
        return None;
    }
    let ext = cover_extension(ext)?;
    let target = canonical_cover_path(covers_dir, id, ext)?;
    if !path_is_inside_dir(covers_dir, &target) {
        return None;
    }
    fs::create_dir_all(covers_dir).ok()?;
    fs::write(&target, bytes).ok()?;
    Some(target)
}

const GENERATED_ICON_PALETTE: [(&str, &str); 8] = [
    ("#e2a33f", "#7a4b12"),
    ("#4f8ef7", "#1e3a8a"),
    ("#38bdf8", "#0c4a6e"),
    ("#a78bfa", "#4c1d95"),
    ("#34d399", "#065f46"),
    ("#f472b6", "#831843"),
    ("#fb7185", "#881337"),
    ("#94a3b8", "#334155"),
];

fn fnv1a_64(input: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in input.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn xml_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            other => out.push(other),
        }
    }
    out
}

/// Iniciais (até 2 letras maiúsculas) para o ícone gerado de fallback.
pub fn generated_icon_initials(name: &str) -> String {
    let mut letters = String::new();
    for word in name.split_whitespace() {
        if let Some(ch) = word.chars().find(|ch| ch.is_alphanumeric()) {
            letters.push(ch.to_ascii_uppercase());
            if letters.chars().count() >= 2 {
                break;
            }
        }
    }
    if letters.is_empty() {
        "?".to_owned()
    } else {
        letters
    }
}

/// SVG 128×128 determinístico usado como ícone padrão de jogos importados
/// (sem rede, sem dependências e sem dados sensíveis — só as iniciais do nome).
pub fn generated_icon_svg(name: &str, id: &str) -> String {
    let initials = generated_icon_initials(name);
    let palette = GENERATED_ICON_PALETTE[(fnv1a_64(id) as usize) % GENERATED_ICON_PALETTE.len()];
    let (start, end) = palette;
    let label = xml_escape(name.trim());
    format!(
        concat!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128" role="img" aria-label="{}">"##,
            r##"<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">"##,
            r##"<stop offset="0" stop-color="{}"/><stop offset="1" stop-color="{}"/>"##,
            r##"</linearGradient></defs>"##,
            r##"<rect width="128" height="128" rx="24" fill="url(#g)"/>"##,
            r##"<text x="64" y="64" dy="0.35em" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="48" font-weight="700" fill="#ffffff">{}</text>"##,
            r##"</svg>"##
        ),
        label, start, end, initials
    )
}

/// Garante o ícone SVG gerado em `<icons_dir>/<base-segura-do-id>.svg` (só
/// grava dentro da pasta canônica de ícones). Devolve o caminho absoluto.
pub fn ensure_generated_icon(icons_dir: &Path, id: &str, name: &str) -> Option<PathBuf> {
    let target = canonical_icon_path(icons_dir, id, ".svg")?;
    if !path_is_inside_dir(icons_dir, &target) {
        return None;
    }
    fs::create_dir_all(icons_dir).ok()?;
    if !target.exists() {
        fs::write(&target, generated_icon_svg(name, id)).ok()?;
    }
    Some(target)
}

// Testes co-localizados (caminhos, base64, leitura de data URL).
#[cfg(test)]
#[path = "icons.test.rs"]
mod tests;
