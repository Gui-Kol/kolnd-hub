//! Sessão de terminal PowerShell com PTY real (ConPTY) no Windows.
//!
//! Implementação direta via FFI às APIs do `kernel32` (mesmo padrão sem
//! dependências externas das Tasks 05/13/15/16/18), escolhida em vez de crates
//! como `portable-pty`/`winpty`: o monorepo não ganha crates novos nem cadeia
//! transitiva, e o build GNU/MSYS2 continua funcionando sem MSVC Build Tools.
//!
//! Ciclo de vida:
//! - `CreatePseudoConsole` + `CreateProcessW` (sem `shell: true`, argv direto
//!   `powershell.exe -NoLogo -NoProfile`, com `-NoExit -EncodedCommand <script>`
//!   quando há script inicial — ex.: abrir a OpenCode diretamente — e diretório
//!   inicial `%USERPROFILE%`);
//! - processo atribuído a um Job Object com `KILL_ON_JOB_CLOSE`, garantindo
//!   que o PowerShell e a árvore da OpenCode não fiquem órfãos se o Hub cair;
//! - threads dedicadas para escrita (entrada IPC → pipe do PTY) e leitura
//!   (pipe do PTY → callback de saída em tempo real);
//! - `ResizePseudoConsole` para redimensionamento e encerramento limpo no Drop
//!   (`TerminateJobObject` + `ClosePseudoConsole` + join das threads).

#![cfg_attr(
    not(windows),
    allow(dead_code, unused_imports, unused_variables, unused_mut)
)]

use crate::kolnd_ia::bridge::TERMINAL_SCOPE;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::thread::JoinHandle;

#[cfg(windows)]
use crate::kolnd_ia::bridge::{build_environment_block, default_working_dir};
#[cfg(windows)]
use std::ffi::c_void;
#[cfg(windows)]
use std::fs::File;
#[cfg(windows)]
use std::io::{self, Read, Write};
#[cfg(windows)]
use std::mem::{size_of, zeroed};
#[cfg(windows)]
use std::os::windows::io::{FromRawHandle, RawHandle};
#[cfg(windows)]
use std::ptr;
#[cfg(windows)]
use std::thread;

/// Opções de criação do PTY.
#[derive(Debug, Clone)]
pub struct PtySpawnOptions {
    pub cols: u16,
    pub rows: u16,
    pub cwd: Option<PathBuf>,
    /// Overrides de ambiente (ex.: `TERM`, `OPENCODE_CONFIG_CONTENT`).
    pub env_overrides: Vec<(String, String)>,
    /// Script PowerShell executado já na abertura do processo (`-NoExit
    /// -EncodedCommand`). Quando `None`/vazio, o PowerShell abre apenas com
    /// `-NoLogo -NoProfile`.
    pub startup_script: Option<String>,
}

/// Erros de baixo nível do PTY. Só carregam códigos/HRESULTs da API do
/// Windows (nunca caminhos ou conteúdo do terminal).
#[derive(Debug, thiserror::Error)]
pub enum PtyError {
    #[error("terminal PTY não é suportado neste sistema")]
    Unsupported,
    #[error("falha ao criar os pipes do terminal")]
    Pipe,
    #[error("falha ao criar o pseudoconsolo ConPTY (HRESULT {0:#x})")]
    PseudoConsole(i32),
    #[error("falha ao preparar os atributos do processo (erro {0})")]
    AttributeList(u32),
    #[error("falha ao iniciar o PowerShell (erro {0})")]
    CreateProcess(u32),
    #[error("falha ao criar as threads do terminal")]
    Thread,
    #[error("falha ao redimensionar o pseudoconsolo (HRESULT {0:#x})")]
    Resize(i32),
    #[error("falha ao enviar entrada para o terminal")]
    InputClosed,
}

/// Callback de saída bruta do PTY (bytes como chegaram do ConPTY).
pub type OutputCallback = Box<dyn Fn(&[u8]) + Send + 'static>;
/// Callback chamado quando o processo do terminal termina.
pub type ExitCallback = Box<dyn Fn(Option<i32>) + Send + 'static>;

/// Sessão ativa do terminal. Encerra o processo e a árvore no `Drop`.
pub struct PtySession {
    pid: u32,
    hpcon: isize,
    process: isize,
    job: isize,
    write_tx: Option<Sender<Vec<u8>>>,
    writer_thread: Option<JoinHandle<()>>,
    reader_thread: Option<JoinHandle<()>>,
    waiter_thread: Option<JoinHandle<()>>,
}

#[cfg(windows)]
type Handle = *mut c_void;

#[cfg(not(windows))]
type Handle = *mut std::ffi::c_void;

#[cfg(windows)]
const PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE: usize = 0x0002_0016;
#[cfg(windows)]
const EXTENDED_STARTUPINFO_PRESENT: u32 = 0x0008_0000;
#[cfg(windows)]
const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0000_0400;
#[cfg(windows)]
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
#[cfg(windows)]
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
#[cfg(windows)]
const STILL_ACTIVE: u32 = 259;
/// Evita que o kernel duplique os std handles redirecionados do pai no filho
/// (microsoft/terminal#15814); com handles nulos o ConPTY fornece os três.
#[cfg(windows)]
const STARTF_USESTDHANDLES: u32 = 0x0000_0100;

#[cfg(windows)]
#[repr(C)]
#[derive(Clone, Copy)]
struct Coord {
    x: i16,
    y: i16,
}

#[cfg(windows)]
#[repr(C)]
struct StartupInfoW {
    cb: u32,
    lp_reserved: *mut u16,
    lp_desktop: *mut u16,
    lp_title: *mut u16,
    dw_x: u32,
    dw_y: u32,
    dw_x_size: u32,
    dw_y_size: u32,
    dw_x_count_chars: u32,
    dw_y_count_chars: u32,
    dw_fill_attribute: u32,
    dw_flags: u32,
    w_show_window: u16,
    cb_reserved2: u16,
    lp_reserved2: *mut u8,
    h_std_input: Handle,
    h_std_output: Handle,
    h_std_error: Handle,
}

#[cfg(windows)]
#[repr(C)]
struct StartupInfoExW {
    startup_info: StartupInfoW,
    lp_attribute_list: *mut c_void,
}

#[cfg(windows)]
#[repr(C)]
struct ProcessInformationW {
    h_process: Handle,
    h_thread: Handle,
    dw_process_id: u32,
    dw_thread_id: u32,
}

#[cfg(windows)]
#[repr(C)]
struct JobObjectBasicLimitInformation {
    per_process_user_time_limit: i64,
    per_job_user_time_limit: i64,
    limit_flags: u32,
    minimum_working_set_size: usize,
    maximum_working_set_size: usize,
    active_process_limit: u32,
    affinity: usize,
    priority_class: u32,
    scheduling_class: u32,
}

#[cfg(windows)]
#[repr(C)]
struct IoCounters {
    read_operation_count: u64,
    write_operation_count: u64,
    other_operation_count: u64,
    read_transfer_count: u64,
    write_transfer_count: u64,
    other_transfer_count: u64,
}

#[cfg(windows)]
#[repr(C)]
struct JobObjectExtendedLimitInformation {
    basic_limit_information: JobObjectBasicLimitInformation,
    io_info: IoCounters,
    process_memory_limit: usize,
    job_memory_limit: usize,
    peak_process_memory_used: usize,
    peak_job_memory_used: usize,
}

#[cfg(windows)]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreatePipe(
        h_read_pipe: *mut Handle,
        h_write_pipe: *mut Handle,
        lp_pipe_attributes: *mut c_void,
        n_size: u32,
    ) -> i32;
    fn CloseHandle(h_object: Handle) -> i32;
    fn CreatePseudoConsole(
        size: Coord,
        h_input: Handle,
        h_output: Handle,
        dw_flags: u32,
        ph_pc: *mut Handle,
    ) -> i32;
    fn ResizePseudoConsole(h_pc: Handle, size: Coord) -> i32;
    fn ClosePseudoConsole(h_pc: Handle);
    fn InitializeProcThreadAttributeList(
        lp_attribute_list: *mut c_void,
        dw_attribute_count: u32,
        dw_flags: u32,
        lp_size: *mut usize,
    ) -> i32;
    fn UpdateProcThreadAttribute(
        lp_attribute_list: *mut c_void,
        dw_flags: u32,
        attribute: usize,
        lp_value: *mut c_void,
        cb_size: usize,
        lp_previous_value: *mut c_void,
        lp_return_size: *mut usize,
    ) -> i32;
    fn DeleteProcThreadAttributeList(lp_attribute_list: *mut c_void);
    fn CreateProcessW(
        lp_application_name: *const u16,
        lp_command_line: *mut u16,
        lp_process_attributes: *mut c_void,
        lp_thread_attributes: *mut c_void,
        b_inherit_handles: i32,
        dw_creation_flags: u32,
        lp_environment: *mut c_void,
        lp_current_directory: *const u16,
        lp_startup_info: *mut StartupInfoW,
        lp_process_information: *mut ProcessInformationW,
    ) -> i32;
    fn WaitForSingleObject(h_handle: Handle, dw_milliseconds: u32) -> u32;
    fn GetExitCodeProcess(h_process: Handle, lp_exit_code: *mut u32) -> i32;
    fn TerminateProcess(h_process: Handle, u_exit_code: u32) -> i32;
    fn CreateJobObjectW(lp_job_attributes: *mut c_void, lp_name: *const u16) -> Handle;
    fn SetInformationJobObject(
        h_job: Handle,
        job_object_information_class: u32,
        lp_job_object_information: *mut c_void,
        cb_job_object_information: u32,
    ) -> i32;
    fn AssignProcessToJobObject(h_job: Handle, h_process: Handle) -> i32;
    fn TerminateJobObject(h_job: Handle, u_exit_code: u32) -> i32;
    fn GetLastError() -> u32;
}

/// Monta a linha de comando do PowerShell (`CreateProcessW`). Sem script
/// inicial mantém exatamente `powershell.exe -NoLogo -NoProfile` (ou o caminho
/// completo entre aspas); com script não vazio, acrescenta `-NoExit
/// -EncodedCommand <UTF-16LE+base64>`, fazendo o PowerShell executar o script
/// (ex.: abrir a OpenCode) e permanecer aberto depois que ele terminar.
fn build_powershell_command_line(exe: Option<&Path>, startup_script: Option<&str>) -> String {
    let mut command = match exe {
        Some(path) => format!("\"{}\" -NoLogo -NoProfile", path.display()),
        None => "powershell.exe -NoLogo -NoProfile".to_owned(),
    };
    if let Some(script) = startup_script
        .map(str::trim)
        .filter(|script| !script.is_empty())
    {
        command.push_str(" -NoExit -EncodedCommand ");
        command.push_str(&crate::system::encode_powershell_script(script));
    }
    command
}

/// Resolve a pasta de trabalho do processo: usa a informada quando ainda é um
/// diretório e cai na padrão quando ela sumiu/é inválida. Pura em relação ao
/// processo (não cria nada), permitindo testes sem executar o PowerShell.
pub fn resolve_process_cwd(
    configured: Option<PathBuf>,
    default: Option<PathBuf>,
) -> Option<PathBuf> {
    configured
        .filter(|path| path.is_dir())
        .or_else(|| default.filter(|path| path.is_dir()))
}

/// Cria uma nova sessão de terminal com ConPTY + PowerShell.
pub fn spawn(
    options: PtySpawnOptions,
    on_output: OutputCallback,
    on_exit: ExitCallback,
) -> Result<PtySession, PtyError> {
    #[cfg(windows)]
    {
        spawn_windows(options, on_output, on_exit)
    }
    #[cfg(not(windows))]
    {
        let _ = (options, on_output, on_exit);
        Err(PtyError::Unsupported)
    }
}

impl PtySession {
    /// PID do processo PowerShell do terminal.
    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// Envia entrada para o stdin do PTY (via fila não bloqueante).
    pub fn write(&self, data: &[u8]) -> Result<(), PtyError> {
        let sender = self.write_tx.as_ref().ok_or(PtyError::InputClosed)?;
        sender
            .send(data.to_vec())
            .map_err(|_| PtyError::InputClosed)
    }

    /// Redimensiona o pseudoconsolo (colunas × linhas).
    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), PtyError> {
        #[cfg(windows)]
        {
            let hr = unsafe {
                ResizePseudoConsole(
                    self.hpcon as Handle,
                    Coord {
                        x: clamp_coord(cols),
                        y: clamp_coord(rows),
                    },
                )
            };
            if hr < 0 {
                return Err(PtyError::Resize(hr));
            }
            Ok(())
        }
        #[cfg(not(windows))]
        {
            let _ = (cols, rows);
            Err(PtyError::Unsupported)
        }
    }
}

impl Drop for PtySession {
    fn drop(&mut self) {
        // Fecha o canal de entrada: a thread escritora sai ao detectar o fim.
        self.write_tx.take();
        #[cfg(windows)]
        unsafe {
            terminate_process_tree(self.process as Handle, self.job as Handle);
            if self.hpcon != 0 {
                ClosePseudoConsole(self.hpcon as Handle);
            }
        }
        if let Some(handle) = self.reader_thread.take() {
            let _ = handle.join();
        }
        if let Some(handle) = self.waiter_thread.take() {
            let _ = handle.join();
        }
        if let Some(handle) = self.writer_thread.take() {
            let _ = handle.join();
        }
        #[cfg(windows)]
        unsafe {
            if self.process != 0 {
                let _ = WaitForSingleObject(self.process as Handle, 1000);
                CloseHandle(self.process as Handle);
            }
            if self.job != 0 {
                CloseHandle(self.job as Handle);
            }
        }
    }
}

#[cfg(windows)]
fn clamp_coord(value: u16) -> i16 {
    i16::try_from(value.max(1)).unwrap_or(i16::MAX)
}

#[cfg(windows)]
fn wide_null(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Converte um caminho em UTF-16 terminado em NUL para `CreateProcessW`
/// (`lpCurrentDirectory`), preservando acentos/espaços/Unicode e caminhos UNC.
#[cfg(windows)]
fn wide_null_path(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(windows)]
fn powershell_exe_path() -> Option<PathBuf> {
    let system_root = std::env::var_os("SystemRoot")?;
    if system_root.is_empty() {
        return None;
    }
    let candidate = PathBuf::from(system_root)
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe");
    if candidate.is_file() {
        Some(candidate)
    } else {
        None
    }
}

#[cfg(windows)]
unsafe fn terminate_process_tree(process: Handle, job: Handle) {
    if !job.is_null() {
        unsafe {
            TerminateJobObject(job, 1);
        }
    } else if !process.is_null() {
        unsafe {
            TerminateProcess(process, 1);
        }
    }
}

#[cfg(windows)]
unsafe fn create_kill_on_close_job() -> Handle {
    let job = unsafe { CreateJobObjectW(ptr::null_mut(), ptr::null()) };
    if job.is_null() {
        return ptr::null_mut();
    }
    let mut info: JobObjectExtendedLimitInformation = unsafe { zeroed() };
    info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    let ok = unsafe {
        SetInformationJobObject(
            job,
            JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
            (&mut info as *mut JobObjectExtendedLimitInformation).cast::<c_void>(),
            size_of::<JobObjectExtendedLimitInformation>() as u32,
        )
    };
    if ok == 0 {
        unsafe {
            CloseHandle(job);
        }
        return ptr::null_mut();
    }
    job
}

#[cfg(windows)]
const WAIT_INFINITE: u32 = 0xFFFF_FFFF;

/// Aguarda o processo terminar de verdade (sem timeout artificial).
///
/// O processo só sai quando encerra sozinho ou quando `Drop`/`shutdown`
/// termina o Job Object/processo. Antes esta espera tinha um timeout fixo de
/// 5 s que matava o PowerShell (e com ele a OpenCode) pouco depois de abrir —
/// por isso o terminal "não iniciava" de forma utilizável.
#[cfg(windows)]
unsafe fn wait_process_exit(process: Handle) -> Option<i32> {
    if process.is_null() {
        return None;
    }
    let wait = unsafe { WaitForSingleObject(process, WAIT_INFINITE) };
    if wait != 0 {
        return None;
    }
    let mut code: u32 = 0;
    if unsafe { GetExitCodeProcess(process, &mut code) } != 0 && code != STILL_ACTIVE {
        Some(code as i32)
    } else {
        None
    }
}

/// Fecha os handles de pipe ainda não convertidos em `File`.
#[cfg(windows)]
unsafe fn close_pipe_handles(handles: &[Handle]) {
    for &handle in handles {
        if !handle.is_null() {
            unsafe {
                CloseHandle(handle);
            }
        }
    }
}

#[cfg(windows)]
fn spawn_windows(
    options: PtySpawnOptions,
    on_output: OutputCallback,
    on_exit: ExitCallback,
) -> Result<PtySession, PtyError> {
    let cols = clamp_coord(options.cols);
    let rows = clamp_coord(options.rows);
    let env_overrides = options.env_overrides.clone();

    let mut pty_in_read: Handle = ptr::null_mut();
    let mut our_in_write: Handle = ptr::null_mut();
    let mut our_out_read: Handle = ptr::null_mut();
    let mut pty_out_write: Handle = ptr::null_mut();

    // SAFETY: os ponteiros são locais válidos e inicializados com null.
    if unsafe { CreatePipe(&mut pty_in_read, &mut our_in_write, ptr::null_mut(), 0) } == 0 {
        return Err(PtyError::Pipe);
    }
    if unsafe { CreatePipe(&mut our_out_read, &mut pty_out_write, ptr::null_mut(), 0) } == 0 {
        unsafe {
            close_pipe_handles(&[pty_in_read, our_in_write]);
        }
        return Err(PtyError::Pipe);
    }

    let mut hpcon: Handle = ptr::null_mut();
    // SAFETY: handles de pipe válidos criados acima; `hpcon` é out-param.
    let hr = unsafe {
        CreatePseudoConsole(
            Coord { x: cols, y: rows },
            pty_in_read,
            pty_out_write,
            0,
            &mut hpcon,
        )
    };
    if hr < 0 || hpcon.is_null() {
        unsafe {
            close_pipe_handles(&[pty_in_read, pty_out_write, our_in_write, our_out_read]);
        }
        return Err(PtyError::PseudoConsole(hr));
    }
    let mut attr_size: usize = 0;
    // SAFETY: primeira chamada só consulta o tamanho necessário do buffer.
    let _ = unsafe { InitializeProcThreadAttributeList(ptr::null_mut(), 1, 0, &mut attr_size) };
    if attr_size == 0 {
        let code = unsafe { GetLastError() };
        unsafe {
            ClosePseudoConsole(hpcon);
            close_pipe_handles(&[pty_in_read, pty_out_write, our_in_write, our_out_read]);
        }
        return Err(PtyError::AttributeList(code));
    }
    let mut attr_buffer: Vec<usize> = vec![0; attr_size.div_ceil(size_of::<usize>())];
    let attr_ptr = attr_buffer.as_mut_ptr().cast::<c_void>();
    // SAFETY: `attr_buffer` tem `attr_size` bytes e alinhamento de `usize`.
    if unsafe { InitializeProcThreadAttributeList(attr_ptr, 1, 0, &mut attr_size) } == 0 {
        let code = unsafe { GetLastError() };
        unsafe {
            ClosePseudoConsole(hpcon);
            close_pipe_handles(&[pty_in_read, pty_out_write, our_in_write, our_out_read]);
        }
        return Err(PtyError::AttributeList(code));
    }
    let update_ok = unsafe {
        UpdateProcThreadAttribute(
            attr_ptr,
            0,
            PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
            hpcon,
            size_of::<Handle>(),
            ptr::null_mut(),
            ptr::null_mut(),
        )
    };
    if update_ok == 0 {
        let code = unsafe { GetLastError() };
        unsafe {
            DeleteProcThreadAttributeList(attr_ptr);
            ClosePseudoConsole(hpcon);
            close_pipe_handles(&[pty_in_read, pty_out_write, our_in_write, our_out_read]);
        }
        return Err(PtyError::AttributeList(code));
    }

    let exe_path = powershell_exe_path();
    let app_name_wide = exe_path
        .as_ref()
        .map(|path| wide_null(&path.to_string_lossy()));
    let mut command_line: Vec<u16> =
        build_powershell_command_line(exe_path.as_deref(), options.startup_script.as_deref())
            .encode_utf16()
            .collect();
    command_line.push(0);
    let cwd = resolve_process_cwd(options.cwd.clone(), default_working_dir());
    let cwd_wide = cwd.as_ref().map(|path| wide_null_path(path));
    let overrides: Vec<(&str, &str)> = env_overrides
        .iter()
        .map(|(key, value)| (key.as_str(), value.as_str()))
        .collect();
    let mut env_block = build_environment_block(std::env::vars_os(), &overrides);

    let mut si_ex: StartupInfoExW = unsafe { zeroed() };
    si_ex.startup_info.cb = size_of::<StartupInfoExW>() as u32;
    si_ex.startup_info.dw_flags = STARTF_USESTDHANDLES;
    si_ex.lp_attribute_list = attr_ptr;

    let mut pi: ProcessInformationW = unsafe { zeroed() };
    let creation_flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT;
    // SAFETY: todos os buffers permanecem vivos durante a chamada; os
    // ponteiros opcionais são null quando ausentes.
    let created = unsafe {
        CreateProcessW(
            app_name_wide
                .as_ref()
                .map_or(ptr::null(), |wide| wide.as_ptr()),
            command_line.as_mut_ptr(),
            ptr::null_mut(),
            ptr::null_mut(),
            0,
            creation_flags,
            env_block.as_mut_ptr().cast::<c_void>(),
            cwd_wide.as_ref().map_or(ptr::null(), |wide| wide.as_ptr()),
            &mut si_ex.startup_info,
            &mut pi,
        )
    };
    unsafe {
        DeleteProcThreadAttributeList(attr_ptr);
        // Só depois do CreateProcessW os lados internos dos pipes podem ser
        // fechados (o pseudoconsolo já mantém as próprias referências).
        close_pipe_handles(&[pty_in_read, pty_out_write]);
    }
    if created == 0 {
        let code = unsafe { GetLastError() };
        unsafe {
            ClosePseudoConsole(hpcon);
            close_pipe_handles(&[our_in_write, our_out_read]);
        }
        return Err(PtyError::CreateProcess(code));
    }
    unsafe {
        CloseHandle(pi.h_thread);
    }

    let mut job = unsafe { create_kill_on_close_job() };
    if !job.is_null() && unsafe { AssignProcessToJobObject(job, pi.h_process) } == 0 {
        unsafe {
            CloseHandle(job);
        }
        job = ptr::null_mut();
    }
    if job.is_null() {
        crate::logger::warn(
            TERMINAL_SCOPE,
            "job object indisponível; encerramento usará TerminateProcess",
        );
    }

    // SAFETY: handles de pipe pertencem a esta função e são convertidos em
    // `File` uma única vez.
    let input_file = unsafe { File::from_raw_handle(our_in_write as RawHandle) };
    let output_file = unsafe { File::from_raw_handle(our_out_read as RawHandle) };

    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    let writer = thread::Builder::new()
        .name("kolnd-ia-writer".to_owned())
        .spawn(move || {
            let mut file = input_file;
            while let Ok(chunk) = rx.recv() {
                if chunk.is_empty() {
                    continue;
                }
                if file.write_all(&chunk).is_err() {
                    break;
                }
                let _ = file.flush();
            }
        });
    let writer = match writer {
        Ok(handle) => handle,
        Err(_) => {
            drop(output_file);
            unsafe {
                terminate_process_tree(pi.h_process, job);
                ClosePseudoConsole(hpcon);
                CloseHandle(pi.h_process);
                if !job.is_null() {
                    CloseHandle(job);
                }
            }
            return Err(PtyError::Thread);
        }
    };

    let reader = thread::Builder::new()
        .name("kolnd-ia-reader".to_owned())
        .spawn(move || {
            let mut file = output_file;
            let mut buffer = [0u8; 8192];
            loop {
                match file.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(read) => on_output(&buffer[..read]),
                    Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        });
    let reader = match reader {
        Ok(handle) => handle,
        Err(_) => {
            drop(tx);
            unsafe {
                terminate_process_tree(pi.h_process, job);
                ClosePseudoConsole(hpcon);
            }
            let _ = writer.join();
            unsafe {
                CloseHandle(pi.h_process);
                if !job.is_null() {
                    CloseHandle(job);
                }
            }
            return Err(PtyError::Thread);
        }
    };

    let process_raw = pi.h_process as usize;
    let waiter = thread::Builder::new()
        .name("kolnd-ia-waiter".to_owned())
        .spawn(move || {
            // SAFETY: o handle do processo só é fechado no Drop da sessão,
            // depois do join desta thread.
            let code = unsafe { wait_process_exit(process_raw as Handle) };
            on_exit(code);
        });
    let waiter = match waiter {
        Ok(handle) => handle,
        Err(_) => {
            drop(tx);
            unsafe {
                terminate_process_tree(pi.h_process, job);
                ClosePseudoConsole(hpcon);
            }
            let _ = reader.join();
            let _ = writer.join();
            unsafe {
                CloseHandle(pi.h_process);
                if !job.is_null() {
                    CloseHandle(job);
                }
            }
            return Err(PtyError::Thread);
        }
    };

    Ok(PtySession {
        pid: pi.dw_process_id,
        hpcon: hpcon as isize,
        process: pi.h_process as isize,
        job: job as isize,
        write_tx: Some(tx),
        writer_thread: Some(writer),
        reader_thread: Some(reader),
        waiter_thread: Some(waiter),
    })
}

#[cfg(test)]
mod command_line_tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn sem_script_mantem_linha_de_comando_anterior() {
        assert_eq!(
            build_powershell_command_line(None, None),
            "powershell.exe -NoLogo -NoProfile"
        );
        let exe = Path::new("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
        assert_eq!(
            build_powershell_command_line(Some(exe), None),
            format!("\"{}\" -NoLogo -NoProfile", exe.display())
        );
    }

    #[test]
    fn com_script_acrescenta_noexit_e_encoded_command() {
        let script = "Write-Output ok\r\nopencode.cmd";
        let command = build_powershell_command_line(None, Some(script));
        let encoded = crate::system::encode_powershell_script(script);
        assert_eq!(
            command,
            format!("powershell.exe -NoLogo -NoProfile -NoExit -EncodedCommand {encoded}")
        );
        assert!(command.contains(" -NoExit -EncodedCommand "));
        assert!(command.ends_with(&encoded));
    }

    #[test]
    fn script_so_com_espacos_e_ignorado() {
        assert_eq!(
            build_powershell_command_line(None, Some("   \r\n\t ")),
            "powershell.exe -NoLogo -NoProfile"
        );
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    #[test]
    fn resolve_process_cwd_usa_pasta_configurada_existente_e_cai_na_padrao() {
        let base = std::env::temp_dir().join(format!(
            "kolnd-ia-pty-cwd-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or(0)
        ));
        let configured = base.join("pasta configurada ção");
        let fallback = base.join("pasta padrão");
        std::fs::create_dir_all(&configured).expect("criar pasta configurada");
        std::fs::create_dir_all(&fallback).expect("criar pasta padrão");

        assert_eq!(
            resolve_process_cwd(Some(configured.clone()), Some(fallback.clone())),
            Some(configured.clone())
        );
        let missing = base.join("sumiu");
        assert_eq!(
            resolve_process_cwd(Some(missing), Some(fallback.clone())),
            Some(fallback.clone())
        );
        assert_eq!(
            resolve_process_cwd(None, Some(fallback.clone())),
            Some(fallback.clone())
        );
        assert_eq!(resolve_process_cwd(None, None), None);
        // Arquivo comum nunca é aceito como pasta de trabalho.
        let file = base.join("arquivo.txt");
        std::fs::write(&file, b"x").expect("criar arquivo");
        assert_eq!(
            resolve_process_cwd(Some(file), Some(fallback)),
            Some(base.join("pasta padrão"))
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn wide_null_path_preserva_acentos_espacos_e_nul_final() {
        let path = PathBuf::from("C:\\Pasta de Trabalho\\Ação e coração\\日本語");
        let wide = wide_null_path(&path);
        assert_eq!(*wide.last().expect("terminador"), 0u16);
        let decoded = String::from_utf16(&wide[..wide.len() - 1]).expect("utf-16 válido");
        assert_eq!(decoded, path.to_string_lossy());
        assert!(decoded.contains("Ação"));
        assert!(decoded.contains("Pasta de Trabalho"));
        assert!(wide.iter().filter(|unit| **unit == 0).count() == 1);
    }

    #[test]
    #[ignore = "smoke real de ConPTY/PowerShell; executar manualmente com --ignored"]
    fn smoke_conpty_powershell_entrada_saida_e_redimensionamento() {
        let output = Arc::new(Mutex::new(String::new()));
        let (done_tx, done_rx) = mpsc::channel();
        let out_clone = Arc::clone(&output);
        let session = spawn(
            PtySpawnOptions {
                cols: 80,
                rows: 24,
                cwd: None,
                env_overrides: Vec::new(),
                startup_script: None,
            },
            Box::new(move |bytes| {
                let mut guard = out_clone.lock().unwrap_or_else(|p| p.into_inner());
                guard.push_str(&String::from_utf8_lossy(bytes));
            }),
            Box::new(move |code| {
                let _ = done_tx.send(code);
            }),
        )
        .expect("iniciar ConPTY");
        assert!(session.pid() > 0);
        session.resize(100, 30).expect("redimensionar ConPTY");
        session
            .write(b"Write-Output 'KOLND_IA_SMOKE_OK'; exit\r")
            .expect("escrever no PTY");
        let code = done_rx
            .recv_timeout(Duration::from_secs(15))
            .expect("processo encerrar");
        assert!(code.is_some());
        let text = output.lock().unwrap_or_else(|p| p.into_inner()).clone();
        assert!(
            text.contains("KOLND_IA_SMOKE_OK"),
            "saida recebida: {text:?}"
        );
        drop(session);
    }

    #[test]
    #[ignore = "smoke real de ConPTY + histórico em disco; executar manualmente com --ignored"]
    fn smoke_conpty_grava_saida_e_logs_no_historico_em_disco() {
        use crate::kolnd_ia::bridge::{KolndIaLogEntry, KolndIaLogLevel};
        use crate::kolnd_ia::history::KolndIaHistory;
        use std::fs;
        use std::time::{SystemTime, UNIX_EPOCH};

        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "kolnd-ia-history-smoke-{}-{}",
            std::process::id(),
            nanos
        ));
        let _ = fs::remove_dir_all(&dir);
        let history = KolndIaHistory::with_config(Some(dir.clone()), 2 * 1024 * 1024, 2, 100);
        let (done_tx, done_rx) = mpsc::channel();
        let history_out = history.clone();
        let history_exit = history.clone();
        let session = spawn(
            PtySpawnOptions {
                cols: 80,
                rows: 24,
                cwd: None,
                env_overrides: Vec::new(),
                startup_script: None,
            },
            Box::new(move |bytes| {
                history_out.record_output(&String::from_utf8_lossy(bytes));
            }),
            Box::new(move |code| {
                history_exit.record_system(&KolndIaLogEntry::new(
                    KolndIaLogLevel::Info,
                    "Processo encerrado no smoke de histórico.",
                ));
                let _ = done_tx.send(code);
            }),
        )
        .expect("iniciar ConPTY");
        session
            .write(b"Write-Output 'KOLND_IA_HISTORY_SMOKE'; exit\r")
            .expect("escrever no PTY");
        let code = done_rx
            .recv_timeout(Duration::from_secs(15))
            .expect("processo encerrar");
        assert!(code.is_some());
        drop(session);
        history.flush();

        let mut contents = String::new();
        for entry in fs::read_dir(&dir)
            .expect("ler pasta do histórico")
            .flatten()
        {
            contents.push_str(&fs::read_to_string(entry.path()).unwrap_or_default());
            contents.push('\n');
        }
        assert!(
            contents.contains("KOLND_IA_HISTORY_SMOKE"),
            "saida gravada: {contents:?}"
        );
        assert!(contents.contains("[OUTPUT] [kolnd-ia]"));
        assert!(contents.contains("Processo encerrado no smoke de histórico."));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "smoke real de encerramento do ConPTY; executar manualmente com --ignored"]
    fn smoke_conpty_drop_encerra_processo_vivo() {
        let (done_tx, done_rx) = mpsc::channel();
        let session = spawn(
            PtySpawnOptions {
                cols: 80,
                rows: 24,
                cwd: None,
                env_overrides: Vec::new(),
                startup_script: None,
            },
            Box::new(|_| {}),
            Box::new(move |code| {
                let _ = done_tx.send(code);
            }),
        )
        .expect("iniciar ConPTY");
        assert!(session.pid() > 0);
        drop(session);
        let code = done_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("callback de saida no Drop");
        assert!(code.is_some());
    }
}
