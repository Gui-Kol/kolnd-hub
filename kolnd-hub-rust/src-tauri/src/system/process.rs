//! Execução assíncrona oculta de comandos externos (reg/tasklist/powershell,
//! winget, powercfg) com timeout e cancelamento cooperativo.
//!
//! Nunca usa shell: argumentos vão como array para `Command::args`. O processo
//! nasce sem janela (`CREATE_NO_WINDOW`) e é encerrado (kill + wait) se passar
//! do limite ou se a flag de cancelamento for sinalizada — nada de
//! `execFileSync`/`spawnSync`. Sempre chamado dentro de `spawn_blocking` pelos
//! handlers IPC, então a thread da UI nunca espera.

use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Resultado de um processo externo (nunca contém pânico).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessOutput {
    /// Código de saída; `None` quando não iniciou, foi morto por timeout ou cancelado.
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    /// `true` quando o processo foi encerrado porque a flag de cancelamento foi sinalizada.
    pub cancelled: bool,
    /// `true` quando o executável não pôde ser iniciado (ex.: winget ausente).
    pub spawn_error: bool,
}

impl ProcessOutput {
    pub fn success(&self) -> bool {
        self.code == Some(0) && !self.timed_out && !self.spawn_error && !self.cancelled
    }

    pub fn combined(&self) -> String {
        let mut out = self.stdout.clone();
        if !self.stderr.is_empty() {
            if !out.is_empty() && !out.ends_with('\n') {
                out.push('\n');
            }
            out.push_str(&self.stderr);
        }
        out
    }
}

fn hidden_command(program: &str, args: &[String]) -> Command {
    let mut command = Command::new(program);
    command.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Executa `program args` sem shell, com stdout/stderr capturados e timeout em
/// milissegundos. Em timeout, mata o processo e devolve o que já foi lido.
pub fn run_process(program: &str, args: &[String], timeout_ms: u64) -> ProcessOutput {
    run_process_inner(program, args, timeout_ms, None)
}

/// Igual a `run_process`, porém interrompível pela flag atômica (kill + wait).
pub fn run_process_cancellable(
    program: &str,
    args: &[String],
    timeout_ms: u64,
    cancel: &AtomicBool,
) -> ProcessOutput {
    run_process_inner(program, args, timeout_ms, Some(cancel))
}

fn run_process_inner(
    program: &str,
    args: &[String],
    timeout_ms: u64,
    cancel: Option<&AtomicBool>,
) -> ProcessOutput {
    let mut command = hidden_command(program, args);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(err) => {
            return ProcessOutput {
                code: None,
                stdout: String::new(),
                stderr: err.to_string(),
                timed_out: false,
                cancelled: false,
                spawn_error: true,
            }
        }
    };

    let stdout_handle = child.stdout.take().map(|mut pipe| {
        thread::spawn(move || {
            let mut buffer = Vec::new();
            let _ = pipe.read_to_end(&mut buffer);
            String::from_utf8_lossy(&buffer).into_owned()
        })
    });
    let stderr_handle = child.stderr.take().map(|mut pipe| {
        thread::spawn(move || {
            let mut buffer = Vec::new();
            let _ = pipe.read_to_end(&mut buffer);
            String::from_utf8_lossy(&buffer).into_owned()
        })
    });

    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(1));
    let mut timed_out = false;
    let mut cancelled = false;
    let status = loop {
        if cancel.is_some_and(|flag| flag.load(Ordering::Acquire)) {
            cancelled = true;
            let _ = child.kill();
            break child.wait().ok();
        }
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    let _ = child.kill();
                    break child.wait().ok();
                }
                thread::sleep(Duration::from_millis(10));
            }
            Err(_) => {
                let _ = child.kill();
                break child.wait().ok();
            }
        }
    };

    let stdout = stdout_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    let stderr = stderr_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();

    ProcessOutput {
        code: if timed_out || cancelled {
            None
        } else {
            status.and_then(|value| value.code())
        },
        stdout,
        stderr,
        timed_out,
        cancelled,
        spawn_error: false,
    }
}

/// Conveniência que aceita argumentos como `&str`.
pub fn run_process_str(program: &str, args: &[&str], timeout_ms: u64) -> ProcessOutput {
    let owned: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
    run_process(program, &owned, timeout_ms)
}

// Testes co-localizados (execução real mínima de cmd, sem shell do Hub).
#[cfg(test)]
#[path = "process.test.rs"]
mod tests;
