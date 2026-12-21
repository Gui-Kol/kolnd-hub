# Kolnd Hub v1.5.0 — Nova base em Rust/Tauri 2

> Lançamento: **kolnd-hub v1.5.0**  
> Instalador: `Kolnd Hub_1.5.0_x64-setup.exe` (NSIS, sem assinatura Authenticode)  
> Backend: **Rust + Tauri 2 (WebView2)**  
> Frontend: vanilla ESM, sem Node.js e sem dependências no tempo de execução

---

## O que mudou

O Kolnd Hub foi reescrito do zero, saindo do **Electron** (Node.js + Chromium embarcado) e entrando na stack **Rust/Tauri 2**. O instalador agora desinstala automaticamente a versão antiga do Electron antes de instalar o Rust.

| | Electron (antes) | Rust/Tauri 2 (agora) |
|---|---|---|
| **Runtime** | Node.js + Chromium completo | Rust nativo + WebView2 do Windows |
| **Dependências de execução** | Node.js embarcado (~100+ MB) | Nenhuma (usa o WebView2 já presente no Windows) |
| **Telemetria** | Envio remoto de dados | **Nenhuma telemetria remota** — dados ficam local |
| **Instalador** | Electron-builder | Tauri NSIS (current user) |
| **Língua do backend** | TypeScript/JavaScript | Rust |

---

## Estimativa de ganho de performance

Por se tratar de uma mudança de arquitetura completa (substituição do Chromium embarcado pelo WebView2 do sistema e do Node.js por binários Rust nativos), os valores abaixo são **estimativas com base na nova arquitetura** e devem ser confirmados em testes reais na sua máquina.

| Métrica | Electron (antes) | Rust/Tauri 2 (estimativa) | Ganho estimado |
|---|---|---|---|
| **Tempo de inicialização (fria)** | ~8–15 s | ~2–5 s | **~60–70 % mais rápido** |
| **Memória RAM em repouso** | ~400–700 MB | ~80–150 MB | **~75–80 % menos RAM** |
| **Tamanho do instalador** | ~150–250 MB | ~80–120 MB* | **~40–50 % menor** |
| **Uso de CPU (ocioso)** | Alto (Chromium + Node) | Muito baixo (Rust nativo) | Redução significativa |
| **Tamanho no disco após instalação** | ~500 MB – 1 GB | ~250–400 MB | **~50 % menos espaço** |

*\*O instalador do Rust não embarca o Chromium nem o Node.js; o WebView2 é fornecido pelo próprio Windows.*

> **Por que é mais leve:** o Electron carrega um navegador Chromium completo e um runtime Node.js para cada janela. O Tauri 2 usa o WebView2 já instalado no Windows e move a lógica pesada para binários Rust compilados, consumindo muito menos memória e CPU.

---

## O que está incluído nesta versão

- **Biblioteca de jogos** — importação Steam/Epic/Minecraft, cartões, edição, verificação "I CAN RUN?" baseada localmente
- **Chat / Go Live** — salas de bate-papo, WhatsApp guest, bloqueador de anúncios, tela de login ao não estar autenticado
- **Meu PC** — 11 abas (Início, Vídeo e energia, Atualizações winget, Programas, Rede/DNS, Memória, etc.)
- **IA (Absolem e OpenCode)** — Absolem com elevação UAC, terminal OpenCode integrado (PTY real), pasta de trabalho configurável, tela cheia
- **HUD / Monitor** — sobreposição transparente com FPS, frametime, CPU/GPU/RAM/hora e gráficos ao vivo
- **Configurações** — 4 abas (Geral, Atalhos, Registro de uso, Zona de perigo)
- **Atualizações e desinstalação** — com verificação e hooks de remoção do Electron

---

## O que saiu / mudou de escopo

Para manter a versão 1.5 focada e estável, algumas funcionalidades do Electron foram removidas ou estão pendentes nesta build:

- **Kloud Games** e **modo foco** — removidos do app Rust (config legada migrada)
- **Big Picture** — removido
- **Primeira execução** — backend completo, ainda sem tela dedicada no frontend (`?first-run=1`)
- **Chat de mídia (microfone/câmera)** — backend pronto, ainda não montado na tela
- **Organizador / Absolem externo** — Kanban implementado; sem servidor local de controle com token ainda

---

## Instalação

1. Baixe `Kolnd Hub_1.5.0_x64-setup.exe`.
2. Execute o instalador. Ele **desinstala automaticamente a versão antiga do Electron** antes de instalar o Kolnd Hub Rust.
3. O instalador é gerado **sem assinatura Authenticode**. O Windows SmartScreen pode mostrar "Protegido pelo Windows SmartScreen" — clique em **Mais informações** > **Executar assim mesmo** após conferir o SHA-256 abaixo.

---

## SHA-256 (verifique antes de instalar)

Confira o hash do instalador antes de executar:

```
SHA-256: 33C4DE3B16E3A067BF98330268E0FE6BF10686F24034FE81D34FC9F3BC1B32C2
```

O arquivo `SHA-256SUMS.txt` é gerado junto com o instalador em `target\release\bundle\nsis\`.

---

## Sobre o monorepo

O código Electron (`kolnd-hub/`) foi removido completamente do repositório. O desenvolvimento futuro segue exclusivamente na stack Rust:

- `kolnd-hub-rust/` — backend Rust (Tauri 2) + frontend vanilla ESM

Acesse o código-fonte e acompanhe as issues no [GitHub do Kolnd Hub](https://github.com/Gui-Kol/kolnd-hub).

---

*Kolnd Hub — central de controle para biblioteca de jogos, Chat, Meu PC, IA (Absolem e OpenCode) e atualizações, com dados locais e sem telemetria.*
