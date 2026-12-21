//! Captura real de FPS com o PresentMon embarcado.
//!
//! Mesmo desenho do Electron (`src/main/fps`): o PresentMon 2.6.0 usa uma
//! sessão ETW própria (`KolndHubFpsCapture`) e precisa de privilégio
//! administrativo. O Hub:
//!
//! - escreve o heartbeat `%APPDATA%\kolnd-hub\fps\heartbeat` a cada 2 s (o
//!   supervisor elevado para sozinho após ~5 s sem heartbeat);
//! - tenta rodar o PresentMon direto quando o Hub já está elevado (ou quando a
//!   sessão ETW é permitida); se o Windows recusar (`access denied`), registra
//!   `direct_blocked` e aguarda a ativação elevada;
//! - ao exibir a sobreposição, a ativação é disparada automaticamente (uma vez
//!   por execução, em background; `system_hud_fps_activate` continua disponível
//!   para retry). Ela usa um único UAC, faz o estágio protegido em
//!   `%ProgramData%\Kolnd Hub\capture` (ACL antes da cópia e SHA-256 do
//!   destino), por `-EncodedCommand`, e inicia o supervisor (`fps-agent.ps1`
//!   protegido) que lê o stdout CSV do PresentMon, agrega por PID em janelas
//!   de 1 s e grava `latest.json` de forma atômica.
//!
//! Nada é baixado em runtime e nenhum nome de processo/linha do sink é logado.

#![allow(dead_code)]

use super::{
    default_program_data_dir, resolve_capture_dir, resolve_heartbeat_path,
    resolve_presentmon_for_app, sink_path, verify_presentmon_sha256, write_heartbeat,
    PRESENTMON_SHA256, PRESENTMON_SIZE, PRESENTMON_VERSION,
};
use crate::logger;
use crate::store::ConfigStore;
use crate::system::now_iso;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

pub const PRESENTMON_SESSION_NAME: &str = "KolndHubFpsCapture";
pub const PRESENTMON_LEGACY_SESSION_NAME: &str = "KolndHubFps";
pub const FPS_HEARTBEAT_INTERVAL_MS: u64 = 2_000;
pub const FPS_HEARTBEAT_STALE_MS: u64 = 5_000;
pub const FPS_WINDOW_MS_CAPTURE: u64 = 1_000;
pub const FPS_MAX_PIDS: usize = 64;
pub const FPS_MAX_LINES_PER_WINDOW: u64 = 20_000;
pub const FPS_AGENT_SCRIPT_FILE: &str = "fps-agent.ps1";
pub const FPS_MANIFEST_FILE: &str = "manifest.json";
pub const FPS_STOP_FILE: &str = "stop.flag";
pub const FPS_ERROR_FILE: &str = "agent-error.txt";
pub const FPS_AGENT_SCRIPT_VERSION: u32 = 1;

/// Argumentos do PresentMon (mesmo contrato do Electron: stdout CSV, sessão
/// própria e recuperação de sessão órfã com o MESMO nome).
pub fn presentmon_args() -> [&'static str; 6] {
    [
        "--v1_metrics",
        "--output_stdout",
        "--no_console_stats",
        "--session_name",
        PRESENTMON_SESSION_NAME,
        "--stop_existing_session",
    ]
}

/// Resumo por PID de uma janela de captura.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct FpsAgg {
    pub name: String,
    pub presents: u64,
    pub ms_sum: f64,
    pub ms_count: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CsvColumns {
    pub app: usize,
    pub pid: usize,
    pub ms: usize,
}

/// Agregador do CSV linha a linha do PresentMon (`--v1_metrics`).
#[derive(Debug, Default)]
pub struct CsvTap {
    pub columns: Option<CsvColumns>,
    pub pids: HashMap<u32, FpsAgg>,
    pub lines_in_window: u64,
    pub saw_header: bool,
}

impl CsvTap {
    pub fn new() -> Self {
        Self::default()
    }

    /// Mapeia o cabeçalho CSV; devolve `true` quando achou as três colunas.
    pub fn ingest_line(&mut self, line: &str) -> bool {
        if line.is_empty() || line.len() > 8192 {
            return false;
        }
        if self.columns.is_none() {
            return self.map_header(line);
        }
        if self.lines_in_window >= FPS_MAX_LINES_PER_WINDOW {
            return false;
        }
        self.lines_in_window += 1;
        let columns = match self.columns {
            Some(columns) => columns,
            None => return false,
        };
        let fields: Vec<&str> = line.split(',').collect();
        let needed = columns
            .app
            .max(columns.pid)
            .max(columns.ms)
            .saturating_add(1);
        if fields.len() < needed {
            return false;
        }
        let Ok(pid) = fields[columns.pid].trim().trim_matches('"').parse::<u32>() else {
            return false;
        };
        if pid == 0 {
            return false;
        }
        let ms = fields[columns.ms]
            .trim()
            .trim_matches('"')
            .parse::<f64>()
            .ok()
            .filter(|value| value.is_finite() && *value > 0.0 && *value < 1000.0);
        let app = fields[columns.app].trim().trim_matches('"');
        let entry = self.pids.entry(pid).or_insert_with(|| FpsAgg {
            name: app.to_owned(),
            presents: 0,
            ms_sum: 0.0,
            ms_count: 0,
        });
        if entry.name.is_empty() && !app.is_empty() {
            entry.name = app.to_owned();
        }
        entry.presents += 1;
        if let Some(ms) = ms {
            entry.ms_sum += ms;
            entry.ms_count += 1;
        }
        true
    }

    fn map_header(&mut self, line: &str) -> bool {
        let mut app = None;
        let mut pid = None;
        let mut ms = None;
        for (index, column) in line.split(',').enumerate() {
            let name = column.trim().trim_matches('"').to_ascii_lowercase();
            match name.as_str() {
                "application" => app = Some(index),
                "processid" => pid = Some(index),
                "msbetweenpresents" => ms = Some(index),
                _ => {}
            }
        }
        if let (Some(app), Some(pid), Some(ms)) = (app, pid, ms) {
            self.columns = Some(CsvColumns { app, pid, ms });
            self.saw_header = true;
            true
        } else {
            false
        }
    }

    pub fn has_rows(&self) -> bool {
        self.saw_header && !self.pids.is_empty()
    }

    /// Drena a janela atual e devolve o payload `latest.json` (schema 2).
    pub fn build_sink_payload(
        &mut self,
        foreground_pid: Option<u32>,
        foreground_name: Option<&str>,
        window_ms: u64,
        timestamp: &str,
    ) -> Value {
        let drained = std::mem::take(&mut self.pids);
        self.lines_in_window = 0;
        let mut samples: Vec<(u32, FpsAgg)> = drained
            .into_iter()
            .filter(|(_, agg)| agg.presents > 0)
            .collect();
        samples.sort_by(|left, right| {
            right
                .1
                .presents
                .cmp(&left.1.presents)
                .then_with(|| left.0.cmp(&right.0))
        });
        samples.truncate(FPS_MAX_PIDS);
        let pids: Vec<Value> = samples
            .into_iter()
            .map(|(pid, agg)| {
                let frametime = if agg.ms_count > 0 {
                    ((agg.ms_sum / agg.ms_count as f64) * 1000.0).round() / 1000.0
                } else {
                    0.0
                };
                let name = if agg.name.trim().is_empty() {
                    "Processo".to_owned()
                } else {
                    agg.name.trim().chars().take(260).collect()
                };
                json!({
                    "pid": pid,
                    "name": name,
                    "presents": agg.presents,
                    "frametimeMs": frametime
                })
            })
            .collect();
        json!({
            "schema": 2,
            "engine": { "name": "PresentMon", "version": PRESENTMON_VERSION },
            "timestamp": timestamp,
            "foregroundPid": foreground_pid,
            "foregroundName": foreground_name,
            "windowMs": window_ms,
            "pids": pids
        })
    }
}

/// Heurística de recusa do Windows (ETW exige administrador ou Performance Log Users).
pub fn is_access_denied_message(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("access denied")
        || lower.contains("administrative privileges")
        || lower.contains("performance log users")
        || lower.contains("acesso negado")
}

fn write_sink_atomic(path: &Path, content: &str) -> bool {
    let Some(parent) = path.parent() else {
        return false;
    };
    if fs::create_dir_all(parent).is_err() {
        return false;
    }
    let temp = parent.join(format!("{}.tmp-{}", "latest", std::process::id()));
    let ok = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&temp)?;
        file.write_all(content.as_bytes())?;
        file.flush()?;
        fs::rename(&temp, path)
    })()
    .is_ok();
    if !ok {
        let _ = fs::remove_file(&temp);
    }
    ok
}

pub fn ps_quote(value: &str) -> String {
    value.replace('\'', "''")
}

/// Caminho absoluto, curto e sem aspas/controle (injeção no script elevado).
pub fn is_safe_script_path(value: &str) -> bool {
    if value.is_empty() || value.len() > 1024 {
        return false;
    }
    if value.chars().any(|ch| ch.is_control() || ch == '"') {
        return false;
    }
    let bytes = value.as_bytes();
    (bytes.len() >= 3 && bytes[1] == b':' && (bytes[2] == b'\\' || bytes[2] == b'/'))
        || value.starts_with("\\\\")
}

/// Caminhos usados pela captura/supervisor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapturePaths {
    pub presentmon: Option<PathBuf>,
    pub capture_dir: PathBuf,
    pub sink: PathBuf,
    pub heartbeat: PathBuf,
    pub staged_exe: PathBuf,
    pub staged_script: PathBuf,
    pub agent_source: PathBuf,
    pub stop_flag: PathBuf,
    pub error_file: PathBuf,
    pub manifest: PathBuf,
}

impl CapturePaths {
    pub fn resolve(app: &AppHandle) -> Self {
        let presentmon = resolve_presentmon_for_app(app);
        let capture_dir = resolve_capture_dir(&default_program_data_dir());
        let app_dir = app
            .try_state::<ConfigStore>()
            .and_then(|store| {
                store
                    .path()
                    .and_then(|path| path.parent().map(Path::to_path_buf))
            })
            .or_else(|| {
                std::env::var_os("APPDATA").map(|root| PathBuf::from(root).join("kolnd-hub"))
            })
            .unwrap_or_else(|| PathBuf::from("."));
        let heartbeat = resolve_heartbeat_path(&app_dir);
        let agent_source = app_dir.join("fps").join(FPS_AGENT_SCRIPT_FILE);
        let staged_exe = capture_dir.join("bin").join(super::PRESENTMON_FILE);
        let staged_script = capture_dir.join("agent").join(FPS_AGENT_SCRIPT_FILE);
        let test_userdata = std::env::var_os("KOLDND_HUB_TEST_USERDATA").map(PathBuf::from);
        let sink_dir =
            super::resolve_fps_sink_dir(&default_program_data_dir(), test_userdata.as_deref());
        Self {
            presentmon,
            sink: sink_path(&sink_dir),
            stop_flag: capture_dir.join(FPS_STOP_FILE),
            error_file: capture_dir.join(FPS_ERROR_FILE),
            manifest: capture_dir.join(FPS_MANIFEST_FILE),
            capture_dir,
            heartbeat,
            staged_exe,
            staged_script,
            agent_source,
        }
    }
}

// ── Supervisor elevado (PowerShell + tap C# sem ETW próprio) ───────────────

const FPS_TAP_SOURCE: &str = r#"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class KolndFpsTap
{
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    private sealed class Agg
    {
        public string Name;
        public long Presents;
        public double MsSum;
        public long MsCount;
    }

    private static readonly object Gate = new object();
    private static Dictionary<int, Agg> current = new Dictionary<int, Agg>();
    private static int colApp = -1;
    private static int colPid = -1;
    private static int colMs = -1;
    private static volatile bool stopReader;
    private static string readerError;
    private static long linesInWindow;
    private static int maxPids = 64;
    private static string sessionName = "KolndHubFpsCapture";

    public static int Run(string exe, string args, string latest, string heartbeat, string stop, string errorPath, string sessionNameValue, string engineVersion, int intervalMs, int maxPidsValue)
    {
        maxPids = maxPidsValue > 0 ? maxPidsValue : 64;
        sessionName = string.IsNullOrEmpty(sessionNameValue) ? "KolndHubFpsCapture" : sessionNameValue;
        Process proc = null;
        Thread reader = null;
        try
        {
            while (!File.Exists(stop))
            {
                if (!HeartbeatFresh(heartbeat, 5000)) break;
                if (proc == null || proc.HasExited)
                {
                    StopProc(ref proc, ref reader);
                    StartProc(ref proc, ref reader, exe, args);
                }
                int waited = 0;
                while (waited < intervalMs && !File.Exists(stop) && HeartbeatFresh(heartbeat, 5000))
                {
                    Thread.Sleep(100);
                    waited += 100;
                }
                if (File.Exists(stop)) break;
                if (!HeartbeatFresh(heartbeat, 5000)) break;
                if (!string.IsNullOrEmpty(readerError))
                {
                    WriteError(errorPath, readerError);
                    StopProc(ref proc, ref reader);
                    break;
                }
                Flush(latest, engineVersion, intervalMs);
            }
        }
        catch (Exception ex)
        {
            WriteError(errorPath, ex.ToString());
        }
        finally
        {
            StopProc(ref proc, ref reader);
        }
        return 0;
    }

    private static bool HeartbeatFresh(string path, int staleMs)
    {
        try
        {
            if (!File.Exists(path)) return false;
            DateTime stamp = File.GetLastWriteTimeUtc(path);
            return (DateTime.UtcNow - stamp).TotalMilliseconds <= staleMs;
        }
        catch
        {
            return false;
        }
    }

    private static void StartProc(ref Process proc, ref Thread reader, string exe, string args)
    {
        colApp = -1;
        colPid = -1;
        colMs = -1;
        readerError = null;
        Interlocked.Exchange(ref linesInWindow, 0);
        lock (Gate)
        {
            current = new Dictionary<int, Agg>();
        }

        ProcessStartInfo psi = new ProcessStartInfo();
        psi.FileName = exe;
        psi.Arguments = args;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        psi.StandardOutputEncoding = new UTF8Encoding(false);
        psi.StandardErrorEncoding = new UTF8Encoding(false);
        psi.WorkingDirectory = Path.GetDirectoryName(exe);

        Process p = new Process();
        p.StartInfo = psi;
        p.Start();
        proc = p;

        Thread err = new Thread(delegate() { DrainErrors(p); });
        err.IsBackground = true;
        err.Start();

        Thread r = new Thread(delegate() { ReaderThread(p); });
        r.IsBackground = true;
        r.Start();
        reader = r;
    }

    private static void DrainErrors(Process p)
    {
        try
        {
            while (p.StandardError.ReadLine() != null) { }
        }
        catch
        {
        }
    }

    private static void ReaderThread(Process p)
    {
        try
        {
            string line;
            while (!stopReader && (line = p.StandardOutput.ReadLine()) != null)
            {
                if (line.Length == 0 || line.Length > 8192) continue;
                if (colPid < 0)
                {
                    MapHeader(line);
                    continue;
                }
                if (Interlocked.Increment(ref linesInWindow) > 20000)
                {
                    continue;
                }
                string[] f = line.Split(',');
                int needed = Math.Max(colPid, Math.Max(colApp, colMs));
                if (f.Length <= needed) continue;

                int pid;
                if (!int.TryParse(f[colPid], NumberStyles.Integer, CultureInfo.InvariantCulture, out pid) || pid <= 0)
                {
                    continue;
                }
                double ms = 0;
                double.TryParse(f[colMs], NumberStyles.Float, CultureInfo.InvariantCulture, out ms);
                string app = f[colApp].Trim().Trim('"');

                lock (Gate)
                {
                    Agg agg;
                    if (!current.TryGetValue(pid, out agg))
                    {
                        if (current.Count >= maxPids) continue;
                        agg = new Agg();
                        agg.Name = app;
                        current[pid] = agg;
                    }
                    agg.Presents++;
                    if (ms > 0 && ms < 1000)
                    {
                        agg.MsSum += ms;
                        agg.MsCount++;
                    }
                }
            }
        }
        catch (Exception ex)
        {
            readerError = "leitura do PresentMon falhou: " + ex.Message;
        }
    }

    private static void MapHeader(string line)
    {
        string[] h = line.Split(',');
        for (int i = 0; i < h.Length; i++)
        {
            string c = h[i].Trim().Trim('"');
            if (c.Equals("Application", StringComparison.OrdinalIgnoreCase)) colApp = i;
            else if (c.Equals("ProcessID", StringComparison.OrdinalIgnoreCase)) colPid = i;
            else if (c.Equals("msBetweenPresents", StringComparison.OrdinalIgnoreCase)) colMs = i;
        }
        if (colApp < 0 || colPid < 0 || colMs < 0)
        {
            throw new Exception("cabecalho do CSV sem Application/ProcessID/msBetweenPresents");
        }
    }

    private static void Flush(string latest, string engineVersion, int intervalMs)
    {
        Dictionary<int, Agg> snapshot;
        lock (Gate)
        {
            snapshot = current;
            current = new Dictionary<int, Agg>();
        }
        Interlocked.Exchange(ref linesInWindow, 0);

        uint fgPid = 0;
        IntPtr fg = GetForegroundWindow();
        if (fg != IntPtr.Zero) GetWindowThreadProcessId(fg, out fgPid);
        string fgName = ResolveName((int)fgPid, snapshot);

        List<KeyValuePair<int, Agg>> list = new List<KeyValuePair<int, Agg>>();
        foreach (KeyValuePair<int, Agg> pair in snapshot)
        {
            if (pair.Value.Presents > 0) list.Add(pair);
        }
        list.Sort(delegate(KeyValuePair<int, Agg> a, KeyValuePair<int, Agg> b)
        {
            return b.Value.Presents.CompareTo(a.Value.Presents);
        });
        if (list.Count > maxPids) list.RemoveRange(maxPids, list.Count - maxPids);

        StringBuilder sb = new StringBuilder();
        sb.Append("{\"schema\":2,\"engine\":{\"name\":\"PresentMon\",\"version\":");
        AppendJsonString(sb, engineVersion);
        sb.Append("},\"timestamp\":");
        AppendJsonString(sb, DateTime.UtcNow.ToString("o"));
        sb.Append(",\"foregroundPid\":");
        if (fgPid == 0) sb.Append("null"); else sb.Append(fgPid.ToString(CultureInfo.InvariantCulture));
        sb.Append(",\"foregroundName\":");
        AppendJsonString(sb, fgName);
        sb.Append(",\"windowMs\":").Append(intervalMs.ToString(CultureInfo.InvariantCulture));
        sb.Append(",\"pids\":[");
        for (int i = 0; i < list.Count; i++)
        {
            if (i > 0) sb.Append(',');
            Agg agg = list[i].Value;
            sb.Append("{\"pid\":").Append(list[i].Key.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"name\":");
            AppendJsonString(sb, agg.Name);
            sb.Append(",\"presents\":").Append(agg.Presents.ToString(CultureInfo.InvariantCulture));
            double avg = agg.MsCount > 0 ? agg.MsSum / agg.MsCount : 0;
            sb.Append(",\"frametimeMs\":").Append(avg.ToString("0.###", CultureInfo.InvariantCulture));
            sb.Append('}');
        }
        sb.Append("]}");
        WriteAtomic(latest, sb.ToString());
    }

    private static string ResolveName(int pid, Dictionary<int, Agg> snapshot)
    {
        Agg agg;
        if (snapshot.TryGetValue(pid, out agg) && !string.IsNullOrEmpty(agg.Name)) return agg.Name;
        try
        {
            Process p = Process.GetProcessById(pid);
            string n = p.ProcessName;
            if (!n.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) n = n + ".exe";
            return n;
        }
        catch
        {
            return null;
        }
    }

    private static void AppendJsonString(StringBuilder sb, string value)
    {
        if (value == null)
        {
            sb.Append("null");
            return;
        }
        sb.Append('"');
        for (int i = 0; i < value.Length; i++)
        {
            char c = value[i];
            if (c == '"' || c == '\\')
            {
                sb.Append('\\');
                sb.Append(c);
            }
            else if (c < ' ')
            {
                sb.Append(' ');
            }
            else
            {
                sb.Append(c);
            }
        }
        sb.Append('"');
    }

    private static void WriteAtomic(string path, string content)
    {
        string tmp = path + ".tmp";
        File.WriteAllText(tmp, content, new UTF8Encoding(false));
        if (File.Exists(path))
        {
            try
            {
                File.Replace(tmp, path, null);
            }
            catch (IOException)
            {
                File.Copy(tmp, path, true);
                File.Delete(tmp);
            }
            catch (UnauthorizedAccessException)
            {
                File.Copy(tmp, path, true);
                File.Delete(tmp);
            }
        }
        else
        {
            File.Move(tmp, path);
        }
    }

    private static void WriteError(string path, string message)
    {
        try
        {
            File.WriteAllText(path, message == null ? "erro desconhecido" : message, new UTF8Encoding(false));
        }
        catch
        {
        }
    }

    private static void StopProc(ref Process proc, ref Thread reader)
    {
        bool killed = false;
        stopReader = true;
        if (proc != null)
        {
            try
            {
                if (!proc.HasExited)
                {
                    proc.Kill();
                    killed = true;
                }
            }
            catch
            {
            }
            try
            {
                proc.WaitForExit(3000);
            }
            catch
            {
            }
            try
            {
                proc.Dispose();
            }
            catch
            {
            }
            proc = null;
        }
        if (reader != null)
        {
            try
            {
                reader.Join(2000);
            }
            catch
            {
            }
            reader = null;
        }
        stopReader = false;
        if (killed) StopSession();
    }

    private static void StopSession()
    {
        try
        {
            string logman = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "logman.exe");
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = logman;
            psi.Arguments = "stop \"" + sessionName.Replace("\"", "") + "\" -ets";
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = false;
            psi.RedirectStandardError = false;
            Process p = Process.Start(psi);
            if (p != null)
            {
                p.WaitForExit(2000);
                try { p.Dispose(); } catch { }
            }
        }
        catch
        {
        }
    }
}
"#;

/// Gera o script supervisor persistente (fica como fonte em
/// `%APPDATA%\kolnd-hub\fps` e é copiado/hasheado para `%ProgramData%`).
pub fn build_supervisor_script(paths: &CapturePaths) -> String {
    let exe = paths.staged_exe.to_string_lossy().to_string();
    let latest = paths.sink.to_string_lossy().to_string();
    let heartbeat = paths.heartbeat.to_string_lossy().to_string();
    let stop = paths.stop_flag.to_string_lossy().to_string();
    let error_path = paths.error_file.to_string_lossy().to_string();
    let args = presentmon_args().join(" ");
    [
        "$ErrorActionPreference = 'Stop'".to_owned(),
        "[Console]::OutputEncoding = [Text.Encoding]::UTF8".to_owned(),
        format!("$exe = '{}'", ps_quote(&exe)),
        format!("$presentmonArgs = '{}'", ps_quote(&args)),
        format!("$latest = '{}'", ps_quote(&latest)),
        format!("$heartbeat = '{}'", ps_quote(&heartbeat)),
        format!("$stop = '{}'", ps_quote(&stop)),
        format!("$errorPath = '{}'", ps_quote(&error_path)),
        format!(
            "& logman.exe stop '{}' -ets 2>$null | Out-Null",
            PRESENTMON_LEGACY_SESSION_NAME
        ),
        format!(
            "& logman.exe stop '{}' -ets 2>$null | Out-Null",
            PRESENTMON_SESSION_NAME
        ),
        "Remove-Item -Force -ErrorAction SilentlyContinue $errorPath".to_owned(),
        "$source = @'".to_owned(),
        FPS_TAP_SOURCE.trim().to_owned(),
        "'@".to_owned(),
        "try {".to_owned(),
        "  Add-Type -TypeDefinition $source".to_owned(),
        format!(
            "  [KolndFpsTap]::Run($exe, $presentmonArgs, $latest, $heartbeat, $stop, $errorPath, '{}', '{}', {}, {})",
            PRESENTMON_SESSION_NAME, PRESENTMON_VERSION, FPS_WINDOW_MS_CAPTURE, FPS_MAX_PIDS
        ),
        "} catch {".to_owned(),
        "  $msg = $_.Exception.Message".to_owned(),
        "  try { [IO.File]::WriteAllText($errorPath, $msg, (New-Object Text.UTF8Encoding($false))) } catch { }".to_owned(),
        "} finally {".to_owned(),
        format!(
            "  & logman.exe stop '{}' -ets 2>$null | Out-Null",
            PRESENTMON_SESSION_NAME
        ),
        "}".to_owned(),
        "exit 0".to_owned(),
    ]
    .join("\r\n")
}

/// Script curto de elevação (vai por `-EncodedCommand`, nunca por `.ps1` em
/// pasta gravável): estágio com ACL/SHA-256 e execução do supervisor protegido.
pub fn build_elevation_script(paths: &CapturePaths, script_sha256: &str) -> String {
    let capture_dir = paths.capture_dir.to_string_lossy().to_string();
    let bin_dir = paths
        .staged_exe
        .parent()
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_default();
    let agent_dir = paths
        .staged_script
        .parent()
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_default();
    let source_exe = paths
        .presentmon
        .as_ref()
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_default();
    let staged_exe = paths.staged_exe.to_string_lossy().to_string();
    let staged_script = paths.staged_script.to_string_lossy().to_string();
    let agent_source = paths.agent_source.to_string_lossy().to_string();
    let latest = paths.sink.to_string_lossy().to_string();
    let stop = paths.stop_flag.to_string_lossy().to_string();
    let manifest = paths.manifest.to_string_lossy().to_string();
    let manifest_json = json!({
        "schema": 1,
        "engine": {
            "name": "PresentMon",
            "version": PRESENTMON_VERSION,
            "sha256": PRESENTMON_SHA256,
            "size": PRESENTMON_SIZE
        },
        "scriptVersion": FPS_AGENT_SCRIPT_VERSION,
        "generatedAt": now_iso()
    })
    .to_string();
    let mut lines = vec![
        "$ErrorActionPreference = 'Continue'".to_owned(),
        format!(
            "& logman.exe stop '{}' -ets 2>$null | Out-Null",
            PRESENTMON_LEGACY_SESSION_NAME
        ),
    ];
    for dir in [&capture_dir, &bin_dir, &agent_dir] {
        lines.push(format!(
            "New-Item -ItemType Directory -Force -Path '{}' | Out-Null",
            ps_quote(dir)
        ));
        lines.push(format!(
            "if (-not (Test-Path -LiteralPath '{}')) {{ exit 1 }}",
            ps_quote(dir)
        ));
        lines.push(format!(
            "& icacls.exe '{}' /inheritance:r '/grant' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' /C | Out-Null",
            ps_quote(dir)
        ));
    }
    lines.extend([
        format!(
            "& icacls.exe '{}' /reset 2>$null | Out-Null",
            ps_quote(&staged_exe)
        ),
        format!(
            "Remove-Item -Force -ErrorAction SilentlyContinue '{}'",
            ps_quote(&staged_exe)
        ),
        format!(
            "Copy-Item -LiteralPath '{}' -Destination '{}' -Force",
            ps_quote(&source_exe),
            ps_quote(&staged_exe)
        ),
        format!(
            "if (-not (Test-Path -LiteralPath '{}')) {{ exit 1 }}",
            ps_quote(&staged_exe)
        ),
        format!(
            "if ((Get-Item -LiteralPath '{}').Length -ne {}) {{ Remove-Item -Force -ErrorAction SilentlyContinue '{}'; exit 1 }}",
            ps_quote(&staged_exe), PRESENTMON_SIZE, ps_quote(&staged_exe)
        ),
        format!(
            "$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath '{}').Hash.ToUpperInvariant()",
            ps_quote(&staged_exe)
        ),
        format!(
            "if ($hash -ne '{}') {{ Remove-Item -Force -ErrorAction SilentlyContinue '{}'; exit 1 }}",
            PRESENTMON_SHA256, ps_quote(&staged_exe)
        ),
        format!(
            "& icacls.exe '{}' /reset 2>$null | Out-Null",
            ps_quote(&staged_script)
        ),
        format!(
            "Remove-Item -Force -ErrorAction SilentlyContinue '{}'",
            ps_quote(&staged_script)
        ),
        format!(
            "Copy-Item -LiteralPath '{}' -Destination '{}' -Force",
            ps_quote(&agent_source),
            ps_quote(&staged_script)
        ),
        format!(
            "if (-not (Test-Path -LiteralPath '{}')) {{ exit 1 }}",
            ps_quote(&staged_script)
        ),
        format!(
            "$scriptHash = (Get-FileHash -Algorithm SHA256 -LiteralPath '{}').Hash.ToUpperInvariant()",
            ps_quote(&staged_script)
        ),
        format!(
            "if ($scriptHash -ne '{}') {{ Remove-Item -Force -ErrorAction SilentlyContinue '{}'; exit 1 }}",
            script_sha256.to_uppercase(),
            ps_quote(&staged_script)
        ),
        format!(
            "[IO.File]::WriteAllText('{}', '{}', (New-Object Text.UTF8Encoding($false)))",
            ps_quote(&manifest),
            ps_quote(&manifest_json)
        ),
        format!(
            "Remove-Item -Force -ErrorAction SilentlyContinue '{}'",
            ps_quote(&latest)
        ),
        format!(
            "Remove-Item -Force -ErrorAction SilentlyContinue '{}'",
            ps_quote(&format!("{latest}.tmp"))
        ),
        format!(
            "Remove-Item -Force -ErrorAction SilentlyContinue '{}'",
            ps_quote(&stop)
        ),
        format!(
            "& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File '{}'",
            ps_quote(&staged_script)
        ),
        "exit 0".to_owned(),
    ]);
    lines.join("\r\n")
}

/// Resultado de `system_hud_fps_activate`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureActivation {
    pub ok: bool,
    #[serde(default)]
    pub cancelled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl CaptureActivation {
    pub fn ok() -> Self {
        Self {
            ok: true,
            cancelled: false,
            error: None,
        }
    }

    pub fn cancelled() -> Self {
        Self {
            ok: false,
            cancelled: true,
            error: Some(
                "A permissão de administrador foi cancelada. Nada foi alterado.".to_owned(),
            ),
        }
    }

    pub fn failed(message: &str) -> Self {
        Self {
            ok: false,
            cancelled: false,
            error: Some(message.to_owned()),
        }
    }
}

/// Estado da ativação da captura elevada (exposto no status do HUD).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CaptureActivationState {
    #[default]
    Idle,
    InProgress,
    Active,
    Cancelled,
    Failed,
}

static ACTIVATION_STATE: Mutex<CaptureActivationState> = Mutex::new(CaptureActivationState::Idle);

/// `true` para qualquer resultado que não seja sucesso (cancelado ou falha).
pub fn activation_state_for(result: &CaptureActivation) -> CaptureActivationState {
    if result.ok {
        CaptureActivationState::Active
    } else if result.cancelled {
        CaptureActivationState::Cancelled
    } else {
        CaptureActivationState::Failed
    }
}

/// Registra o estado global da última tentativa de ativação da captura.
pub fn set_capture_activation_state(state: CaptureActivationState) {
    if let Ok(mut guard) = ACTIVATION_STATE.lock() {
        *guard = state;
    }
}

pub fn capture_activation_state() -> CaptureActivationState {
    ACTIVATION_STATE
        .lock()
        .map(|guard| *guard)
        .unwrap_or_default()
}

pub fn record_capture_activation(result: &CaptureActivation) {
    set_capture_activation_state(activation_state_for(result));
}

#[cfg(windows)]
mod elevation {
    use super::CaptureActivation;
    use std::ffi::c_void;

    type Handle = *mut c_void;

    #[repr(C)]
    struct ShellExecuteInfoW {
        cb_size: u32,
        f_mask: u32,
        hwnd: Handle,
        lp_verb: *const u16,
        lp_file: *const u16,
        lp_parameters: *const u16,
        lp_directory: *const u16,
        n_show: i32,
        h_inst_app: Handle,
        lp_id_list: *mut c_void,
        lp_class: *const u16,
        hkey_class: *mut c_void,
        dw_hot_key: u32,
        h_icon_or_monitor: Handle,
        h_process: Handle,
    }

    const SEE_MASK_NOCLOSEPROCESS: u32 = 0x0000_0080;
    const SW_HIDE: i32 = 0;
    const ERROR_CANCELLED: u32 = 1223;
    const WAIT_OBJECT_0: u32 = 0;

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteExW(info: *mut ShellExecuteInfoW) -> i32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetLastError() -> u32;
        fn WaitForSingleObject(handle: Handle, milliseconds: u32) -> u32;
        fn CloseHandle(handle: Handle) -> i32;
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn powershell_path() -> String {
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_owned());
        format!("{root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")
    }

    /// Executa o script (já base64 UTF-16LE em `encoded`) elevado via UAC.
    pub fn run_elevated(encoded: &str) -> CaptureActivation {
        let file = wide(&powershell_path());
        let verb = wide("runas");
        let parameters = wide(&format!(
            "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand {encoded}"
        ));
        let mut info: ShellExecuteInfoW = unsafe { std::mem::zeroed() };
        info.cb_size = std::mem::size_of::<ShellExecuteInfoW>() as u32;
        info.f_mask = SEE_MASK_NOCLOSEPROCESS;
        info.lp_verb = verb.as_ptr();
        info.lp_file = file.as_ptr();
        info.lp_parameters = parameters.as_ptr();
        info.n_show = SW_HIDE;
        // SAFETY: structs e strings vivas durante a chamada.
        let ok = unsafe { ShellExecuteExW(&mut info) };
        if ok == 0 {
            // SAFETY: GetLastError não recebe ponteiros.
            let code = unsafe { GetLastError() };
            if code == ERROR_CANCELLED {
                return CaptureActivation::cancelled();
            }
            return CaptureActivation::failed(&format!(
                "Não foi possível solicitar a permissão de administrador (código {code})."
            ));
        }
        if !info.h_process.is_null() {
            // Espera curta só para detectar falha imediata (UAC aceito e script
            // terminou com erro); o supervisor em si continua rodando.
            // SAFETY: handle válido devolvido por ShellExecuteEx.
            let waited = unsafe { WaitForSingleObject(info.h_process, 1200) };
            let _ = waited;
            // SAFETY: handle aberto por esta função.
            unsafe {
                CloseHandle(info.h_process);
            }
        }
        CaptureActivation::ok()
    }
}

fn app_dir_for_paths() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|root| PathBuf::from(root).join("kolnd-hub"))
}

/// Ativação explícita (UAC único): gera/grava o supervisor, verifica o motor e
/// dispara o estágio protegido elevado.
pub fn activate_capture(paths: &CapturePaths) -> CaptureActivation {
    let Some(presentmon) = paths.presentmon.as_ref() else {
        return CaptureActivation::failed(
            "Motor PresentMon embarcado não encontrado. O Hub não baixa o motor em runtime.",
        );
    };
    if !super::is_presentmon_binary(presentmon) || !verify_presentmon_sha256(presentmon) {
        return CaptureActivation::failed(
            "O motor PresentMon embarcado está ausente ou corrompido. Reinstale o Hub.",
        );
    }
    let script = build_supervisor_script(paths);
    if let Some(parent) = paths.agent_source.parent() {
        if fs::create_dir_all(parent).is_err() {
            return CaptureActivation::failed("Não foi possível preparar a captura de FPS.");
        }
    }
    if fs::write(&paths.agent_source, script.as_bytes()).is_err() {
        return CaptureActivation::failed("Não foi possível preparar a captura de FPS.");
    }
    let script_hash = crate::updates::hash::sha256_hex(script.as_bytes()).to_uppercase();
    let elevation_script = build_elevation_script(paths, &script_hash);
    let encoded = crate::system::encode_powershell_script(&elevation_script);
    #[cfg(windows)]
    {
        let activation = elevation::run_elevated(&encoded);
        if activation.ok {
            logger::info("hud", "captura de FPS: supervisor elevado iniciado");
        } else if activation.cancelled {
            logger::info("hud", "captura de FPS: elevação cancelada pelo usuário");
        } else {
            logger::warn("hud", "captura de FPS: falha ao solicitar elevação");
        }
        activation
    }
    #[cfg(not(windows))]
    {
        let _ = (encoded, app_dir_for_paths());
        CaptureActivation::failed("Captura de FPS disponível apenas no Windows.")
    }
}

// ── Informações de primeiro plano ──────────────────────────────────────────

#[cfg(windows)]
mod foreground {
    use std::ffi::c_void;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetForegroundWindow() -> *mut c_void;
        fn GetWindowThreadProcessId(hwnd: *mut c_void, pid: *mut u32) -> u32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn QueryFullProcessImageNameW(
            process: *mut c_void,
            flags: u32,
            name: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }

    pub fn foreground_process() -> (Option<u32>, Option<String>) {
        // SAFETY: chamada simples sem ponteiros.
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.is_null() {
            return (None, None);
        }
        let mut pid: u32 = 0;
        // SAFETY: pid é saída válida.
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid);
        }
        if pid == 0 {
            return (None, None);
        }
        let mut name = None;
        // SAFETY: OpenProcess devolve handle ou nulo; fechado abaixo.
        let handle = unsafe { OpenProcess(0x1000, 0, pid) };
        if !handle.is_null() {
            let mut buffer = vec![0u16; 1024];
            let mut size = buffer.len() as u32;
            // SAFETY: buffer/size válidos durante a chamada.
            let ok =
                unsafe { QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut size) };
            // SAFETY: handle aberto nesta função.
            unsafe {
                CloseHandle(handle);
            }
            if ok != 0 && size > 0 {
                let full = String::from_utf16_lossy(&buffer[..size as usize]);
                let base = full
                    .rsplit(['\\', '/'])
                    .next()
                    .unwrap_or(full.as_str())
                    .to_owned();
                if !base.is_empty() {
                    name = Some(base);
                }
            }
        }
        (Some(pid), name)
    }
}

fn foreground_info(tap: &CsvTap) -> (Option<u32>, Option<String>) {
    #[cfg(windows)]
    let (pid, name) = foreground::foreground_process();
    #[cfg(not(windows))]
    let (pid, name): (Option<u32>, Option<String>) = {
        let _ = tap;
        (None, None)
    };
    let name = name.or_else(|| pid.and_then(|pid| tap.pids.get(&pid).map(|agg| agg.name.clone())));
    (pid, name)
}

fn spawn_presentmon(
    exe: &Path,
) -> std::io::Result<(Child, std::process::ChildStdout, std::process::ChildStderr)> {
    let mut command = Command::new(exe);
    command
        .args(presentmon_args())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn()?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    match (stdout, stderr) {
        (Some(stdout), Some(stderr)) => Ok((child, stdout, stderr)),
        _ => {
            let _ = child.kill();
            let _ = child.wait();
            Err(std::io::Error::other("pipes do PresentMon indisponíveis"))
        }
    }
}

fn stop_logman_session() {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_owned());
    let logman = format!("{root}\\System32\\logman.exe");
    let _ = crate::system::process::run_process_str(
        &logman,
        &["stop", PRESENTMON_SESSION_NAME, "-ets"],
        2000,
    );
}

fn stop_child(child: &mut Option<Child>, readers: &mut Vec<JoinHandle<()>>, kill: bool) {
    if let Some(mut process) = child.take() {
        if kill {
            let _ = process.kill();
        }
        let _ = process.wait();
    }
    for handle in readers.drain(..) {
        let _ = handle.join();
    }
}

/// Estado do serviço de captura exposto para testes/IPC.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRuntimeStatus {
    pub active: bool,
    pub direct_blocked: bool,
    pub engine_present: bool,
}

/// Serviço de captura do HUD (heartbeat + PresentMon direto quando possível).
pub struct HudCaptureService {
    active: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    handle: Mutex<Option<JoinHandle<()>>>,
    status: Arc<Mutex<CaptureRuntimeStatus>>,
}

impl HudCaptureService {
    /// Inicia o serviço em background (thread própria; nunca a thread da UI).
    pub fn start(app: AppHandle) -> Self {
        let paths = CapturePaths::resolve(&app);
        let active = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let status = Arc::new(Mutex::new(CaptureRuntimeStatus {
            active: false,
            direct_blocked: false,
            engine_present: paths.presentmon.is_some(),
        }));
        let thread_active = Arc::clone(&active);
        let thread_stop = Arc::clone(&stop);
        let thread_status = Arc::clone(&status);
        let handle = thread::Builder::new()
            .name("kolnd-hud-capture".to_owned())
            .spawn(move || capture_worker(paths, thread_active, thread_stop, thread_status));
        match handle {
            Ok(handle) => Self {
                active,
                stop,
                handle: Mutex::new(Some(handle)),
                status,
            },
            Err(err) => {
                logger::warn("hud", &format!("falha ao iniciar captura de FPS: {err}"));
                Self {
                    active,
                    stop,
                    handle: Mutex::new(None),
                    status,
                }
            }
        }
    }

    pub fn set_active(&self, value: bool) {
        self.active.store(value, Ordering::Release);
        if let Ok(mut guard) = self.status.lock() {
            guard.active = value;
        }
    }

    pub fn status(&self) -> CaptureRuntimeStatus {
        self.status
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    pub fn is_active(&self) -> bool {
        self.active.load(Ordering::Acquire)
    }

    pub fn shutdown(&self) {
        self.active.store(false, Ordering::Release);
        self.stop.store(true, Ordering::Release);
        let handle = self.handle.lock().ok().and_then(|mut guard| guard.take());
        if let Some(handle) = handle {
            let _ = handle.join();
        }
    }
}

impl Drop for HudCaptureService {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn capture_worker(
    paths: CapturePaths,
    active: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    status: Arc<Mutex<CaptureRuntimeStatus>>,
) {
    let mut child: Option<Child> = None;
    let mut readers: Vec<JoinHandle<()>> = Vec::new();
    let mut tap = Arc::new(Mutex::new(CsvTap::new()));
    let mut stderr_buf = Arc::new(Mutex::new(String::new()));
    let mut last_heartbeat = Instant::now() - Duration::from_secs(10);
    let mut last_flush = Instant::now();
    let mut direct_blocked = false;
    let mut direct_wrote_sink = false;

    while !stop.load(Ordering::Acquire) {
        // Heartbeat contínuo enquanto o Hub está aberto (o supervisor elevado
        // para sozinho após ~5 s sem ele; removido no shutdown).
        if last_heartbeat.elapsed() >= Duration::from_millis(FPS_HEARTBEAT_INTERVAL_MS) {
            if write_heartbeat(&paths.heartbeat) {
                logger::debug("hud", "fps: heartbeat atualizado");
            }
            last_heartbeat = Instant::now();
        }

        let is_active = active.load(Ordering::Acquire);
        if is_active && !direct_blocked && child.is_none() {
            match paths.presentmon.as_ref() {
                None => {
                    direct_blocked = true;
                }
                Some(exe) => match spawn_presentmon(exe) {
                    Ok((spawned, stdout, stderr)) => {
                        tap = Arc::new(Mutex::new(CsvTap::new()));
                        stderr_buf = Arc::new(Mutex::new(String::new()));
                        let stdout_tap = Arc::clone(&tap);
                        let stdout_handle = thread::Builder::new()
                            .name("kolnd-fps-stdout".to_owned())
                            .spawn(move || {
                                let mut reader = BufReader::new(stdout);
                                let mut line = String::new();
                                while reader.read_line(&mut line).unwrap_or(0) > 0 {
                                    if let Ok(mut guard) = stdout_tap.lock() {
                                        guard.ingest_line(line.trim_end());
                                    }
                                    line.clear();
                                }
                            })
                            .ok();
                        let stderr_out = Arc::clone(&stderr_buf);
                        let stderr_handle = thread::Builder::new()
                            .name("kolnd-fps-stderr".to_owned())
                            .spawn(move || {
                                let mut reader = BufReader::new(stderr);
                                let mut line = String::new();
                                while reader.read_line(&mut line).unwrap_or(0) > 0 {
                                    if let Ok(mut guard) = stderr_out.lock() {
                                        if guard.len() < 4096 {
                                            guard.push_str(&line);
                                        }
                                    }
                                    line.clear();
                                }
                            })
                            .ok();
                        if let Some(handle) = stdout_handle {
                            readers.push(handle);
                        }
                        if let Some(handle) = stderr_handle {
                            readers.push(handle);
                        }
                        child = Some(spawned);
                        last_flush = Instant::now();
                        logger::debug("hud", "fps: PresentMon direto iniciado");
                    }
                    Err(err) => {
                        direct_blocked = true;
                        logger::warn(
                            "hud",
                            &format!("fps: falha ao iniciar PresentMon direto: {err}"),
                        );
                    }
                },
            }
        }

        if child.is_some() {
            let exited = child
                .as_mut()
                .and_then(|process| process.try_wait().ok())
                .flatten();
            if exited.is_some() {
                let stderr_text = stderr_buf
                    .lock()
                    .map(|guard| guard.clone())
                    .unwrap_or_default();
                if is_access_denied_message(&stderr_text) {
                    logger::info(
                        "hud",
                        "fps: Windows exige elevação para a sessão ETW (captura aguardando ativação)",
                    );
                }
                direct_blocked = true;
                stop_child(&mut child, &mut readers, false);
                if direct_wrote_sink {
                    let _ = fs::remove_file(&paths.sink);
                    direct_wrote_sink = false;
                }
            } else if last_flush.elapsed() >= Duration::from_millis(FPS_WINDOW_MS_CAPTURE) {
                let mut wrote = false;
                if let Ok(mut guard) = tap.lock() {
                    if guard.saw_header {
                        let (pid, name) = foreground_info(&guard);
                        let payload = guard.build_sink_payload(
                            pid,
                            name.as_deref(),
                            FPS_WINDOW_MS_CAPTURE,
                            &now_iso(),
                        );
                        if let Ok(text) = serde_json::to_string(&payload) {
                            wrote = write_sink_atomic(&paths.sink, &text);
                        }
                    }
                }
                if wrote {
                    direct_wrote_sink = true;
                }
                last_flush = Instant::now();
            }
        }

        if !is_active && child.is_some() {
            stop_child(&mut child, &mut readers, true);
            stop_logman_session();
            if direct_wrote_sink {
                let _ = fs::remove_file(&paths.sink);
                direct_wrote_sink = false;
            }
        }

        if let Ok(mut guard) = status.lock() {
            guard.active = is_active;
            guard.direct_blocked = direct_blocked;
            guard.engine_present = paths.presentmon.is_some();
        }

        let mut remaining = 100u64;
        while remaining > 0 && !stop.load(Ordering::Acquire) {
            thread::sleep(Duration::from_millis(25.min(remaining)));
            remaining = remaining.saturating_sub(25);
        }
    }

    stop_child(&mut child, &mut readers, true);
    stop_logman_session();
    let _ = fs::remove_file(&paths.heartbeat);
    if let Some(parent) = paths.stop_flag.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(&paths.stop_flag, "1");
    if let Ok(mut guard) = status.lock() {
        guard.active = false;
    }
}

// Testes co-localizados (CSV, payload do sink, scripts e caminhos seguros).
#[cfg(test)]
#[path = "capture.test.rs"]
mod tests;
