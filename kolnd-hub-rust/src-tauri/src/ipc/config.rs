//! Comandos IPC de Configurações do Kolnd Hub (Task 14).
//!
//! Canais equivalentes aos do Electron (o Tauri não aceita `:` no nome):
//! - `config_general_get` / `config_general_set` (`prefs:get`/`prefs:set`,
//!   `prefs:get-usage-log`/`prefs:set-usage-log` e preferências gerais);
//! - `shortcuts_get` / `shortcuts_set` (`shortcuts:get`/`shortcuts:set`);
//! - `focus_get` / `focus_set_active` / `focus_set_auto_exit` (`focus:*`);
//! - `usage_read` / `usage_summary` / `usage_export` / `usage_clear` /
//!   `usage_page_view` / `usage_record_app` (`usage:*`);
//! - `config_flow_status` / `config_uninstall_confirm` (zona de perigo: a
//!   confirmação digitada é validada aqui; a execução destrutiva real é da
//!   Task 16, que usa `IpcFlowState` para travar a UI).
//!
//! Todas as gravações passam por validação da Task 04 (tipo, tamanho, formato,
//! allowlist, objeto estrito) antes de tocar a store/arquivo; mensagens de erro
//! nunca ecoam o valor cru recebido do renderer.
//!
//! Persistência:
//! - `launchKloudOnStart`, `atalhos`, `modoFoco` e `hud.shortcut` continuam na
//!   store principal (`config.json`, Task 03);
//! - preferências que não têm chave no schema da Task 03 (tema, idioma, aviso
//!   de crash, início com o Windows e `usageLog`) vivem em
//!   `%APPDATA%\kolnd-hub\prefs.json`, com escrita atômica e os mesmos
//!   validadores. O início com o Windows também é aplicado no registro do
//!   usuário (`HKCU\...\Run`), com o SO como fonte da verdade.
//!
//! Exportar o registro de uso usa o diálogo nativo "salvar como" do Windows
//! (comdlg32, sem dependências novas) e nunca envia nada para fora da máquina.

#![allow(dead_code)]

use crate::focus_mode::{self, FocusModeState};
use crate::ipc::validation::{
    validate_bool, validate_strict_object, BoundedString, ValidationError, ValidationFailure,
    ValidatorRule, Whitelist,
};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::shortcuts::{self, ShortcutManager, ShortcutSetResult, ShortcutsStatus};
use crate::store::{ConfigKey, ConfigStore};
use crate::store_schema::FocusModeConfig;
use crate::usage_log::{
    self, default_export_name, is_date_key, ClearUsageResult, LocalDateTime, UsageEvent,
    UsageEventInput, UsageEventType, UsageExportFormat, UsageLogPrefs, UsageLogService, UsagePage,
    UsageReadOptions, UsageSummary, USAGE_READ_MAX_LIMIT,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Emitter, Manager};

pub const GENERAL_THEMES: [&str; 1] = ["dark"];
pub const GENERAL_LANGUAGES: [&str; 1] = ["pt-BR"];
pub const GENERAL_PATCH_KEYS: [&str; 5] = [
    "theme",
    "language",
    "notifyOnCrash",
    "startWithWindows",
    "launchKloudOnStart",
];
pub const USAGE_LOG_KEYS: [&str; 2] = ["enabled", "retentionDays"];
pub const USAGE_FILTER_KEYS: [&str; 5] = ["from", "to", "type", "page", "limit"];
pub const USAGE_EXPORT_KEYS: [&str; 1] = ["format"];
pub const APP_EVENT_KEYS: [&str; 3] = ["type", "appId", "name"];
pub const APP_EVENT_REQUIRED_KEYS: [&str; 2] = ["type", "appId"];
pub const UNINSTALL_PHRASE: &str = "Kolnd Hub";
pub const GENERAL_PREFS_FILE: &str = "prefs.json";

const INTERNAL_ERROR: &str = "Não foi possível concluir a operação agora. Tente novamente.";
const SAVE_PREFS_ERROR: &str = "Não foi possível salvar as preferências.";

static PREFS_TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

// ── Preferências gerais persistidas em prefs.json ─────────────────────────

/// Preferências gerais do app que não têm chave no schema da Task 03.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GeneralPrefs {
    pub theme: String,
    pub language: String,
    pub notify_on_crash: bool,
    pub start_with_windows: bool,
    pub usage_log: UsageLogPrefs,
}

impl Default for GeneralPrefs {
    fn default() -> Self {
        Self {
            theme: "dark".to_owned(),
            language: "pt-BR".to_owned(),
            notify_on_crash: true,
            start_with_windows: false,
            usage_log: UsageLogPrefs::default(),
        }
    }
}

/// Resposta de `config_general_get`/`config_general_set` (inclui a chave
/// `launchKloudOnStart` da store principal e o suporte do SO).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneralSettings {
    pub theme: String,
    pub language: String,
    pub notify_on_crash: bool,
    pub start_with_windows: bool,
    pub launch_kloud_on_start: bool,
    pub usage_log: UsageLogPrefs,
    pub autostart_supported: bool,
}

/// Patch validado de preferências gerais (campos opcionais = não alterar).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GeneralPrefsPatch {
    pub theme: Option<String>,
    pub language: Option<String>,
    pub notify_on_crash: Option<bool>,
    pub start_with_windows: Option<bool>,
    pub launch_kloud_on_start: Option<bool>,
}

impl GeneralPrefsPatch {
    /// `true` quando o patch altera algo gravado em `prefs.json`.
    pub fn touches_store_prefs(&self) -> bool {
        self.theme.is_some()
            || self.language.is_some()
            || self.notify_on_crash.is_some()
            || self.start_with_windows.is_some()
    }
}

/// Normaliza as preferências gerais de forma tolerante (leitura do arquivo).
pub fn normalize_general_prefs(input: &Value) -> GeneralPrefs {
    let Some(raw) = input.as_object() else {
        return GeneralPrefs::default();
    };
    let defaults = GeneralPrefs::default();
    let theme = raw
        .get("theme")
        .and_then(Value::as_str)
        .filter(|value| GENERAL_THEMES.contains(value))
        .map(str::to_owned)
        .unwrap_or(defaults.theme);
    let language = raw
        .get("language")
        .and_then(Value::as_str)
        .filter(|value| GENERAL_LANGUAGES.contains(value))
        .map(str::to_owned)
        .unwrap_or(defaults.language);
    let notify_on_crash = raw
        .get("notifyOnCrash")
        .and_then(Value::as_bool)
        .unwrap_or(defaults.notify_on_crash);
    let start_with_windows = raw
        .get("startWithWindows")
        .and_then(Value::as_bool)
        .unwrap_or(defaults.start_with_windows);
    let usage_log = raw
        .get("usageLog")
        .map(usage_log::normalize_usage_log_prefs)
        .unwrap_or_default();
    GeneralPrefs {
        theme,
        language,
        notify_on_crash,
        start_with_windows,
        usage_log,
    }
}

/// `%APPDATA%\kolnd-hub\prefs.json`.
pub fn prefs_path_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("kolnd-hub").join(GENERAL_PREFS_FILE)
}

/// `%APPDATA%\kolnd-hub\prefs.json` (best-effort; `None` sem `%APPDATA%`).
pub fn default_prefs_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(prefs_path_in(Path::new(&appdata)))
}

fn load_general_prefs(path: &Path) -> GeneralPrefs {
    match fs::read_to_string(path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(value) => normalize_general_prefs(&value),
            Err(err) => {
                logger::error(
                    "config",
                    &format!("prefs.json corrompido; usando defaults: {err}"),
                );
                GeneralPrefs::default()
            }
        },
        Err(err) if err.kind() == io::ErrorKind::NotFound => GeneralPrefs::default(),
        Err(err) => {
            logger::warn(
                "config",
                &format!("falha ao ler prefs.json; usando defaults: {err}"),
            );
            GeneralPrefs::default()
        }
    }
}

fn prefs_temp_path(path: &Path) -> PathBuf {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(GENERAL_PREFS_FILE);
    let unique = PREFS_TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_name = format!("{file_name}.tmp-{}-{unique}", std::process::id());
    match path.parent() {
        Some(parent) => parent.join(temp_name),
        None => PathBuf::from(temp_name),
    }
}

fn write_prefs_atomic(path: &Path, prefs: &GeneralPrefs) -> Result<(), String> {
    let mut bytes =
        serde_json::to_vec_pretty(prefs).map_err(|err| io::Error::other(err).to_string())?;
    bytes.push(b'\n');
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|err| err.to_string())?;
        }
    }
    let temp_path = prefs_temp_path(path);
    let write_result = (|| -> io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&temp_path)?;
        file.write_all(&bytes)?;
        file.flush()?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_result {
        let _ = fs::remove_file(&temp_path);
        return Err(err.to_string());
    }
    if let Err(err) = fs::rename(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(err.to_string());
    }
    Ok(())
}

/// Store das preferências gerais (`prefs.json`), serializada por `Mutex`.
pub struct GeneralPrefsStore {
    path: Option<PathBuf>,
    state: Mutex<GeneralPrefs>,
}

impl GeneralPrefsStore {
    pub fn at(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let prefs = load_general_prefs(&path);
        Self {
            path: Some(path),
            state: Mutex::new(prefs),
        }
    }

    pub fn open_default() -> Self {
        match default_prefs_path() {
            Some(path) => Self::at(path),
            None => {
                logger::warn("config", "APPDATA indisponível; preferências só em memória");
                Self::in_memory()
            }
        }
    }

    pub fn in_memory() -> Self {
        Self {
            path: None,
            state: Mutex::new(GeneralPrefs::default()),
        }
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    fn lock(&self) -> MutexGuard<'_, GeneralPrefs> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn snapshot(&self) -> GeneralPrefs {
        self.lock().clone()
    }

    fn update<F>(&self, mutate: F) -> Result<GeneralPrefs, String>
    where
        F: FnOnce(&mut GeneralPrefs) -> Result<(), String>,
    {
        let Some(path) = self.path.as_deref() else {
            return Err(SAVE_PREFS_ERROR.to_owned());
        };
        let mut guard = self.lock();
        let mut candidate = guard.clone();
        mutate(&mut candidate)?;
        if let Err(err) = write_prefs_atomic(path, &candidate) {
            logger::error("config", &format!("falha ao gravar prefs.json: {err}"));
            return Err(SAVE_PREFS_ERROR.to_owned());
        }
        let snapshot = candidate.clone();
        *guard = candidate;
        Ok(snapshot)
    }

    /// Aplica um patch já validado (ignora `launchKloudOnStart`, que vive no store).
    pub fn apply_patch(&self, patch: &GeneralPrefsPatch) -> Result<GeneralPrefs, String> {
        if !patch.touches_store_prefs() {
            return Ok(self.snapshot());
        }
        self.update(|prefs| {
            if let Some(theme) = &patch.theme {
                prefs.theme = theme.clone();
            }
            if let Some(language) = &patch.language {
                prefs.language = language.clone();
            }
            if let Some(notify) = patch.notify_on_crash {
                prefs.notify_on_crash = notify;
            }
            if let Some(start_with_windows) = patch.start_with_windows {
                prefs.start_with_windows = start_with_windows;
            }
            Ok(())
        })
    }

    /// Atualiza a preferência `usageLog` (já validada) com escrita atômica.
    pub fn update_usage_log(&self, prefs: &UsageLogPrefs) -> Result<UsageLogPrefs, String> {
        let normalized = prefs.clone().normalized();
        let updated = self.update(|current| {
            current.usage_log = normalized.clone();
            Ok(())
        })?;
        Ok(updated.usage_log)
    }
}

// ── Validação (lógica pura, testada em `config.test.rs`) ──────────────────

fn empty_patch(field: &'static str) -> ValidationError {
    ValidationError {
        field,
        failure: ValidationFailure::Empty,
        message: "informe ao menos um campo".to_owned(),
    }
}

/// Valida um patch de preferências gerais (objeto estrito, sem chaves extras).
pub fn validate_general_patch(value: &Value) -> Result<GeneralPrefsPatch, ValidationError> {
    let map = validate_strict_object(value, "patch", &GENERAL_PATCH_KEYS, &[])?;
    if map.is_empty() {
        return Err(empty_patch("patch"));
    }
    let mut patch = GeneralPrefsPatch::default();
    if let Some(raw) = map.get("theme") {
        patch.theme = Some(
            Whitelist {
                field: "theme",
                allowed: &GENERAL_THEMES,
            }
            .validate(raw)?,
        );
    }
    if let Some(raw) = map.get("language") {
        patch.language = Some(
            Whitelist {
                field: "language",
                allowed: &GENERAL_LANGUAGES,
            }
            .validate(raw)?,
        );
    }
    if let Some(raw) = map.get("notifyOnCrash") {
        patch.notify_on_crash = Some(validate_bool(raw, "notifyOnCrash")?);
    }
    if let Some(raw) = map.get("startWithWindows") {
        patch.start_with_windows = Some(validate_bool(raw, "startWithWindows")?);
    }
    if let Some(raw) = map.get("launchKloudOnStart") {
        patch.launch_kloud_on_start = Some(validate_bool(raw, "launchKloudOnStart")?);
    }
    Ok(patch)
}

/// Valida `{ enabled: boolean, retentionDays: 7|30|90 }` (ambos obrigatórios).
pub fn validate_usage_log_prefs(value: &Value) -> Result<UsageLogPrefs, ValidationError> {
    let map = validate_strict_object(value, "usageLog", &USAGE_LOG_KEYS, &USAGE_LOG_KEYS)?;
    let enabled = validate_bool(map.get("enabled").unwrap_or(&Value::Null), "enabled")?;
    let retention_raw = map.get("retentionDays").unwrap_or(&Value::Null);
    let retention = retention_raw
        .as_u64()
        .and_then(|days| u32::try_from(days).ok())
        .filter(|days| usage_log::is_valid_retention_days(*days))
        .ok_or_else(|| ValidationError {
            field: "retentionDays",
            failure: if retention_raw.is_number() {
                ValidationFailure::NotAllowed
            } else {
                ValidationFailure::InvalidFormat
            },
            message: "use 7, 30 ou 90 dias".to_owned(),
        })?;
    Ok(UsageLogPrefs {
        enabled,
        retention_days: retention,
    })
}

/// Valida um texto `AAAA-MM-DD` (filtro de período do registro de uso).
fn validate_date_filter(value: &Value, field: &'static str) -> Result<String, ValidationError> {
    let raw = value
        .as_str()
        .ok_or_else(|| ValidationError::invalid_type(field))?;
    if !is_date_key(raw) {
        return Err(ValidationError {
            field,
            failure: ValidationFailure::InvalidFormat,
            message: "use o formato AAAA-MM-DD".to_owned(),
        });
    }
    Ok(raw.to_owned())
}

/// Valida os filtros opcionais de `usage:read`/`usage:summary`.
/// Payload ausente/null = sem filtros; objeto estrito com chaves conhecidas.
pub fn validate_usage_filters(
    payload: Option<&Value>,
) -> Result<UsageReadOptions, ValidationError> {
    let Some(value) = payload else {
        return Ok(UsageReadOptions::default());
    };
    if value.is_null() {
        return Ok(UsageReadOptions::default());
    }
    let map = validate_strict_object(value, "filters", &USAGE_FILTER_KEYS, &[])?;
    let mut options = UsageReadOptions::default();
    if let Some(raw) = map.get("from") {
        if !raw.is_null() {
            options.from = Some(validate_date_filter(raw, "from")?);
        }
    }
    if let Some(raw) = map.get("to") {
        if !raw.is_null() {
            options.to = Some(validate_date_filter(raw, "to")?);
        }
    }
    if let Some(raw) = map.get("type") {
        if !raw.is_null() {
            let raw = raw
                .as_str()
                .ok_or_else(|| ValidationError::invalid_type("type"))?;
            options.kind = Some(
                UsageEventType::parse(raw).ok_or_else(|| ValidationError::not_allowed("type"))?,
            );
        }
    }
    if let Some(raw) = map.get("page") {
        if !raw.is_null() {
            let raw = raw
                .as_str()
                .ok_or_else(|| ValidationError::invalid_type("page"))?;
            options.page =
                Some(UsagePage::parse(raw).ok_or_else(|| ValidationError::not_allowed("page"))?);
        }
    }
    if let Some(raw) = map.get("limit") {
        if !raw.is_null() {
            let limit = raw
                .as_u64()
                .filter(|value| (1..=USAGE_READ_MAX_LIMIT as u64).contains(value))
                .ok_or_else(|| ValidationError {
                    field: "limit",
                    failure: ValidationFailure::InvalidFormat,
                    message: format!("use um inteiro entre 1 e {USAGE_READ_MAX_LIMIT}"),
                })?;
            options.limit = Some(usize::try_from(limit).unwrap_or(USAGE_READ_MAX_LIMIT));
        }
    }
    Ok(options)
}

/// Valida `{ format: "json" | "csv" }` da exportação do registro de uso.
pub fn validate_export_format(value: &Value) -> Result<UsageExportFormat, ValidationError> {
    let map = validate_strict_object(value, "export", &USAGE_EXPORT_KEYS, &["format"])?;
    let raw = Whitelist {
        field: "format",
        allowed: &["json", "csv"],
    }
    .validate(map.get("format").unwrap_or(&Value::Null))?;
    UsageExportFormat::parse(&raw).ok_or_else(|| ValidationError::not_allowed("format"))
}

/// Valida a página do evento `page-view` (allowlist fechada).
pub fn validate_page_value(value: &Value) -> Result<UsagePage, ValidationError> {
    let raw = value
        .as_str()
        .ok_or_else(|| ValidationError::invalid_type("page"))?;
    UsagePage::parse(raw).ok_or_else(|| ValidationError::not_allowed("page"))
}

/// Valida `{ type: "app-launch"|"app-stop", appId, name? }` do evento de app.
pub fn validate_app_event_payload(
    value: &Value,
) -> Result<(UsageEventType, UsageEventInput), ValidationError> {
    let map = validate_strict_object(value, "event", &APP_EVENT_KEYS, &APP_EVENT_REQUIRED_KEYS)?;
    let kind_raw = Whitelist {
        field: "type",
        allowed: &["app-launch", "app-stop"],
    }
    .validate(map.get("type").unwrap_or(&Value::Null))?;
    let kind =
        UsageEventType::parse(&kind_raw).ok_or_else(|| ValidationError::not_allowed("type"))?;
    let app_id = BoundedString::new("appId", usage_log::MAX_APP_ID_LENGTH)
        .validate(map.get("appId").unwrap_or(&Value::Null))?;
    let name = match map.get("name") {
        None | Some(Value::Null) => None,
        Some(raw) => {
            Some(BoundedString::new("name", usage_log::MAX_APP_NAME_LENGTH).validate(raw)?)
        }
    };
    Ok((
        kind,
        UsageEventInput {
            app_id: Some(app_id),
            name,
            ..UsageEventInput::default()
        },
    ))
}

/// Valida a confirmação digitada da zona de perigo (`Kolnd Hub`, sem
/// diferenciar maiúsculas/minúsculas nem espaços nas pontas). Nunca ecoa o
/// texto recebido na mensagem de erro.
pub fn validate_uninstall_confirmation(value: &Value) -> Result<(), ValidationError> {
    let raw = value
        .as_str()
        .ok_or_else(|| ValidationError::invalid_type("confirmation"))?;
    if raw.trim().eq_ignore_ascii_case(UNINSTALL_PHRASE) {
        Ok(())
    } else {
        Err(ValidationError {
            field: "confirmation",
            failure: ValidationFailure::InvalidFormat,
            message: format!("digite {UNINSTALL_PHRASE} para confirmar"),
        })
    }
}

// ── Início com o Windows (HKCU\...\Run, sem dependências) ─────────────────

#[cfg(windows)]
mod autostart_win {
    use std::ffi::c_void;

    const KEY_QUERY_VALUE: u32 = 0x0001;
    const KEY_SET_VALUE: u32 = 0x0002;
    const REG_SZ: u32 = 1;
    const ERROR_SUCCESS: i32 = 0;
    const ERROR_FILE_NOT_FOUND: i32 = 2;
    const ERROR_MORE_DATA: i32 = 234;

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegOpenKeyExW(
            hkey: *mut c_void,
            sub_key: *const u16,
            options: u32,
            sam: u32,
            result: *mut *mut c_void,
        ) -> i32;
        fn RegSetValueExW(
            hkey: *mut c_void,
            value_name: *const u16,
            reserved: u32,
            value_type: u32,
            data: *const u8,
            data_size: u32,
        ) -> i32;
        fn RegDeleteValueW(hkey: *mut c_void, value_name: *const u16) -> i32;
        fn RegQueryValueExW(
            hkey: *mut c_void,
            value_name: *const u16,
            reserved: *mut u32,
            value_type: *mut u32,
            data: *mut u8,
            data_size: *mut u32,
        ) -> i32;
        fn RegCloseKey(hkey: *mut c_void) -> i32;
    }

    fn run_key() -> Vec<u16> {
        "Software\\Microsoft\\Windows\\CurrentVersion\\Run"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect()
    }

    fn value_name() -> Vec<u16> {
        "Kolnd Hub"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect()
    }

    fn hkey_current_user() -> *mut c_void {
        0x8000_0001usize as *mut c_void
    }

    /// `true` quando o valor `Kolnd Hub` existe em `HKCU\...\Run`.
    pub fn is_enabled() -> bool {
        let subkey = run_key();
        let name = value_name();
        let mut hkey: *mut c_void = std::ptr::null_mut();
        // SAFETY: strings UTF-16 terminam em nulo e `hkey` aponta para ponteiro vivo.
        let status = unsafe {
            RegOpenKeyExW(
                hkey_current_user(),
                subkey.as_ptr(),
                0,
                KEY_QUERY_VALUE,
                &mut hkey,
            )
        };
        if status != ERROR_SUCCESS {
            return false;
        }
        let mut value_type = 0u32;
        let mut size = 0u32;
        // SAFETY: consulta só o tipo/tamanho do valor (buffer nulo, tamanho 0).
        let query = unsafe {
            RegQueryValueExW(
                hkey,
                name.as_ptr(),
                std::ptr::null_mut(),
                &mut value_type,
                std::ptr::null_mut(),
                &mut size,
            )
        };
        // SAFETY: abre e fecha a mesma chave.
        unsafe {
            RegCloseKey(hkey);
        }
        (query == ERROR_SUCCESS || query == ERROR_MORE_DATA) && value_type == REG_SZ && size >= 2
    }

    /// Cria/remove o valor de autostart em `HKCU\...\Run`.
    pub fn set_enabled(enabled: bool, command: &str) -> Result<(), String> {
        let subkey = run_key();
        let name = value_name();
        let mut hkey: *mut c_void = std::ptr::null_mut();
        // SAFETY: strings UTF-16 terminam em nulo e `hkey` aponta para ponteiro vivo.
        let status = unsafe {
            RegOpenKeyExW(
                hkey_current_user(),
                subkey.as_ptr(),
                0,
                KEY_SET_VALUE,
                &mut hkey,
            )
        };
        if status != ERROR_SUCCESS {
            return Err(format!(
                "Não foi possível abrir o registro de inicialização (código {status})."
            ));
        }
        let result = if enabled {
            let data: Vec<u16> = command.encode_utf16().chain(std::iter::once(0)).collect();
            let bytes = data.len().saturating_mul(2);
            // SAFETY: `data` é UTF-16 terminado em nulo e vive durante a chamada.
            let code = unsafe {
                RegSetValueExW(
                    hkey,
                    name.as_ptr(),
                    0,
                    REG_SZ,
                    data.as_ptr().cast::<u8>(),
                    u32::try_from(bytes).unwrap_or(u32::MAX),
                )
            };
            if code == ERROR_SUCCESS {
                Ok(())
            } else {
                Err(format!(
                    "Não foi possível gravar a inicialização com o Windows (código {code})."
                ))
            }
        } else {
            // SAFETY: remove o valor pelo nome UTF-16.
            let code = unsafe { RegDeleteValueW(hkey, name.as_ptr()) };
            if code == ERROR_SUCCESS || code == ERROR_FILE_NOT_FOUND {
                Ok(())
            } else {
                Err(format!(
                    "Não foi possível remover a inicialização com o Windows (código {code})."
                ))
            }
        };
        // SAFETY: fecha a chave aberta acima.
        unsafe {
            RegCloseKey(hkey);
        }
        result
    }
}

fn autostart_supported() -> bool {
    cfg!(windows)
}

#[cfg(windows)]
fn autostart_enabled() -> bool {
    autostart_win::is_enabled()
}

#[cfg(not(windows))]
fn autostart_enabled() -> bool {
    false
}

#[cfg(windows)]
fn set_autostart_enabled(enabled: bool) -> Result<(), String> {
    let exe = std::env::current_exe()
        .map_err(|_| "Não foi possível localizar o executável do Hub.".to_owned())?;
    let command = format!("\"{}\" --hidden", exe.display());
    autostart_win::set_enabled(enabled, &command)
}

#[cfg(not(windows))]
fn set_autostart_enabled(_enabled: bool) -> Result<(), String> {
    Err("Iniciar com o Windows está disponível apenas no Windows.".to_owned())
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
            hwnd_owner: std::ptr::null_mut(),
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
) -> Result<Option<PathBuf>, String> {
    save_dialog_win::pick(title, default_name, filter_name, extension)
}

#[cfg(not(windows))]
fn save_file_dialog(
    _title: &str,
    _default_name: &str,
    _filter_name: &str,
    _extension: &str,
) -> Result<Option<PathBuf>, String> {
    Err("Diálogo nativo disponível apenas no Windows.".to_owned())
}

// ── Helpers de IPC ────────────────────────────────────────────────────────

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

fn map_validation<T>(command: &str, result: Result<T, ValidationError>) -> Result<T, IpcError> {
    result.map_err(|error| {
        let mapped = IpcError::from(error);
        rejected(command, &mapped);
        mapped
    })
}

fn internal_error() -> IpcError {
    IpcError::new(IpcErrorCode::InvalidArgument, INTERNAL_ERROR)
}

fn flow_error(app: &AppHandle) -> Option<IpcError> {
    app.state::<IpcFlowState>().ensure_unlocked().err()
}

fn read_general_settings(app: &AppHandle) -> GeneralSettings {
    let prefs = app.state::<GeneralPrefsStore>().snapshot();
    let launch_kloud_on_start = app.state::<ConfigStore>().snapshot().launch_kloud_on_start;
    GeneralSettings {
        theme: prefs.theme,
        language: prefs.language,
        notify_on_crash: prefs.notify_on_crash,
        start_with_windows: autostart_enabled(),
        launch_kloud_on_start,
        usage_log: prefs.usage_log,
        autostart_supported: autostart_supported(),
    }
}

fn apply_general_patch(
    app: &AppHandle,
    patch: &GeneralPrefsPatch,
) -> Result<GeneralSettings, IpcError> {
    let prefs_store = app.state::<GeneralPrefsStore>();
    let config_store = app.state::<ConfigStore>();

    let previous_autostart = autostart_enabled();
    let mut autostart_changed = false;
    if let Some(next) = patch.start_with_windows {
        if next != previous_autostart {
            if let Err(message) = set_autostart_enabled(next) {
                let error = IpcError::new(IpcErrorCode::InvalidArgument, message);
                rejected("config:general-set", &error);
                return Err(error);
            }
            autostart_changed = true;
        }
    }

    let previous_launch = config_store.snapshot().launch_kloud_on_start;
    let mut launch_changed = false;
    if let Some(next) = patch.launch_kloud_on_start {
        if next != previous_launch {
            if let Err(err) =
                config_store.set_key(ConfigKey::LaunchKloudOnStart, &Value::Bool(next))
            {
                if autostart_changed {
                    let _ = set_autostart_enabled(previous_autostart);
                }
                logger::warn(
                    "config",
                    &format!("config:general-set falhou na store: {err}"),
                );
                let error = IpcError::new(IpcErrorCode::InvalidArgument, SAVE_PREFS_ERROR);
                rejected("config:general-set", &error);
                return Err(error);
            }
            launch_changed = true;
        }
    }

    if let Err(message) = prefs_store.apply_patch(patch) {
        if launch_changed {
            let _ =
                config_store.set_key(ConfigKey::LaunchKloudOnStart, &Value::Bool(previous_launch));
        }
        if autostart_changed {
            let _ = set_autostart_enabled(previous_autostart);
        }
        let error = IpcError::new(IpcErrorCode::InvalidArgument, message);
        rejected("config:general-set", &error);
        return Err(error);
    }

    Ok(read_general_settings(app))
}

// ── Comandos Tauri ────────────────────────────────────────────────────────

#[tauri::command]
pub fn config_general_get(app: AppHandle) -> IpcResponse<GeneralSettings> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    IpcResponse::ok(read_general_settings(&app))
}

#[tauri::command]
pub fn config_general_set(app: AppHandle, patch: Value) -> IpcResponse<GeneralSettings> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    let parsed = match map_validation("config:general-set", validate_general_patch(&patch)) {
        Ok(parsed) => parsed,
        Err(error) => return IpcResponse::fail(error),
    };
    match apply_general_patch(&app, &parsed) {
        Ok(settings) => {
            logger::info("config", "preferências gerais atualizadas");
            IpcResponse::ok(settings)
        }
        Err(error) => IpcResponse::fail(error),
    }
}

/// Equivalente ao `prefs:get` do Electron (`launchKloudOnStart`).
#[tauri::command]
pub fn prefs_get(app: AppHandle) -> IpcResponse<bool> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    let value = app.state::<ConfigStore>().snapshot().launch_kloud_on_start;
    IpcResponse::ok(value)
}

/// Equivalente ao `prefs:set` do Electron (`launchKloudOnStart`).
#[tauri::command]
pub fn prefs_set(app: AppHandle, value: Value) -> IpcResponse<bool> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    let flag = match map_validation("prefs:set", validate_bool(&value, "value")) {
        Ok(flag) => flag,
        Err(error) => return IpcResponse::fail(error),
    };
    match app
        .state::<ConfigStore>()
        .set_key(ConfigKey::LaunchKloudOnStart, &Value::Bool(flag))
    {
        Ok(_) => IpcResponse::ok(flag),
        Err(err) => {
            logger::warn("config", &format!("prefs:set falhou na store: {err}"));
            let error = IpcError::new(IpcErrorCode::InvalidArgument, SAVE_PREFS_ERROR);
            rejected("prefs:set", &error);
            IpcResponse::fail(error)
        }
    }
}

#[tauri::command]
pub fn prefs_get_usage_log(app: AppHandle) -> IpcResponse<UsageLogPrefs> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    let prefs = app.state::<GeneralPrefsStore>().snapshot().usage_log;
    IpcResponse::ok(prefs)
}

#[tauri::command]
pub fn prefs_set_usage_log(app: AppHandle, value: Value) -> IpcResponse<UsageLogPrefs> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    let prefs = match map_validation("prefs:set-usage-log", validate_usage_log_prefs(&value)) {
        Ok(prefs) => prefs,
        Err(error) => return IpcResponse::fail(error),
    };
    match app.state::<GeneralPrefsStore>().update_usage_log(&prefs) {
        Ok(saved) => {
            app.state::<UsageLogService>().set_prefs(saved.clone());
            logger::info("config", "preferências do registro de uso atualizadas");
            IpcResponse::ok(saved)
        }
        Err(message) => {
            let error = IpcError::new(IpcErrorCode::InvalidArgument, message);
            rejected("prefs:set-usage-log", &error);
            IpcResponse::fail(error)
        }
    }
}

#[tauri::command]
pub fn focus_get(app: AppHandle) -> IpcResponse<FocusModeConfig> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    IpcResponse::ok(app.state::<FocusModeState>().status())
}

#[tauri::command]
pub fn focus_set_active(app: AppHandle, value: Value) -> IpcResponse<FocusModeConfig> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    let active = match map_validation("focus:set-active", validate_bool(&value, "value")) {
        Ok(active) => active,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = app.state::<FocusModeState>();
    let store = app.state::<ConfigStore>();
    IpcResponse::ok(focus_mode::apply_active(&state, &store, &app, active))
}

#[tauri::command]
pub fn focus_set_auto_exit(app: AppHandle, value: Value) -> IpcResponse<FocusModeConfig> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    let exit_on_game_end =
        match map_validation("focus:set-auto-exit", validate_bool(&value, "value")) {
            Ok(flag) => flag,
            Err(error) => return IpcResponse::fail(error),
        };
    let state = app.state::<FocusModeState>();
    let store = app.state::<ConfigStore>();
    IpcResponse::ok(focus_mode::apply_auto_exit(
        &state,
        &store,
        &app,
        exit_on_game_end,
    ))
}

#[tauri::command]
pub fn shortcuts_get(app: AppHandle) -> IpcResponse<ShortcutsStatus> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    IpcResponse::ok(app.state::<ShortcutManager>().status())
}

#[tauri::command]
pub fn shortcuts_set(
    app: AppHandle,
    action: Value,
    accelerator: Value,
) -> IpcResponse<ShortcutSetResult> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    let parsed_action =
        match map_validation("shortcuts:set", shortcuts::validate_action_value(&action)) {
            Ok(parsed) => parsed,
            Err(error) => return IpcResponse::fail(error),
        };
    let manager = app.state::<ShortcutManager>();
    let store = app.state::<ConfigStore>();
    let result = manager.apply_with(parsed_action, &accelerator, |next| {
        shortcuts::save_binding(&store, parsed_action, next)
    });
    if result.success {
        shortcuts::broadcast_shortcuts(&app, &result.status);
        logger::info(
            "shortcuts",
            &format!("atalho atualizado ({})", parsed_action.label()),
        );
    } else if let Some(error) = &result.error {
        logger::warn("shortcuts", &format!("shortcuts:set rejeitado: {error}"));
    }
    IpcResponse::ok(result)
}

#[tauri::command]
pub fn usage_page_view(app: AppHandle, page: Value) -> IpcResponse<UsagePage> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    let parsed = match map_validation("usage:page-view", validate_page_value(&page)) {
        Ok(parsed) => parsed,
        Err(error) => return IpcResponse::fail(error),
    };
    app.state::<UsageLogService>().record(
        UsageEventType::PageView,
        UsageEventInput {
            page: Some(parsed),
            ..UsageEventInput::default()
        },
    );
    IpcResponse::ok(parsed)
}

#[tauri::command]
pub fn usage_record_app(app: AppHandle, payload: Value) -> IpcResponse<()> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    let (kind, input) =
        match map_validation("usage:record-app", validate_app_event_payload(&payload)) {
            Ok(parsed) => parsed,
            Err(error) => return IpcResponse::fail(error),
        };
    app.state::<UsageLogService>().record(kind, input);
    IpcResponse::done()
}

#[tauri::command]
pub async fn usage_read(app: AppHandle, payload: Option<Value>) -> IpcResponse<Vec<UsageEvent>> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    let options = match map_validation("usage:read", validate_usage_filters(payload.as_ref())) {
        Ok(options) => options,
        Err(error) => return IpcResponse::fail(error),
    };
    let handle = app.clone();
    match tauri::async_runtime::spawn_blocking(move || {
        handle.state::<UsageLogService>().read(&options)
    })
    .await
    {
        Ok(events) => IpcResponse::ok(events),
        Err(_) => IpcResponse::fail(internal_error()),
    }
}

#[tauri::command]
pub async fn usage_summary(app: AppHandle, payload: Option<Value>) -> IpcResponse<UsageSummary> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    let options = match map_validation("usage:summary", validate_usage_filters(payload.as_ref())) {
        Ok(options) => options,
        Err(error) => return IpcResponse::fail(error),
    };
    let handle = app.clone();
    match tauri::async_runtime::spawn_blocking(move || {
        handle.state::<UsageLogService>().summary(&options)
    })
    .await
    {
        Ok(summary) => IpcResponse::ok(summary),
        Err(_) => IpcResponse::fail(internal_error()),
    }
}

/// Resultado de `usage:export` (mesmo contrato do Electron).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageExportResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "is_false")]
    pub canceled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn is_false(value: &bool) -> bool {
    !*value
}

impl UsageExportResult {
    fn canceled() -> Self {
        Self {
            success: false,
            path: None,
            canceled: true,
            error: None,
        }
    }

    fn failed(message: impl Into<String>) -> Self {
        Self {
            success: false,
            path: None,
            canceled: false,
            error: Some(message.into()),
        }
    }

    fn exported(path: String) -> Self {
        Self {
            success: true,
            path: Some(path),
            canceled: false,
            error: None,
        }
    }
}

fn export_usage_blocking(app: &AppHandle, format: UsageExportFormat) -> UsageExportResult {
    let service = app.state::<UsageLogService>();
    let events = service.read(&UsageReadOptions {
        limit: Some(USAGE_READ_MAX_LIMIT),
        ..UsageReadOptions::default()
    });
    let content = usage_log::export_usage_content(&events, format);
    let default_name = default_export_name(format, LocalDateTime::now());
    let picked = match save_file_dialog(
        "Exportar registro de uso do Kolnd Hub",
        &default_name,
        format.label(),
        format.extension(),
    ) {
        Ok(Some(path)) => path,
        Ok(None) => return UsageExportResult::canceled(),
        Err(message) => {
            logger::error(
                "usageLog",
                &format!("Falha ao abrir diálogo de exportação: {message}"),
            );
            return UsageExportResult::failed(message);
        }
    };
    match fs::write(&picked, content.as_bytes()) {
        Ok(()) => {
            logger::info(
                "usageLog",
                &format!("Registro de uso exportado em {}", format.label()),
            );
            UsageExportResult::exported(picked.to_string_lossy().into_owned())
        }
        Err(err) => {
            logger::error("usageLog", &format!("Falha ao gravar exportação: {err}"));
            UsageExportResult::failed("Não foi possível gravar o arquivo exportado.")
        }
    }
}

#[tauri::command]
pub async fn usage_export(app: AppHandle, payload: Value) -> IpcResponse<UsageExportResult> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    let format = match map_validation("usage:export", validate_export_format(&payload)) {
        Ok(format) => format,
        Err(error) => return IpcResponse::fail(error),
    };
    let handle = app.clone();
    match tauri::async_runtime::spawn_blocking(move || export_usage_blocking(&handle, format)).await
    {
        Ok(result) => IpcResponse::ok(result),
        Err(_) => IpcResponse::fail(internal_error()),
    }
}

#[tauri::command]
pub fn usage_clear(app: AppHandle) -> IpcResponse<ClearUsageResult> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    let result = app.state::<UsageLogService>().clear();
    if result.success {
        logger::info(
            "usageLog",
            &format!("Registro de uso apagado ({} arquivo(s))", result.removed),
        );
    } else {
        logger::error("usageLog", "Falha ao limpar o registro de uso");
    }
    IpcResponse::ok(result)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FlowStatus {
    pub locked: bool,
}

#[tauri::command]
pub fn config_flow_status(app: AppHandle) -> IpcResponse<FlowStatus> {
    IpcResponse::ok(FlowStatus {
        locked: app.state::<IpcFlowState>().is_destructive_in_progress(),
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UninstallConfirmation {
    pub confirmed: bool,
}

/// Valida a frase digitada da zona de perigo (`Kolnd Hub`, case-insensitive).
/// Não executa nem apaga nada: a Task 16 continua o fluxo destrutivo a partir
/// daqui, usando `IpcFlowState` para travar a UI.
#[tauri::command]
pub fn config_uninstall_confirm(
    app: AppHandle,
    phrase: Value,
) -> IpcResponse<UninstallConfirmation> {
    if let Some(error) = flow_error(&app) {
        return IpcResponse::fail(error);
    }
    if let Err(err) = validate_uninstall_confirmation(&phrase) {
        let mapped: IpcError = err.into();
        rejected("config:uninstall-confirm", &mapped);
        return IpcResponse::fail(mapped);
    }
    logger::info(
        "config",
        "uninstall: confirmação digitada aceita (nenhuma ação executada)",
    );
    IpcResponse::ok(UninstallConfirmation { confirmed: true })
}

/// Publica um evento de fluxo (usado pela Task 16 para travar a UI).
pub fn broadcast_flow_status(app: &AppHandle, locked: bool) {
    if let Err(err) = app.emit("config:flow", FlowStatus { locked }) {
        logger::warn(
            "config",
            &format!("falha ao publicar estado do fluxo: {err}"),
        );
    }
}

// Testes co-localizados (validação, prefs.json, frases e filtros).
#[cfg(test)]
#[path = "config.test.rs"]
mod tests;
