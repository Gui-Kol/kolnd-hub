# Kolnd Hub v1.4.0

Esta versão traz o **menu Saúde** reunindo as ferramentas de manutenção do PC, a **aba Programas** para desinstalação em lote, o **WhatsApp Web** no Chat, o **I CAN RUN?** na Biblioteca e o **Kloud Games abrindo o Big Picture do Hub por padrão**.

---

## Destaques

### Menu Saúde

Rede e DNS, Benchmark, Atualizações, Memória e Limpeza deixam de ser abas soltas e viram **seções do menu Saúde**, ao lado de Visão geral, Discos e Integridade do Windows.

- **Visão geral**: agrega discos, integridade do Windows, memória, temperaturas e atualizações pendentes em um único status.
- **Discos**: mostra saúde, tipo, desgaste, horas ligado, temperatura, erros e espaço livre, com *Detalhes com administrador* para SMART.
- **Integridade do Windows**: roda DISM + SFC com um único UAC e progresso em tempo real.

### Programas (Meu PC)

- Lista apps desktop do registro Uninstall (HKLM/HKCU, 32 e 64 bits) com busca, filtro e seleção em lote.
- Desinstalação sequencial com progresso X de Y e resultado por item.
- MSI elevado e EXE com opção **Executar como administrador**.
- Seção **Resíduos** remove só caches/configurações marcadas e confirmadas, dentro da allowlist.

### WhatsApp Web no Chat

- Segundo guest oficial (`https://web.whatsapp.com`) em partição separada (`persist:whatsapp`), com barra de abas **Go Live | WhatsApp**.
- Badge na aba e som quando o contador do título aumenta, com toggles **WhatsApp Web**, **Som de notificação** e **Silenciar WhatsApp**.
- Permissões só na origem exata do WhatsApp, downloads com confirmação e teto de 200 MB.
- Nada de título, contato, número, QR ou conteúdo de mensagem é lido, logado ou persistido.

### I CAN RUN? na Biblioteca

- Substitui o antigo **Compatibilidade**: digite o nome do jogo e veja se o PC roda e em qual preset (não roda / mínimo / recomendado / ultra).
- Tabela requisitos × hardware (CPU, GPU, VRAM, RAM, armazenamento) e gargalo provável.
- Base local, versionada e aproximada (~22 jogos populares); nada consultado na internet nem persistido.

### Kloud Games abre o Big Picture do Hub por padrão

- `apps.json` padrão traz **Kolnd Hub — Big Picture** como primeiro aplicativo (token `{{KOLND_HUB}} --bigpicture`), seguido de **Desktop** e **Steam Big Picture**.
- Hub grava `config\hub-path.txt` com o caminho real do executável (um único UAC) e o Kloud resolve o token sem caminho fixo.
- **Flag `--bigpicture`**: `Kolnd Hub.exe --bigpicture` abre direto no modo; segunda instância foca a janela existente.

### Outros destaques

- **Teste de velocidade** da conexão (download/upload em Mbps) em Saúde → Rede e DNS, com confirmação de privacidade.
- **Tendência e alertas de saúde** (CPU/GPU ≥ 85 °C, desgaste ≥ 80 %, volume < 10 %) com histórico local de 500 amostras ou 30 dias.
- **Suspender o Hub durante o jogo** (pausa limpeza de RAM, coleta de saúde e atualização automática).
- **Atalhos globais configuráveis** e **modo foco**.
- **Análise de espaço (treemap)** em Saúde → Discos.
- **Relatório de hardware exportável** (TXT/JSON, sanitizado) em Configurações → Diagnóstico.
- **Caches de jogos** (DirectX, NVIDIA, AMD, Steam shadercache) na Limpeza.
- **Checklist pré-jogo** no Dashboard.
- **Big Picture** com Configurações internas, transição de partículas v3.1, ícone em foco 264 px, banner por Steam appid, *Desligar o PC* e *Fechar o Kolnd Hub* no menu.
- **Correções**: fila de atualizações resiliente, relatório de hardware sem rótulo de volume, horas ligado do disco NVMe, WhatsApp user agent, dashboard sem métricas fictícias, Configurações não travam mais o mouse.

---

## Instalação e atualização

1. Baixe **Kolnd Hub Setup 1.4.0.exe**.
2. Execute o instalador — instalação **per-user, sem UAC**.
3. Atualizar por cima preserva `%APPDATA%\kolnd-hub` (configurações, biblioteca, logs e ícones).
4. Na primeira execução, o Hub instala o Python (se necessário) e o Kloud Games via MSI embutido.
5. O **KLOUD_GAMES.msi** também está anexado para instalação manual/administrativa.

---

## Desinstalação e seus dados

- `%APPDATA%\kolnd-hub` é preservado por padrão.
- O diretório de instalação é removido por completo, incluindo `resources\programs\Absolem`.
- A opção **“Apagar também meus dados e configurações”** é a única que apaga `%APPDATA%\kolnd-hub` e `%APPDATA%\absolem`.

---

## Arquivos

| Arquivo | Descrição |
|---------|-----------|
| `Kolnd Hub Setup 1.4.0.exe` | Instalador do Kolnd Hub com Absolem e Kloud Games embutidos |
| `KLOUD_GAMES.msi` | Instalador standalone do Kloud Games |
| `SHA256SUMS.txt` | Checksums SHA-256 dos artefatos |

---

## Checksums SHA-256

```text
afb703b35529d248df42ba770f1e2fe8e408f39997190faeaa2d3d519ff66717  KLOUD_GAMES.msi
ca42667f8e19e79783882e9aa593f6f9203d564346b7c71adb67dbd0709a8176  Kolnd Hub Setup 1.4.0.exe
```

Confira com:

```powershell
Get-FileHash -Algorithm SHA256 "Kolnd Hub Setup 1.4.0.exe"
```

---

> Veja o changelog completo em [`CHANGELOG.md`](CHANGELOG.md) (seção `[1.4.0] - 2026-12-08`).
