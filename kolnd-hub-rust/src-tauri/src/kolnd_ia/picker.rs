//! Seletor nativo de pasta do Windows para a pasta de trabalho do OpenCode.
//!
//! Implementação própria via FFI Win32/COM (sem dependências novas), no mesmo
//! espírito do diálogo "salvar como" do módulo de configurações:
//! `CoInitializeEx` em apartamento STA na thread chamadora (sempre uma thread
//! `spawn_blocking`, nunca a thread do handler IPC/WebView2), criação do
//! `IFileOpenDialog` pelo `CoCreateInstance`, opções `FOS_PICKFOLDERS |
//! FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST`, `Show` modal dono da janela
//! principal e leitura do resultado via `IShellItem::GetDisplayName`.
//!
//! O caminho devolvido ainda passa pela validação de `prefs.rs` (absoluto,
//! existente e diretório) antes de ser persistido. Cancelar o diálogo devolve
//! `Ok(None)` e não altera nada.

use std::path::PathBuf;

/// Falhas ao abrir o seletor nativo (mensagem fixa; nunca inclui caminho).
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum PickFolderError {
    #[error("seletor de pastas indisponível neste sistema")]
    Unsupported,
    #[error("falha ao abrir o seletor de pastas")]
    Failed,
}

/// Converte unidades UTF-16 (sem o NUL final) em caminho `PathBuf`.
pub(crate) fn utf16_units_to_path(units: &[u16]) -> Option<PathBuf> {
    let text = String::from_utf16(units).ok()?;
    if text.is_empty() {
        None
    } else {
        Some(PathBuf::from(text))
    }
}

#[cfg(windows)]
mod win {
    use super::{utf16_units_to_path, PickFolderError};
    use std::ffi::c_void;
    use std::path::PathBuf;
    use std::ptr;

    #[repr(C)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    // CLSID_FileOpenDialog {DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7}
    const CLSID_FILE_OPEN_DIALOG: Guid = Guid {
        data1: 0xDC1C_5A9C,
        data2: 0xE88A,
        data3: 0x4DDE,
        data4: [0xA5, 0xA1, 0x60, 0xF8, 0x2A, 0x20, 0xAE, 0xF7],
    };
    // IID_IFileOpenDialog {D57C7288-D4AD-4768-BE02-9D969532D960}
    const IID_IFILE_OPEN_DIALOG: Guid = Guid {
        data1: 0xD57C_7288,
        data2: 0xD4AD,
        data3: 0x4768,
        data4: [0xBE, 0x02, 0x9D, 0x96, 0x95, 0x32, 0xD9, 0x60],
    };
    const CLSCTX_INPROC_SERVER: u32 = 0x1;
    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const FOS_PICKFOLDERS: u32 = 0x0000_0020;
    const FOS_FORCEFILESYSTEM: u32 = 0x0000_0040;
    const FOS_PATHMUSTEXIST: u32 = 0x0000_0800;
    const SIGDN_FILESYSPATH: i32 = 0x8005_8000u32 as i32;
    const HRESULT_CANCELLED: i32 = 0x8007_04C7u32 as i32;
    const MAX_PATH_UNITS: usize = 32_768;

    // Índices de vtable (herança COM: IUnknown → IModalWindow → IFileDialog →
    // IFileOpenDialog):
    // IUnknown: QueryInterface 0, AddRef 1, Release 2
    // IModalWindow: Show 3
    // IFileDialog: ... SetOptions 9, GetOptions 10, ... SetTitle 17,
    //              ... GetResult 20, ...
    // IShellItem: ... GetDisplayName 5, ...
    const SLOT_RELEASE: usize = 2;
    const SLOT_SHOW: usize = 3;
    const SLOT_SET_OPTIONS: usize = 9;
    const SLOT_GET_OPTIONS: usize = 10;
    const SLOT_SET_TITLE: usize = 17;
    const SLOT_GET_RESULT: usize = 20;
    const SLOT_GET_DISPLAY_NAME: usize = 5;

    type ReleaseFn = unsafe extern "system" fn(*mut c_void) -> u32;
    type ShowFn = unsafe extern "system" fn(*mut c_void, *mut c_void) -> i32;
    type SetOptionsFn = unsafe extern "system" fn(*mut c_void, u32) -> i32;
    type GetOptionsFn = unsafe extern "system" fn(*mut c_void, *mut u32) -> i32;
    type SetTitleFn = unsafe extern "system" fn(*mut c_void, *const u16) -> i32;
    type GetResultFn = unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> i32;
    type GetDisplayNameFn = unsafe extern "system" fn(*mut c_void, i32, *mut *mut u16) -> i32;

    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoInitializeEx(reserved: *mut c_void, coinit: u32) -> i32;
        fn CoUninitialize();
        fn CoCreateInstance(
            rclsid: *const Guid,
            outer: *mut c_void,
            clsctx: u32,
            riid: *const Guid,
            ppv: *mut *mut c_void,
        ) -> i32;
        fn CoTaskMemFree(pv: *mut c_void);
    }

    /// Lê o ponteiro de função no índice da vtable do objeto COM.
    unsafe fn vtable_slot(instance: *mut c_void, index: usize) -> *const c_void {
        // SAFETY: `instance` é um ponteiro COM válido; a vtable é um array de
        // ponteiros de função terminado apenas pelo uso (índices checados).
        let table = unsafe { *(instance as *const *const *const c_void) };
        unsafe { *table.add(index) }
    }

    unsafe fn call_release(instance: *mut c_void) {
        if instance.is_null() {
            return;
        }
        // SAFETY: método 2 de IUnknown em qualquer interface COM.
        let func: ReleaseFn = unsafe { std::mem::transmute(vtable_slot(instance, SLOT_RELEASE)) };
        unsafe {
            func(instance);
        }
    }

    unsafe fn call_show(dialog: *mut c_void, owner: isize) -> i32 {
        // SAFETY: `dialog` é um IFileOpenDialog válido; `Show` é o método 3.
        let func: ShowFn = unsafe { std::mem::transmute(vtable_slot(dialog, SLOT_SHOW)) };
        unsafe { func(dialog, owner as *mut c_void) }
    }

    unsafe fn call_get_options(dialog: *mut c_void) -> Result<u32, i32> {
        let func: GetOptionsFn =
            unsafe { std::mem::transmute(vtable_slot(dialog, SLOT_GET_OPTIONS)) };
        let mut options = 0u32;
        let hr = unsafe { func(dialog, &mut options) };
        if hr < 0 {
            Err(hr)
        } else {
            Ok(options)
        }
    }

    unsafe fn call_set_options(dialog: *mut c_void, options: u32) -> Result<(), i32> {
        let func: SetOptionsFn =
            unsafe { std::mem::transmute(vtable_slot(dialog, SLOT_SET_OPTIONS)) };
        let hr = unsafe { func(dialog, options) };
        if hr < 0 {
            Err(hr)
        } else {
            Ok(())
        }
    }

    unsafe fn call_set_title(dialog: *mut c_void, title: *const u16) -> Result<(), i32> {
        let func: SetTitleFn = unsafe { std::mem::transmute(vtable_slot(dialog, SLOT_SET_TITLE)) };
        let hr = unsafe { func(dialog, title) };
        if hr < 0 {
            Err(hr)
        } else {
            Ok(())
        }
    }

    unsafe fn call_get_result(dialog: *mut c_void) -> Result<*mut c_void, i32> {
        let func: GetResultFn =
            unsafe { std::mem::transmute(vtable_slot(dialog, SLOT_GET_RESULT)) };
        let mut item: *mut c_void = ptr::null_mut();
        let hr = unsafe { func(dialog, &mut item) };
        if hr < 0 || item.is_null() {
            Err(hr)
        } else {
            Ok(item)
        }
    }

    unsafe fn call_get_display_name(item: *mut c_void, sigdn: i32) -> Result<*mut u16, i32> {
        let func: GetDisplayNameFn =
            unsafe { std::mem::transmute(vtable_slot(item, SLOT_GET_DISPLAY_NAME)) };
        let mut name: *mut u16 = ptr::null_mut();
        let hr = unsafe { func(item, sigdn, &mut name) };
        if hr < 0 || name.is_null() {
            Err(hr)
        } else {
            Ok(name)
        }
    }

    unsafe fn read_wide_ptr(ptr: *const u16) -> Option<PathBuf> {
        if ptr.is_null() {
            return None;
        }
        let mut units = Vec::new();
        for index in 0..MAX_PATH_UNITS {
            // SAFETY: a string devolvida por `GetDisplayName` é terminada em NUL
            // e pertence ao CoTaskMem até `CoTaskMemFree`.
            let unit = unsafe { *ptr.add(index) };
            if unit == 0 {
                break;
            }
            units.push(unit);
        }
        if units.len() >= MAX_PATH_UNITS {
            return None;
        }
        utf16_units_to_path(&units)
    }

    pub fn pick(title: &str, owner: Option<isize>) -> Result<Option<PathBuf>, PickFolderError> {
        // SAFETY: inicializa o apartamento COM nesta thread dedicada.
        let init = unsafe { CoInitializeEx(ptr::null_mut(), COINIT_APARTMENTTHREADED) };
        if init < 0 {
            return Err(PickFolderError::Failed);
        }
        let result = pick_inner(title, owner);
        // SAFETY: par do CoInitializeEx bem-sucedido (S_OK/S_FALSE).
        unsafe {
            CoUninitialize();
        }
        result
    }

    fn pick_inner(title: &str, owner: Option<isize>) -> Result<Option<PathBuf>, PickFolderError> {
        let mut dialog: *mut c_void = ptr::null_mut();
        // SAFETY: CLSID/IID são GUIDs estáticos válidos e `dialog` é out-param.
        let create_hr = unsafe {
            CoCreateInstance(
                &CLSID_FILE_OPEN_DIALOG,
                ptr::null_mut(),
                CLSCTX_INPROC_SERVER,
                &IID_IFILE_OPEN_DIALOG,
                &mut dialog,
            )
        };
        if create_hr < 0 || dialog.is_null() {
            return Err(PickFolderError::Failed);
        }

        let outcome = (|| -> Result<Option<PathBuf>, PickFolderError> {
            let options =
                unsafe { call_get_options(dialog) }.map_err(|_| PickFolderError::Failed)?;
            unsafe {
                call_set_options(
                    dialog,
                    options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST,
                )
            }
            .map_err(|_| PickFolderError::Failed)?;

            let title_wide: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
            unsafe { call_set_title(dialog, title_wide.as_ptr()) }
                .map_err(|_| PickFolderError::Failed)?;

            let show_hr = unsafe { call_show(dialog, owner.unwrap_or(0)) };
            if show_hr == HRESULT_CANCELLED {
                return Ok(None);
            }
            if show_hr < 0 {
                return Err(PickFolderError::Failed);
            }

            let item = unsafe { call_get_result(dialog) }.map_err(|_| PickFolderError::Failed)?;
            let name_ptr = match unsafe { call_get_display_name(item, SIGDN_FILESYSPATH) } {
                Ok(ptr) => ptr,
                Err(_) => {
                    unsafe { call_release(item) };
                    return Err(PickFolderError::Failed);
                }
            };
            let path = unsafe { read_wide_ptr(name_ptr) };
            // SAFETY: `name_ptr` foi alocado pelo shell via CoTaskMemAlloc.
            unsafe { CoTaskMemFree(name_ptr as *mut c_void) };
            // SAFETY: `item` é um IShellItem que ainda não foi liberado.
            unsafe { call_release(item) };
            let Some(path) = path else {
                return Err(PickFolderError::Failed);
            };
            Ok(Some(path))
        })();

        // SAFETY: `dialog` é um IFileOpenDialog válido criado nesta função.
        unsafe { call_release(dialog) };
        outcome
    }
}

/// Abre o seletor nativo de pasta (modal do `owner` HWND, quando informado).
/// Retorna `Ok(None)` quando o usuário cancela.
pub fn pick_folder(title: &str, owner: Option<isize>) -> Result<Option<PathBuf>, PickFolderError> {
    #[cfg(windows)]
    {
        win::pick(title, owner)
    }
    #[cfg(not(windows))]
    {
        let _ = (title, owner);
        Err(PickFolderError::Unsupported)
    }
}

#[cfg(test)]
#[path = "picker.test.rs"]
mod tests;
