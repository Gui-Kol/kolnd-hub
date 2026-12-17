//! Cliente HTTP mínimo via WinHTTP (sem dependências externas).
//!
//! O Hub só precisa de dois GETs HTTPS no GitHub: a consulta JSON da release e
//! o download do instalador com streaming. Usar WinHTTP (biblioteca nativa do
//! Windows) evita puxar `reqwest`/TLS/`tokio` para o build e aproveita o
//! repositório de certificados do sistema; nenhuma conexão é feita senão pelos
//! chamadores de `get_text`/`open_download`.
//!
//! Redirecionamentos são manuais (`WINHTTP_OPTION_REDIRECT_POLICY_NEVER`):
//! cada `Location` é resolvido, validado pela allowlist do GitHub e limitado a
//! `max_redirects` saltos — uma resposta/MITM não consegue levar o download
//! para outro host.

#![allow(dead_code)]

use crate::updates::release::{
    is_allowed_release_download_url, parse_https_url, resolve_redirect_url,
};
use std::io::{self, Read};

const USER_AGENT: &str = "Kolnd-Hub-Updater";
const ERROR_WINHTTP_TIMEOUT: u32 = 12_002;

/// Resposta textual de um GET (status HTTP + corpo UTF-8 lossy).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpResponse {
    pub status: u16,
    pub body: String,
}

/// Leitura em streaming de um download HTTPS em andamento.
pub struct DownloadResponse {
    pub reader: WinHttpReader,
    pub content_length: Option<u64>,
}

/// Lê o corpo da resposta HTTP com `WinHttpReadData` (implementa `Read`).
pub struct WinHttpReader {
    // Ordem de drop: request antes de connect/sessão (quando não houver
    // implícito nulo, mantém a hierarquia de handles do WinHTTP).
    #[cfg(windows)]
    handles: platform::RequestHandles,
    #[cfg(not(windows))]
    _private: (),
    done: bool,
}

impl Read for WinHttpReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.done || buf.is_empty() {
            return Ok(0);
        }
        #[cfg(windows)]
        {
            let mut read: u32 = 0;
            let length = buf.len().min(u32::MAX as usize) as u32;
            let ok = platform::read_data(self.handles.request_raw(), buf, length, &mut read);
            if !ok {
                return Err(io::Error::last_os_error());
            }
            if read == 0 {
                self.done = true;
            }
            Ok(read as usize)
        }
        #[cfg(not(windows))]
        {
            Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "WinHTTP indisponível fora do Windows",
            ))
        }
    }
}

fn read_error_message(error: &io::Error, timeout_message: &str, network_message: &str) -> String {
    if error.raw_os_error() == Some(ERROR_WINHTTP_TIMEOUT as i32) {
        timeout_message.to_owned()
    } else {
        network_message.to_owned()
    }
}

/// Executa um GET HTTPS e devolve status + corpo (limitado a `max_bytes`).
/// `headers` são cabeçalhos extras no formato `Nome: valor\r\n...`.
pub fn get_text(
    url: &str,
    headers: Option<&str>,
    max_bytes: usize,
    timeout_ms: u32,
) -> Result<HttpResponse, String> {
    let Some(_parsed) = parse_https_url(url) else {
        return Err("Endereço de atualização inválido.".to_owned());
    };
    #[cfg(not(windows))]
    {
        let _ = (headers, max_bytes, timeout_ms);
        Err("Não foi possível consultar o GitHub agora.".to_owned())
    }
    #[cfg(windows)]
    {
        let raw = platform::send_get(url, headers, timeout_ms, false)?;
        let status = raw.status;
        let mut reader = WinHttpReader {
            handles: raw.handles,
            done: false,
        };
        let mut body = Vec::new();
        let mut chunk = [0u8; 8192];
        loop {
            match reader.read(&mut chunk) {
                Ok(0) => break,
                Ok(read) => {
                    if body.len() + read > max_bytes {
                        return Err("Resposta do GitHub grande demais.".to_owned());
                    }
                    body.extend_from_slice(&chunk[..read]);
                }
                Err(error) => {
                    return Err(read_error_message(
                        &error,
                        "Tempo esgotado ao consultar o GitHub.",
                        "Falha de rede ao consultar o GitHub.",
                    ));
                }
            }
        }
        Ok(HttpResponse {
            status,
            body: String::from_utf8_lossy(&body).into_owned(),
        })
    }
}

/// Abre um GET de download do instalador seguindo até `max_redirects`
/// redirecionamentos, sempre dentro da allowlist do GitHub.
pub fn open_download(
    url: &str,
    max_redirects: u8,
    timeout_ms: u32,
) -> Result<DownloadResponse, String> {
    let mut current = url.to_owned();
    if !is_allowed_release_download_url(&current) {
        return Err("O download saiu do GitHub e foi bloqueado.".to_owned());
    }
    #[cfg(not(windows))]
    {
        let _ = (max_redirects, timeout_ms);
        Err("Não foi possível baixar o instalador agora.".to_owned())
    }
    #[cfg(windows)]
    {
        let mut redirects_left = max_redirects;
        loop {
            if !is_allowed_release_download_url(&current) {
                return Err("O download saiu do GitHub e foi bloqueado.".to_owned());
            }
            let raw = platform::send_get(&current, None, timeout_ms, true)?;
            let status = raw.status;
            if (300..400).contains(&status) {
                let location = platform::query_header(raw.handles.request_raw(), "Location")
                    .ok_or_else(|| {
                        "Redirecionamento inválido ao baixar o instalador.".to_owned()
                    })?;
                drop(raw);
                if redirects_left == 0 {
                    return Err("Muitos redirecionamentos ao baixar o instalador.".to_owned());
                }
                let next = resolve_redirect_url(&current, &location).ok_or_else(|| {
                    "Redirecionamento inválido ao baixar o instalador.".to_owned()
                })?;
                if !is_allowed_release_download_url(&next) {
                    return Err("O download saiu do GitHub e foi bloqueado.".to_owned());
                }
                current = next;
                redirects_left -= 1;
                continue;
            }
            if status != 200 {
                return Err(format!(
                    "GitHub respondeu HTTP {status} ao baixar o instalador."
                ));
            }
            let content_length =
                platform::query_header(raw.handles.request_raw(), "Content-Length")
                    .and_then(|value| value.trim().parse::<u64>().ok())
                    .filter(|value| *value > 0);
            return Ok(DownloadResponse {
                reader: WinHttpReader {
                    handles: raw.handles,
                    done: false,
                },
                content_length,
            });
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::{parse_https_url, USER_AGENT};
    use std::ffi::c_void;
    use std::io;
    use std::ptr;

    type WinHandle = *mut c_void;

    const WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY: u32 = 4;
    const WINHTTP_FLAG_SECURE: u32 = 0x0080_0000;
    const WINHTTP_OPTION_REDIRECT_POLICY: u32 = 88;
    const WINHTTP_OPTION_REDIRECT_POLICY_NEVER: u32 = 0;
    const WINHTTP_QUERY_STATUS_CODE: u32 = 19;
    const WINHTTP_QUERY_CUSTOM: u32 = 65535;
    const WINHTTP_QUERY_FLAG_NUMBER: u32 = 0x2000_0000;
    const INTERNET_DEFAULT_HTTPS_PORT: u16 = 443;
    const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
    use super::ERROR_WINHTTP_TIMEOUT;

    #[link(name = "winhttp")]
    unsafe extern "system" {
        fn WinHttpOpen(
            agent: *const u16,
            access_type: u32,
            proxy_name: *const u16,
            proxy_bypass: *const u16,
            flags: u32,
        ) -> WinHandle;
        fn WinHttpConnect(
            session: WinHandle,
            server_name: *const u16,
            server_port: u16,
            reserved: u32,
        ) -> WinHandle;
        fn WinHttpOpenRequest(
            connect: WinHandle,
            verb: *const u16,
            object_name: *const u16,
            version: *const u16,
            referrer: *const u16,
            accept_types: *const *const u16,
            flags: u32,
        ) -> WinHandle;
        fn WinHttpSetOption(
            handle: WinHandle,
            option: u32,
            buffer: *const c_void,
            buffer_length: u32,
        ) -> i32;
        fn WinHttpSetTimeouts(
            handle: WinHandle,
            resolve_timeout: i32,
            connect_timeout: i32,
            send_timeout: i32,
            receive_timeout: i32,
        ) -> i32;
        fn WinHttpSendRequest(
            request: WinHandle,
            headers: *const u16,
            headers_length: u32,
            optional: *const c_void,
            optional_length: u32,
            total_length: u32,
            context: usize,
        ) -> i32;
        fn WinHttpReceiveResponse(request: WinHandle, reserved: *mut c_void) -> i32;
        fn WinHttpQueryHeaders(
            request: WinHandle,
            info_level: u32,
            name: *const u16,
            buffer: *mut c_void,
            buffer_length: *mut u32,
            index: *mut u32,
        ) -> i32;
        fn WinHttpReadData(
            request: WinHandle,
            buffer: *mut c_void,
            bytes_to_read: u32,
            bytes_read: *mut u32,
        ) -> i32;
        fn WinHttpCloseHandle(handle: WinHandle) -> i32;
    }

    fn last_error_code() -> u32 {
        io::Error::last_os_error().raw_os_error().unwrap_or(0) as u32
    }

    fn failure_message(error_code: u32) -> String {
        if error_code == ERROR_WINHTTP_TIMEOUT {
            "Tempo esgotado ao consultar o GitHub.".to_owned()
        } else {
            "Não foi possível conectar ao GitHub.".to_owned()
        }
    }

    fn to_wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    struct Handle(WinHandle);

    impl Handle {
        fn from_raw(raw: WinHandle, error_code: u32) -> Result<Self, String> {
            if raw.is_null() {
                Err(failure_message(error_code))
            } else {
                Ok(Self(raw))
            }
        }
    }

    impl Drop for Handle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: o handle veio de uma API WinHTTP e é fechado uma única vez.
                unsafe {
                    WinHttpCloseHandle(self.0);
                }
            }
        }
    }

    /// Handles de uma requisição; a ordem de drop fecha filho antes do pai.
    pub(super) struct RequestHandles {
        request: Handle,
        _connect: Handle,
        _session: Handle,
    }

    impl RequestHandles {
        pub(super) fn request_raw(&self) -> WinHandle {
            self.request.0
        }
    }

    pub(super) struct RawResponse {
        pub(super) handles: RequestHandles,
        pub(super) status: u16,
    }

    pub(super) fn send_get(
        url: &str,
        extra_headers: Option<&str>,
        timeout_ms: u32,
        _download: bool,
    ) -> Result<RawResponse, String> {
        let parsed =
            parse_https_url(url).ok_or_else(|| "Endereço de atualização inválido.".to_owned())?;
        let agent = to_wide(USER_AGENT);
        // SAFETY: strings terminam em NUL e ficam vivas durante as chamadas.
        let session_raw = unsafe {
            WinHttpOpen(
                agent.as_ptr(),
                WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                ptr::null(),
                ptr::null(),
                0,
            )
        };
        let session = Handle::from_raw(session_raw, last_error_code())?;
        let timeout = i32::try_from(timeout_ms).unwrap_or(i32::MAX);
        // SAFETY: handle válido da sessão recém-criada.
        if unsafe { WinHttpSetTimeouts(session.0, timeout, timeout, timeout, timeout) } == 0 {
            return Err(failure_message(last_error_code()));
        }

        let host = to_wide(&parsed.host);
        // SAFETY: host termina em NUL e o handle de sessão está vivo.
        let connect_raw = unsafe { WinHttpConnect(session.0, host.as_ptr(), parsed.port, 0) };
        let connect = Handle::from_raw(connect_raw, last_error_code())?;

        let verb = to_wide("GET");
        let object = to_wide(&parsed.path_and_query);
        // SAFETY: verb/objeto terminam em NUL; `connect` permanece vivo.
        let request_raw = unsafe {
            WinHttpOpenRequest(
                connect.0,
                verb.as_ptr(),
                object.as_ptr(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                WINHTTP_FLAG_SECURE,
            )
        };
        let request = Handle::from_raw(request_raw, last_error_code())?;

        // Redirecionamentos são tratados manualmente para aplicar a allowlist.
        let policy: u32 = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
        // SAFETY: option aponta para u32 vivo durante a chamada.
        let redirect_ok = unsafe {
            WinHttpSetOption(
                request.0,
                WINHTTP_OPTION_REDIRECT_POLICY,
                (&policy as *const u32).cast::<c_void>(),
                std::mem::size_of::<u32>() as u32,
            )
        };
        if redirect_ok == 0 {
            return Err(failure_message(last_error_code()));
        }

        let headers_wide = extra_headers.map(to_wide);
        let (headers_ptr, headers_len) = match &headers_wide {
            Some(headers) => (headers.as_ptr(), u32::MAX),
            None => (ptr::null(), 0u32),
        };
        // SAFETY: cabeçalhos (se houver) terminam em NUL; GET sem corpo.
        let sent = unsafe {
            WinHttpSendRequest(request.0, headers_ptr, headers_len, ptr::null(), 0, 0, 0)
        };
        if sent == 0 {
            return Err(failure_message(last_error_code()));
        }
        // SAFETY: requisição válida e viva.
        if unsafe { WinHttpReceiveResponse(request.0, ptr::null_mut()) } == 0 {
            return Err(failure_message(last_error_code()));
        }

        let mut status: u32 = 0;
        let mut status_len = std::mem::size_of::<u32>() as u32;
        // SAFETY: buffer aponta para u32 vivo; `WINHTTP_QUERY_FLAG_NUMBER` pede número.
        let queried = unsafe {
            WinHttpQueryHeaders(
                request.0,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                ptr::null(),
                (&mut status as *mut u32).cast::<c_void>(),
                &mut status_len,
                ptr::null_mut(),
            )
        };
        if queried == 0 {
            return Err(failure_message(last_error_code()));
        }

        Ok(RawResponse {
            handles: RequestHandles {
                request,
                _connect: connect,
                _session: session,
            },
            status: u16::try_from(status).unwrap_or(0),
        })
    }

    pub(super) fn query_header(request: WinHandle, name: &str) -> Option<String> {
        let name_wide = to_wide(name);
        let mut buffer: Vec<u16> = vec![0; 512];
        loop {
            let mut length = (buffer.len() * std::mem::size_of::<u16>()) as u32;
            // SAFETY: nome termina em NUL; buffer e tamanho são coerentes.
            let ok = unsafe {
                WinHttpQueryHeaders(
                    request,
                    WINHTTP_QUERY_CUSTOM,
                    name_wide.as_ptr(),
                    buffer.as_mut_ptr().cast::<c_void>(),
                    &mut length,
                    ptr::null_mut(),
                )
            };
            if ok != 0 {
                let units = (length as usize / std::mem::size_of::<u16>()).min(buffer.len());
                let trimmed: Vec<u16> = buffer[..units]
                    .iter()
                    .copied()
                    .take_while(|unit| *unit != 0)
                    .collect();
                return Some(String::from_utf16_lossy(&trimmed));
            }
            let error = last_error_code();
            if error == ERROR_INSUFFICIENT_BUFFER {
                let needed_units = (length as usize / std::mem::size_of::<u16>()).max(1) + 1;
                if needed_units > 16_384 {
                    return None;
                }
                buffer.resize(needed_units, 0);
                continue;
            }
            return None;
        }
    }

    pub(super) fn read_data(
        request: WinHandle,
        buffer: &mut [u8],
        length: u32,
        read: &mut u32,
    ) -> bool {
        // SAFETY: buffer tem `length` bytes e `read` aponta para u32 vivo.
        let ok =
            unsafe { WinHttpReadData(request, buffer.as_mut_ptr().cast::<c_void>(), length, read) };
        ok != 0
    }
}

#[cfg(test)]
#[path = "http.test.rs"]
mod tests;
