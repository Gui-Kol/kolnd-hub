//! Rede e DNS da aba "Rede/DNS" (Meu PC).
//!
//! Equivale aos módulos `redeDns.ts` (main) e `shared/redeDns.ts` do Electron:
//! - leitura de adaptadores/rotas sem UAC (`Get-DnsClientServerAddress` /
//!   `Get-NetRoute` via PowerShell assíncrono, sem shell);
//! - teste de Internet com TCP puro em IPs neutros (`1.1.1.1`, `8.8.8.8`);
//! - teste de DNS só em domínios neutros (`example.com`, `cloudflare.com`,
//!   `wikipedia.org`);
//! - aplicar/desfazer com UM UAC (`Start-Process -Verb RunAs -Wait -PassThru`
//!   com `-EncodedCommand` UTF-16LE); índice e IPs são validados antes do script;
//! - backup do DNS anterior vai para arquivo local antes de qualquer alteração;
//!   falha na elevação limpa o backup;
//! - adaptador virtual (ZeroTier/Hyper-V/VPN/loopback) nunca recebe DNS;
//! - nenhum domínio consultado pelo usuário é logado — só métricas agregadas.
//!
//! Nenhuma telemetria: o estado do backup fica em
//! `%APPDATA%\kolnd-hub\system\rede-dns.json`, fora do `ConfigStore`.

#![allow(dead_code)]

pub mod ipc;
// Nome exigido pelo escopo (`rede_dns/rede_dns.rs`); o aviso de módulo
// homônimo ao pai é intencional.
#[allow(clippy::module_inception)]
pub mod rede_dns;
