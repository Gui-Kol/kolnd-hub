//! Enumeração de telas/janelas para o seletor de compartilhamento do Chat
//! (Task 18) — equivalente nativo ao `desktopCapturer` do Electron.
//!
//! No Windows usa apenas APIs Win32/GDI via FFI (sem crates novas):
//! - telas via `EnumDisplayMonitors` + `GetMonitorInfoW`;
//! - janelas visíveis de nível superior via `EnumWindows` (título, retângulo,
//!   ícone e miniatura estática 320×180 via `PrintWindow`/`StretchBlt`);
//! - miniaturas/ícones saem como PNG em `data:image/png;base64,…` gerado por
//!   um encoder PNG mínimo (sem compressão) — nada de dependências externas;
//! - nada é capturado continuamente: cada chamada gera apenas miniaturas
//!   estáticas para o seletor. O stream de captura só começa depois da resposta
//!   explícita do usuário.
//!
//! Nenhum nome/título de janela é logado aqui. Em sistemas não-Windows a
//! enumeração devolve lista vazia (e o loopback de áudio não fica disponível).

use super::media::{RawDisplaySource, CHAT_DISPLAY_THUMBNAIL_HEIGHT, CHAT_DISPLAY_THUMBNAIL_WIDTH};

/// Assinatura PNG (8 bytes).
const PNG_SIGNATURE: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

fn crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

fn adler32(data: &[u8]) -> u32 {
    const MOD_ADLER: u32 = 65_521;
    let mut a: u32 = 1;
    let mut b: u32 = 0;
    for &byte in data {
        a = (a + u32::from(byte)) % MOD_ADLER;
        b = (b + a) % MOD_ADLER;
    }
    (b << 16) | a
}

fn write_zlib_stored(raw: &[u8], out: &mut Vec<u8>) {
    // Cabeçalho zlib: DEFLATE, janela 32 KB, sem dicionário e nível "mais
    // rápido" (o check de FCHECK fecha com 0x78 0x01).
    out.extend_from_slice(&[0x78, 0x01]);
    if raw.is_empty() {
        // Bloco final vazio.
        out.extend_from_slice(&[0x01, 0x00, 0x00, 0xFF, 0xFF]);
    } else {
        let mut offset = 0usize;
        while offset < raw.len() {
            let end = (offset + 65_535).min(raw.len());
            let chunk = &raw[offset..end];
            let is_final = end == raw.len();
            out.push(if is_final { 0x01 } else { 0x00 });
            let len = chunk.len() as u16;
            out.extend_from_slice(&len.to_le_bytes());
            out.extend_from_slice(&(!len).to_le_bytes());
            out.extend_from_slice(chunk);
            offset = end;
        }
    }
    out.extend_from_slice(&adler32(raw).to_be_bytes());
}

fn write_png_chunk(out: &mut Vec<u8>, chunk_type: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let type_start = out.len();
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(data);
    let crc = crc32(&out[type_start..]);
    out.extend_from_slice(&crc.to_be_bytes());
}

/// Codifica pixels RGBA (top-down, 8 bits por canal) em PNG válido (IHDR/IDAT
/// com deflate stored/IEND). Devolve `None` para dimensões inválidas.
pub fn encode_png_rgba(width: u32, height: u32, rgba: &[u8]) -> Option<Vec<u8>> {
    if width == 0 || height == 0 {
        return None;
    }
    let row_bytes = (width as usize).checked_mul(4)?;
    let expected = row_bytes.checked_mul(height as usize)?;
    if rgba.len() != expected {
        return None;
    }
    let mut raw = Vec::with_capacity(expected + height as usize);
    for row in 0..height as usize {
        raw.push(0u8); // filtro None
        let start = row * row_bytes;
        raw.extend_from_slice(&rgba[start..start + row_bytes]);
    }
    let mut zlib = Vec::with_capacity(raw.len() + raw.len() / 65_535 * 5 + 16);
    write_zlib_stored(&raw, &mut zlib);

    let mut out = Vec::with_capacity(zlib.len() + 64);
    out.extend_from_slice(&PNG_SIGNATURE);
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // 8-bit RGBA, sem entrelaçamento
    write_png_chunk(&mut out, b"IHDR", &ihdr);
    write_png_chunk(&mut out, b"IDAT", &zlib);
    write_png_chunk(&mut out, b"IEND", &[]);
    Some(out)
}

/// Converte BGRA (GDI) em RGBA com alfa opaco (miniaturas de tela/janela).
pub fn bgra_to_rgba_opaque(bgra: &[u8]) -> Vec<u8> {
    let mut rgba = Vec::with_capacity(bgra.len());
    for pixel in bgra.as_chunks::<4>().0 {
        rgba.extend_from_slice(&[pixel[2], pixel[1], pixel[0], 255]);
    }
    rgba
}

/// Converte BGRA em RGBA preservando alfa; quando o GDI deixa o canal alfa
/// zerado mas há cor (ícones desenhados via máscara), considera opaco.
pub fn bgra_to_rgba_icon(bgra: &[u8]) -> Vec<u8> {
    let mut rgba = Vec::with_capacity(bgra.len());
    for pixel in bgra.as_chunks::<4>().0 {
        let alpha = if pixel[3] != 0 {
            pixel[3]
        } else if (pixel[0] | pixel[1] | pixel[2]) != 0 {
            255
        } else {
            0
        };
        rgba.extend_from_slice(&[pixel[2], pixel[1], pixel[0], alpha]);
    }
    rgba
}

/// Data URL PNG em base64 a partir de pixels RGBA.
pub fn png_data_url(width: u32, height: u32, rgba: &[u8]) -> Option<String> {
    let png = encode_png_rgba(width, height, rgba)?;
    Some(format!(
        "data:image/png;base64,{}",
        crate::system::base64_encode(&png)
    ))
}

/// Enumera telas e janelas visíveis (até `max_sources`) com miniaturas
/// estáticas. Devolve dados brutos que passam por
/// `normalize_chat_display_sources` antes de sair do backend.
#[cfg(windows)]
pub fn enumerate_display_sources(max_sources: usize) -> Vec<RawDisplaySource> {
    win::enumerate_display_sources(max_sources)
}

#[cfg(not(windows))]
pub fn enumerate_display_sources(_max_sources: usize) -> Vec<RawDisplaySource> {
    Vec::new()
}

#[cfg(windows)]
mod win {
    use super::{bgra_to_rgba_icon, bgra_to_rgba_opaque, png_data_url, RawDisplaySource};
    use super::{CHAT_DISPLAY_THUMBNAIL_HEIGHT, CHAT_DISPLAY_THUMBNAIL_WIDTH};
    use std::ffi::c_void;
    use std::ptr;

    type Bool = i32;
    type Dword = u32;
    type Hdc = *mut c_void;
    type Hbitmap = *mut c_void;
    type Hgdiobj = *mut c_void;
    type Hicon = *mut c_void;
    type Hmonitor = *mut c_void;
    type Hwnd = *mut c_void;
    type Lparam = isize;
    type Wparam = usize;
    type Lresult = isize;

    const TW: i32 = CHAT_DISPLAY_THUMBNAIL_WIDTH as i32;
    const TH: i32 = CHAT_DISPLAY_THUMBNAIL_HEIGHT as i32;
    const ICON_SIZE: i32 = 32;
    const SRCCOPY: u32 = 0x00CC_0020;
    const CAPTUREBLT: u32 = 0x4000_0000;
    const PW_RENDERFULLCONTENT: u32 = 0x0000_0002;
    const DIB_RGB_COLORS: u32 = 0;
    const BI_RGB: u32 = 0;
    const HALFTONE: i32 = 4;
    const WM_GETICON: u32 = 0x007F;
    const ICON_SMALL: usize = 0;
    const ICON_BIG: usize = 1;
    const ICON_SMALL2: usize = 2;
    const GCLP_HICON: i32 = -14;
    const GCLP_HICONSM: i32 = -34;
    const GWL_EXSTYLE: i32 = -20;
    const WS_EX_TOOLWINDOW: isize = 0x0000_0080;
    const DWMWA_CLOAKED: u32 = 14;
    const DI_NORMAL: u32 = 3;
    const MAX_PRINT_PIXELS: i64 = 4_000_000;
    const MIN_WINDOW_SIZE: i32 = 16;
    const MAX_TITLE_CHARS: usize = 511;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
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
        header: BitmapInfoHeader,
        colors: [u32; 1],
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn EnumDisplayMonitors(
            hdc: Hdc,
            lprc_clip: *const Rect,
            callback: unsafe extern "system" fn(Hmonitor, Hdc, *mut Rect, Lparam) -> Bool,
            data: Lparam,
        ) -> Bool;
        fn GetMonitorInfoW(monitor: Hmonitor, info: *mut MonitorInfo) -> Bool;
        fn EnumWindows(
            callback: unsafe extern "system" fn(Hwnd, Lparam) -> Bool,
            lparam: Lparam,
        ) -> Bool;
        fn IsWindowVisible(hwnd: Hwnd) -> Bool;
        fn IsIconic(hwnd: Hwnd) -> Bool;
        fn GetWindowTextLengthW(hwnd: Hwnd) -> i32;
        fn GetWindowTextW(hwnd: Hwnd, buffer: *mut u16, max_count: i32) -> i32;
        fn GetWindowRect(hwnd: Hwnd, rect: *mut Rect) -> Bool;
        fn GetWindowThreadProcessId(hwnd: Hwnd, pid: *mut Dword) -> Dword;
        fn GetWindowLongPtrW(hwnd: Hwnd, index: i32) -> isize;
        fn GetClassLongPtrW(hwnd: Hwnd, index: i32) -> isize;
        fn GetDC(hwnd: Hwnd) -> Hdc;
        fn ReleaseDC(hwnd: Hwnd, hdc: Hdc) -> i32;
        fn PrintWindow(hwnd: Hwnd, hdc: Hdc, flags: u32) -> Bool;
        fn SendMessageW(hwnd: Hwnd, msg: u32, wparam: Wparam, lparam: Lparam) -> Lresult;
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
        ) -> Bool;
    }

    #[link(name = "gdi32")]
    unsafe extern "system" {
        fn CreateCompatibleDC(hdc: Hdc) -> Hdc;
        fn CreateCompatibleBitmap(hdc: Hdc, width: i32, height: i32) -> Hbitmap;
        fn SelectObject(hdc: Hdc, object: Hgdiobj) -> Hgdiobj;
        fn DeleteObject(object: Hgdiobj) -> Bool;
        fn DeleteDC(hdc: Hdc) -> Bool;
        fn StretchBlt(
            dst: Hdc,
            x_dst: i32,
            y_dst: i32,
            w_dst: i32,
            h_dst: i32,
            src: Hdc,
            x_src: i32,
            y_src: i32,
            w_src: i32,
            h_src: i32,
            rop: u32,
        ) -> Bool;
        fn SetStretchBltMode(hdc: Hdc, mode: i32) -> i32;
        fn GetDIBits(
            hdc: Hdc,
            bitmap: Hbitmap,
            start: u32,
            lines: u32,
            bits: *mut c_void,
            info: *mut BitmapInfo,
            usage: u32,
        ) -> i32;
    }

    #[link(name = "dwmapi")]
    unsafe extern "system" {
        fn DwmGetWindowAttribute(hwnd: Hwnd, attribute: u32, value: *mut c_void, size: u32) -> i32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcessId() -> Dword;
    }

    struct WindowCandidate {
        hwnd: Hwnd,
        hwnd_key: usize,
        title: String,
        rect: Rect,
    }

    struct WindowEnumContext<'a> {
        items: &'a mut Vec<WindowCandidate>,
        own_pid: Dword,
        limit: usize,
    }

    unsafe extern "system" fn enum_monitor_proc(
        monitor: Hmonitor,
        _hdc: Hdc,
        _rect: *mut Rect,
        lparam: Lparam,
    ) -> Bool {
        // SAFETY: `lparam` aponta para o Vec<Rect> vivo durante EnumDisplayMonitors.
        let monitors = unsafe { &mut *(lparam as *mut Vec<Rect>) };
        let mut info = MonitorInfo {
            cb_size: std::mem::size_of::<MonitorInfo>() as u32,
            rc_monitor: Rect::default(),
            rc_work: Rect::default(),
            dw_flags: 0,
        };
        // SAFETY: `info` é válido e `cb_size` está preenchido.
        let ok = unsafe { GetMonitorInfoW(monitor, &mut info) } != 0;
        if ok {
            monitors.push(info.rc_monitor);
        }
        1
    }

    unsafe extern "system" fn enum_window_proc(hwnd: Hwnd, lparam: Lparam) -> Bool {
        // SAFETY: `lparam` aponta para o WindowEnumContext vivo durante EnumWindows.
        let ctx = unsafe { &mut *(lparam as *mut WindowEnumContext<'_>) };
        if ctx.items.len() >= ctx.limit {
            return 0;
        }
        // SAFETY: handles Win32 válidos fornecidos pelo próprio EnumWindows.
        unsafe {
            if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                return 1;
            }
            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            if (ex_style & WS_EX_TOOLWINDOW) != 0 {
                return 1;
            }
            let title_len = GetWindowTextLengthW(hwnd);
            if title_len <= 0 {
                return 1;
            }
            let mut pid: Dword = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == ctx.own_pid {
                return 1;
            }
            let mut cloaked: u32 = 0;
            let cloaked_result = DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                &mut cloaked as *mut u32 as *mut c_void,
                std::mem::size_of::<u32>() as u32,
            );
            if cloaked_result == 0 && cloaked != 0 {
                return 1;
            }
            let mut rect = Rect::default();
            if GetWindowRect(hwnd, &mut rect) == 0 {
                return 1;
            }
            if rect.right - rect.left < MIN_WINDOW_SIZE || rect.bottom - rect.top < MIN_WINDOW_SIZE
            {
                return 1;
            }
            let capacity = (title_len as usize).min(MAX_TITLE_CHARS) + 1;
            let mut buffer = vec![0u16; capacity];
            let copied = GetWindowTextW(hwnd, buffer.as_mut_ptr(), capacity as i32);
            if copied <= 0 {
                return 1;
            }
            buffer.truncate(copied as usize);
            let title = String::from_utf16_lossy(&buffer);
            if title.trim().is_empty() {
                return 1;
            }
            ctx.items.push(WindowCandidate {
                hwnd,
                hwnd_key: hwnd as usize,
                title,
                rect,
            });
        }
        1
    }

    /// Lê os pixels BGRA de um bitmap já desenhado (fora do DC).
    unsafe fn read_bitmap_bgra(
        mem_dc: Hdc,
        bitmap: Hbitmap,
        width: i32,
        height: i32,
    ) -> Option<Vec<u8>> {
        let mut info = BitmapInfo {
            header: BitmapInfoHeader {
                bi_size: std::mem::size_of::<BitmapInfoHeader>() as u32,
                bi_width: width,
                // Altura negativa = linhas top-down.
                bi_height: -height,
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_RGB,
                bi_size_image: 0,
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            colors: [0],
        };
        let pixel_count = (width as usize).checked_mul(height as usize)?;
        let mut buffer = vec![0u8; pixel_count.checked_mul(4)?];
        // SAFETY: buffer/info têm o tamanho declarado e o bitmap não está selecionado.
        let lines = unsafe {
            GetDIBits(
                mem_dc,
                bitmap,
                0,
                height as u32,
                buffer.as_mut_ptr() as *mut c_void,
                &mut info,
                DIB_RGB_COLORS,
            )
        };
        if lines == 0 {
            return None;
        }
        Some(buffer)
    }

    fn capture_screen_rect(rect: Rect) -> Option<String> {
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        if width <= 0 || height <= 0 {
            return None;
        }
        // SAFETY: chamadas GDI/Win32 com handles criados e liberados no escopo.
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
            let bitmap = CreateCompatibleBitmap(screen_dc, TW, TH);
            if bitmap.is_null() {
                DeleteDC(mem_dc);
                ReleaseDC(ptr::null_mut(), screen_dc);
                return None;
            }
            let old = SelectObject(mem_dc, bitmap);
            SetStretchBltMode(mem_dc, HALFTONE);
            let drawn = StretchBlt(
                mem_dc,
                0,
                0,
                TW,
                TH,
                screen_dc,
                rect.left,
                rect.top,
                width,
                height,
                SRCCOPY | CAPTUREBLT,
            ) != 0;
            SelectObject(mem_dc, old);
            let pixels = if drawn {
                read_bitmap_bgra(mem_dc, bitmap, TW, TH)
            } else {
                None
            };
            DeleteObject(bitmap);
            DeleteDC(mem_dc);
            ReleaseDC(ptr::null_mut(), screen_dc);
            let bgra = pixels?;
            png_data_url(
                CHAT_DISPLAY_THUMBNAIL_WIDTH,
                CHAT_DISPLAY_THUMBNAIL_HEIGHT,
                &bgra_to_rgba_opaque(&bgra),
            )
        }
    }

    fn capture_window_thumbnail(candidate: &WindowCandidate) -> Option<String> {
        let width = candidate.rect.right - candidate.rect.left;
        let height = candidate.rect.bottom - candidate.rect.top;
        if width < MIN_WINDOW_SIZE || height < MIN_WINDOW_SIZE {
            return None;
        }
        // SAFETY: chamadas GDI/Win32 com handles criados e liberados no escopo.
        unsafe {
            let screen_dc = GetDC(ptr::null_mut());
            if screen_dc.is_null() {
                return None;
            }
            let dest_dc = CreateCompatibleDC(screen_dc);
            let dest_bitmap = CreateCompatibleBitmap(screen_dc, TW, TH);
            if dest_dc.is_null() || dest_bitmap.is_null() {
                if !dest_bitmap.is_null() {
                    DeleteObject(dest_bitmap);
                }
                if !dest_dc.is_null() {
                    DeleteDC(dest_dc);
                }
                ReleaseDC(ptr::null_mut(), screen_dc);
                return None;
            }
            let dest_old = SelectObject(dest_dc, dest_bitmap);
            SetStretchBltMode(dest_dc, HALFTONE);

            let mut drawn = false;
            if i64::from(width) * i64::from(height) <= MAX_PRINT_PIXELS {
                let src_dc = CreateCompatibleDC(screen_dc);
                if !src_dc.is_null() {
                    let src_bitmap = CreateCompatibleBitmap(screen_dc, width, height);
                    if !src_bitmap.is_null() {
                        let src_old = SelectObject(src_dc, src_bitmap);
                        let printed = PrintWindow(candidate.hwnd, src_dc, PW_RENDERFULLCONTENT)
                            != 0
                            || PrintWindow(candidate.hwnd, src_dc, 0) != 0;
                        if printed {
                            drawn = StretchBlt(
                                dest_dc, 0, 0, TW, TH, src_dc, 0, 0, width, height, SRCCOPY,
                            ) != 0;
                        }
                        SelectObject(src_dc, src_old);
                        DeleteObject(src_bitmap);
                    }
                    DeleteDC(src_dc);
                }
            }
            if !drawn {
                // Fallback: captura a área visível da janela na tela.
                drawn = StretchBlt(
                    dest_dc,
                    0,
                    0,
                    TW,
                    TH,
                    screen_dc,
                    candidate.rect.left,
                    candidate.rect.top,
                    width,
                    height,
                    SRCCOPY | CAPTUREBLT,
                ) != 0;
            }
            SelectObject(dest_dc, dest_old);
            let pixels = if drawn {
                read_bitmap_bgra(dest_dc, dest_bitmap, TW, TH)
            } else {
                None
            };
            DeleteObject(dest_bitmap);
            DeleteDC(dest_dc);
            ReleaseDC(ptr::null_mut(), screen_dc);
            let bgra = pixels?;
            png_data_url(
                CHAT_DISPLAY_THUMBNAIL_WIDTH,
                CHAT_DISPLAY_THUMBNAIL_HEIGHT,
                &bgra_to_rgba_opaque(&bgra),
            )
        }
    }

    fn window_icon_data_url(hwnd: Hwnd) -> Option<String> {
        // SAFETY: consultas Win32 somente leitura; handles GDI criados/liberados.
        unsafe {
            let mut icon = SendMessageW(hwnd, WM_GETICON, ICON_SMALL2, 0) as usize as Hicon;
            if icon.is_null() {
                icon = SendMessageW(hwnd, WM_GETICON, ICON_BIG, 0) as usize as Hicon;
            }
            if icon.is_null() {
                icon = SendMessageW(hwnd, WM_GETICON, ICON_SMALL, 0) as usize as Hicon;
            }
            if icon.is_null() {
                icon = GetClassLongPtrW(hwnd, GCLP_HICONSM) as usize as Hicon;
            }
            if icon.is_null() {
                icon = GetClassLongPtrW(hwnd, GCLP_HICON) as usize as Hicon;
            }
            if icon.is_null() {
                return None;
            }
            let screen_dc = GetDC(ptr::null_mut());
            if screen_dc.is_null() {
                return None;
            }
            let mem_dc = CreateCompatibleDC(screen_dc);
            if mem_dc.is_null() {
                ReleaseDC(ptr::null_mut(), screen_dc);
                return None;
            }
            let bitmap = CreateCompatibleBitmap(screen_dc, ICON_SIZE, ICON_SIZE);
            if bitmap.is_null() {
                DeleteDC(mem_dc);
                ReleaseDC(ptr::null_mut(), screen_dc);
                return None;
            }
            let old = SelectObject(mem_dc, bitmap);
            let drawn = DrawIconEx(
                mem_dc,
                0,
                0,
                icon,
                ICON_SIZE,
                ICON_SIZE,
                0,
                ptr::null_mut(),
                DI_NORMAL,
            ) != 0;
            SelectObject(mem_dc, old);
            let pixels = if drawn {
                read_bitmap_bgra(mem_dc, bitmap, ICON_SIZE, ICON_SIZE)
            } else {
                None
            };
            DeleteObject(bitmap);
            DeleteDC(mem_dc);
            ReleaseDC(ptr::null_mut(), screen_dc);
            let bgra = pixels?;
            png_data_url(
                ICON_SIZE as u32,
                ICON_SIZE as u32,
                &bgra_to_rgba_icon(&bgra),
            )
        }
    }

    pub fn enumerate_display_sources(max_sources: usize) -> Vec<RawDisplaySource> {
        if max_sources == 0 {
            return Vec::new();
        }
        let mut sources = Vec::new();

        let mut monitors: Vec<Rect> = Vec::new();
        // SAFETY: o callback só recebe um ponteiro para `monitors`, vivo na chamada.
        unsafe {
            EnumDisplayMonitors(
                ptr::null_mut(),
                ptr::null(),
                enum_monitor_proc,
                &mut monitors as *mut Vec<Rect> as Lparam,
            );
        }
        let screen_limit = monitors.len().min(max_sources);
        for (index, rect) in monitors.iter().take(screen_limit).enumerate() {
            if sources.len() >= max_sources {
                return sources;
            }
            sources.push(RawDisplaySource {
                id: format!("screen:{index}"),
                name: format!("Tela {}", index + 1),
                thumbnail_data_url: capture_screen_rect(*rect),
                icon_data_url: None,
                display_id: Some(index.to_string()),
                is_screen: Some(true),
            });
        }

        let remaining = max_sources.saturating_sub(sources.len());
        if remaining == 0 {
            return sources;
        }
        let mut windows: Vec<WindowCandidate> = Vec::new();
        // SAFETY: `GetCurrentProcessId` não recebe argumentos.
        let own_pid = unsafe { GetCurrentProcessId() };
        let mut context = WindowEnumContext {
            items: &mut windows,
            own_pid,
            limit: remaining,
        };
        // SAFETY: o callback só recebe um ponteiro para `context`, vivo na chamada.
        unsafe {
            EnumWindows(
                enum_window_proc,
                &mut context as *mut WindowEnumContext<'_> as Lparam,
            );
        }
        for candidate in windows {
            if sources.len() >= max_sources {
                break;
            }
            let thumbnail = capture_window_thumbnail(&candidate);
            let icon = window_icon_data_url(candidate.hwnd);
            sources.push(RawDisplaySource {
                id: format!("window:{}", candidate.hwnd_key),
                name: candidate.title,
                thumbnail_data_url: thumbnail,
                icon_data_url: icon,
                display_id: None,
                is_screen: Some(false),
            });
        }
        sources
    }
}

// Testes co-localizados (encoder PNG, conversão BGRA→RGBA e data URL).
#[cfg(test)]
#[path = "sources.test.rs"]
mod tests;
