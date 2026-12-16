//! Fluxo de desinstalação do Kloud Games.
//!
//! Mesmo desenho do Electron (`uninstall/kloud.ts` + `uninstall/appConfigs.ts`):
//! `check` → `kill` (duas tentativas: `taskkill` direto e elevado) →
//! `msiexec /x {ProductCode} /qn /norestart` elevado por UM UAC via
//! PowerShell `Start-Process -Verb RunAs` + `-EncodedCommand` → `verify` →
//! `cleanup` (temporários, `config\` da instalação e pastas por usuário) →
//! laudo. Nunca grava `.ps1` em pasta gravável pelo usuário. Nada é apagado
//! se a instalação não tiver ProductCode nem executável.

use crate::system::process::run_process_str;
use crate::system::{encode_powershell_script, ps_quote, run_powershell};
use crate::uninstall::detection::{
    check_config_gone_in, check_shortcuts_gone_in, check_temp_cleaned_in,
    classify_kloud_games_partial, detect_kloud_games, find_kloud_games_exe,
    find_kloud_games_uninstall_entry, get_kloud_games_service_status, kloud_games_config_dirs,
    map_msiexec_exit_code, reset_kloud_games_state, reset_kloud_games_state_in, valid_product_code,
    KloudGamesDetection, KloudGamesPartialKind, KloudGamesStatus, MsiexecExitCodeKind,
    ServiceStatus,
};
use crate::uninstall::wipe::{
    force_remove_path, get_kloud_games_install_config_dirs_in,
    get_kloud_games_per_user_config_dirs_in, is_program_files_kloud_games_dir,
    remove_kloud_games_per_user_configs,
};
use crate::uninstall::{
    append_uninstall_log, default_appdata_dir, default_kloud_uninstall_log_path, emit_progress,
    KloudGamesUninstallReport, ProgressSink, ProgressStatus, UninstallReport, KLOUD_PROCESS_NAME,
    KLOUD_SERVICE_NAME, KLOUD_TEMP_DIR_NAME,
};
use std::path::PathBuf;

/// Máquina com PowerShell bloqueado por política (AppLocker/ConstrainedLanguage).
pub const POWERSHELL_BLOCKED_MESSAGE: &str =
    "O PowerShell está bloqueado nesta máquina (política de execução). Desinstale pelo aplicativo Configurações do Windows.";
/// As duas tentativas de encerrar o KLOUD_GAMES.exe falharam.
pub const KLOUD_KILL_FAILED_MESSAGE: &str =
    "Não foi possível encerrar o processo KLOUD_GAMES.exe. Feche-o pelo Gerenciador de Tarefas (Ctrl + Shift + Esc → aba Detalhes → KLOUD_GAMES.exe → Finalizar tarefa) e tente de novo.";
/// O MSI removeu o produto, mas sobraram credenciais/pareamentos.
pub const KLOUD_CONFIG_CLEANUP_FAILED_MESSAGE: &str =
    "O Kloud Games foi removido, mas as configurações (usuário, senha e dispositivos pareados) não puderam ser apagadas. Reinicie o PC e tente de novo.";

const MSIEXEC_TIMEOUT_MS: u64 = 600_000;
const ELEVATED_TIMEOUT_MS: u64 = 60_000;
const KILL_TIMEOUT_MS: u64 = 15_000;
const TASKLIST_TIMEOUT_MS: u64 = 5_000;

/// Resultado de um comando PowerShell elevado.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ElevatedResult {
    pub exit_code: Option<i32>,
    pub output: String,
}

/// Wrapper PowerShell sem saída e código não-zero: PowerShell bloqueado.
pub fn looks_like_powershell_blocked(exit_code: Option<i32>, output: &str) -> bool {
    let failed = exit_code.is_none_or(|code| code != 0);
    failed && output.trim().is_empty()
}

/// Detecta cancelamento do UAC a partir da saída do PowerShell (pt-BR/en, 1223).
pub fn looks_like_uac_denied(output: &str) -> bool {
    let lower = output.to_lowercase();
    [
        "cancelad",
        "cancelled",
        "canceled",
        "1223",
        "operation was canceled",
        "operação foi cancelada",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

/// Nome do kind do msiexec no contrato JSON (`kebab-case`).
pub fn msiexec_kind_name(kind: MsiexecExitCodeKind) -> &'static str {
    match kind {
        MsiexecExitCodeKind::Success => "success",
        MsiexecExitCodeKind::Cancelled => "cancelled",
        MsiexecExitCodeKind::AlreadyAbsent => "already-absent",
        MsiexecExitCodeKind::NeedsReboot => "needs-reboot",
        MsiexecExitCodeKind::OtherInstall => "other-install",
        MsiexecExitCodeKind::PolicyBlocked => "policy-blocked",
        MsiexecExitCodeKind::Fatal => "fatal",
        MsiexecExitCodeKind::UacDenied => "uac-denied",
        MsiexecExitCodeKind::NewerVersion => "newer-version",
        MsiexecExitCodeKind::Unknown => "unknown",
    }
}

// ── Scripts elevados (puros, testados em `kloud.test.rs`) ────────────────

/// Para o serviço KLOUD_GAMESsvc e encerra app/serviço antes de apagar as
/// configurações. Roda elevado; `$svcWasRunning` guarda o estado original
/// para religar o serviço quando o produto NÃO for removido.
pub fn build_kloud_games_stop_command() -> String {
    [
        format!("$svc = '{KLOUD_SERVICE_NAME}'"),
        "if ($null -eq $svcWasRunning) { $svcWasRunning = $false }".to_owned(),
        "$svcInfo = Get-Service -Name $svc -ErrorAction SilentlyContinue".to_owned(),
        "if ($null -ne $svcInfo) {".to_owned(),
        "  if ($svcInfo.Status -eq 'Running') { $svcWasRunning = $true }".to_owned(),
        format!("  sc.exe stop {KLOUD_SERVICE_NAME} | Out-Null"),
        "  Stop-Service -Name $svc -Force -ErrorAction SilentlyContinue".to_owned(),
        "  for ($i = 0; $i -lt 20; $i++) {".to_owned(),
        "    $current = Get-Service -Name $svc -ErrorAction SilentlyContinue".to_owned(),
        "    if ($null -eq $current -or $current.Status -eq 'Stopped') { break }".to_owned(),
        "    Start-Sleep -Milliseconds 500".to_owned(),
        "  }".to_owned(),
        "}".to_owned(),
        "foreach ($n in @('KLOUD_GAMES', 'KLOUD_GAMESsvc')) {".to_owned(),
        "  Get-Process -Name $n -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue".to_owned(),
        "}".to_owned(),
        "Start-Sleep -Milliseconds 500".to_owned(),
    ]
    .join("\n")
}

fn dedupe_targets(targets: Vec<PathBuf>) -> Vec<String> {
    let mut seen: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for target in targets {
        let key = target.to_string_lossy().to_lowercase();
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        out.push(target.to_string_lossy().into_owned());
    }
    out
}

/// Alvos do wipe de configurações: `config\` da instalação (só quando o pai
/// casa com o padrão oficial de Program Files) + pastas por usuário.
pub fn kloud_config_cleanup_targets(
    install_config_dirs: &[PathBuf],
    per_user_dirs: &[PathBuf],
) -> Vec<String> {
    let mut targets: Vec<PathBuf> = Vec::new();
    for dir in install_config_dirs {
        let allowed = dir.parent().is_some_and(is_program_files_kloud_games_dir);
        if allowed {
            targets.push(dir.clone());
        }
    }
    targets.extend(per_user_dirs.iter().cloned());
    dedupe_targets(targets)
}

/// Script PowerShell (já elevado) que apaga as configurações do Kloud Games
/// com novas tentativas. `stop` inclui antes o stop do serviço + kill do app.
pub fn build_kloud_games_config_cleanup_script(
    stop: bool,
    install_config_dirs: &[PathBuf],
    per_user_dirs: &[PathBuf],
) -> String {
    let targets = kloud_config_cleanup_targets(install_config_dirs, per_user_dirs);
    let mut lines: Vec<String> = Vec::new();
    if stop {
        lines.push(build_kloud_games_stop_command());
    }
    if targets.is_empty() {
        lines.push("$targets = @()".to_owned());
    } else {
        let quoted: Vec<String> = targets
            .iter()
            .map(|target| format!("'{}'", ps_quote(target)))
            .collect();
        lines.push(format!("$targets = @({})", quoted.join(", ")));
    }
    lines.push("foreach ($t in $targets) {".to_owned());
    lines.push("  if (-not (Test-Path -LiteralPath $t)) { continue }".to_owned());
    lines.push("  for ($i = 0; $i -lt 15; $i++) {".to_owned());
    lines.push(
        "    try { Remove-Item -LiteralPath $t -Recurse -Force -ErrorAction Stop } catch {}"
            .to_owned(),
    );
    lines.push("    if (-not (Test-Path -LiteralPath $t)) { break }".to_owned());
    lines.push("    Start-Sleep -Milliseconds 400".to_owned());
    lines.push("  }".to_owned());
    lines.push("}".to_owned());
    lines.join("\n")
}

/// Script que roda ELEVADO: para serviço/app, executa `msiexec /x` silencioso
/// e, só quando o produto saiu de fato (0/3010/1641/1605/1612), apaga as
/// configurações. Se o MSI não removeu o produto, religa o serviço que estava
/// rodando e nada é apagado.
pub fn build_kloud_games_uninstall_inner_script(
    product_code: &str,
    install_config_dirs: &[PathBuf],
    per_user_dirs: &[PathBuf],
) -> String {
    let escaped_guid = ps_quote(product_code);
    let cleanup = build_kloud_games_config_cleanup_script(true, install_config_dirs, per_user_dirs);
    let indented_cleanup: Vec<String> = cleanup.lines().map(|line| format!("  {line}")).collect();
    let mut lines: Vec<String> = vec![
        build_kloud_games_stop_command(),
        format!(
            "$p = Start-Process msiexec.exe -Wait -PassThru -WindowStyle Hidden -ArgumentList '/x','\"{escaped_guid}\"','/qn','/norestart'"
        ),
        "if ($null -eq $p) { exit 1 }".to_owned(),
        "if ($p.ExitCode -eq 0 -or $p.ExitCode -eq 3010 -or $p.ExitCode -eq 1641 -or $p.ExitCode -eq 1605 -or $p.ExitCode -eq 1612) {".to_owned(),
    ];
    lines.extend(indented_cleanup);
    lines.push("} else {".to_owned());
    lines.push(format!(
        "  if ($svcWasRunning) {{ Start-Service -Name '{KLOUD_SERVICE_NAME}' -ErrorAction SilentlyContinue }}"
    ));
    lines.push("}".to_owned());
    lines.push("exit $p.ExitCode".to_owned());
    lines.join("\n")
}

/// Comando executado pelo PowerShell NÃO elevado do Hub: um único UAC lança o
/// script inteiro (stop + msiexec + wipe) elevado via `-EncodedCommand`.
pub fn build_kloud_games_uninstall_elevated_command(
    product_code: &str,
    install_config_dirs: &[PathBuf],
    per_user_dirs: &[PathBuf],
) -> String {
    let inner =
        build_kloud_games_uninstall_inner_script(product_code, install_config_dirs, per_user_dirs);
    let encoded = encode_powershell_script(&inner);
    format!(
        "$p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-EncodedCommand','{encoded}'; if ($null -eq $p) {{ exit 1 }}; exit $p.ExitCode"
    )
}

/// Executa o comando no PowerShell não elevado e captura saída/código. A
/// elevação é responsabilidade do próprio comando (`Start-Process -Verb RunAs`).
pub fn run_elevated_powershell(command: &str, timeout_ms: u64) -> ElevatedResult {
    let output = run_powershell(command, timeout_ms);
    ElevatedResult {
        exit_code: output.code,
        output: output.combined(),
    }
}

// ── Processo do Kloud Games ───────────────────────────────────────────────

/// `true` quando `KLOUD_GAMES.exe` está em execução (via `tasklist`).
pub fn is_kloud_games_running() -> bool {
    let output = run_process_str(
        "tasklist",
        &[
            "/FI",
            &format!("IMAGENAME eq {KLOUD_PROCESS_NAME}"),
            "/FO",
            "CSV",
            "/NH",
        ],
        TASKLIST_TIMEOUT_MS,
    );
    if output.spawn_error || output.timed_out {
        return false;
    }
    output
        .stdout
        .to_lowercase()
        .contains(&KLOUD_PROCESS_NAME.to_lowercase())
}

/// Encerra o `KLOUD_GAMES.exe` em duas tentativas: `taskkill` direto e depois
/// elevado via PowerShell. Devolve `false` quando as duas falham (o fluxo
/// aborta antes do msiexec para não deixar meia-desinstalação).
pub fn kill_kloud_games_process(sink: &mut dyn ProgressSink) -> bool {
    let direct = run_process_str(
        "taskkill",
        &["/IM", KLOUD_PROCESS_NAME, "/F"],
        KILL_TIMEOUT_MS,
    );
    if direct.success() {
        return true;
    }
    sink.log("[kill] Tentativa 1/2 (taskkill direto) falhou — tentando elevado via PowerShell…");
    let command = format!(
        "Start-Process taskkill -Verb RunAs -ArgumentList '/IM','{KLOUD_PROCESS_NAME}','/F' -Wait"
    );
    let elevated = run_elevated_powershell(&command, ELEVATED_TIMEOUT_MS * 2);
    if elevated.exit_code == Some(0) {
        sink.log("[kill] Tentativa 2/2 (taskkill elevado) funcionou.");
        true
    } else {
        sink.log(
            "[kill] Tentativa 2/2 (taskkill elevado) também falhou — abortando antes do msiexec.",
        );
        false
    }
}

// ── Laudo pós-desinstalação ───────────────────────────────────────────────

/// Laudo pós-desinstalação do Kloud Games (tolerante; nunca derruba o fluxo).
pub fn verify_kloud_games_removal() -> KloudGamesUninstallReport {
    let log_path = default_kloud_uninstall_log_path()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut remaining = Vec::new();
    let appdata = default_appdata_dir();

    if let Some(appdata) = appdata.as_deref() {
        let _ = reset_kloud_games_state_in(appdata);
    } else {
        reset_kloud_games_state();
    }

    let exe_gone = find_kloud_games_exe().is_none();
    if !exe_gone {
        remaining.push(
            "O executável KLOUD_GAMES.exe ainda está presente após a desinstalação.".to_owned(),
        );
    }

    let service_gone = get_kloud_games_service_status() == ServiceStatus::Missing;
    if !service_gone {
        remaining
            .push("O serviço KLOUD_GAMESsvc ainda está presente após a desinstalação.".to_owned());
    }

    let registry_gone = find_kloud_games_uninstall_entry().is_none();
    if !registry_gone {
        remaining.push(
            "A entrada de desinstalação do Kloud Games ainda está presente no registro.".to_owned(),
        );
    }

    let shortcuts_gone = check_shortcuts_gone_in(appdata.as_deref());
    if !shortcuts_gone {
        remaining.push("Atalhos do KLOUD_GAMES ainda estão presentes no Menu Iniciar.".to_owned());
    }

    let temp_cleaned = check_temp_cleaned_in(Some(&std::env::temp_dir()));
    if !temp_cleaned {
        remaining.push("A pasta %TEMP%\\KLOUD_GAMES ainda existe.".to_owned());
    }

    let config_gone = check_config_gone_in(&kloud_games_config_dirs());
    if !config_gone {
        remaining.push(
            "As configurações do Kloud Games (usuário, senha e dispositivos pareados) ainda estão presentes (config\\ da instalação, %LOCALAPPDATA%\\LizardByte\\KLOUD_GAMES ou %ProgramData%\\KLOUD_GAMES)."
                .to_owned(),
        );
    }

    KloudGamesUninstallReport {
        exe_gone,
        service_gone,
        registry_gone,
        shortcuts_gone,
        temp_cleaned,
        config_gone,
        remaining,
        log_path,
    }
}

/// Anexa o laudo de verificação ao relatório, mesclando remanescentes sem
/// duplicar.
pub fn attach_laudo(report: &mut UninstallReport, sink: &mut dyn ProgressSink) {
    let verify = verify_kloud_games_removal();
    let mut merged = report.remaining.clone();
    for item in &verify.remaining {
        if !merged.contains(item) {
            merged.push(item.clone());
        }
    }
    report.remaining = merged;
    if !verify.remaining.is_empty() {
        sink.log(&format!(
            "[laudo] Itens remanescentes: {}",
            verify.remaining.join("; ")
        ));
    }
    report.report = Some(verify);
}

/// Remove `%TEMP%\KLOUD_GAMES` de forma tolerante (nunca aborta o fluxo).
pub fn remove_temp_kloud_games_dir() {
    let dir = std::env::temp_dir().join(KLOUD_TEMP_DIR_NAME);
    if dir.exists() {
        let _ = force_remove_path(&dir);
    }
}

// ── Fluxo completo ────────────────────────────────────────────────────────

/// Fluxo de desinstalação do Kloud Games (check → kill → msiexec → verify →
/// cleanup → laudo). Nunca lança: qualquer erro vira relatório com mensagem
/// amigável para o renderer.
pub fn run_kloud_uninstall(sink: &mut dyn ProgressSink) -> UninstallReport {
    let log_path = default_kloud_uninstall_log_path()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut report = UninstallReport::new(log_path);

    emit_progress(
        sink,
        "check",
        ProgressStatus::Running,
        5,
        Some("Verificando instalação…"),
    );
    sink.log("[check] Verificando instalação do Kloud Games…");
    let detection = detect_kloud_games();

    if detection.status == KloudGamesStatus::Missing {
        emit_progress(
            sink,
            "check",
            ProgressStatus::Done,
            100,
            Some("Não instalado — nada a remover."),
        );
        sink.log("[check] Kloud Games não está instalado (sem exe, sem registro, sem serviço) — idempotente.");
        report.success = false;
        report.error = Some("O Kloud Games não está instalado.".to_owned());
        report.stage = Some("check".to_owned());
        attach_laudo(&mut report, sink);
        return report;
    }

    let product_code = detection
        .entry
        .as_ref()
        .and_then(|entry| entry.product_code.clone());
    if product_code.is_none() && detection.exe_path.is_none() {
        emit_progress(
            sink,
            "check",
            ProgressStatus::Error,
            0,
            Some("Desinstalação pelo registro não encontrada."),
        );
        sink.log("[check] Sem productCode do registro e sem exe: não é possível desinstalar via msiexec.");
        report.success = false;
        report.error = Some(
            "Desinstalação pelo registro não encontrada — use Configurações do Windows → Aplicativos."
                .to_owned(),
        );
        report.stage = Some("check".to_owned());
        attach_laudo(&mut report, sink);
        return report;
    }

    emit_progress(
        sink,
        "check",
        ProgressStatus::Done,
        100,
        Some("Instalação verificada."),
    );
    sink.log("[check] Instalação do Kloud Games verificada.");

    if is_kloud_games_running() {
        emit_progress(
            sink,
            "kill",
            ProgressStatus::Running,
            15,
            Some("Encerrando Kloud Games…"),
        );
        sink.log("[kill] Kloud Games está em execução; encerrando processo…");
        if !kill_kloud_games_process(sink) {
            emit_progress(
                sink,
                "kill",
                ProgressStatus::Error,
                0,
                Some(KLOUD_KILL_FAILED_MESSAGE),
            );
            report.success = false;
            report.error = Some(KLOUD_KILL_FAILED_MESSAGE.to_owned());
            report.stage = Some("kill".to_owned());
            attach_laudo(&mut report, sink);
            return report;
        }
        emit_progress(
            sink,
            "kill",
            ProgressStatus::Done,
            100,
            Some("Kloud Games encerrado."),
        );
        sink.log("[kill] KLOUD_GAMES.exe encerrado.");
    }

    let Some(product_code) = product_code else {
        emit_progress(
            sink,
            "msiexec",
            ProgressStatus::Error,
            0,
            Some("ProductCode do Kloud Games não localizado."),
        );
        sink.log("[msiexec] Sem productCode — não é possível executar msiexec /x.");
        report.success = false;
        report.error = Some("ProductCode do Kloud Games não localizado.".to_owned());
        report.stage = Some("msiexec".to_owned());
        attach_laudo(&mut report, sink);
        return report;
    };
    if !valid_product_code(&product_code) {
        emit_progress(
            sink,
            "msiexec",
            ProgressStatus::Error,
            0,
            Some("ProductCode do Kloud Games inválido."),
        );
        sink.log("[msiexec] ProductCode fora do formato esperado — desinstalação recusada.");
        report.success = false;
        report.error = Some("ProductCode do Kloud Games inválido.".to_owned());
        report.stage = Some("msiexec".to_owned());
        attach_laudo(&mut report, sink);
        return report;
    }

    emit_progress(
        sink,
        "msiexec",
        ProgressStatus::Running,
        25,
        Some("Desinstalando o Kloud Games…"),
    );
    sink.log("[msiexec] Iniciando desinstalação elevada do MSI (msiexec /x)…");

    let install_config_dirs = get_kloud_games_install_config_dirs_in(
        env_dir("ProgramFiles").as_deref(),
        env_dir("ProgramFiles(x86)").as_deref(),
    );
    let per_user_dirs = get_kloud_games_per_user_config_dirs_in(
        env_dir("LOCALAPPDATA").as_deref(),
        env_dir("ProgramData")
            .or_else(|| env_dir("PROGRAMDATA"))
            .as_deref(),
    );
    let command = build_kloud_games_uninstall_elevated_command(
        &product_code,
        &install_config_dirs,
        &per_user_dirs,
    );
    append_uninstall_log(&format!(
        "Início da desinstalação do Kloud Games\nProductCode: {product_code}\nComando: {command}"
    ));
    let elevated = run_elevated_powershell(&command, MSIEXEC_TIMEOUT_MS);
    append_uninstall_log(&format!(
        "Código de saída do processo elevado: {}\nSaída:\n{}",
        elevated
            .exit_code
            .map(|code| code.to_string())
            .unwrap_or_else(|| "desconhecido".to_owned()),
        if elevated.output.trim().is_empty() {
            "(sem saída)"
        } else {
            elevated.output.trim()
        }
    ));

    let mapped = map_msiexec_exit_code(elevated.exit_code);
    let power_shell_blocked = mapped.kind == MsiexecExitCodeKind::Unknown
        && looks_like_powershell_blocked(elevated.exit_code, &elevated.output)
        && !looks_like_uac_denied(&elevated.output);
    if power_shell_blocked {
        emit_progress(
            sink,
            "msiexec",
            ProgressStatus::Error,
            0,
            Some(POWERSHELL_BLOCKED_MESSAGE),
        );
        sink.log(&format!("[msiexec] {POWERSHELL_BLOCKED_MESSAGE}"));
        append_uninstall_log(&format!(
            "PowerShell bloqueado por política de execução (código {})",
            elevated
                .exit_code
                .map(|code| code.to_string())
                .unwrap_or_else(|| "desconhecido".to_owned())
        ));
        report.success = false;
        report.error = Some(POWERSHELL_BLOCKED_MESSAGE.to_owned());
        report.stage = Some("msiexec".to_owned());
        attach_laudo(&mut report, sink);
        return report;
    }

    let mut msiexec_result = map_msiexec_exit_code(elevated.exit_code);
    if looks_like_uac_denied(&elevated.output) {
        msiexec_result = map_msiexec_exit_code(Some(1223));
    }
    report.msiexec_kind = Some(msiexec_kind_name(msiexec_result.kind).to_owned());
    let message = msiexec_result.message.clone();

    let mut preserve_config = false;
    match msiexec_result.kind {
        MsiexecExitCodeKind::Success => {
            report.success = true;
            sink.log(&format!("[msiexec] {message}"));
        }
        MsiexecExitCodeKind::NeedsReboot => {
            report.success = true;
            report.needs_reboot = true;
            sink.log(&format!("[msiexec] {message}"));
        }
        MsiexecExitCodeKind::Cancelled | MsiexecExitCodeKind::UacDenied => {
            report.success = false;
            report.cancelled = true;
            report.error = Some(message.clone());
            sink.log(&format!("[msiexec] {message}"));
            attach_laudo(&mut report, sink);
            return report;
        }
        MsiexecExitCodeKind::AlreadyAbsent => {
            report.success = true;
            sink.log(&format!("[msiexec] {message}"));
        }
        MsiexecExitCodeKind::NewerVersion => {
            preserve_config = true;
            report.success = true;
            report.remaining.push(message.clone());
            sink.log(&format!("[msiexec] {message}"));
        }
        MsiexecExitCodeKind::OtherInstall
        | MsiexecExitCodeKind::PolicyBlocked
        | MsiexecExitCodeKind::Fatal
        | MsiexecExitCodeKind::Unknown => {
            emit_progress(sink, "msiexec", ProgressStatus::Error, 0, Some(&message));
            sink.log(&format!("[msiexec] {message}"));
            report.success = false;
            report.error = Some(message);
            report.stage = Some("msiexec".to_owned());
            attach_laudo(&mut report, sink);
            return report;
        }
    }

    emit_progress(
        sink,
        "msiexec",
        ProgressStatus::Done,
        80,
        Some("Remoção do MSI concluída."),
    );
    sink.log("[msiexec] Remoção do MSI concluída.");

    emit_progress(
        sink,
        "verify",
        ProgressStatus::Running,
        85,
        Some("Verificando a remoção…"),
    );
    sink.log("[verify] Zerando estado salvo e verificando remoção…");
    reset_kloud_games_state();
    if find_kloud_games_exe().is_some() {
        report.remaining.push(
            "O executável KLOUD_GAMES.exe ainda foi detectado após a desinstalação.".to_owned(),
        );
    }
    emit_progress(
        sink,
        "verify",
        ProgressStatus::Done,
        100,
        Some("Verificação concluída."),
    );
    sink.log("[verify] Verificação concluída.");

    emit_progress(
        sink,
        "cleanup",
        ProgressStatus::Running,
        95,
        Some("Limpando configurações e dados temporários…"),
    );
    sink.log("[cleanup] Limpando %TEMP%\\KLOUD_GAMES e as configurações do Kloud Games…");
    reset_kloud_games_state();
    remove_temp_kloud_games_dir();
    if !preserve_config {
        let config_wipe = remove_kloud_games_per_user_configs(sink);
        if !config_wipe.errors.is_empty() {
            sink.log(&format!(
                "[cleanup] {} {} de configuração falhou(aram) — veja as linhas [kloud-config] acima.",
                config_wipe.errors.len(),
                if config_wipe.errors.len() == 1 {
                    "item"
                } else {
                    "itens"
                }
            ));
        }
    }

    let verify = verify_kloud_games_removal();
    let mut merged = report.remaining.clone();
    for item in &verify.remaining {
        if !merged.contains(item) {
            merged.push(item.clone());
        }
    }
    report.remaining = merged;
    report.success = verify.exe_gone && verify.service_gone && verify.registry_gone;
    if !verify.remaining.is_empty() {
        sink.log(&format!(
            "[cleanup] Laudo de remoção (remanescentes): {}",
            verify.remaining.join("; ")
        ));
    } else {
        sink.log("[cleanup] Laudo de remoção: sem remanescentes.");
    }
    let config_gone = verify.config_gone;
    report.report = Some(verify);

    if !preserve_config && !config_gone {
        report.success = false;
        report.stage = Some("cleanup".to_owned());
        report.error = Some(KLOUD_CONFIG_CLEANUP_FAILED_MESSAGE.to_owned());
        emit_progress(
            sink,
            "cleanup",
            ProgressStatus::Error,
            100,
            Some(KLOUD_CONFIG_CLEANUP_FAILED_MESSAGE),
        );
        sink.log(&format!("[cleanup] {KLOUD_CONFIG_CLEANUP_FAILED_MESSAGE}"));
        return report;
    }

    emit_progress(
        sink,
        "cleanup",
        ProgressStatus::Done,
        100,
        Some("Limpeza concluída."),
    );
    sink.log("[cleanup] Limpeza concluída.");
    emit_progress(sink, "done", ProgressStatus::Done, 100, Some("Concluído"));
    sink.log("[done] Desinstalação do Kloud Games finalizada.");
    report.stage = Some("done".to_owned());
    report
}

fn env_dir(name: &str) -> Option<PathBuf> {
    let value = std::env::var_os(name)?;
    if value.is_empty() {
        None
    } else {
        Some(PathBuf::from(value))
    }
}

/// Descrição amigável do estado de uma detecção parcial (mesmo texto do
/// Electron, usado pela UI de Configurações).
pub fn describe_partial_kind(kind: Option<KloudGamesPartialKind>) -> &'static str {
    match kind {
        Some(KloudGamesPartialKind::Exe) => {
            "Instalação quebrada detectada (arquivos sem registro) — a remoção dos arquivos restantes é oferecida."
        }
        Some(KloudGamesPartialKind::Registry) => {
            "Instalação quebrada detectada (registro sem o programa) — a desinstalação pelo registro será tentada."
        }
        Some(KloudGamesPartialKind::Service) => {
            "Instalação quebrada detectada (só o serviço KLOUD_GAMESsvc restou) — remova o serviço."
        }
        None => {
            "Instalação parcial detectada — a desinstalação tentará limpar o que for possível."
        }
    }
}

/// Acesso auxiliar para testes/UI: classifica a detecção.
pub fn partial_kind_of(detection: &KloudGamesDetection) -> Option<KloudGamesPartialKind> {
    classify_kloud_games_partial(detection)
}

#[cfg(test)]
#[path = "kloud.test.rs"]
mod tests;
