//! Atalhos globais do Kolnd Hub (Task 14).
//!
//! Espelha `kolnd-hub/src/shared/shortcuts.ts` + `main/hud/index.ts`: duas ações
//! (`hud`, `bigPicture`) com accelerator validado no formato canônico
//! (`Control+Alt+K`). O HUD continua sendo a fonte do `hud.shortcut`; Big
//! Picture vive na chave `atalhos` do store.
//!
//! Regras:
//! - `null` ou string vazia **desativam** sem erro;
//! - entrada de tipo/formato inválido é recusada sem alterar o estado;
//! - conflito entre as duas ações é detectado pela forma canônica;
//! - um único `ShortcutManager` registra/desregistra os atalhos (`HotkeyManager`
//!   por ação), com **rollback** do atalho anterior quando o registro novo ou a
//!   gravação na store falha;
//! - o registro de global shortcut é único neste módulo (não há outro caminho
//!   registrando os atalhos auxiliares).
//!
//! Sem telemetria: tudo fica na store local e no sistema operacional.

#![allow(dead_code)]

use crate::hud::hotkey::HotkeyManager;
use crate::ipc::validation::{ValidationError, ValidationFailure, ValidatorRule, Whitelist};
use crate::logger;
use crate::store::{ConfigKey, ConfigStore};
use crate::store_schema::{normalize_accelerator, Config, ShortcutPrefs};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{AppHandle, Emitter};

pub const INVALID_SHORTCUT_ERROR: &str = "Atalho inválido. Use combinações como Ctrl+Alt+K.";
pub const SHORTCUT_IN_USE_ERROR: &str =
    "Não foi possível registrar o atalho — ele pode estar em uso por outro programa.";
pub const SAVE_SHORTCUT_ERROR: &str = "Não foi possível salvar o atalho.";
pub const SHORTCUTS_CHANGED_EVENT: &str = "shortcuts:changed";
pub const SHORTCUT_TRIGGERED_EVENT: &str = "shortcuts:triggered";

/// Ações que podem ter um atalho global (mesma allowlist do Electron).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShortcutAction {
    Hud,
    BigPicture,
}

impl ShortcutAction {
    pub const ALL: [Self; 2] = [Self::Hud, Self::BigPicture];
    pub const NAMES: [&'static str; 2] = ["hud", "bigPicture"];

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "hud" => Some(Self::Hud),
            "bigPicture" => Some(Self::BigPicture),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Hud => "hud",
            Self::BigPicture => "bigPicture",
        }
    }

    /// Rótulo pt-BR usado nas mensagens de conflito/status.
    pub fn label(self) -> &'static str {
        match self {
            Self::Hud => "HUD",
            Self::BigPicture => "Big Picture",
        }
    }

    /// Chave auxiliar do store (`atalhos`) — o HUD vive em `hud.shortcut`.
    pub fn pref_key(self) -> Option<&'static str> {
        match self {
            Self::Hud => None,
            Self::BigPicture => Some("bigPicture"),
        }
    }
}

/// Estado de uma ação: accelerator salvo + se está registrado agora.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutBindingStatus {
    /// `None` = desativado de propósito (não é falha).
    pub accelerator: Option<String>,
    pub registered: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Estado das duas ações (`shortcuts:get`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutsStatus {
    pub hud: ShortcutBindingStatus,
    pub big_picture: ShortcutBindingStatus,
}

/// Resultado do IPC `shortcuts:set`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutSetResult {
    pub success: bool,
    pub status: ShortcutsStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Mapa ação → accelerator; o chamador decide quais ações preencher.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ShortcutAccelerators {
    pub hud: Option<String>,
    pub big_picture: Option<String>,
}

impl ShortcutAccelerators {
    /// Extrai os dois accelerators do snapshot do `config.json`.
    pub fn from_config(config: &Config) -> Self {
        Self {
            hud: config.hud.shortcut.clone(),
            big_picture: config.atalhos.big_picture.clone(),
        }
    }

    pub fn get(&self, action: ShortcutAction) -> Option<&str> {
        match action {
            ShortcutAction::Hud => self.hud.as_deref(),
            ShortcutAction::BigPicture => self.big_picture.as_deref(),
        }
    }

    pub fn set(&mut self, action: ShortcutAction, value: Option<String>) {
        match action {
            ShortcutAction::Hud => self.hud = value,
            ShortcutAction::BigPicture => self.big_picture = value,
        }
    }
}

// ── Validação e conflito (lógica pura, testada) ───────────────────────────

/// Valida o nome de uma ação pela allowlist (`hud`, `bigPicture`).
pub fn validate_action_value(value: &Value) -> Result<ShortcutAction, ValidationError> {
    let raw = Whitelist {
        field: "action",
        allowed: &ShortcutAction::NAMES,
    }
    .validate(value)?;
    ShortcutAction::parse(&raw).ok_or_else(|| ValidationError {
        field: "action",
        failure: ValidationFailure::NotAllowed,
        message: "valor fora da allowlist".to_owned(),
    })
}

/// Separa "desativar" de "entrada inválida": `null` e string vazia/vazia só
/// com espaços desativam; accelerator válido vira a forma canônica; qualquer
/// outro tipo/formato é erro (mensagem nunca ecoa o valor).
pub fn parse_shortcut_input(value: &Value) -> Result<Option<String>, ValidationError> {
    match value {
        Value::Null => Ok(None),
        Value::String(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            normalize_accelerator(trimmed)
                .map(Some)
                .ok_or_else(|| ValidationError {
                    field: "accelerator",
                    failure: ValidationFailure::InvalidFormat,
                    message: "formato inválido; use combinações como Ctrl+Alt+K".to_owned(),
                })
        }
        _ => Err(ValidationError::invalid_type("accelerator")),
    }
}

fn normalized_existing(input: Option<&str>) -> Option<String> {
    input.and_then(normalize_accelerator)
}

/// Devolve a OUTRA ação que já usa o mesmo accelerator (forma canônica) ou
/// `None`. `Ctrl+Alt+K` e `Control+Alt+K` contam como o mesmo atalho.
pub fn find_shortcut_conflict(
    candidate: &str,
    current: &ShortcutAccelerators,
    self_action: ShortcutAction,
) -> Option<ShortcutAction> {
    let target = normalize_accelerator(candidate)?;
    for action in ShortcutAction::ALL {
        if action == self_action {
            continue;
        }
        if normalized_existing(current.get(action)).as_deref() == Some(target.as_str()) {
            return Some(action);
        }
    }
    None
}

/// Mensagem amigável de conflito interno entre ações.
pub fn conflict_error(action: ShortcutAction) -> String {
    format!("Este atalho já está em uso por {}.", action.label())
}

/// Grava o accelerator de uma ação na store (chave `hud` ou `atalhos`).
pub fn save_binding(
    store: &ConfigStore,
    action: ShortcutAction,
    accelerator: Option<&str>,
) -> Result<(), String> {
    let snapshot = store.snapshot();
    let value = match action {
        ShortcutAction::Hud => {
            let mut hud = snapshot.hud;
            hud.shortcut = accelerator.map(str::to_owned);
            serde_json::to_value(&hud).map_err(|_| SAVE_SHORTCUT_ERROR.to_owned())?
        }
        ShortcutAction::BigPicture => {
            let mut prefs: ShortcutPrefs = snapshot.atalhos;
            prefs.big_picture = accelerator.map(str::to_owned);
            serde_json::to_value(&prefs).map_err(|_| SAVE_SHORTCUT_ERROR.to_owned())?
        }
    };
    let key = if action == ShortcutAction::Hud {
        ConfigKey::Hud
    } else {
        ConfigKey::Atalhos
    };
    store.set_key(key, &value).map(|_| ()).map_err(|err| {
        logger::warn("shortcuts", &format!("falha ao salvar atalho: {err}"));
        SAVE_SHORTCUT_ERROR.to_owned()
    })
}

// ── Registro único (com rollback) ─────────────────────────────────────────

/// Callback executado quando um atalho global é acionado.
pub type ShortcutPressHandler = Arc<dyn Fn() + Send + Sync + 'static>;

/// Backend de registro de hotkeys globais (injetável nos testes).
pub trait ShortcutRegistrar: Send + Sync {
    fn register(
        &self,
        action: ShortcutAction,
        accelerator: &str,
        on_press: ShortcutPressHandler,
    ) -> Result<(), String>;
    fn unregister(&self, action: ShortcutAction);
    fn is_registered(&self, action: ShortcutAction) -> bool;
}

/// Backend real: um `HotkeyManager` (Win32 `RegisterHotKey`) por ação.
#[derive(Default)]
pub struct SystemShortcutRegistrar {
    managers: Mutex<HashMap<ShortcutAction, HotkeyManager>>,
}

impl SystemShortcutRegistrar {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<ShortcutAction, HotkeyManager>> {
        self.managers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl ShortcutRegistrar for SystemShortcutRegistrar {
    fn register(
        &self,
        action: ShortcutAction,
        accelerator: &str,
        on_press: ShortcutPressHandler,
    ) -> Result<(), String> {
        let mut managers = self.lock();
        let manager = managers.entry(action).or_default();
        manager.register(accelerator, move || on_press())
    }

    fn unregister(&self, action: ShortcutAction) {
        if let Some(manager) = self.lock().get(&action) {
            manager.unregister();
        }
    }

    fn is_registered(&self, action: ShortcutAction) -> bool {
        self.lock()
            .get(&action)
            .map(HotkeyManager::is_registered)
            .unwrap_or(false)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Binding {
    accelerator: Option<String>,
    registered: bool,
    error: Option<String>,
}

#[derive(Debug, Clone, Default)]
struct ShortcutInner {
    hud: Binding,
    big_picture: Binding,
}

impl ShortcutInner {
    fn get(&self, action: ShortcutAction) -> &Binding {
        match action {
            ShortcutAction::Hud => &self.hud,
            ShortcutAction::BigPicture => &self.big_picture,
        }
    }

    fn set(&mut self, action: ShortcutAction, binding: Binding) {
        match action {
            ShortcutAction::Hud => self.hud = binding,
            ShortcutAction::BigPicture => self.big_picture = binding,
        }
    }

    fn accelerators(&self) -> ShortcutAccelerators {
        ShortcutAccelerators {
            hud: self.hud.accelerator.clone(),
            big_picture: self.big_picture.accelerator.clone(),
        }
    }

    fn status(&self) -> ShortcutsStatus {
        let to_status = |binding: &Binding| ShortcutBindingStatus {
            accelerator: binding.accelerator.clone(),
            registered: binding.registered,
            error: binding.error.clone(),
        };
        ShortcutsStatus {
            hud: to_status(&self.hud),
            big_picture: to_status(&self.big_picture),
        }
    }
}

fn noop_handler() -> ShortcutPressHandler {
    Arc::new(|| {})
}

/// Único dono do registro de atalhos globais do Hub (HUD e Big Picture).
pub struct ShortcutManager {
    registrar: Box<dyn ShortcutRegistrar>,
    handlers: HashMap<ShortcutAction, ShortcutPressHandler>,
    inner: Mutex<ShortcutInner>,
}

impl ShortcutManager {
    pub fn new(
        registrar: Box<dyn ShortcutRegistrar>,
        handlers: HashMap<ShortcutAction, ShortcutPressHandler>,
    ) -> Self {
        Self {
            registrar,
            handlers,
            inner: Mutex::new(ShortcutInner::default()),
        }
    }

    /// Backend real (Win32) com os callbacks das duas ações.
    pub fn new_system(handlers: HashMap<ShortcutAction, ShortcutPressHandler>) -> Self {
        Self::new(Box::new(SystemShortcutRegistrar::new()), handlers)
    }

    fn lock(&self) -> MutexGuard<'_, ShortcutInner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn handler_for(&self, action: ShortcutAction) -> ShortcutPressHandler {
        self.handlers
            .get(&action)
            .cloned()
            .unwrap_or_else(noop_handler)
    }

    pub fn status(&self) -> ShortcutsStatus {
        self.lock().status()
    }

    fn fail(inner: &ShortcutInner, error: impl Into<String>) -> ShortcutSetResult {
        ShortcutSetResult {
            success: false,
            status: inner.status(),
            error: Some(error.into()),
        }
    }

    fn ok(inner: &ShortcutInner) -> ShortcutSetResult {
        ShortcutSetResult {
            success: true,
            status: inner.status(),
            error: None,
        }
    }

    /// Restaura os atalhos salvos na store: registra cada accelerator não nulo
    /// e guarda o erro amigável quando o sistema recusa (ex.: em uso).
    pub fn restore(&self, accelerators: ShortcutAccelerators) {
        let mut inner = self.lock();
        for action in ShortcutAction::ALL {
            let accelerator = accelerators.get(action).map(str::to_owned);
            match accelerator {
                None => {
                    self.registrar.unregister(action);
                    inner.set(
                        action,
                        Binding {
                            accelerator: None,
                            registered: false,
                            error: None,
                        },
                    );
                }
                Some(candidate) => {
                    let handler = self.handler_for(action);
                    match self.registrar.register(action, &candidate, handler) {
                        Ok(()) => {
                            inner.set(
                                action,
                                Binding {
                                    accelerator: Some(candidate.clone()),
                                    registered: true,
                                    error: None,
                                },
                            );
                            logger::info(
                                "shortcuts",
                                &format!("atalho global registrado ({})", action.label()),
                            );
                        }
                        Err(message) => {
                            logger::warn(
                                "shortcuts",
                                &format!(
                                    "falha ao registrar atalho de {}: {message}",
                                    action.label()
                                ),
                            );
                            inner.set(
                                action,
                                Binding {
                                    accelerator: Some(candidate),
                                    registered: false,
                                    error: Some(message),
                                },
                            );
                        }
                    }
                }
            }
        }
    }

    /// `true` quando a ação está registrada globalmente agora.
    pub fn is_action_registered(&self, action: ShortcutAction) -> bool {
        self.lock().get(action).registered
    }

    /// Registra (ou mantém) um accelerator sem alterar o store — usado pelos
    /// comandos `system_hud_hotkey_enable` (dono único: `ShortcutManager`).
    pub fn ensure_registered(
        &self,
        action: ShortcutAction,
        accelerator: &str,
    ) -> Result<(), String> {
        let candidate =
            normalize_accelerator(accelerator).ok_or_else(|| INVALID_SHORTCUT_ERROR.to_owned())?;
        let mut inner = self.lock();
        let previous = inner.get(action).clone();
        if previous.accelerator.as_deref() == Some(candidate.as_str()) && previous.registered {
            return Ok(());
        }
        if previous.registered {
            self.registrar.unregister(action);
        }
        let handler = self.handler_for(action);
        match self.registrar.register(action, &candidate, handler.clone()) {
            Ok(()) => {
                inner.set(
                    action,
                    Binding {
                        accelerator: Some(candidate),
                        registered: true,
                        error: None,
                    },
                );
                Ok(())
            }
            Err(message) => {
                if previous.registered {
                    if let Some(previous_acc) = previous.accelerator.clone() {
                        let restored = self
                            .registrar
                            .register(action, &previous_acc, handler)
                            .is_ok();
                        inner.set(
                            action,
                            Binding {
                                accelerator: Some(previous_acc),
                                registered: restored,
                                error: Some(message.clone()),
                            },
                        );
                    }
                } else {
                    inner.set(
                        action,
                        Binding {
                            accelerator: previous.accelerator.clone(),
                            registered: false,
                            error: Some(message.clone()),
                        },
                    );
                }
                Err(message)
            }
        }
    }

    /// Desregistra a ação sem apagar o accelerator salvo (desativar atalho).
    pub fn unregister_action(&self, action: ShortcutAction) {
        let mut inner = self.lock();
        if inner.get(action).registered {
            self.registrar.unregister(action);
        }
        let mut binding = inner.get(action).clone();
        binding.registered = false;
        binding.error = None;
        inner.set(action, binding);
    }

    /// Valida, registra (com rollback) e persiste um atalho.
    ///
    /// `persist` recebe o accelerator já canônico (`None` = desativado) e deve
    /// gravar na store; falha nele desfaz o registro novo e restaura o anterior.
    pub fn apply_with<P>(
        &self,
        action: ShortcutAction,
        input: &Value,
        persist: P,
    ) -> ShortcutSetResult
    where
        P: FnOnce(Option<&str>) -> Result<(), String>,
    {
        let candidate = match parse_shortcut_input(input) {
            Ok(value) => value,
            Err(_) => {
                let inner = self.lock();
                return Self::fail(&inner, INVALID_SHORTCUT_ERROR);
            }
        };

        let mut inner = self.lock();

        if let Some(candidate) = candidate.as_deref() {
            let current = inner.accelerators();
            if let Some(conflict) = find_shortcut_conflict(candidate, &current, action) {
                return Self::fail(&inner, conflict_error(conflict));
            }
        }

        let previous = inner.get(action).clone();
        if previous.accelerator == candidate {
            if candidate.is_none() {
                return Self::ok(&inner);
            }
            if previous.registered {
                return Self::ok(&inner);
            }
        }

        // Desativar: desregistra e persiste; falha na store restaura o anterior.
        if candidate.is_none() {
            if previous.registered {
                self.registrar.unregister(action);
            }
            match persist(None) {
                Ok(()) => {
                    inner.set(
                        action,
                        Binding {
                            accelerator: None,
                            registered: false,
                            error: None,
                        },
                    );
                    logger::info(
                        "shortcuts",
                        &format!("atalho de {} desativado", action.label()),
                    );
                    return Self::ok(&inner);
                }
                Err(message) => {
                    if previous.registered {
                        if let Some(previous_acc) = previous.accelerator.clone() {
                            let handler = self.handler_for(action);
                            let restored = self
                                .registrar
                                .register(action, &previous_acc, handler)
                                .is_ok();
                            let mut restored_binding = previous.clone();
                            restored_binding.registered = restored;
                            inner.set(action, restored_binding);
                        }
                    }
                    return Self::fail(&inner, message);
                }
            }
        }

        let next = candidate.unwrap_or_default();

        if previous.registered {
            self.registrar.unregister(action);
        }

        let handler = self.handler_for(action);
        if let Err(message) = self.registrar.register(action, &next, handler.clone()) {
            // Rollback: devolve o atalho anterior para o usuário não ficar sem nenhum.
            if previous.registered {
                if let Some(previous_acc) = previous.accelerator.clone() {
                    let restored = self
                        .registrar
                        .register(action, &previous_acc, handler)
                        .is_ok();
                    inner.set(
                        action,
                        Binding {
                            accelerator: Some(previous_acc),
                            registered: restored,
                            error: Some(message.clone()),
                        },
                    );
                }
            } else {
                inner.set(
                    action,
                    Binding {
                        accelerator: previous.accelerator.clone(),
                        registered: false,
                        error: Some(message.clone()),
                    },
                );
            }
            return Self::fail(&inner, message);
        }

        match persist(Some(&next)) {
            Ok(()) => {
                inner.set(
                    action,
                    Binding {
                        accelerator: Some(next.clone()),
                        registered: true,
                        error: None,
                    },
                );
                logger::info(
                    "shortcuts",
                    &format!("atalho global registrado ({})", action.label()),
                );
                Self::ok(&inner)
            }
            Err(message) => {
                // Store e tela não podem divergir: desfaz o novo e devolve o anterior.
                self.registrar.unregister(action);
                if previous.registered {
                    if let Some(previous_acc) = previous.accelerator.clone() {
                        let restored = self
                            .registrar
                            .register(action, &previous_acc, handler)
                            .is_ok();
                        inner.set(
                            action,
                            Binding {
                                accelerator: Some(previous_acc),
                                registered: restored,
                                error: None,
                            },
                        );
                    }
                } else {
                    inner.set(
                        action,
                        Binding {
                            accelerator: previous.accelerator.clone(),
                            registered: false,
                            error: None,
                        },
                    );
                }
                Self::fail(&inner, message)
            }
        }
    }
}

// ── Callbacks/eventos das ações ───────────────────────────────────────────

/// Dispara o efeito da ação do atalho global.
pub fn dispatch_shortcut(app: &AppHandle, action: ShortcutAction) {
    let _ = app.emit(
        SHORTCUT_TRIGGERED_EVENT,
        serde_json::json!({ "action": action.as_str() }),
    );
    match action {
        ShortcutAction::Hud => {
            // Alterna a sobreposição real (store + janela) e emite
            // `system:hud-toggle` depois de aplicar; o frontend acompanha.
            crate::hud::overlay::toggle_from_shortcut(app);
        }
        ShortcutAction::BigPicture => {
            // Mantém o evento avisando o toggle e alterna o modo no backend
            // (entrar se inativo, sair se ativo) fora da thread do atalho.
            let _ = app.emit("big-picture:toggle", ());
            crate::big_picture::toggle_from_shortcut(app);
        }
    }
}

/// Callbacks padrão das duas ações (chamam `dispatch_shortcut`).
pub fn default_handlers(app: &AppHandle) -> HashMap<ShortcutAction, ShortcutPressHandler> {
    let mut handlers: HashMap<ShortcutAction, ShortcutPressHandler> = HashMap::new();
    for action in ShortcutAction::ALL {
        let handle = app.clone();
        handlers.insert(
            action,
            Arc::new(move || dispatch_shortcut(&handle, action)) as ShortcutPressHandler,
        );
    }
    handlers
}

/// Publica `shortcuts:changed` com o status atual (falha só loga).
pub fn broadcast_shortcuts(app: &AppHandle, status: &ShortcutsStatus) {
    if let Err(err) = app.emit(SHORTCUTS_CHANGED_EVENT, status) {
        logger::warn(
            "shortcuts",
            &format!("falha ao publicar status dos atalhos: {err}"),
        );
    }
}

// Testes co-localizados (validação, conflito, rollback e persistência).
#[cfg(test)]
#[path = "shortcuts.test.rs"]
mod tests;
