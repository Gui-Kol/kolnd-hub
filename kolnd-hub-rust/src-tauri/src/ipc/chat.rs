//! Comandos IPC do Chat/WebView2 (Task 17).
//!
//! Os nomes usam `_` porque o Tauri não aceita `:` no nome
//! (`chat:webview-ensure` vira `chat_webview_ensure`). Todo argumento vindo do
//! renderer chega como `Value` e passa pela validação da Task 04 (partição em
//! allowlist fechada, objeto estrito, números finitos dentro de limites, bool
//! estrito) antes de tocar no WebView. O renderer nunca informa URL nem pasta
//! de sessão: o backend deriva origem e `data_directory` da partição.
//!
//! Comandos:
//! - `chat_webview_ensure(partition)` — cria/garante o guest isolado da partição
//! - `chat_webview_set_bounds(args)` — posição/tamanho/visibilidade na janela
//! - `chat_webview_set_visible(args)` — mostra/oculta sem destruir a sessão
//! - `chat_inspect_allowed()` — informa se inspeção é permitida neste build
//! - `chat_open_devtools(partition)` — devtools só em debug não empacotado
//!
//! Sem telemetria: nada sai da máquina.

#![allow(dead_code)]

use crate::chat::origin::{inspect_element_allowed, ChatPartition, CHAT_PARTITION_IDS};
use crate::chat::webview::{
    clear_chat_session, ensure_chat_webview, go_home_chat_webview, set_chat_bounds,
    set_chat_visible, ChatBounds, ChatWebviewError, ChatWebviewInfo, ChatWebviewState,
};
use crate::ipc::validation::{
    validate_bool, validate_strict_object, ValidationError, ValidatorRule, Whitelist,
};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use serde_json::Value;
use tauri::{AppHandle, Manager};

/// Limite absoluto para coordenadas/dimensões lógicas recebidas do renderer.
pub const CHAT_BOUNDS_LIMIT: f64 = 100_000.0;

/// Faixa de zoom acessível do guest (50%–200%, mesmo contrato do Electron).
pub const CHAT_ZOOM_MIN: f64 = 0.5;
pub const CHAT_ZOOM_MAX: f64 = 2.0;

pub const BOUNDS_FIELDS: [&str; 6] = ["partition", "x", "y", "width", "height", "visible"];
/// `zoom` é opcional no objeto de geometria (aplicado via `Webview::set_zoom`).
pub const BOUNDS_ALLOWED_FIELDS: [&str; 7] =
    ["partition", "x", "y", "width", "height", "visible", "zoom"];
pub const VISIBLE_FIELDS: [&str; 2] = ["partition", "visible"];

/// Payload já validado de `chat_webview_set_bounds`.
#[derive(Debug, Clone, PartialEq)]
pub struct ChatBoundsArgs {
    pub partition: ChatPartition,
    pub bounds: ChatBounds,
    pub visible: bool,
    pub zoom: Option<f64>,
}

/// Payload já validado de `chat_webview_set_visible`.
#[derive(Debug, Clone, PartialEq)]
pub struct ChatVisibleArgs {
    pub partition: ChatPartition,
    pub visible: bool,
}

/// Aceita somente `persist:golive` ou `persist:whatsapp` (allowlist fechada).
pub fn validate_chat_partition(value: &Value) -> Result<ChatPartition, ValidationError> {
    let raw = Whitelist {
        field: "partition",
        allowed: &CHAT_PARTITION_IDS,
    }
    .validate(value)?;
    ChatPartition::parse(&raw).ok_or_else(|| ValidationError::not_allowed("partition"))
}

fn validate_finite_number(
    value: &Value,
    field: &'static str,
    min: f64,
    max: f64,
) -> Result<f64, ValidationError> {
    let number = value
        .as_f64()
        .ok_or_else(|| ValidationError::invalid_type(field))?;
    if !number.is_finite() || number < min || number > max {
        return Err(ValidationError::invalid_format(field));
    }
    Ok(number)
}

/// Valida o objeto estrito de geometria/visibilidade do WebView. `zoom` é
/// opcional (0.5–2.0) e, quando presente, é aplicado ao WebView da partição.
pub fn validate_bounds_args(value: &Value) -> Result<ChatBoundsArgs, ValidationError> {
    let map = validate_strict_object(value, "bounds", &BOUNDS_ALLOWED_FIELDS, &BOUNDS_FIELDS)?;
    let partition = validate_chat_partition(map.get("partition").unwrap_or(&Value::Null))?;
    let x = validate_finite_number(
        map.get("x").unwrap_or(&Value::Null),
        "x",
        -CHAT_BOUNDS_LIMIT,
        CHAT_BOUNDS_LIMIT,
    )?;
    let y = validate_finite_number(
        map.get("y").unwrap_or(&Value::Null),
        "y",
        -CHAT_BOUNDS_LIMIT,
        CHAT_BOUNDS_LIMIT,
    )?;
    let width = validate_finite_number(
        map.get("width").unwrap_or(&Value::Null),
        "width",
        0.0,
        CHAT_BOUNDS_LIMIT,
    )?;
    let height = validate_finite_number(
        map.get("height").unwrap_or(&Value::Null),
        "height",
        0.0,
        CHAT_BOUNDS_LIMIT,
    )?;
    let visible = validate_bool(map.get("visible").unwrap_or(&Value::Null), "visible")?;
    let zoom = match map.get("zoom") {
        Some(value) => Some(validate_finite_number(
            value,
            "zoom",
            CHAT_ZOOM_MIN,
            CHAT_ZOOM_MAX,
        )?),
        None => None,
    };
    Ok(ChatBoundsArgs {
        partition,
        bounds: ChatBounds {
            x,
            y,
            width,
            height,
        },
        visible,
        zoom,
    })
}

/// Valida o objeto estrito de visibilidade do WebView.
pub fn validate_visible_args(value: &Value) -> Result<ChatVisibleArgs, ValidationError> {
    let map = validate_strict_object(value, "visible", &VISIBLE_FIELDS, &VISIBLE_FIELDS)?;
    let partition = validate_chat_partition(map.get("partition").unwrap_or(&Value::Null))?;
    let visible = validate_bool(map.get("visible").unwrap_or(&Value::Null), "visible")?;
    Ok(ChatVisibleArgs { partition, visible })
}

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

fn join_error() -> IpcError {
    IpcError::new(
        IpcErrorCode::InvalidArgument,
        "A operação do Chat foi interrompida antes de terminar. Tente novamente.",
    )
}

/// Executa trabalho que toca no WebView2 fora da thread do handler IPC.
///
/// Comandos síncronos do Tauri rodam na thread principal (handler do WebView2).
/// `Window::add_child`, `show/hide`, `set_position/set_size`, `reload`,
/// `navigate`, `set_zoom` e `emit`/`eval` despacham para o event loop e esperam a
/// thread principal — chamá-los de dentro do handler (que está na própria thread
/// principal, durante um callback do WebView2) trava o loop e congela todos os
/// invokes seguintes. `spawn_blocking` roda a tarefa em thread própria, deixando
/// o event loop livre para processar o despacho e responder os demais IPCs.
pub(crate) async fn run_chat_task<T, F>(task: F) -> Result<T, IpcError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, IpcError> + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(task).await {
        Ok(result) => result,
        Err(_) => {
            logger::warn("chat", "tarefa do Chat interrompida antes de terminar");
            Err(join_error())
        }
    }
}

fn map_webview_error(err: &ChatWebviewError) -> IpcError {
    let message = match err {
        ChatWebviewError::WindowUnavailable => {
            "A janela principal não está disponível para exibir o Chat."
        }
        ChatWebviewError::DataDirUnavailable => {
            "Não foi possível localizar a pasta local de dados do Hub."
        }
        ChatWebviewError::DataDirCreateFailed => {
            "Não foi possível preparar a sessão isolada do Chat."
        }
        ChatWebviewError::CreateFailed(_) => "Não foi possível carregar o Chat.",
        ChatWebviewError::DispatchFailed(_) => "Não foi possível atualizar a área do Chat.",
        ChatWebviewError::NotCreated => "O Chat ainda não foi iniciado.",
        ChatWebviewError::NoBounds => "A área do Chat ainda não foi posicionada.",
    };
    IpcError::new(IpcErrorCode::InvalidArgument, message)
}

fn log_webview_failure(command: &str, partition: Option<ChatPartition>, err: &ChatWebviewError) {
    match partition {
        Some(partition) => logger::warn(
            "chat",
            &format!("{command} falhou ({}): {err}", partition.kind()),
        ),
        None => logger::warn("chat", &format!("{command} falhou: {err}")),
    }
}

/// Cria (ou reaproveita) o WebView isolado da partição. Idempotente: a sessão
/// persistente continua a mesma entre chamadas.
#[tauri::command]
pub async fn chat_webview_ensure(app: AppHandle, partition: Value) -> IpcResponse<ChatWebviewInfo> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("chat:webview-ensure", &error);
        return IpcResponse::fail(error);
    }
    let partition = match validate_chat_partition(&partition) {
        Ok(partition) => partition,
        Err(error) => {
            let mapped: IpcError = error.into();
            rejected("chat:webview-ensure", &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    let app_task = app.clone();
    match run_chat_task(move || {
        let state = app_task.state::<ChatWebviewState>();
        ensure_chat_webview(&app_task, &state, partition).map_err(|err| {
            log_webview_failure("chat:webview-ensure", Some(partition), &err);
            map_webview_error(&err)
        })
    })
    .await
    {
        Ok(info) => IpcResponse::ok(info),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Atualiza posição/tamanho e mostra ou oculta o WebView da partição.
#[tauri::command]
pub async fn chat_webview_set_bounds(app: AppHandle, args: Value) -> IpcResponse<()> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("chat:webview-set-bounds", &error);
        return IpcResponse::fail(error);
    }
    let parsed = match validate_bounds_args(&args) {
        Ok(parsed) => parsed,
        Err(error) => {
            let mapped: IpcError = error.into();
            rejected("chat:webview-set-bounds", &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    let app_task = app.clone();
    match run_chat_task(move || {
        let state = app_task.state::<ChatWebviewState>();
        match set_chat_bounds(
            &app_task,
            &state,
            parsed.partition,
            parsed.bounds,
            parsed.visible,
        ) {
            Ok(()) => {
                if let Some(zoom) = parsed.zoom {
                    apply_chat_zoom(&app_task, parsed.partition, zoom);
                }
                Ok(())
            }
            Err(err) => {
                log_webview_failure("chat:webview-set-bounds", Some(parsed.partition), &err);
                Err(map_webview_error(&err))
            }
        }
    })
    .await
    {
        Ok(()) => IpcResponse::done(),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Aplica o zoom acessível ao WebView da partição (falha é só logada: a
/// geometria já foi aplicada e o Renderer reenvia o zoom na próxima sincronia).
fn apply_chat_zoom(app: &AppHandle, partition: ChatPartition, zoom: f64) {
    let Some(webview) = app.get_webview(partition.webview_label()) else {
        return;
    };
    if webview.set_zoom(zoom).is_err() {
        logger::warn(
            "chat",
            &format!("falha ao aplicar zoom do Chat ({})", partition.kind()),
        );
    }
}

/// Mostra/oculta o WebView sem recriá-lo (troca de aba preserva a sessão).
#[tauri::command]
pub async fn chat_webview_set_visible(app: AppHandle, args: Value) -> IpcResponse<()> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("chat:webview-set-visible", &error);
        return IpcResponse::fail(error);
    }
    let parsed = match validate_visible_args(&args) {
        Ok(parsed) => parsed,
        Err(error) => {
            let mapped: IpcError = error.into();
            rejected("chat:webview-set-visible", &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    let app_task = app.clone();
    match run_chat_task(move || {
        let state = app_task.state::<ChatWebviewState>();
        set_chat_visible(&app_task, &state, parsed.partition, parsed.visible).map_err(|err| {
            log_webview_failure("chat:webview-set-visible", Some(parsed.partition), &err);
            map_webview_error(&err)
        })
    })
    .await
    {
        Ok(()) => IpcResponse::done(),
        Err(error) => IpcResponse::fail(error),
    }
}

/// "Início": navega o guest para a página inicial da partição (`/groups` no
/// Go Live, `web.whatsapp.com` no WhatsApp) sem recriar a sessão.
#[tauri::command]
pub async fn chat_go_home(app: AppHandle, partition: Value) -> IpcResponse<()> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("chat:go-home", &error);
        return IpcResponse::fail(error);
    }
    let partition = match validate_chat_partition(&partition) {
        Ok(partition) => partition,
        Err(error) => {
            let mapped: IpcError = error.into();
            rejected("chat:go-home", &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    let app_task = app.clone();
    match run_chat_task(move || {
        go_home_chat_webview(&app_task, partition).map_err(|err| {
            log_webview_failure("chat:go-home", Some(partition), &err);
            map_webview_error(&err)
        })
    })
    .await
    {
        Ok(()) => IpcResponse::done(),
        Err(error) => IpcResponse::fail(error),
    }
}

/// "Limpar sessão do Chat": apaga cookies/cache/dados locais SOMENTE da
/// partição informada (`data_directory` exclusivo) e volta à página inicial.
#[tauri::command]
pub async fn chat_clear_session(app: AppHandle, partition: Value) -> IpcResponse<()> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("chat:clear-session", &error);
        return IpcResponse::fail(error);
    }
    let partition = match validate_chat_partition(&partition) {
        Ok(partition) => partition,
        Err(error) => {
            let mapped: IpcError = error.into();
            rejected("chat:clear-session", &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    let app_task = app.clone();
    match run_chat_task(move || {
        clear_chat_session(&app_task, partition).map_err(|err| {
            log_webview_failure("chat:clear-session", Some(partition), &err);
            map_webview_error(&err)
        })
    })
    .await
    {
        Ok(()) => IpcResponse::done(),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Informa ao renderer se "Inspecionar elemento"/devtools é permitido neste
/// build (não empacotado + `KOLND_HUB_LOG_LEVEL=debug`).
#[tauri::command]
pub fn chat_inspect_allowed(app: AppHandle) -> IpcResponse<bool> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("chat:inspect-allowed", &error);
        return IpcResponse::fail(error);
    }
    IpcResponse::ok(inspect_element_allowed())
}

/// Abre o inspetor do WebView da partição somente quando a política de debug
/// permite; em build empacotado/dev sem variável retorna `NotAllowed`.
#[tauri::command]
pub async fn chat_open_devtools(app: AppHandle, partition: Value) -> IpcResponse<()> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("chat:open-devtools", &error);
        return IpcResponse::fail(error);
    }
    let partition = match validate_chat_partition(&partition) {
        Ok(partition) => partition,
        Err(error) => {
            let mapped: IpcError = error.into();
            rejected("chat:open-devtools", &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    if !inspect_element_allowed() {
        let error = IpcError::new(
            IpcErrorCode::NotAllowed,
            "Inspeção disponível apenas em build de desenvolvimento com KOLND_HUB_LOG_LEVEL=debug.",
        );
        rejected("chat:open-devtools", &error);
        return IpcResponse::fail(error);
    }
    let app_task = app.clone();
    match run_chat_task(move || open_chat_devtools(&app_task, partition)).await {
        Ok(()) => IpcResponse::done(),
        Err(error) => IpcResponse::fail(error),
    }
}

#[cfg(debug_assertions)]
fn open_chat_devtools(app: &AppHandle, partition: ChatPartition) -> Result<(), IpcError> {
    let Some(webview) = app.get_webview(partition.webview_label()) else {
        let error = IpcError::new(
            IpcErrorCode::InvalidArgument,
            "O Chat ainda não foi iniciado.",
        );
        rejected("chat:open-devtools", &error);
        return Err(error);
    };
    webview.open_devtools();
    logger::info("chat", &format!("inspeção aberta ({})", partition.kind()));
    Ok(())
}

#[cfg(not(debug_assertions))]
fn open_chat_devtools(_app: &AppHandle, _partition: ChatPartition) -> Result<(), IpcError> {
    let error = IpcError::new(
        IpcErrorCode::NotAllowed,
        "Inspeção indisponível em build empacotado.",
    );
    rejected("chat:open-devtools", &error);
    Err(error)
}

// Testes co-localizados (validação dos argumentos e mapeamento de erro).
#[cfg(test)]
#[path = "chat.test.rs"]
mod tests;

// Testes de acessibilidade (Task 21): zoom opcional do guest no contrato de
// geometria, sem arquivo de teste extra (escopo da task restrito a este arquivo
// no backend).
#[cfg(test)]
mod accessibility_tests {
    use super::*;
    use serde_json::json;

    fn bounds_with_zoom(zoom: serde_json::Value) -> serde_json::Value {
        json!({
            "partition": "persist:golive",
            "x": 0,
            "y": 0,
            "width": 320,
            "height": 240,
            "visible": true,
            "zoom": zoom
        })
    }

    #[test]
    fn validate_bounds_args_aceita_zoom_opcional_na_faixa() {
        let without = validate_bounds_args(&json!({
            "partition": "persist:golive",
            "x": 0,
            "y": 0,
            "width": 320,
            "height": 240,
            "visible": true
        }))
        .unwrap();
        assert_eq!(without.zoom, None);

        for zoom in [CHAT_ZOOM_MIN, 0.7, 1.0, 1.1, CHAT_ZOOM_MAX] {
            let parsed = validate_bounds_args(&bounds_with_zoom(json!(zoom))).unwrap();
            assert_eq!(parsed.zoom, Some(zoom));
        }
    }

    #[test]
    fn validate_bounds_args_rejeita_zoom_fora_da_faixa_ou_tipo_invalido() {
        for zoom in [
            json!(0.49),
            json!(2.01),
            json!(0.0),
            json!(-1),
            json!("1.0"),
            json!(true),
            json!(null),
        ] {
            let error = validate_bounds_args(&bounds_with_zoom(zoom.clone())).unwrap_err();
            assert_eq!(error.field, "zoom");
            if let Some(raw) = zoom.as_str() {
                assert!(!error.message.contains(raw));
            }
        }
    }
}
