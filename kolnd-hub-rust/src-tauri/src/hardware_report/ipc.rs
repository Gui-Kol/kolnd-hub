//! Comando IPC `hardware_report_export` (equivalente ao
//! `hardware-report:export` do Electron; o Tauri não aceita `:` no nome).
//!
//! O renderer envia no máximo `'txt' | 'json'` (ou nada = TXT). O caminho vem
//! SEMPRE do diálogo nativo "salvar como" — nunca do renderer. Cancelar não
//! cria arquivo; a escrita é feita em `spawn_blocking` e o log nunca inclui o
//! caminho ou o conteúdo (podem conter dados pessoais). O `IpcFlowState` é
//! conferido antes do despacho e a resposta é `IpcResponse` pt-BR.

#![allow(dead_code)]

use super::{
    build_hardware_report, collect_hardware_report_data_with, hardware_report_file_name,
    HardwareReportData, HardwareReportExportResult, HardwareReportFormat,
    HARDWARE_REPORT_TIMEOUT_MS,
};
use crate::ipc::validation::{ValidationError, ValidationFailure};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::system::saude::discos::{SaudeDiscosOrigem, SaudeDiscosService, SaudeDiscosSnapshot};
use crate::system::saude::tendencia::{default_saude_data_dir, windows_last_path_in};
use crate::system::saude::windows::load_last_result;
use crate::usage_log::LocalDateTime;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Manager};

/// Título do diálogo nativo de salvar.
pub const EXPORT_DIALOG_TITLE: &str = "Exportar relatório de hardware do Kolnd Hub";
/// Mensagem fixa de falha (nunca inclui caminho/conteúdo).
pub const MSG_EXPORT_FAILED: &str = "Não foi possível exportar o relatório. Tente de novo.";
/// Mensagem fixa de formato inválido.
pub const MSG_INVALID_FORMAT: &str = "Formato de relatório inválido.";
/// Mensagem fixa quando a tarefa é interrompida.
pub const MSG_TASK_ABORTED: &str =
    "A exportação do relatório foi interrompida antes de terminar. Tente novamente.";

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

fn flow_check(app: &AppHandle, command: &str) -> Result<(), IpcError> {
    let result = app.state::<IpcFlowState>().ensure_unlocked();
    if let Err(error) = &result {
        rejected(command, error);
    }
    result
}

/// Formato aceito: ausente/`null` → TXT; só `'txt'`/`'json'` passam.
pub fn validate_export_format(
    payload: Option<&Value>,
) -> Result<HardwareReportFormat, ValidationError> {
    HardwareReportFormat::parse(payload).ok_or_else(|| ValidationError {
        field: "format",
        failure: ValidationFailure::InvalidFormat,
        message: "formato de relatório inválido".to_owned(),
    })
}

/// Lógica de exportação com dependências injetáveis (diálogo, coleta e
/// escrita) — testável sem janela, disco real ou coleta real.
pub fn perform_export<Pick, Collect, Write>(
    format: HardwareReportFormat,
    date_key: &str,
    pick: Pick,
    collect: Collect,
    write: Write,
) -> HardwareReportExportResult
where
    Pick: FnOnce(&str, HardwareReportFormat) -> Result<Option<PathBuf>, String>,
    Collect: FnOnce() -> HardwareReportData,
    Write: FnOnce(&Path, &str) -> std::io::Result<()>,
{
    let default_name = hardware_report_file_name(date_key, format);
    let path = match pick(&default_name, format) {
        Ok(Some(path)) => path,
        Ok(None) => return HardwareReportExportResult::canceled(),
        Err(_) => {
            // Sem o texto cru: erros de diálogo/fs podem carregar caminhos.
            logger::error("hardwareReport", "Falha ao abrir diálogo de exportação");
            return HardwareReportExportResult::failed(MSG_EXPORT_FAILED);
        }
    };
    let data = collect();
    let content = build_hardware_report(format, &data);
    match write(&path, &content) {
        Ok(()) => {
            logger::info(
                "hardwareReport",
                &format!("Relatório de hardware exportado ({})", format.upper_label()),
            );
            HardwareReportExportResult::succeeded(path.to_string_lossy().into_owned())
        }
        Err(_) => {
            logger::error("hardwareReport", "Falha ao exportar relatório de hardware");
            HardwareReportExportResult::failed(MSG_EXPORT_FAILED)
        }
    }
}

/// Coleta os dados do relatório a partir das fontes locais do app (sem rede,
/// sem UAC): hardware detectado, saúde básica dos discos, benchmark e último
/// resultado do DISM/SFC. Cada coletor pesado tem timeout de 12 s.
pub fn collect_hardware_report_data_from_app(app: &AppHandle) -> HardwareReportData {
    let generated_at = crate::store_schema::now_iso8601_utc();
    let version = env!("CARGO_PKG_VERSION");
    let disks_service: Option<Arc<SaudeDiscosService>> = app
        .try_state::<Arc<SaudeDiscosService>>()
        .map(|state| Arc::clone(state.inner()));
    collect_hardware_report_data_with(
        version,
        &generated_at,
        crate::games::can_run::detect_hardware,
        move || match disks_service {
            Some(service) => service.get(false, crate::store_schema::now_ms()),
            None => SaudeDiscosSnapshot {
                supported: false,
                at: None,
                source: SaudeDiscosOrigem::Basic,
                disks: Vec::new(),
                volumes_sem_disco: None,
                error: Some("serviço de discos indisponível".to_owned()),
            },
        },
        || {
            crate::system::benchmark::default_benchmark_path()
                .map(|path| crate::system::benchmark::load_results(&path))
                .unwrap_or_default()
        },
        || {
            default_saude_data_dir()
                .map(|dir| windows_last_path_in(&dir))
                .and_then(|path| load_last_result(&path))
        },
        HARDWARE_REPORT_TIMEOUT_MS,
    )
}

// ── Diálogo nativo "salvar como" (comdlg32, sem dependências) ─────────────

#[cfg(windows)]
mod save_dialog_win {
    use std::ffi::c_void;
    use std::path::PathBuf;

    const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
    const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
    const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
    const OFN_EXPLORER: u32 = 0x0008_0000;
    const COINIT_APARTMENTTHREADED: u32 = 0x2;

    #[repr(C)]
    struct OpenFileNameW {
        l_struct_size: u32,
        hwnd_owner: *mut c_void,
        h_instance: *mut c_void,
        lpstr_filter: *const u16,
        lpstr_custom_filter: *mut u16,
        n_max_cust_filter: u32,
        n_filter_index: u32,
        lpstr_file: *mut u16,
        n_max_file: u32,
        lpstr_file_title: *mut u16,
        n_max_file_title: u32,
        lpstr_initial_dir: *const u16,
        lpstr_title: *const u16,
        flags: u32,
        n_file_offset: u16,
        n_file_extension: u16,
        lpstr_def_ext: *const u16,
        l_cust_data: isize,
        lpfn_hook: *mut c_void,
        lp_template_name: *const u16,
        pv_reserved: *mut c_void,
        dw_reserved: u32,
        flags_ex: u32,
    }

    #[link(name = "comdlg32")]
    unsafe extern "system" {
        fn GetSaveFileNameW(ofn: *mut OpenFileNameW) -> i32;
    }

    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoInitializeEx(reserved: *mut c_void, coinit: u32) -> i32;
        fn CoUninitialize();
    }

    fn utf16z(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn pick(
        title: &str,
        default_name: &str,
        filter_name: &str,
        extension: &str,
        owner: Option<isize>,
    ) -> Result<Option<PathBuf>, String> {
        // SAFETY: inicializa o apartamento COM nesta thread para o diálogo.
        let init = unsafe { CoInitializeEx(std::ptr::null_mut(), COINIT_APARTMENTTHREADED) };

        let title_wide = utf16z(title);
        let filter_wide: Vec<u16> = format!("{filter_name} (*.{extension})\0*.{extension}\0\0")
            .encode_utf16()
            .collect();
        let ext_wide = utf16z(extension);
        let mut file_buffer = vec![0u16; 4096];
        for (index, unit) in default_name
            .encode_utf16()
            .take(file_buffer.len().saturating_sub(1))
            .enumerate()
        {
            file_buffer[index] = unit;
        }

        let mut ofn = OpenFileNameW {
            l_struct_size: u32::try_from(std::mem::size_of::<OpenFileNameW>()).unwrap_or(0),
            hwnd_owner: owner.unwrap_or(0) as *mut c_void,
            h_instance: std::ptr::null_mut(),
            lpstr_filter: filter_wide.as_ptr(),
            lpstr_custom_filter: std::ptr::null_mut(),
            n_max_cust_filter: 0,
            n_filter_index: 1,
            lpstr_file: file_buffer.as_mut_ptr(),
            n_max_file: u32::try_from(file_buffer.len()).unwrap_or(0),
            lpstr_file_title: std::ptr::null_mut(),
            n_max_file_title: 0,
            lpstr_initial_dir: std::ptr::null(),
            lpstr_title: title_wide.as_ptr(),
            flags: OFN_EXPLORER | OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR,
            n_file_offset: 0,
            n_file_extension: 0,
            lpstr_def_ext: ext_wide.as_ptr(),
            l_cust_data: 0,
            lpfn_hook: std::ptr::null_mut(),
            lp_template_name: std::ptr::null(),
            pv_reserved: std::ptr::null_mut(),
            dw_reserved: 0,
            flags_ex: 0,
        };
        // SAFETY: `ofn` permanece vivo durante a chamada e os buffers apontados
        // por ele também.
        let picked = unsafe { GetSaveFileNameW(&mut ofn) } != 0;
        if init >= 0 {
            // SAFETY: par do CoInitializeEx bem-sucedido.
            unsafe {
                CoUninitialize();
            }
        }
        if !picked {
            return Ok(None);
        }
        let len = file_buffer
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(file_buffer.len());
        let path = String::from_utf16_lossy(&file_buffer[..len]);
        if path.is_empty() {
            Ok(None)
        } else {
            Ok(Some(PathBuf::from(path)))
        }
    }
}

#[cfg(windows)]
fn save_file_dialog(
    title: &str,
    default_name: &str,
    filter_name: &str,
    extension: &str,
    owner: Option<isize>,
) -> Result<Option<PathBuf>, String> {
    save_dialog_win::pick(title, default_name, filter_name, extension, owner)
}

#[cfg(not(windows))]
fn save_file_dialog(
    _title: &str,
    _default_name: &str,
    _filter_name: &str,
    _extension: &str,
    _owner: Option<isize>,
) -> Result<Option<PathBuf>, String> {
    Err("Diálogo nativo disponível apenas no Windows.".to_owned())
}

/// Comando `hardware-report:export` (nome Tauri `hardware_report_export`).
#[tauri::command]
pub async fn hardware_report_export(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<HardwareReportExportResult> {
    let command = "hardware-report:export";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let format = match map_validation(command, validate_export_format(payload.as_ref())) {
        Ok(format) => format,
        Err(error) => return IpcResponse::fail(error),
    };
    let app_task = app.clone();
    let result = match tauri::async_runtime::spawn_blocking(move || {
        let owner = crate::window::main_window(&app_task)
            .and_then(|window| window.hwnd().ok().map(|hwnd| hwnd.0 as isize));
        let date_key = LocalDateTime::now().date_key();
        perform_export(
            format,
            &date_key,
            |default_name, selected| {
                save_file_dialog(
                    EXPORT_DIALOG_TITLE,
                    default_name,
                    selected.filter_label(),
                    selected.extension(),
                    owner,
                )
            },
            || collect_hardware_report_data_from_app(&app_task),
            |path, content| std::fs::write(path, content.as_bytes()),
        )
    })
    .await
    {
        Ok(result) => result,
        Err(_) => {
            logger::warn(
                "hardwareReport",
                "tarefa de exportação do relatório interrompida",
            );
            return IpcResponse::fail(IpcError::new(
                IpcErrorCode::InvalidArgument,
                MSG_TASK_ABORTED,
            ));
        }
    };
    IpcResponse::ok(result)
}

#[cfg(test)]
#[path = "ipc.test.rs"]
mod tests;
