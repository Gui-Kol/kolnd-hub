//! Comandos IPC de diálogos nativos (equivalente ao `dialog:pick-path` do
//! Electron) e utilitários puros de validação/resolução do caminho inicial.
//!
//! O Tauri 2 não traz diálogo nativo sem plugin/dependência nova; no Windows o
//! seletor é aberto via COM (`IFileOpenDialog`) com FFI direta — mesmo padrão
//! do seletor de pasta do terminal (`kolnd_ia/picker.rs`). A janela dona é
//! sempre resolvida por `window::main_window` (nunca `get_webview_window`, que
//! falha com WebViews filhos do Chat) e o diálogo roda em `spawn_blocking`
//! para não travar o event loop/WebView2.
//!
//! Contrato da resposta (`PickPathResult`), dentro do envelope `IpcResponse`:
//! - sucesso: `{ success: true, path }`;
//! - cancelado: `{ success: false, canceled: true }`;
//! - falha do seletor: `{ success: false, error }` (mensagem pt-BR fixa).
//!
//! Nenhum caminho/escolha é logado; o log só registra aceite/rejeição do fluxo.

#![allow(dead_code)]

use crate::ipc::validation::{ValidationError, ValidationFailure, ValidatorRule, Whitelist};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::path_utils;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// Título padrão do seletor de arquivo executável.
pub const DEFAULT_FILE_TITLE: &str = "Selecionar o executável do programa";
/// Título padrão do seletor de pasta de instalação.
pub const DEFAULT_DIRECTORY_TITLE: &str = "Selecionar a pasta de instalação do programa";
/// Limite do título customizado (mesmo truncamento do Electron).
pub const DIALOG_TITLE_MAX_CHARS: usize = 120;
/// Limite do caminho atual usado só como pasta inicial.
pub const CURRENT_VALUE_MAX_LENGTH: usize = 1024;
/// Mensagem fixa quando o seletor nativo falha (nunca inclui caminho).
pub const MSG_PICK_FAILED: &str = "Não foi possível abrir o seletor de caminhos.";
/// Mensagem fixa quando a tarefa em segundo plano é interrompida.
pub const MSG_TASK_ABORTED: &str = "A operação do seletor foi interrompida antes de terminar.";

/// Modo do seletor: arquivo executável ou pasta.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PickPathMode {
    File,
    Directory,
}

impl PickPathMode {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "file" => Some(Self::File),
            "directory" => Some(Self::Directory),
            _ => None,
        }
    }
}

/// Argumentos validados de `dialog_pick_path`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PickPathArgs {
    pub mode: PickPathMode,
    pub current_value: Option<String>,
    pub dialog_title: Option<String>,
}

/// Resultado no formato do `dialog:pick-path` do Electron.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickPathResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub canceled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl PickPathResult {
    pub fn picked(path: String) -> Self {
        Self {
            success: true,
            path: Some(path),
            canceled: None,
            error: None,
        }
    }

    pub fn canceled() -> Self {
        Self {
            success: false,
            path: None,
            canceled: Some(true),
            error: None,
        }
    }

    pub fn failed(message: impl Into<String>) -> Self {
        Self {
            success: false,
            path: None,
            canceled: None,
            error: Some(message.into()),
        }
    }
}

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

fn map_validation<T>(command: &str, result: Result<T, ValidationError>) -> Result<T, IpcError> {
    result.map_err(|error| {
        let mapped: IpcError = error.into();
        rejected(command, &mapped);
        mapped
    })
}

fn check_flow(app: &AppHandle, command: &str) -> Result<(), IpcError> {
    match app.state::<IpcFlowState>().ensure_unlocked() {
        Ok(()) => Ok(()),
        Err(error) => {
            rejected(command, &error);
            Err(error)
        }
    }
}

fn truncate_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// `currentValue` opcional: string ≤ 1024, sem espaços nas pontas e sem aspas
/// envolvendo o caminho (mesmo `replace(/^"|"$/g, '')` do Electron).
pub fn validate_current_value(value: Option<&Value>) -> Result<Option<String>, ValidationError> {
    let Some(value) = value else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(None);
    }
    let raw = value
        .as_str()
        .ok_or_else(|| ValidationError::invalid_type("currentValue"))?;
    if raw.trim().is_empty() {
        return Ok(None);
    }
    if raw.trim().len() > CURRENT_VALUE_MAX_LENGTH {
        return Err(ValidationError::too_long(
            "currentValue",
            CURRENT_VALUE_MAX_LENGTH,
        ));
    }
    let trimmed = raw.trim();
    let without_leading = trimmed.strip_prefix('"').unwrap_or(trimmed);
    let stripped = without_leading.strip_suffix('"').unwrap_or(without_leading);
    let cleaned = stripped.trim();
    if cleaned.is_empty() {
        return Ok(None);
    }
    Ok(Some(cleaned.to_owned()))
}

/// `dialogTitle` opcional: string; vazio vira `None` e valores longos são
/// truncados em 120 caracteres (como no Electron).
pub fn validate_dialog_title(value: Option<&Value>) -> Result<Option<String>, ValidationError> {
    let Some(value) = value else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(None);
    }
    let raw = value
        .as_str()
        .ok_or_else(|| ValidationError::invalid_type("dialogTitle"))?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    Ok(Some(truncate_chars(trimmed, DIALOG_TITLE_MAX_CHARS)))
}

/// Valida todos os argumentos de `dialog_pick_path`.
pub fn validate_pick_path_args(
    mode: &Value,
    current_value: Option<&Value>,
    dialog_title: Option<&Value>,
) -> Result<PickPathArgs, ValidationError> {
    let raw_mode = Whitelist {
        field: "mode",
        allowed: &["file", "directory"],
    }
    .validate(mode)?;
    let parsed_mode = PickPathMode::parse(&raw_mode).ok_or_else(|| ValidationError {
        field: "mode",
        failure: ValidationFailure::NotAllowed,
        message: "modo deve ser file ou directory".to_owned(),
    })?;
    Ok(PickPathArgs {
        mode: parsed_mode,
        current_value: validate_current_value(current_value)?,
        dialog_title: validate_dialog_title(dialog_title)?,
    })
}

/// Título efetivo do diálogo (override ou padrão do modo).
pub fn effective_dialog_title(mode: PickPathMode, title: Option<&str>) -> String {
    match title.map(str::trim).filter(|value| !value.is_empty()) {
        Some(custom) => truncate_chars(custom, DIALOG_TITLE_MAX_CHARS),
        None => match mode {
            PickPathMode::File => DEFAULT_FILE_TITLE.to_owned(),
            PickPathMode::Directory => DEFAULT_DIRECTORY_TITLE.to_owned(),
        },
    }
}

/// Pasta inicial do diálogo espelhando o Electron:
/// - caminho existente em modo pasta (e não `.exe`) → o próprio caminho;
/// - caminho existente nos demais casos (arquivo ou `.exe`) → pasta-pai;
/// - caminho inexistente cuja pasta-pai existe → pasta-pai;
/// - caso contrário → sem pasta inicial.
pub fn compute_default_folder(
    mode: PickPathMode,
    resolved: &Path,
    exists: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    if exists(resolved) {
        let lower = resolved.to_string_lossy().to_ascii_lowercase();
        if mode == PickPathMode::Directory && !lower.ends_with(".exe") {
            return Some(resolved.to_path_buf());
        }
        return resolved.parent().map(Path::to_path_buf);
    }
    let parent = resolved.parent()?;
    if exists(parent) {
        Some(parent.to_path_buf())
    } else {
        None
    }
}

/// Comando `dialog:pick-path` (nome Tauri `dialog_pick_path`).
#[tauri::command]
pub async fn dialog_pick_path(
    app: AppHandle,
    mode: Value,
    current_value: Option<Value>,
    dialog_title: Option<Value>,
) -> IpcResponse<PickPathResult> {
    let command = "dialog:pick-path";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let args = match map_validation(
        command,
        validate_pick_path_args(&mode, current_value.as_ref(), dialog_title.as_ref()),
    ) {
        Ok(args) => args,
        Err(error) => return IpcResponse::fail(error),
    };

    let app_task = app.clone();
    let task = move || -> PickPathResult {
        let owner = crate::window::main_window(&app_task)
            .and_then(|window| window.hwnd().ok().map(|hwnd| hwnd.0 as isize));
        let default_folder = args.current_value.as_deref().and_then(|raw| {
            let resolved = path_utils::resolve_path_default(raw);
            compute_default_folder(args.mode, &resolved, |candidate| candidate.exists())
        });
        let title = effective_dialog_title(args.mode, args.dialog_title.as_deref());
        match pick_path_native(&title, args.mode, default_folder.as_deref(), owner) {
            Ok(Some(path)) => PickPathResult::picked(path.to_string_lossy().into_owned()),
            Ok(None) => PickPathResult::canceled(),
            Err(()) => PickPathResult::failed(MSG_PICK_FAILED),
        }
    };

    match tauri::async_runtime::spawn_blocking(task).await {
        Ok(result) => {
            if result.success {
                logger::info("dialog", "caminho selecionado pelo usuário");
            } else if result.error.is_some() {
                logger::warn("dialog", "seletor nativo de caminhos falhou");
            }
            IpcResponse::ok(result)
        }
        Err(_) => {
            logger::warn("dialog", "tarefa do seletor de caminhos interrompida");
            IpcResponse::fail(IpcError::new(
                IpcErrorCode::InvalidArgument,
                MSG_TASK_ABORTED,
            ))
        }
    }
}

/// Abre o seletor nativo (modal do `owner` HWND, quando informado).
/// `Ok(None)` quando o usuário cancela; `Err(())` em falha nativa.
pub fn pick_path_native(
    title: &str,
    mode: PickPathMode,
    default_folder: Option<&Path>,
    owner: Option<isize>,
) -> Result<Option<PathBuf>, ()> {
    #[cfg(windows)]
    {
        win::pick(title, mode, default_folder, owner)
    }
    #[cfg(not(windows))]
    {
        let _ = (title, mode, default_folder, owner);
        Err(())
    }
}

#[cfg(windows)]
mod win {
    use super::{PickPathMode, DEFAULT_FILE_TITLE};
    use std::ffi::c_void;
    use std::path::{Path, PathBuf};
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
    // IID_IShellItem {43826D1E-E718-42EE-BC55-A1E261C37BFE}
    const IID_ISHELL_ITEM: Guid = Guid {
        data1: 0x4382_6D1E,
        data2: 0xE718,
        data3: 0x42EE,
        data4: [0xBC, 0x55, 0xA1, 0xE2, 0x61, 0xC3, 0x7B, 0xFE],
    };

    #[repr(C)]
    struct FilterSpec {
        name: *const u16,
        spec: *const u16,
    }

    const CLSCTX_INPROC_SERVER: u32 = 0x1;
    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const FOS_PICKFOLDERS: u32 = 0x0000_0020;
    const FOS_FORCEFILESYSTEM: u32 = 0x0000_0040;
    const FOS_PATHMUSTEXIST: u32 = 0x0000_0800;
    const FOS_FILEMUSTEXIST: u32 = 0x0000_1000;
    const SIGDN_FILESYSPATH: i32 = 0x8005_8000u32 as i32;
    const HRESULT_CANCELLED: i32 = 0x8007_04C7u32 as i32;
    const HRESULT_ABORTED: i32 = 0x8000_4004u32 as i32;
    const MAX_PATH_UNITS: usize = 32_768;

    // Índices de vtable (IUnknown → IModalWindow → IFileDialog):
    // IUnknown: QueryInterface 0, AddRef 1, Release 2
    // IModalWindow: Show 3
    // IFileDialog: SetFileTypes 4, SetFileTypeIndex 5, …, SetOptions 9,
    //              GetOptions 10, …, SetFolder 12, …, SetTitle 17, …,
    //              GetResult 20
    // IShellItem: … GetDisplayName 5
    const SLOT_RELEASE: usize = 2;
    const SLOT_SHOW: usize = 3;
    const SLOT_SET_FILE_TYPES: usize = 4;
    const SLOT_SET_FILE_TYPE_INDEX: usize = 5;
    const SLOT_SET_OPTIONS: usize = 9;
    const SLOT_GET_OPTIONS: usize = 10;
    const SLOT_SET_FOLDER: usize = 12;
    const SLOT_SET_TITLE: usize = 17;
    const SLOT_GET_RESULT: usize = 20;
    const SLOT_GET_DISPLAY_NAME: usize = 5;

    type ReleaseFn = unsafe extern "system" fn(*mut c_void) -> u32;
    type ShowFn = unsafe extern "system" fn(*mut c_void, *mut c_void) -> i32;
    type SetOptionsFn = unsafe extern "system" fn(*mut c_void, u32) -> i32;
    type GetOptionsFn = unsafe extern "system" fn(*mut c_void, *mut u32) -> i32;
    type SetTitleFn = unsafe extern "system" fn(*mut c_void, *const u16) -> i32;
    type SetFolderFn = unsafe extern "system" fn(*mut c_void, *mut c_void) -> i32;
    type GetResultFn = unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> i32;
    type GetDisplayNameFn = unsafe extern "system" fn(*mut c_void, i32, *mut *mut u16) -> i32;
    type SetFileTypesFn = unsafe extern "system" fn(*mut c_void, u32, *const FilterSpec) -> i32;
    type SetFileTypeIndexFn = unsafe extern "system" fn(*mut c_void, u32) -> i32;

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

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHCreateItemFromParsingName(
            path: *const u16,
            bind_context: *mut c_void,
            riid: *const Guid,
            shell_item: *mut *mut c_void,
        ) -> i32;
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn vtable_slot(instance: *mut c_void, index: usize) -> *const c_void {
        // SAFETY: `instance` é um ponteiro COM válido; a vtable é um array de
        // ponteiros de função nos índices conhecidos de IFileDialog/IShellItem.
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
        // SAFETY: `dialog` é um IFileOpenDialog válido; Show é o método 3.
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

    unsafe fn call_set_file_types(
        dialog: *mut c_void,
        count: u32,
        specs: *const FilterSpec,
    ) -> Result<(), i32> {
        let func: SetFileTypesFn =
            unsafe { std::mem::transmute(vtable_slot(dialog, SLOT_SET_FILE_TYPES)) };
        let hr = unsafe { func(dialog, count, specs) };
        if hr < 0 {
            Err(hr)
        } else {
            Ok(())
        }
    }

    unsafe fn call_set_file_type_index(dialog: *mut c_void, index: u32) -> Result<(), i32> {
        let func: SetFileTypeIndexFn =
            unsafe { std::mem::transmute(vtable_slot(dialog, SLOT_SET_FILE_TYPE_INDEX)) };
        let hr = unsafe { func(dialog, index) };
        if hr < 0 {
            Err(hr)
        } else {
            Ok(())
        }
    }

    unsafe fn call_set_folder(dialog: *mut c_void, item: *mut c_void) -> Result<(), i32> {
        let func: SetFolderFn =
            unsafe { std::mem::transmute(vtable_slot(dialog, SLOT_SET_FOLDER)) };
        let hr = unsafe { func(dialog, item) };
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
            // SAFETY: string devolvida por GetDisplayName é terminada em NUL e
            // pertence ao CoTaskMem até CoTaskMemFree.
            let unit = unsafe { *ptr.add(index) };
            if unit == 0 {
                break;
            }
            units.push(unit);
        }
        if units.len() >= MAX_PATH_UNITS {
            return None;
        }
        let text = String::from_utf16(&units).ok()?;
        if text.is_empty() {
            None
        } else {
            Some(PathBuf::from(text))
        }
    }

    fn apply_file_filters(dialog: *mut c_void) -> Result<(), ()> {
        let names = [wide("Executáveis"), wide("Todos os arquivos")];
        let patterns = [wide("*.exe;*.bat;*.cmd;*.ps1;*.com"), wide("*.*")];
        let specs = [
            FilterSpec {
                name: names[0].as_ptr(),
                spec: patterns[0].as_ptr(),
            },
            FilterSpec {
                name: names[1].as_ptr(),
                spec: patterns[1].as_ptr(),
            },
        ];
        // SAFETY: os buffers de nomes/padrões vivem até o fim da chamada.
        unsafe {
            call_set_file_types(dialog, 2, specs.as_ptr()).map_err(|_| ())?;
            call_set_file_type_index(dialog, 1).map_err(|_| ())?;
        }
        Ok(())
    }

    fn apply_default_folder(dialog: *mut c_void, folder: &Path) {
        let folder_wide: Vec<u16> = folder
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let mut item: *mut c_void = ptr::null_mut();
        // SAFETY: GUIDs estáticos válidos e out-param local.
        let hr = unsafe {
            SHCreateItemFromParsingName(
                folder_wide.as_ptr(),
                ptr::null_mut(),
                &IID_ISHELL_ITEM,
                &mut item,
            )
        };
        if hr >= 0 && !item.is_null() {
            // SAFETY: `item` é um IShellItem válido; falha em SetFolder apenas
            // mantém a pasta padrão do Windows.
            unsafe {
                let _ = call_set_folder(dialog, item);
                call_release(item);
            }
        }
    }

    pub fn pick(
        title: &str,
        mode: PickPathMode,
        default_folder: Option<&Path>,
        owner: Option<isize>,
    ) -> Result<Option<PathBuf>, ()> {
        // SAFETY: inicializa o apartamento COM nesta thread dedicada.
        let init = unsafe { CoInitializeEx(ptr::null_mut(), COINIT_APARTMENTTHREADED) };
        if init < 0 {
            return Err(());
        }
        let result = pick_inner(title, mode, default_folder, owner);
        // SAFETY: par do CoInitializeEx bem-sucedido.
        unsafe {
            CoUninitialize();
        }
        result
    }

    fn pick_inner(
        title: &str,
        mode: PickPathMode,
        default_folder: Option<&Path>,
        owner: Option<isize>,
    ) -> Result<Option<PathBuf>, ()> {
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
            return Err(());
        }

        let outcome = (|| -> Result<Option<PathBuf>, ()> {
            let options = unsafe { call_get_options(dialog) }.map_err(|_| ())?;
            let next_options = match mode {
                PickPathMode::File => {
                    (options | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_FILEMUSTEXIST)
                        & !FOS_PICKFOLDERS
                }
                PickPathMode::Directory => {
                    options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST
                }
            };
            // SAFETY: `dialog` válido; opções são bitmask documentada.
            unsafe { call_set_options(dialog, next_options) }.map_err(|_| ())?;
            if mode == PickPathMode::File {
                apply_file_filters(dialog)?;
            }
            let title_wide = wide(if title.is_empty() {
                DEFAULT_FILE_TITLE
            } else {
                title
            });
            // SAFETY: string UTF-16 terminada em NUL viva durante a chamada.
            unsafe { call_set_title(dialog, title_wide.as_ptr()) }.map_err(|_| ())?;
            if let Some(folder) = default_folder {
                apply_default_folder(dialog, folder);
            }

            // SAFETY: `dialog` válido; `owner` 0/None usa a janela ativa.
            let show_hr = unsafe { call_show(dialog, owner.unwrap_or(0)) };
            if show_hr == HRESULT_CANCELLED || show_hr == HRESULT_ABORTED {
                return Ok(None);
            }
            if show_hr < 0 {
                return Err(());
            }

            let item = unsafe { call_get_result(dialog) }.map_err(|_| ())?;
            let name_ptr = match unsafe { call_get_display_name(item, SIGDN_FILESYSPATH) } {
                Ok(ptr) => ptr,
                Err(_) => {
                    // SAFETY: `item` ainda não foi liberado.
                    unsafe { call_release(item) };
                    return Err(());
                }
            };
            let path = unsafe { read_wide_ptr(name_ptr) };
            // SAFETY: `name_ptr` foi alocado pelo shell via CoTaskMemAlloc.
            unsafe { CoTaskMemFree(name_ptr as *mut c_void) };
            // SAFETY: `item` é um IShellItem que ainda não foi liberado.
            unsafe { call_release(item) };
            let Some(path) = path else {
                return Err(());
            };
            Ok(Some(path))
        })();

        // SAFETY: `dialog` é um IFileOpenDialog válido criado nesta função.
        unsafe { call_release(dialog) };
        outcome
    }
}

#[cfg(test)]
#[path = "dialog.test.rs"]
mod tests;
