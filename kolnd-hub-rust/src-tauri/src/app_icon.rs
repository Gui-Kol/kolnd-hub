//! Resolução do executável e extração do ícone para `app_preview_icon`.
//!
//! Espelha o pipeline de `previewAppIcon`/`previewExeIcon` do Electron
//! (`kolnd-hub/src/main/appIcon.ts` + `games/icons.ts`):
//! - o primeiro token da linha de comando (respeitando aspas, como
//!   `splitCommandLine`) precisa terminar em `.exe`;
//! - `%VAR%` e `~` são expandidos e caminhos relativos resolvem contra o `cwd`
//!   informado ou a base do Hub;
//! - o ícone é extraído do próprio `.exe` (`ExtractIconExW`, com fallback para o
//!   ícone do shell via `SHGetFileInfoW`), desenhado num DIB 32-bit e
//!   codificado em PNG/data URL local (sem dependências externas, sem rede).
//!
//! A extração nunca lê rede nem loga o caminho recebido.

#![allow(dead_code)]

use crate::path_utils;
use std::path::{Path, PathBuf};

/// Tamanho (lado) do ícone gerado em pixels.
pub const PREVIEW_ICON_SIZE: i32 = 48;

/// Falhas de resolução do comando antes de tocar no executável.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum PreviewIconError {
    #[error("O comando não contém um executável.")]
    EmptyCommand,
    #[error("O comando não aponta para um arquivo .exe.")]
    NotExe,
}

/// Primeiro token de uma linha de comando com as mesmas regras de
/// `splitCommandLine` do Electron: aspas duplas/simples agrupam e são
/// removidas, `\"` dentro de aspas duplas vira aspa literal e espaços/tabs
/// separam tokens fora de aspas. `\` fora de aspas não escapa.
pub fn first_command_token(command: &str) -> Option<String> {
    let chars: Vec<char> = command.chars().collect();
    let mut tokens: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_quotes: Option<char> = None;
    let mut has_token = false;
    let mut index = 0usize;
    while index < chars.len() {
        let ch = chars[index];
        match in_quotes {
            Some('"') => {
                if ch == '\\' && chars.get(index + 1) == Some(&'"') {
                    current.push('"');
                    index += 2;
                    continue;
                }
                if ch == '"' {
                    in_quotes = None;
                } else {
                    current.push(ch);
                }
            }
            Some('\'') => {
                if ch == '\'' {
                    in_quotes = None;
                } else {
                    current.push(ch);
                }
            }
            _ => {
                if ch == '"' || ch == '\'' {
                    in_quotes = Some(ch);
                    has_token = true;
                } else if ch.is_whitespace() {
                    if has_token || !current.is_empty() {
                        tokens.push(std::mem::take(&mut current));
                        has_token = false;
                    }
                } else {
                    current.push(ch);
                    has_token = true;
                }
            }
        }
        index += 1;
    }
    if has_token || !current.is_empty() {
        tokens.push(current);
    }
    tokens.into_iter().find(|token| !token.is_empty())
}

/// Resolve o executável do comando com injeção de home/lookup de ambiente
/// (usado nos testes sem tocar no ambiente real).
pub fn resolve_preview_exe_with(
    command: &str,
    cwd: &str,
    base_dir: &Path,
    home: Option<&Path>,
    lookup: impl Fn(&str) -> Option<String>,
) -> Result<PathBuf, PreviewIconError> {
    let token = first_command_token(command).ok_or(PreviewIconError::EmptyCommand)?;
    if !token.to_ascii_lowercase().ends_with(".exe") {
        return Err(PreviewIconError::NotExe);
    }
    let expanded_token = path_utils::expand_path_with(&token, home, &lookup);
    let token_path = Path::new(&expanded_token);
    if token_path.is_absolute() {
        return Ok(path_utils::normalize_lexical(token_path));
    }
    let base = if cwd.trim().is_empty() {
        path_utils::normalize_lexical(base_dir)
    } else {
        path_utils::resolve_path_with(base_dir, cwd, home, &lookup)
    };
    Ok(path_utils::normalize_lexical(&base.join(token_path)))
}

/// Resolve o executável usando o ambiente atual.
pub fn resolve_preview_exe(
    command: &str,
    cwd: &str,
    base_dir: &Path,
) -> Result<PathBuf, PreviewIconError> {
    let home = path_utils::default_home_dir();
    resolve_preview_exe_with(command, cwd, base_dir, home.as_deref(), |name| {
        std::env::var(name).ok()
    })
}

/// Data URL PNG do ícone de um executável existente; `None` se não houver
/// ícone utilizável ou fora do Windows.
#[cfg(windows)]
pub fn exe_icon_data_url(exe_path: &Path) -> Option<String> {
    win::exe_icon_data_url(exe_path)
}

/// Fora do Windows não há extração nativa: devolve `None`.
#[cfg(not(windows))]
pub fn exe_icon_data_url(_exe_path: &Path) -> Option<String> {
    None
}

#[cfg(windows)]
mod win {
    use super::PREVIEW_ICON_SIZE;
    use crate::chat::sources::{bgra_to_rgba_icon, png_data_url};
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

    fn render_hicon(icon: Hicon) -> Option<String> {
        if icon.is_null() {
            return None;
        }
        // SAFETY: handles GDI criados/liberados neste bloco; `DrawIconEx` lê o
        // HICON recebido e escreve no DIB de tamanho fixo `PREVIEW_ICON_SIZE`.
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
                    bi_width: PREVIEW_ICON_SIZE,
                    bi_height: -PREVIEW_ICON_SIZE, // top-down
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
                PREVIEW_ICON_SIZE,
                PREVIEW_ICON_SIZE,
                0,
                ptr::null_mut(),
                DI_NORMAL,
            ) != 0;
            SelectObject(mem_dc, old);
            let result = if drawn {
                let size = PREVIEW_ICON_SIZE as usize;
                let len = size * size * 4;
                let bgra = std::slice::from_raw_parts(bits as *const u8, len);
                png_data_url(
                    PREVIEW_ICON_SIZE as u32,
                    PREVIEW_ICON_SIZE as u32,
                    &bgra_to_rgba_icon(bgra),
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

    pub fn exe_icon_data_url(exe_path: &Path) -> Option<String> {
        if !exe_path.is_file() {
            return None;
        }
        let path_wide: Vec<u16> = exe_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        // Primeiro o ícone embutido no PE (mesmo que a barra de tarefas usa).
        let mut large: Hicon = ptr::null_mut();
        // SAFETY: `path_wide` é UTF-16 terminado em NUL e o out-param é local.
        let extracted =
            unsafe { ExtractIconExW(path_wide.as_ptr(), 0, &mut large, ptr::null_mut(), 1) };
        if extracted > 0 && !large.is_null() {
            let rendered = render_hicon(large);
            // SAFETY: HICON devolvido por ExtractIconExW pertence ao chamador.
            unsafe {
                DestroyIcon(large);
            }
            if rendered.is_some() {
                return rendered;
            }
        }

        // Fallback: ícone do shell para o arquivo (inclui o genérico de .exe).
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
        let rendered = render_hicon(info.h_icon);
        // SAFETY: HICON devolvido por SHGetFileInfoW pertence ao chamador.
        unsafe {
            DestroyIcon(info.h_icon);
        }
        rendered
    }
}

#[cfg(test)]
#[path = "app_icon.test.rs"]
mod tests;
