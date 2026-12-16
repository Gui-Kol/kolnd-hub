//! Fluxo de desinstalação do Kolnd Hub (Kloud Games → backup → spawn →
//! wipe → saída).
//!
//! Ordem obrigatória (não inverter):
//! 0. resolver o desinstalador do Hub ANTES de qualquer destruição — se não
//!    estiver disponível, nada é apagado e o erro aparece;
//! 1. Kloud Games (reusa o fluxo de `kloud.rs`) — falha ⇒ pausa com
//!    `paused: true` para a UI perguntar "Desinstalar só o Hub?" ou "Cancelar";
//! 2. backup — apenas registra no log que o backup voluntário já foi feito;
//! 3. spawn — inicia o desinstalador (NSIS/MSI) desanexado; falha ⇒ para sem
//!    apagar nada;
//! 4. wipe — só com `wipe_user_data`; apaga `%APPDATA%\kolnd-hub` e
//!    `%APPDATA%\absolem` item a item, tolerando falhas individuais;
//! 5. o chamador encerra o Hub (killAll + destruir janela + quit).

use crate::ipc::validation::{
    validate_bool, validate_strict_object, BoundedString, ValidationError, ValidatorRule,
};
use crate::logger;
use crate::system::encode_powershell_script;
use crate::uninstall::detection::{
    detect_kloud_games, find_hub_uninstaller, valid_product_code, HubUninstallTarget,
    KloudGamesStatus,
};
use crate::uninstall::kloud::run_kloud_uninstall;
use crate::uninstall::wipe::{
    remove_kloud_games_per_user_configs, wipe_absolem_data, wipe_kolnd_hub_user_data,
};
use crate::uninstall::{
    absolem_data_dir_in, append_uninstall_log, append_uninstall_log_in, default_appdata_dir,
    default_kloud_uninstall_log_path, emit_progress, kolnd_hub_data_dir_in, ProgressSink,
    ProgressStatus, UninstallProgress, WipeProgressSpec, HUB_CONFIRMATION_PHRASE,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use std::process::{Command, Stdio};

/// Steps do fluxo do Hub reemitidos em `uninstall:progress`.
pub const HUB_UNINSTALL_STEPS: [&str; 5] = ["kloud", "backup", "spawn", "wipe", "done"];

/// Mensagem quando o desinstalador do Hub não é encontrado.
pub const HUB_UNINSTALLER_NOT_FOUND: &str = "Desinstalador não encontrado — desinstale pelo aplicativo Configurações do Windows → Aplicativos → Kolnd Hub";

const KLOUD_SUBSTEP_IDS: [&str; 7] = [
    "check", "kill", "msiexec", "verify", "cleanup", "done", "orphan",
];

/// Chaves aceitas em `uninstall_hub` (objeto estrito; `confirmation` é
/// obrigatória e confere com `Kolnd Hub`, case-insensitive).
pub const HUB_UNINSTALL_ALLOWED_KEYS: [&str; 4] =
    ["confirmation", "wipeUserData", "skipKloud", "backupPath"];
pub const HUB_UNINSTALL_REQUIRED_KEYS: [&str; 1] = ["confirmation"];

/// Argumentos já validados de `uninstall:hub`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HubUninstallArgs {
    pub wipe_user_data: bool,
    pub skip_kloud: bool,
    pub backup_path: Option<String>,
}

/// Payload de retorno/evento `uninstall:complete` do fluxo do Hub.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HubUninstallOutcome {
    pub success: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub spawned: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub paused: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kloud_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wipe_errors: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub log_path: Option<String>,
}

fn is_false(value: &bool) -> bool {
    !*value
}

/// `true` para stepIds internos do subfluxo do Kloud Games (não devem chegar
/// crus à UI do Hub).
pub fn is_kloud_substep_event(step_id: &str) -> bool {
    KLOUD_SUBSTEP_IDS.contains(&step_id)
}

/// Valida o payload cru de `uninstall:hub` (objeto estrito + confirmação
/// digitada + limites). Nunca ecoa o valor cru na mensagem de erro.
pub fn validate_hub_uninstall_args(value: &Value) -> Result<HubUninstallArgs, ValidationError> {
    let map = validate_strict_object(
        value,
        "args",
        &HUB_UNINSTALL_ALLOWED_KEYS,
        &HUB_UNINSTALL_REQUIRED_KEYS,
    )?;
    crate::uninstall::validate_confirmation_phrase(
        map.get("confirmation").unwrap_or(&Value::Null),
        "confirmation",
        HUB_CONFIRMATION_PHRASE,
    )?;
    let wipe_user_data = match map.get("wipeUserData") {
        Some(raw) => validate_bool(raw, "wipeUserData")?,
        None => false,
    };
    let skip_kloud = match map.get("skipKloud") {
        Some(raw) => validate_bool(raw, "skipKloud")?,
        None => false,
    };
    let backup_path = match map.get("backupPath") {
        None | Some(Value::Null) => None,
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else {
                if trimmed.len() > 1024 {
                    return Err(ValidationError::too_long("backupPath", 1024));
                }
                if trimmed.chars().any(char::is_control) {
                    return Err(ValidationError::invalid_format("backupPath"));
                }
                let bounded = BoundedString::new("backupPath", 1024)
                    .validate(&Value::String(trimmed.to_owned()))?;
                Some(bounded.trim().to_owned())
            }
        }
        Some(_) => return Err(ValidationError::invalid_type("backupPath")),
    };
    Ok(HubUninstallArgs {
        wipe_user_data,
        skip_kloud,
        backup_path,
    })
}

/// Adaptador que mapeia o progresso 0–100 do Kloud Games para a faixa 0–70
/// do step `kloud` do fluxo do Hub (mesma regra do Electron).
struct KloudProgressAdapter<'a> {
    inner: &'a mut dyn ProgressSink,
}

impl ProgressSink for KloudProgressAdapter<'_> {
    fn progress(&mut self, event: UninstallProgress) {
        let mapped = (u32::from(event.progress) * 70 / 100).min(100);
        self.inner.progress(UninstallProgress {
            step_id: "kloud".to_owned(),
            status: event.status,
            progress: u8::try_from(mapped).unwrap_or(70),
            message: event.message,
        });
    }

    fn log(&mut self, line: &str) {
        self.inner.log(line);
    }
}

/// Comando elevado (via PowerShell) para desinstalar o Hub por MSI quando o
/// registro expõe apenas o ProductCode (NSIS é o caminho principal).
pub fn build_hub_msi_uninstall_command(product_code: &str) -> String {
    let escaped = crate::system::ps_quote(product_code.trim());
    format!(
        "$p = Start-Process msiexec.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '/x','\"{escaped}\"','/qn','/norestart'; if ($null -eq $p) {{ exit 1 }}; exit $p.ExitCode"
    )
}

fn log(sink: &mut dyn ProgressSink, line: &str) {
    sink.log(line);
}

/// Inicia o desinstalador do Hub desanexado (o Hub fecha em seguida para
/// liberar os arquivos). Devolve no erro uma mensagem curta sem detalhes
/// sensíveis.
pub fn spawn_hub_uninstaller(target: &HubUninstallTarget) -> Result<(), String> {
    match target {
        HubUninstallTarget::Exe(path) => {
            let exe_path = Path::new(path);
            if !exe_path.is_file() {
                return Err("arquivo do desinstalador não encontrado".to_owned());
            }
            let mut command = Command::new(exe_path);
            command
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            if let Some(parent) = exe_path.parent() {
                command.current_dir(parent);
            }
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
                const DETACHED_PROCESS: u32 = 0x0000_0008;
                command.creation_flags(CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS);
            }
            command.spawn().map(|_| ()).map_err(|err| err.to_string())
        }
        HubUninstallTarget::Msi(product_code) => {
            if !valid_product_code(product_code) {
                return Err("ProductCode do desinstalador inválido".to_owned());
            }
            let script = build_hub_msi_uninstall_command(product_code);
            let encoded = encode_powershell_script(&script);
            let mut command = Command::new("powershell.exe");
            command
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-EncodedCommand",
                    &encoded,
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
                const DETACHED_PROCESS: u32 = 0x0000_0008;
                command.creation_flags(CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS);
            }
            command.spawn().map(|_| ()).map_err(|err| err.to_string())
        }
    }
}

/// Sequência completa "Desinstalar Kolnd Hub". Nunca lança; o chamador decide
/// o encerramento do Hub quando `outcome.spawned` for `true`.
pub fn run_hub_uninstall_steps(
    args: &HubUninstallArgs,
    sink: &mut dyn ProgressSink,
    stop_apps: &mut dyn FnMut() -> Result<(), String>,
) -> HubUninstallOutcome {
    let log_path = default_kloud_uninstall_log_path()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_default();
    let outcome_with_log = |outcome: HubUninstallOutcome| -> HubUninstallOutcome {
        let mut outcome = outcome;
        if outcome.log_path.is_none() {
            outcome.log_path = Some(log_path.clone());
        }
        outcome
    };

    // ── Etapa 0 — resolver o desinstalador (antes de QUALQUER destruição) ──
    log(
        sink,
        "[spawn] Resolvendo o caminho do desinstalador do Kolnd Hub…",
    );
    let packaged = crate::updates::is_packaged_build();
    let detection = find_hub_uninstaller(packaged);
    let target = if packaged { detection.target() } else { None };
    let Some(target) = target else {
        log(sink, &format!("[spawn] {HUB_UNINSTALLER_NOT_FOUND}"));
        emit_progress(
            sink,
            "spawn",
            ProgressStatus::Error,
            0,
            Some(HUB_UNINSTALLER_NOT_FOUND),
        );
        return outcome_with_log(HubUninstallOutcome {
            success: false,
            error: Some(HUB_UNINSTALLER_NOT_FOUND.to_owned()),
            stage: Some("spawn".to_owned()),
            ..HubUninstallOutcome::default()
        });
    };
    let target_label = match &target {
        HubUninstallTarget::Exe(path) => path.clone(),
        HubUninstallTarget::Msi(code) => format!("msiexec /x {code}"),
    };
    log(
        sink,
        &format!(
            "[spawn] Desinstalador localizado: {target_label} (fonte: {})",
            detection.source.as_deref().unwrap_or("desconhecida")
        ),
    );

    // ── Etapa kloud ────────────────────────────────────────────────────────
    let mut kloud_was_missing = false;
    if args.skip_kloud {
        log(
            sink,
            "[kloud] Pulando o Kloud Games (você escolheu desinstalar só o Hub).",
        );
        emit_progress(
            sink,
            "kloud",
            ProgressStatus::Done,
            70,
            Some("Kloud Games pulado"),
        );
    } else {
        emit_progress(
            sink,
            "kloud",
            ProgressStatus::Running,
            5,
            Some("Verificando o Kloud Games…"),
        );
        let detection = detect_kloud_games();
        if detection.status == KloudGamesStatus::Missing {
            kloud_was_missing = true;
            log(sink, "[kloud] Kloud Games não instalado — pulando.");
            emit_progress(
                sink,
                "kloud",
                ProgressStatus::Done,
                70,
                Some("Kloud Games não instalado — pulando"),
            );
        } else {
            let report = {
                let mut adapter = KloudProgressAdapter { inner: sink };
                run_kloud_uninstall(&mut adapter)
            };
            if !report.success {
                let kloud_error = report.error.unwrap_or_else(|| {
                    "Falha desconhecida ao desinstalar o Kloud Games.".to_owned()
                });
                log(
                    sink,
                    &format!("[kloud] Falha ao desinstalar o Kloud Games: {kloud_error}"),
                );
                append_uninstall_log(&format!(
                    "Desinstalação do Kolnd Hub pausada na etapa kloud: {kloud_error}"
                ));
                return outcome_with_log(HubUninstallOutcome {
                    success: false,
                    paused: true,
                    kloud_error: Some(kloud_error),
                    stage: Some("kloud".to_owned()),
                    ..HubUninstallOutcome::default()
                });
            }
            emit_progress(
                sink,
                "kloud",
                ProgressStatus::Done,
                70,
                Some("Kloud Games desinstalado"),
            );
        }
    }

    // ── Etapa backup — só loga (o backup é voluntário e feito pela UI antes) ──
    if let Some(backup_path) = &args.backup_path {
        log(sink, &format!("[backup] Backup já feito em {backup_path}"));
        emit_progress(
            sink,
            "backup",
            ProgressStatus::Done,
            78,
            Some(&format!("Backup salvo em {backup_path}")),
        );
    } else {
        log(
            sink,
            "[backup] Nenhum backup informado — seguindo sem cópia dos seus dados.",
        );
        emit_progress(
            sink,
            "backup",
            ProgressStatus::Done,
            78,
            Some("Sem backup (opcional)"),
        );
    }

    // ── Etapa spawn — inicia o desinstalador ANTES de qualquer wipe ────────
    emit_progress(
        sink,
        "spawn",
        ProgressStatus::Running,
        80,
        Some("Iniciando o desinstalador do Kolnd Hub…"),
    );
    log(
        sink,
        "[spawn] Iniciando o desinstalador (per-user, sem exigir admin)…",
    );
    if let Err(message) = spawn_hub_uninstaller(&target) {
        let error = format!(
            "Não foi possível iniciar o desinstalador do Kolnd Hub: {message}. Desinstale pelo aplicativo Configurações do Windows → Aplicativos → Kolnd Hub."
        );
        log(sink, &format!("[spawn] {error}"));
        emit_progress(sink, "spawn", ProgressStatus::Error, 0, Some(&error));
        return outcome_with_log(HubUninstallOutcome {
            success: false,
            error: Some(error),
            stage: Some("spawn".to_owned()),
            ..HubUninstallOutcome::default()
        });
    }
    log(
        sink,
        "[spawn] Desinstalador iniciado. O Kolnd Hub será encerrado para ele assumir.",
    );
    emit_progress(
        sink,
        "spawn",
        ProgressStatus::Done,
        88,
        Some("Desinstalador iniciado"),
    );

    // ── Etapa wipe — só se o usuário escolheu apagar os dados ──────────────
    let mut wipe_errors: Option<Vec<String>> = None;
    if args.wipe_user_data {
        emit_progress(
            sink,
            "wipe",
            ProgressStatus::Running,
            90,
            Some("Encerrando os programas abertos pelo Hub…"),
        );
        log(
            sink,
            "[wipe] Encerrando os programas abertos pelo Hub antes de apagar os dados…",
        );
        if let Err(message) = stop_apps() {
            log(
                sink,
                &format!("[wipe] Falha ao encerrar os programas abertos: {message}"),
            );
        }
        emit_progress(
            sink,
            "wipe",
            ProgressStatus::Running,
            91,
            Some("Apagando seus dados em %APPDATA%\\kolnd-hub…"),
        );
        let mut all_errors: Vec<crate::uninstall::HubWipeItemError> = Vec::new();
        match default_appdata_dir() {
            Some(appdata) => {
                let root = kolnd_hub_data_dir_in(&appdata);
                let wipe = wipe_kolnd_hub_user_data(
                    &root,
                    sink,
                    Some(WipeProgressSpec {
                        step_id: "wipe",
                        start: 90,
                        end: 98,
                    }),
                );
                all_errors.extend(wipe.errors);
                emit_progress(
                    sink,
                    "wipe",
                    ProgressStatus::Running,
                    97,
                    Some("Apagando as configurações do Absolem…"),
                );
                let absolem_dir = absolem_data_dir_in(&appdata);
                let absolem_wipe = wipe_absolem_data(&absolem_dir, sink);
                all_errors.extend(absolem_wipe.errors);
            }
            None => {
                all_errors.push(crate::uninstall::HubWipeItemError {
                    item: "%APPDATA%".to_owned(),
                    error: "variável APPDATA indisponível".to_owned(),
                });
            }
        }

        if !args.skip_kloud && kloud_was_missing {
            emit_progress(
                sink,
                "wipe",
                ProgressStatus::Running,
                98,
                Some("Apagando as configurações do Kloud Games…"),
            );
            let kloud_config_wipe = remove_kloud_games_per_user_configs(sink);
            all_errors.extend(kloud_config_wipe.errors);
        }

        if all_errors.is_empty() {
            emit_progress(
                sink,
                "wipe",
                ProgressStatus::Done,
                98,
                Some("Seus dados e as configurações do Absolem foram apagados"),
            );
        } else {
            let count = all_errors.len();
            log(
                sink,
                &format!(
                    "[wipe] {count} {} — o desinstalador seguirá mesmo assim. Veja os itens acima.",
                    if count == 1 {
                        "item falhou"
                    } else {
                        "itens falharam"
                    }
                ),
            );
            emit_progress(
                sink,
                "wipe",
                ProgressStatus::Done,
                98,
                Some(&format!(
                    "Dados apagados com {count} falha(s) — detalhes no log"
                )),
            );
        }
        wipe_errors = Some(all_errors.iter().map(ToString::to_string).collect());
    } else {
        log(
            sink,
            "[wipe] wipeUserData=false — nada será apagado (dados e configurações preservados).",
        );
        emit_progress(
            sink,
            "wipe",
            ProgressStatus::Done,
            98,
            Some("Seus dados e as configurações do Absolem foram mantidos"),
        );
    }

    emit_progress(sink, "done", ProgressStatus::Done, 100, Some("Concluído"));
    log(
        sink,
        "[done] Kolnd Hub sendo encerrado — o desinstalador do Windows conclui o resto.",
    );
    if let Some(path) = default_kloud_uninstall_log_path() {
        let _ = append_uninstall_log_in(
            &path,
            &format!(
                "Fluxo de desinstalação do Kolnd Hub iniciou o desinstalador (wipeUserData={})",
                args.wipe_user_data
            ),
        );
    } else {
        logger::warn(
            "uninstall",
            "APPDATA indisponível ao registrar o início da desinstalação do Hub",
        );
    }
    outcome_with_log(HubUninstallOutcome {
        success: true,
        spawned: true,
        wipe_errors,
        stage: Some("spawn".to_owned()),
        ..HubUninstallOutcome::default()
    })
}

#[cfg(test)]
#[path = "hub.test.rs"]
mod tests;
