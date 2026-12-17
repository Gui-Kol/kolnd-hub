//! Classificação de erros de carga do Chat (Task 20).
//!
//! Espelha o `describeChatLoadError` do Electron: traduz o código/descrição de
//! falha de navegação em um estado acionável em pt-BR (offline, DNS, timeout,
//! recusa, certificado, bloqueio — além de unknown/aborted), com `retryable`
//! indicando se repetir a mesma navegação pode resolver. Mensagens nunca
//! incluem URL, host ou descrição crua do Chromium.
//!
//! Também concentra o payload de erro enviado ao renderer (evento
//! `chat:load-error`/snapshot) e as constantes da recarga controlada
//! (timeout de 45 s, intervalo de 1,5 s e no máximo duas recargas automáticas).
//!
//! Sem telemetria: nada sai da máquina.

#![allow(dead_code)]

use super::origin::ChatPartition;
use serde::{Deserialize, Serialize};

/// Tempo máximo de uma navegação; generoso para rede lenta, mas finito.
pub const CHAT_LOAD_TIMEOUT_MS: u64 = 45_000;
/// Intervalo entre as duas recargas automáticas de uma falha repetível.
pub const CHAT_AUTO_RETRY_DELAY_MS: u64 = 1_500;
/// Teto rígido de recargas automáticas: nunca vira loop.
pub const CHAT_MAX_AUTO_RETRIES: u32 = 2;

/// Título exibido na tela de erro de carga.
pub const CHAT_LOAD_ERROR_TITLE: &str = "Não foi possível abrir o Chat";
/// Título exibido quando o guest é encerrado inesperadamente (crash).
pub const CHAT_CRASH_TITLE: &str = "O Chat parou de responder";

/// Classificação da falha de carga (mesmos nomes do Electron).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatErrorReason {
    Offline,
    Dns,
    Timeout,
    Refused,
    Cert,
    Blocked,
    Unknown,
    Aborted,
    Crash,
}

/// Natureza da falha exibida na tela de erro.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChatFailureKind {
    /// Falha de navegação/carga da página (permite tentar novamente).
    Load,
    /// Processo do guest encerrado/travado (reiniciar recria o WebView).
    Crash,
}

/// Falha de carga traduzida para a UI.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatLoadError {
    pub reason: ChatErrorReason,
    /// Mensagem curta e acionável em pt-BR (nunca inclui a URL).
    pub message: String,
    /// `false` quando repetir a mesma navegação não tem chance de resolver.
    pub retryable: bool,
}

/// Payload de erro enviado ao renderer (evento `chat:load-error` e snapshot).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatErrorPayload {
    /// Partição exata (`persist:golive`/`persist:whatsapp`).
    pub partition: String,
    pub kind: ChatFailureKind,
    pub reason: ChatErrorReason,
    pub title: String,
    pub message: String,
    pub retryable: bool,
    /// Recargas automáticas já gastas nesta tentativa (0..=2).
    pub retries: u32,
}

/// Rótulo do site usado nas mensagens em pt-BR.
pub const fn partition_site_label(partition: ChatPartition) -> &'static str {
    match partition {
        ChatPartition::GoLive => "Go Live",
        ChatPartition::WhatsApp => "WhatsApp Web",
    }
}

fn error_with_site(
    reason: ChatErrorReason,
    template: &str,
    retryable: bool,
    site: &str,
) -> ChatLoadError {
    let message = if site == "Go Live" {
        template.to_owned()
    } else {
        template.replace("Go Live", site)
    };
    ChatLoadError {
        reason,
        message,
        retryable,
    }
}

/// Traduz uma falha de navegação (`errorCode`/`errorDescription`/`isMainFrame`)
/// em um estado visível e acionável. Só a página principal interessa para a
/// tela de erro: falha de iframe/recurso (`is_main_frame: false`) não cobre o
/// Chat. O código é a fonte primária; a descrição cobre códigos que o
/// Chromium mudou de nome/valor entre versões. Códigos fora da tabela caem em
/// `unknown`.
pub fn describe_chat_load_error(
    error_code: i32,
    error_description: &str,
    is_main_frame: bool,
    site: &str,
) -> ChatLoadError {
    if !is_main_frame {
        return ChatLoadError {
            reason: ChatErrorReason::Aborted,
            message: "Um recurso da página não carregou; o Chat continua disponível.".to_owned(),
            retryable: false,
        };
    }

    match error_code {
        -106 => {
            return error_with_site(
                ChatErrorReason::Offline,
                "Você está sem conexão. Verifique sua rede e tente novamente.",
                true,
                site,
            )
        }
        -105 => {
            return error_with_site(
                ChatErrorReason::Dns,
                "Não foi possível encontrar o Go Live. Verifique sua conexão ou o DNS e tente novamente.",
                true,
                site,
            )
        }
        -118 | -7 => {
            return error_with_site(
                ChatErrorReason::Timeout,
                "O Go Live demorou para responder. Verifique sua conexão e tente novamente.",
                true,
                site,
            )
        }
        -102 => {
            return error_with_site(
                ChatErrorReason::Refused,
                "O servidor do Go Live recusou a conexão. Tente novamente em instantes.",
                true,
                site,
            )
        }
        -200 | -201 | -202 | -207 => {
            return error_with_site(
                ChatErrorReason::Cert,
                "Não foi possível validar o certificado de segurança do Go Live. Verifique a data e a hora do Windows ou abra no navegador.",
                false,
                site,
            )
        }
        -3 => {
            return error_with_site(
                ChatErrorReason::Aborted,
                "O carregamento anterior foi cancelado.",
                false,
                site,
            )
        }
        -20 => {
            return error_with_site(
                ChatErrorReason::Blocked,
                "O acesso ao Go Live foi bloqueado (extensão, antivírus ou política da rede). Tente novamente ou abra no navegador.",
                false,
                site,
            )
        }
        _ => {}
    }

    // Fallback por nome: o Chromium pode devolver um código novo para a mesma
    // família de falha. A descrição nunca aparece na mensagem ao usuário.
    let description = error_description.to_ascii_uppercase();
    if description.contains("ERR_INTERNET_DISCONNECTED") {
        return error_with_site(
            ChatErrorReason::Offline,
            "Você está sem conexão. Verifique sua rede e tente novamente.",
            true,
            site,
        );
    }
    if description.contains("ERR_NAME_NOT_RESOLVED") {
        return error_with_site(
            ChatErrorReason::Dns,
            "Não foi possível encontrar o Go Live. Verifique sua conexão ou o DNS e tente novamente.",
            true,
            site,
        );
    }
    if description.contains("ERR_") {
        if description.contains("TIMED_OUT") {
            return error_with_site(
                ChatErrorReason::Timeout,
                "O Go Live demorou para responder. Verifique sua conexão e tente novamente.",
                true,
                site,
            );
        }
        if description.contains("CONNECTION_REFUSED") {
            return error_with_site(
                ChatErrorReason::Refused,
                "O servidor do Go Live recusou a conexão. Tente novamente em instantes.",
                true,
                site,
            );
        }
        if description.contains("CERT_") {
            return error_with_site(
                ChatErrorReason::Cert,
                "Não foi possível validar o certificado de segurança do Go Live. Verifique a data e a hora do Windows ou abra no navegador.",
                false,
                site,
            );
        }
        if description.contains("BLOCKED_BY_CLIENT") {
            return error_with_site(
                ChatErrorReason::Blocked,
                "O acesso ao Go Live foi bloqueado (extensão, antivírus ou política da rede). Tente novamente ou abra no navegador.",
                false,
                site,
            );
        }
        if description.contains("ABORTED") {
            return error_with_site(
                ChatErrorReason::Aborted,
                "O carregamento anterior foi cancelado.",
                false,
                site,
            );
        }
    }

    error_with_site(
        ChatErrorReason::Unknown,
        "Não foi possível carregar o Go Live. Verifique sua conexão e tente novamente.",
        true,
        site,
    )
}

/// Classificação já com o rótulo do site da partição.
pub fn describe_chat_load_error_for(
    partition: ChatPartition,
    error_code: i32,
    error_description: &str,
    is_main_frame: bool,
) -> ChatLoadError {
    describe_chat_load_error(
        error_code,
        error_description,
        is_main_frame,
        partition_site_label(partition),
    )
}

/// Falha de timeout de 45 s de uma navegação (mesma classificação `timeout`).
pub fn chat_page_timeout_error(partition: ChatPartition) -> ChatLoadError {
    describe_chat_load_error_for(partition, -118, "ERR_CONNECTION_TIMED_OUT", true)
}

/// Falha genérica de página principal (ex.: navegação terminou numa página de
/// erro fora da origem permitida). Repetível, mesma mensagem do Electron.
pub fn chat_unknown_load_error(partition: ChatPartition) -> ChatLoadError {
    describe_chat_load_error_for(partition, -999, "ERR_DESCONHECIDO", true)
}

/// Payload para a tela de erro de carga, preservando o contador de recargas.
pub fn chat_load_error_payload(
    partition: ChatPartition,
    error: &ChatLoadError,
    retries: u32,
) -> ChatErrorPayload {
    ChatErrorPayload {
        partition: partition.id().to_owned(),
        kind: ChatFailureKind::Load,
        reason: error.reason,
        title: CHAT_LOAD_ERROR_TITLE.to_owned(),
        message: error.message.clone(),
        retryable: error.retryable,
        retries: retries.min(CHAT_MAX_AUTO_RETRIES),
    }
}

/// Payload de crash/travamento: recriar o guest na mesma partição é a única
/// recuperação ("Reiniciar Chat").
pub fn chat_crash_payload(partition: ChatPartition) -> ChatErrorPayload {
    let site = partition_site_label(partition);
    ChatErrorPayload {
        partition: partition.id().to_owned(),
        kind: ChatFailureKind::Crash,
        reason: ChatErrorReason::Crash,
        title: CHAT_CRASH_TITLE.to_owned(),
        message: format!(
            "A página do {site} foi encerrada inesperadamente. Reinicie o Chat para voltar a usar a sala."
        ),
        retryable: false,
        retries: 0,
    }
}

// Testes co-localizados (classificação, mensagens pt-BR e payloads).
#[cfg(test)]
#[path = "errors.test.rs"]
mod tests;
