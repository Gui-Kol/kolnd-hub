# Plano de migração do Absolem para `asInvoker` (elevação sob demanda)

Status: **plano para execução em PR separado; nada foi alterado no código.**
Escopo: `Absolem` (Electron + TypeScript), empacotado como `win-unpacked` e embarcado no
Kolnd Hub. Este documento substitui o comentário de `electron-builder.yml` que hoje
justifica o `requireAdministrator`.

Objetivo: tirar o Absolem do token administrativo permanente, mantendo as funções que
realmente precisam de elevação com uma confirmação explícita do usuário, e sem quebrar
autostart, dados existentes, atualização pelo Hub ou desinstalação.

## 1. Resumo executivo

**Recomendação: opção B — sem helper elevado.** O Absolem passa a ser `asInvoker` e só
pede UAC em operações pontuais, disparadas por ação do usuário, usando `ShellExecute`/
`Start-Process -Verb RunAs` sobre alvos fixos e validados. Nenhuma operação central do
produto (voz, overlay, memória, arquivos do usuário, energia, bandeja, atalhos) exige
administrador. As duas exceções reais são:

1. abrir um aplicativo cujo manifesto é `requireAdministrator` (caso concreto do Kloud
   Games, que o Hub já abre assim em `kolnd-hub/src/main/kloudGames.ts:750-774`);
2. encerrar um processo que roda em integridade alta, o que o `taskkill` de um processo
   padrão não consegue fazer (`src/main/actions/processes.ts:157-158`).

Na v1, a segunda vira **degradação explícita** ("feche pelo Gerenciador de Tarefas"), não
elevação; e UIA em janelas elevadas fica **deliberadamente fora de escopo**. Isso evita
um segundo binário elevado, assinatura obrigatória e uma superfície de ataque nova.

O helper elevado (opção A) fica desenhado como fase futura, caso o produto decida que
fechar processos elevados ou controlar janelas elevadas é requisito. Ele só deve existir
com assinatura de código e uma única operação permitida.

## 2. Estado atual confirmado no código

| #   | Fato                                                                                                  | Evidência                                                                                                                                                                                                                                                                                                                                                                                     | Consequência hoje                                                                                                                                                                                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | O executável exige administrador em toda abertura.                                                    | `electron-builder.yml:77-79` declara `requestedExecutionLevel: requireAdministrator` e o comentário diz que "solicita UAC em cada abertura".                                                                                                                                                                                                                                                  | UAC em todo launch manual e no logon (quando o item de inicialização tenta subir).                                                                                                                                                                                                                                                   |
| 2   | O autostart grava um item de logon do usuário, mas um exe que exige admin não inicia silenciosamente. | `src/main/autostart.ts:37-45` usa `setLoginItemSettings({ openAtLogin: true, path: process.execPath, args: ['--hidden'] })`; `src/main/index.ts:112-113` consome `--hidden`.                                                                                                                                                                                                                  | Na configuração padrão do UAC, o Windows não eleva silenciosamente um item de `Run`; o resultado é prompt de UAC no logon ou falha de abertura, dependendo da política da máquina.                                                                                                                                                   |
| 3   | O `userData` segue o perfil do token que roda o processo.                                             | `src/main/store.ts:27` documenta `%APPDATA%\absolem\config.json`; `store.ts:82-88` abre o `electron-store` com `name: 'config'`; `src/main/memory/instance.ts:150-153` usa `app.getPath('userData')` para `memory.sqlite`; `src/main/secrets.ts:28` para `secrets.bin`; `src/main/logger.ts:147-151` para logs. O único `setPath` é o isolamento de teste (`src/main/testUserData.ts:12-14`). | Em conta padrão com UAC "over-the-shoulder", o processo roda com o token do administrador e grava em `C:\Users\<admin>\AppData\Roaming\absolem`. Ao voltar para `asInvoker`, o usuário padrão vê outro `%APPDATA%\absolem` vazio. Se a mesma conta é administrador com token dividido, o perfil é o mesmo e não há mudança de pasta. |
| 4   | Toda ação do agente herda o token administrativo.                                                     | O runtime injeta `execFile`/`spawn` sem redução de privilégio em `src/main/actions/instance.ts:109-138`, `365-392` e `526-589`; o modelo de ameaças já registra que o main comprometido tem os mesmos privilégios do app (`docs/threat-model.md:161-162`).                                                                                                                                    | Um XSS no renderer que alcance IPC privilegiado, ou uma CVE do Electron no main, vira comprometimento administrativo, não apenas do usuário.                                                                                                                                                                                         |
| 5   | Não há assinatura de código própria.                                                                  | `electron-builder.yml:81-82` diz explicitamente que a assinatura não está configurada; não existe `certificateFile`, `signingHashAlgorithms` ou equivalente em nenhum YAML do repositório.                                                                                                                                                                                                    | SmartScreen continua sendo um problema de distribuição; com admin, o usuário vê também um UAC "editor desconhecido" a cada abertura. Um helper `requireAdministrator` sem assinatura pioraria isso.                                                                                                                                  |

Fatos de empacotamento que limitam a solução:

- O Absolem **não tem instalador nem release próprios**: é `win-unpacked` copiado para
  `resources/programs/Absolem` do Hub (`electron-builder.yml:1-3` e `72-75`;
  `kolnd-hub/scripts/build-absolem.ps1:1-6` e `24-27`).
- O teste de versão **trava** o manifesto atual: `src/shared/version.test.ts:74` espera
  `requestedExecutionLevel: requireAdministrator`. O PR de implementação precisa
  atualizar esse teste no mesmo commit.
- A documentação de autoconhecimento ainda promete UAC a cada abertura
  (`src/main/knowledge/absolemKnowledge.ts:246`) e o texto do produto repete isso em
  outros pontos. O PR precisa ajustar a cópia para não mentir depois da migração.
- O Hub é `perMachine: false` (instalação por usuário, sem UAC) em
  `kolnd-hub/electron-builder.yml:54-60` e preserva `%APPDATA%\absolem` na desinstalação
  (`kolnd-hub/electron-builder.yml:61-77`). O Hub **não** usa `electron-updater`: usa um
  updater próprio que baixa o NSIS e confere SHA-256/assinatura
  (`kolnd-hub/src/shared/updates.ts:7-8`; `kolnd-hub/src/main/appUpdates.ts:470-478` e
  `509-567`).

## 3. Arquitetura proposta

### 3.1 Opção A — helper elevado separado

```
Absolem.exe (asInvoker, integridade média)
   │  named pipe + nonce, uma conexão, uma operação
   ▼
absolem-elevate.exe (requireAdministrator, assinado)
   └─ allowlist: somente closeProcess
```

- Binário nativo pequeno (Rust/C++/C# self-contained), sem Node/PowerShell embutido, em
  `resources/elevate/absolem-elevate.exe`, incluído por `extraResources` (mudança futura
  no `electron-builder.yml`, fora deste PR).
- Manifesto `requireAdministrator` e assinatura Authenticode. Sem assinatura, o UAC
  mostra "editor desconhecido" em cada operação — pior que o estado atual.
- Ciclo de vida **one-shot**: sobe, executa no máximo uma operação, devolve resultado e
  encerra. Sem serviço, sem tarefa agendada, sem processo residente.
- Só é iniciado depois de uma confirmação na UI e do UAC aceito pelo usuário.
- **Problema de integridade:** o diretório do Hub é por usuário em `%LOCALAPPDATA%`
  (`kolnd-hub/electron-builder.yml:56-57`), gravável pelo próprio usuário. Um helper ali
  pode ser substituído por malware do mesmo usuário; a assinatura faria o UAC mostrar
  outro editor, mas não impede a substituição. Se A for adotado, o helper deve ficar em
  um local não gravável pelo usuário (por exemplo, instalação per-machine) ou validar a
  própria assinatura/integridade antes de executar. Isso é mais um argumento para B.

### 3.2 Opção B — sem helper (recomendada)

```
Absolem.exe (asInvoker, integridade média)
   ├─ voz, overlay, memória, arquivos do usuário, energia, bandeja, atalhos
   │     → tudo no token padrão
   ├─ open_app de alvo com manifesto requireAdministrator
   │     → ShellExecute/Start-Process -Verb RunAs no alvo exato (UAC só agora)
   └─ close_process de processo elevado / UIA em janela elevada
         → recusa explícita com explicação (v1), sem elevar
```

A elevação por operação já é o padrão do Hub para o Kloud Games: `Start-Process` com
`-Verb RunAs`, caminho literal e tratamento de cancelamento 1223
(`kolnd-hub/src/main/kloudGames.ts:500-510`, `760-774` e `781-793`). O Absolem pode usar
o mesmo padrão sem criar um executor genérico.

Para `open_app`, o catálogo já resolve o alvo e o spawn é feito com caminho literal
(`src/main/actions/appCatalog.ts:369-415`). O fallback de elevação deve:

1. tentar o `spawn` normal;
2. se o Windows recusar por elevação (`ERROR_ELEVATION_REQUIRED`, 740), confirmar com o
   usuário mostrando **nome e caminho do app**;
3. chamar `Start-Process -Verb RunAs` com o caminho já resolvido como literal (ou
   `shell.openPath`, se o teste confirmar que ele pede UAC), sem argumentos vindos do
   modelo;
4. não obter PID filho (o processo elevado não é filho); verificar a abertura por imagem
   via `tasklist`, como o catálogo já sabe fazer (`src/main/actions/appCatalog.ts:340-362`);
5. se o UAC for cancelado, devolver "cancelado" e não tentar de novo.

O comando é montado no main com o caminho do catálogo, nunca com texto do modelo; usar
`-EncodedCommand` ou argumento literal escapado para evitar injeção. Se o caminho tiver
caracteres estranhos, recusar em vez de "corrigir".

### 3.3 Comparação

| Critério                | A: helper elevado                                                                                                | B: sem helper                                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Superfície de ataque    | Alta: um binário que roda como admin e aceita IPC; precisa de allowlist, autenticação, ACL de pipe e assinatura. | Baixa: nenhum processo elevado residente; a elevação é o próprio alvo ou um comando fixo do Windows.               |
| Assinatura              | Obrigatória na prática; sem ela o UAC mostra editor desconhecido.                                                | Não bloqueia a migração; a assinatura continua desejável para SmartScreen, mas não é pré-requisito do `asInvoker`. |
| Fechar processo elevado | Funciona com uma operação allowlisted.                                                                           | Não funciona na v1; erro claro e alternativa pelo Gerenciador de Tarefas.                                          |
| UIA em janela elevada   | Funciona se o helper expuser UIA — e aí vira um controlador administrativo de UI, o pior caso de abuso.          | Não funciona; recusa explícita. É o comportamento correto para menor privilégio.                                   |
| UX de UAC               | Um UAC por operação (a menos que o helper fique residente, o que aumenta o risco).                               | Um UAC apenas ao abrir um app que já exige admin; nenhum no uso normal.                                            |
| Esforço inicial         | 2-4 semanas (binário, protocolo, assinatura, testes).                                                            | 3-6 dias (manifesto, fallback, mensagens, testes).                                                                 |
| Rollback                | Remover o helper e voltar ao build anterior; dados não mudam.                                                    | Reverter o manifesto e republicar; dados exigem atenção (seção 6).                                                 |
| Política corporativa    | `runas` de um binário extra pode ser bloqueado por AppLocker; pior ainda se não assinado.                        | `runas` do próprio app alvo é o caminho que o Windows e o Hub já usam.                                             |

**Decisão recomendada:** B. O produto não tem hoje nenhuma função central que dependa de
admin; o helper só resolveria dois casos de borda e criaria o ativo mais sensível do
sistema. Se o dono do produto exigir "fechar qualquer processo" ou "controlar janelas
elevadas" na v1, a decisão muda para A, mas com **uma única operação** (`closeProcess`) e
sem UIA.

### 3.4 Se a opção A for aprovada no futuro: protocolo do helper

Esta subseção existe para que a decisão seja reversível sem redesenho. Requisitos mínimos:

- **Início:** `ShellExecute` com `runas` a partir de um script PowerShell fixo, com
  caminho literal do helper e argumentos literais; nada de texto do modelo. Cancelamento
  do UAC chega como 1223 (`ERROR_CANCELLED`), como o Hub já trata em
  `kolnd-hub/src/main/kloudGames.ts:766-771`.
- **Canal:** named pipe `\\.\pipe\absolem-elev-<GUID>` com `PIPE_REJECT_REMOTE_CLIENTS`.
  DACL restrita ao SID do usuário interativo, SYSTEM e Administrators. O GUID é aleatório
  por execução e não é registrado em log. CLI com argumentos fixos seria mais simples,
  mas expõe os dados na linha de comando (legível por outros processos do mesmo usuário)
  e permite replay; por isso o pipe com nonce é preferível se o helper existir.
- **Autenticação:** nonce aleatório de 32 bytes gerado pelo processo pai, entregue por
  arquivo temporário com DACL só do usuário (ou handle herdado, se o lançamento for
  nativo). A primeira mensagem do cliente precisa conter o nonce. O helper confere o PID
  do cliente (`GetNamedPipeClientProcessId`), o caminho da imagem e a assinatura do
  `Absolem.exe`; aceita **uma** conexão e fecha o pipe.
- **Mensagens:** JSON com tamanho prefixado, máximo 4 KB, schema fechado
  (`{ v: 1, op, args }`), sem campos extras. Timeout de 15 s no cliente; o helper encerra
  sozinho após 30 s ociosos ou após uma operação.
- **Allowlist:** somente `closeProcess`. Validar PID inteiro, nome de imagem esperado,
  sessão diferente de `services` e blocklist de sistema revalidada **no processo
  elevado** (a lista está em `src/main/actions/processes.ts:40-47` e a checagem em
  `processes.ts:125-129`). `force` só chega depois de confirmação explícita na UI.
- **Proibições:** nada de `cmd /c`, `-Command`, caminho livre, script, download,
  instalação, registro, serviço ou UIA. O helper nunca aceita uma string de comando.
- **Falha segura:** helper ausente, assinatura inválida, pipe ocupado, timeout ou nonce
  errado ⇒ recusar a operação e orientar reinstalação; nunca cair para um caminho menos
  seguro.
- **Logs:** o helper devolve resultado/erro pelo pipe; o processo pai grava no log normal
  com a redação existente (`redactForLevel` em `src/main/logger.ts:41` e
  `src/main/logger.ts:385`). O helper não escreve segredo em disco.

Ainda assim, a recomendação permanece B: o helper é um elevador administrativo; quanto
menos operações ele expuser, melhor. UIA elevada deve continuar fora até haver uma decisão
de produto explícita em contrário.

## 4. O que realmente precisa de elevação

| Operação / ferramenta                                                                                          | Implementação                                                                                                                     | Precisa de admin?                                                         | Motivo e comportamento pós-migração                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_processes`                                                                                               | `tasklist.exe` em `src/main/actions/processes.ts:113-117`; ferramenta em `toolEntries/hub.ts:8-33`                                | Não                                                                       | Listar processos funciona no token padrão; alguns campos de processos de outros usuários podem faltar.                                                                                                                                                                                                                                            |
| `close_process` (`taskkill /PID`)                                                                              | `src/main/actions/processes.ts:135-186`; ferramenta em `toolEntries/hub.ts:174-204`                                               | **Sim, só para processo elevado/protegido**                               | `taskkill` de um processo de integridade alta falha com acesso negado. v1: detectar a falha e responder "processo elevado; feche pelo Gerenciador de Tarefas", sem elevar. Fase futura: helper com a única operação `closeProcess`.                                                                                                               |
| `open_app`                                                                                                     | `appCatalog.ts:369-415` (`spawn` com `shell:false`); ferramenta em `toolEntries/apps.ts:36-73`                                    | **Sim, se o alvo exigir admin**                                           | Exemplo real: Kloud Games em `C:\Program Files\KLOUD_GAMES` é aberto pelo Hub com `Start-Process -Verb RunAs` (`kolnd-hub/src/main/kloudGames.ts:750-774`; caminho no catálogo do Hub em `kolnd-hub/src/renderer/src/config/apps.ts:25`). Fallback: confirmar e usar `shell.openPath`/`runas` no caminho resolvido; cancelar o UAC não abre nada. |
| `open_folder`, `open_url`, `open_youtube`                                                                      | `src/main/actions/instance.ts:457-466` e `590-603`; `toolEntries/apps.ts:75-160`                                                  | Não                                                                       | `shell.openPath`/`openExternal` rodam no token do usuário. Abrir pasta protegida continua bloqueado pelas raízes permitidas, não por falta de admin.                                                                                                                                                                                              |
| `search_files`, `read_file`, `write_file`, `list_directory`, `plan_file_ops`, `apply_file_ops`, `undo_file_op` | `src/main/actions/instance.ts:513-589`; raízes em `instance.ts:296-300` e `search.ts:73-77`                                       | Não                                                                       | As raízes são Documentos/Desktop/Downloads do usuário. O agente não escreve em `Program Files`, `Windows` ou `ProgramData`; elevação não deve ampliar isso.                                                                                                                                                                                       |
| `lock_workstation`, `sleep_computer`, `shutdown_computer`, `restart_computer`, `cancel_shutdown`               | `src/main/actions/system.ts:160-203`                                                                                              | Não, em regra                                                             | Usuário interativo tem o direito de desligar/suspender. Política de domínio pode remover o direito; aí a resposta é erro, não UAC.                                                                                                                                                                                                                |
| `set_volume`, `set_brightness`                                                                                 | `system.ts:44-68` e `117-158`                                                                                                     | Não por projeto; pode falhar em alguns drivers                            | Já são best-effort e devolvem "não suportado neste equipamento" quando o efeito não é confirmado. Não elevar para "resolver".                                                                                                                                                                                                                     |
| `get_ui_tree`, `invoke_element`                                                                                | `src/main/actions/uia.ts:171-240` (scripts) e `203`/`219` (`AutomationElement::FocusedElement`); runtime em `instance.ts:379-389` | Não para janelas de mesma integridade; **não funciona em janela elevada** | UIPI impede um processo padrão de controlar/ler a UI de um processo elevado. v1: detectar/avisar e recusar; não elevar o agente para controlar apps administrativos.                                                                                                                                                                              |
| `list_windows`, `focus_window`                                                                                 | `windowTools.ts:149-183`; runtime em `instance.ts:391`                                                                            | Não em regra                                                              | Listar usa `Get-Process`/`MainWindowTitle`. Focar uma janela elevada pode falhar; testar e, se falhar, devolver erro claro em vez de elevar.                                                                                                                                                                                                      |
| `clipboard_read`, `clipboard_write`                                                                            | `toolEntries/media.ts`; runtime em `instance.ts:608-609`                                                                          | Não                                                                       | Área de transferência da sessão do usuário.                                                                                                                                                                                                                                                                                                       |
| `media_control`                                                                                                | `src/main/actions/mediaTools.ts:44-78`; runtime em `instance.ts:610`                                                              | Não                                                                       | `keybd_event` na sessão do usuário.                                                                                                                                                                                                                                                                                                               |
| `hub_status`, `read_hub_logs`, `read_hub_config`, `get_system_info`, `network_diagnose`                        | `instance.ts:468-512`; caminhos do Hub em `hubDiagnostics.ts:7-21`                                                                | Não                                                                       | Leitura do `%APPDATA%\kolnd-hub` do próprio usuário, processos e rede. Se o Hub tiver rodado elevado em outra conta, os dados podem estar no perfil do admin — isso é um problema de dados, não de elevação do Absolem.                                                                                                                           |
| Autostart, tema, bandeja, overlay, voz, captura, memória, atalhos                                              | `autostart.ts:37-45`, `index.ts:117-139`, `overlay/controller.ts:605`, `memory/instance.ts:150-153`                               | Não                                                                       | `setLoginItemSettings` grava em HKCU; o restante é sessão do usuário.                                                                                                                                                                                                                                                                             |

**Resumo:** a única elevação realmente necessária no uso normal é abrir um app que já
exige admin. Fechar processo elevado é desejável, mas pode degradar na v1. UIA elevada é
um não-objetivo explícito.

## 5. UI/UX

### 5.1 Primeiro lançamento após a migração

- Aviso único, não bloqueante: "O Absolem agora abre sem pedir UAC. Alguns recursos que
  dependem do Windows podem pedir confirmação só quando você usar."
- Em Configurações, um bloco "Privilégio" com o estado **Padrão (recomendado)** e a lista
  do que muda: apps que exigem admin pedem UAC; controle de janelas elevadas não é
  suportado; fechar processo elevado é feito pelo Gerenciador de Tarefas.
- Mostrar o caminho real de dados (`%APPDATA%\absolem`) com botão "Abrir pasta", usando o
  mesmo `app.getPath('userData')` de `ipc/app.ts:156-158`.
- Em Configurações → Dados, manter uma entrada permanente "Importar dados de outra
  conta" para quem dispensou o card ou só percebeu a falta depois. A entrada usa o mesmo
  fluxo opt-in da seção 6; não é um botão de "rodar como administrador".
- Não oferecer "sempre rodar como administrador" como preferência. Se o usuário precisar,
  o caminho é o advanced/documentação; um toggle desses reintroduz o problema inteiro.

### 5.2 Quando pedir elevação

Diálogo com o mesmo padrão visual das confirmações existentes (`instance.ts:394-432`),
contendo:

- **O que**: "Abrir Kloud Games" (nome e caminho do executável).
- **Por que**: "Este aplicativo foi instalado para exigir administrador."
- **O que acontece**: "O Windows vai mostrar o UAC. Se você cancelar, nada será aberto."
- **Botões**: "Continuar e pedir UAC" / "Cancelar".

Regras:

- Nunca elevar automaticamente, nem "tentar de novo sozinho" após cancelamento.
- Se o UAC for cancelado (1223), a resposta é "Ação cancelada; nada foi alterado", sem
  erro técnico e sem retry.
- Não iniciar fala/TTS enquanto o UAC está na tela segura; pausar a sessão de voz e
  retomar depois (o secure desktop tira o foco e pode interromper áudio; validar).
- O overlay sempre-no-topo não deve ser reaplicado por cima do UAC; ao voltar, reaplicar
  como já faz `instance.ts:401-427`.

### 5.3 Degradação sem elevação

| Recurso                        | Sem elevação               | Mensagem                                                                                                                                     |
| ------------------------------ | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Fechar processo elevado        | Falha de acesso            | "Este processo roda como administrador. Feche pelo Gerenciador de Tarefas ou abra o app como administrador."                                 |
| UIA em janela elevada          | Árvore vazia/timeout/falha | "O Windows bloqueia o controle de janelas elevadas por um app padrão. Para controlar esta janela, ela precisaria ser reaberta sem elevação." |
| Focar janela elevada           | Pode falhar                | "Não foi possível trazer esta janela para frente; ela pode estar elevada." (a confirmar no teste)                                            |
| Volume/brilho                  | Já era best-effort         | Manter "não suportado neste equipamento"; não elevar.                                                                                        |
| Energia bloqueada por política | Código de erro do Windows  | "O Windows recusou; verifique a política de energia da máquina."                                                                             |

### 5.4 Detecção de janela elevada

Não confiar só no erro do UIA. Proposta: antes de `get_ui_tree`/`invoke_element`, fazer
uma sonda barata no processo dono da janela em foco:

- obter o PID da janela em primeiro plano (o script UIA já parte de
  `AutomationElement::FocusedElement`, `uia.ts:203`);
- abrir o processo com `PROCESS_QUERY_LIMITED_INFORMATION` e ler o
  `TokenIntegrityLevel`; se for `High`/`System` e o processo atual for `Medium`, marcar
  como elevada e recusar com a mensagem específica;
- se a leitura do token falhar (processo protegido), usar o erro do UIA como fallback.

O detalhe de API (permissão de `OpenProcess` para outro usuário/elevado) precisa ser
validado; se não for confiável, a mensagem genérica "a janela pode ser elevada" é
suficiente. **Não** implementar a sonda elevando o Absolem.

## 6. Migração de dados existentes no perfil do administrador

### 6.1 Quando isso acontece

- **Mesma conta, token dividido (admin com UAC):** o `%APPDATA%` é o mesmo antes e depois.
  Não há migração; o app continua vendo `memory.sqlite`, `config.json` e `secrets.bin`.
- **Conta padrão com UAC over-the-shoulder (credenciais de outro administrador):** o
  processo elevado roda no perfil do admin. Os dados estão em
  `C:\Users\<admin>\AppData\Roaming\absolem`. Ao rodar como padrão, o app vê
  `C:\Users\<usuário>\AppData\Roaming\absolem` vazio. É o caso que "perde" memória e
  configuração.

O código não registra qual conta foi usada na elevação; portanto não é possível detectar
o caso 2 com segurança só olhando o perfil atual.

### 6.2 Estratégia recomendada

**MVP (fase 3 opcional): importação assistida, opt-in, com UAC.** Sem varredura silenciosa
e sem cópia automática.

1. No primeiro lançamento com `userData` vazio (sem `config.json`, sem
   `memory.sqlite` e sem `first-run-complete.flag`; ver `firstRun.ts:5-10`), mostrar um
   card discreto: "Já usava o Absolem? Seus dados podem estar na conta de administrador
   usada para elevar. Importar dados de outra conta."
2. O usuário clica, lê a explicação e confirma. Só então o app pede UAC e executa uma
   **sonda fixa** que lista, para cada perfil local legível pelo admin, a existência de
   `...\AppData\Roaming\absolem` e o tamanho/data dos arquivos conhecidos. A lista mostra
   só o nome do perfil e contagens; nunca o conteúdo.
3. O usuário escolhe o perfil de origem e confirma a cópia. O destino precisa estar
   vazio ou conter apenas defaults recém-criados; se já houver dados reais, o fluxo não
   sobrescreve sem uma confirmação explícita de "substituir com backup" (ver 6.4).
4. O script elevado copia apenas os arquivos allowlisted (6.3), com nomes fixos, sem
   recursão, sem seguir reparse points e sem `robocopy /COPYALL` (para os arquivos
   herdarem a ACL do perfil de destino). A cópia vai para um diretório de staging dentro
   do `userData` atual, com marcador `data-import.pending`.
5. No próximo start, antes de `createAbsolemStore()` (`store.ts:111`) e da abertura do
   SQLite (`memory/instance.ts:150-153`), o app aplica o staging: faz backup do que
   existir, move os arquivos para o lugar e remove o marcador. O app valida o resultado
   (`PRAGMA integrity_check` no SQLite, tamanho do config) e segue. A origem fica intacta
   (não é alterada). Se a validação falhar, restaura o backup e mantém o staging para
   diagnóstico.

**Por que não fazer isso no processo principal já rodando:** `store.ts:111` abre o
`electron-store` no module scope e `memory/instance.ts:150-153` abre o SQLite no
`userData` atual. Para importar com segurança, a cópia precisa acontecer **antes** desses
imports (modo `--import-data`/bootstrapper) ou ser feita em um diretório de staging e
aplicada no próximo start, antes de `createAbsolemStore()`. O plano de implementação deve
escolher uma dessas ordens; copiar por cima de um banco aberto é proibido.

### 6.3 O que migrar e o que não migrar

| Item em `%APPDATA%\absolem`                                                                                       | Migrar?                                            | Motivo                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.json`                                                                                                     | Sim, se o destino estiver vazio                    | Tema, permissões, rotinas, chat/usage. As migrações de schema existentes (`store.ts:84-87`) cuidam de versão antiga. Fazer backup do destino antes.       |
| `memory.sqlite` + `-wal` + `-shm`                                                                                 | Sim, com o app de origem fechado                   | Memória de longo prazo. Copiar os três juntos; validar integridade. Se o app de origem estiver aberto, abortar ou usar backup consistente do SQLite.      |
| `secrets.bin`                                                                                                     | **Não**                                            | Cifrado por DPAPI e amarrado ao usuário (`secrets.ts:9` e `14-15`). O blob do admin não decifra para o usuário padrão. O usuário redigita a chave Gemini. |
| `logs/`, `audit/`                                                                                                 | **Não por padrão**                                 | Metadados de uso, caminhos e histórico; privacidade e tamanho. Se o usuário quiser, exportar separadamente com aviso.                                     |
| `file-ops/`                                                                                                       | **Não**                                            | Journals de desfazer com janela de 24 h (`fileOps.ts:24`); aplicar undo antigo no perfil novo é perigoso.                                                 |
| `app-catalog.json`                                                                                                | **Não**                                            | Cache regenerável do catálogo (`appCatalog.ts:6-7`).                                                                                                      |
| `scripts/` (ex.: `foreground.ps1`)                                                                                | **Não**                                            | Regerado em runtime (`overlay/foreground.ts:98`).                                                                                                         |
| `Crashpad/`, `Cache/`, `GPUCache/`, `Code Cache/`, `Local Storage/`, `Session Storage/`, `Preferences`, `Cookies` | **Não**                                            | Caches/estado do Chromium; recriados.                                                                                                                     |
| `first-run-complete.flag`                                                                                         | Só se `config.json`/`memory.sqlite` forem migrados | Evita repetir a primeira execução depois de importar dados.                                                                                               |

### 6.4 Merge e conflitos

- **Destino vazio:** copiar o conjunto acima depois de backup e validar.
- **Destino já tem dados:** não fazer merge automático de arquivos. Oferecer:
  1. exportar a memória da conta antiga pelo app antigo (JSON validado por
     `src/main/memory/exportImport.ts:320-358`, até 16 MB) e importar no app novo pelo
     fluxo existente (`exportImport.ts:285-318`);
  2. para `config.json`, copiar manualmente com backup, ou aguardar um export/import de
     configuração (não existe hoje; a confirmar como escopo futuro).
- Nunca apagar a origem. Nunca sobrescrever `secrets.bin`. Nunca copiar a ACL do admin
  para o destino.
- Fazer backup timestamped do destino antes de qualquer escrita e registrar no log apenas
  o caminho lógico e contagens, não o conteúdo.

### 6.5 Alternativa sem código novo (fallback operacional)

Se a base instalada for pequena ou a fase 3 não entrar: documentar no README/ajuda que,
quem usou o Absolem elevado em outra conta, deve abrir o app antigo nessa conta,
exportar a memória e reimportar na conta padrão; a chave Gemini deve ser redigitada. Isso
não recupera `config.json`/chat, mas evita um fluxo elevado novo.

## 7. Autostart

### 7.1 O que muda

Com `asInvoker`, `setLoginItemSettings` volta a funcionar como esperado: grava um item
`HKCU\Software\Microsoft\Windows\CurrentVersion\Run` do usuário atual e o Windows inicia
o exe sem UAC. O código atual já usa `path: process.execPath` e `args: ['--hidden']`
(`autostart.ts:38-42`); `--hidden` é consumido em `index.ts:112-113` e impede o overlay de
aparecer (`overlay/controller.ts:605`).

### 7.2 Validações a implementar

- **Leitura fiel:** hoje `getAutostart()` lê apenas `openAtLogin`
  (`autostart.ts:14-22`). Passar a comparar também `path` e `args` com
  `app.getLoginItemSettings({ path: process.execPath, args: ['--hidden'] })` (confirmar a
  assinatura na versão do Electron 28 em uso) e mostrar "ativo" só quando os três
  baterem. Se a API não devolver args no Windows, validar o valor do registro via uma
  leitura somente de HKCU e documentar.
- **Autocorreção:** se o item existir mas apontar para um caminho antigo (ex.: build
  movido), reescrever no start do app ou mostrar "reativar". Não deixar um item quebrado
  silencioso.
- **Atualização:** o caminho é fixo no Hub por usuário
  (`%LOCALAPPDATA%\Programs\Kolnd Hub\resources\programs\Absolem\Absolem.exe`;
  `kolnd-hub/electron-builder.yml:54-77`). O NSIS substitui a pasta, não o caminho, então
  o item continua válido. Testar upgrade com autostart ligado.
- **Conta antiga:** se o autostart foi ligado quando o app rodava elevado em **outra**
  conta, o item está no `HKCU` do admin. O usuário padrão não o vê nem consegue removê-lo
  sem elevação; orientar a desligar na conta antiga ou no Gerenciador de Tarefas. Não
  criar um helper só para limpar isso.
- **Logon real:** validar com logout/logon e reboot, não só com `openAtLogin` true.
  Confirmar que não há janela principal, que a bandeja aparece e que o app não fica em
  loop de segunda instância (`index.ts:91-100`).
- **Não usar `openAsHidden`**: é opção de macOS; no Windows o comportamento é por `args`
  (já correto em `autostart.ts:41`).

## 8. Instalador e atualizações

### 8.1 Estado atual

- Absolem não tem NSIS, `artifactName`, `target` ou updater próprios
  (`electron-builder.yml:1-3` e `72-79`; `src/shared/version.test.ts:60-78` e `81-84`).
  O artefato é `win-unpacked`, copiado para o bundle do Hub
  (`kolnd-hub/scripts/build-absolem.ps1:1-6`).
- O Hub instala por usuário (`perMachine: false`), sem UAC
  (`kolnd-hub/electron-builder.yml:54-60`), e preserva `%APPDATA%\absolem` na
  desinstalação (`kolnd-hub/electron-builder.yml:61-77`).
- O Hub não usa `electron-updater`: baixa o instalador NSIS da release do GitHub, confere
  SHA-256 e Authenticode, e executa o Setup (`kolnd-hub/src/shared/updates.ts:7-8`;
  `kolnd-hub/src/main/appUpdates.ts:509-567`). A política de assinatura aceita
  `valid` e `unsigned` (`kolnd-hub/src/shared/updates.ts:399-408`), então assinar o
  instalador no futuro não quebra o updater.

### 8.2 O que muda com `asInvoker`

- **Nada no instalador do Hub.** O `asInvoker` é um atributo do `Absolem.exe` dentro de
  `resources/programs/Absolem`; o NSIS do Hub continua per-user e sem UAC.
- **Não propor `perMachine` para o Absolem.** Instalação por máquina exigiria UAC no
  install e agravaria o problema que estamos removendo. Se um dia o Absolem tiver
  instalador próprio, usar NSIS `perMachine: false` e definir
  `requestedExecutionLevel` como `asInvoker`.
- **Atualização do Hub com Absolem aberto:** o updater encerra o Hub
  (`appUpdates.ts:567-580`), mas não há evidência de que ele encerre o Absolem antes do
  NSIS. Com autostart funcionando, a chance de o Absolem estar aberto no update aumenta.
  Testar e, se o NSIS falhar por arquivo em uso, o Hub precisa parar os apps gerenciados
  (ou o Absolem precisa sair no `before-quit` do update) em PR separado. Isto já é um
  risco atual, mas fica mais visível depois do autostart.
- **Ordem de release:** publicar Hub e Absolem juntos. Um Hub novo com Absolem novo é o
  caso suportado. Hub antigo + Absolem novo (`asInvoker`) deve funcionar, porque o Hub
  apenas faz `spawn` do exe (`kolnd-hub/src/main/processManager.ts:487-511`). Hub novo +
  Absolem antigo (`requireAdministrator`) pode falhar no `spawn` por 740; isso é
  transitório e deve ser coberto pelo bundle.
- **Desinstalação:** o NSIS remove o diretório de instalação inteiro, incluindo
  `resources\programs\Absolem`; `%APPDATA%\absolem` fica preservado por padrão e só é
  removido pela opção explícita do Hub (`kolnd-hub/electron-builder.yml:61-77`). Se um
  helper for adicionado, ele vive no diretório de instalação e sai junto; não criar
  serviço/tarefa/registro órfão.

## 9. Assinatura de código

### 9.1 Por que é pré-requisito prático

- **SmartScreen:** o instalador do Hub é baixado da internet. Sem assinatura, o usuário vê
  "O Windows protegeu o computador" na primeira execução e a reputação demora a subir.
  Isso existe hoje e não é resolvido pelo `asInvoker`, mas removê-lo elimina o UAC extra
  que hoje se soma ao alerta.
- **UAC do helper:** um helper `requireAdministrator` sem assinatura mostra "Editor
  desconhecido" no UAC. Isso destrói a confiança justamente no momento de maior risco.
  Portanto, **helper só entra depois de certificado**.
- **Cadeia de atualização:** o updater do Hub aceita `unsigned`
  (`kolnd-hub/src/shared/updates.ts:399-408`), mas assinar o Setup e os binários embutidos
  reduz falsos positivos e permite política futura mais rígida.

### 9.2 O que assinar

- `Kolnd Hub Setup <versão>.exe` (instalador) — pipeline do Hub.
- `Absolem.exe` embarcado — build do Absolem antes de copiar para
  `resources/programs/Absolem`.
- `absolem-elevate.exe` — somente se a opção A for aprovada.
- `resources/programs` pode conter binários de terceiros (Kloud Games/MSI, PresentMon,
  PawnIO); a política de assinatura deve distinguir "binário nosso" de "binário de
  terceiro baixado e verificado por hash". Não assinar o que não é nosso.

### 9.3 Como configurar (quando houver certificado)

- `electron-builder` 24 aceita `win.certificateFile`/`certificatePassword` ou um hook de
  assinatura. Nada disso existe hoje; a configuração deve vir por variável de ambiente/CI,
  nunca commitada.
- Assinar com SHA-256 e timestamp RFC 3161; validar com
  `signtool verify /pa /all` e `Get-AuthenticodeSignature`.
- Adicionar um gate de CI: se `REQUIRE_SIGNED=1`, falhar build sem assinatura válida.
- Confirmar se o `electron-builder` assina automaticamente arquivos em `extraResources`
  (o helper). Se não, assinar no `afterPack`/script de build antes de copiar para o Hub.
  **A confirmar** na versão 24.13.3 em uso.

### 9.4 Teste sem certificado

1. Criar um certificado self-signed de code signing em uma VM de teste:
   `New-SelfSignedCertificate -Type CodeSigningCert -Subject "CN=Absolem Test"`.
2. Exportar PFX, instalar em `Cert:\CurrentUser\Trusted Root Certification Authorities`
   e `Trusted Publishers` **na VM** (nunca na máquina de produção).
3. Assinar `Absolem.exe` e o helper com `signtool sign /fd SHA256 /f teste.pfx`.
4. Verificar que o UAC mostra "Absolem Test" como editor; o SmartScreen continuará
   alertando (esperado, o certificado não tem reputação).
5. Testar também o caso sem assinatura para registrar a diferença de UX e garantir que o
   app não depende de assinatura para funcionar.

## 10. Plano de teste

### 10.1 Autostart real

| ID  | Cenário                        | Passos                                                                   | Esperado                                                                   |
| --- | ------------------------------ | ------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| A1  | Conta padrão, autostart ligado | Ativar, sair da conta e entrar (ou reiniciar)                            | Nenhum UAC; Absolem na bandeja; sem janela principal; `--hidden` aplicado. |
| A2  | Conta admin (token dividido)   | Mesmo teste                                                              | Nenhum UAC no logon; app em integridade média.                             |
| A3  | Registro                       | `Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'` | Valor aponta para o `Absolem.exe` atual com `--hidden`.                    |
| A4  | Desligar                       | Desativar autostart, sair/entrar                                         | App não abre; valor removido.                                              |
| A5  | Upgrade                        | Atualizar Hub com autostart ligado                                       | Caminho continua válido; um único item; app abre no próximo logon.         |
| A6  | Item quebrado                  | Mover/renomear a pasta (teste)                                           | App detecta e oferece reativar; não fica "ligado" mentindo.                |
| A7  | Conta antiga                   | Autostart ligado no admin antes da migração                              | Usuário padrão não vê o item; ajuda explica como desligar na conta antiga. |

### 10.2 Conta padrão vs. administrador

| ID  | Cenário             | Passos                                                            | Esperado                                                                         |
| --- | ------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| B1  | Integridade         | `whoami /groups` ou sonda de token                                | Absolem roda em Medium, nunca High, ao abrir normalmente.                        |
| B2  | Dados               | Abrir Configurações e "Abrir pasta"                               | `%APPDATA%\absolem` do usuário atual; config/memória presentes.                  |
| B3  | Ações normais       | Arquivos em Documentos, volume, bloquear estação, abrir app comum | Funcionam sem UAC.                                                               |
| B4  | Processo próprio    | Fechar um app aberto pelo Absolem                                 | `taskkill` funciona no token padrão.                                             |
| B5  | Processo elevado    | Abrir um terminal como admin e pedir para fechar                  | Erro claro de acesso negado; nenhum UAC; sugestão do Gerenciador de Tarefas.     |
| B6  | App que exige admin | Abrir Kloud Games pelo catálogo                                   | Confirmação → UAC → app abre. Cancelar → nada abre, sem crash.                   |
| B7  | UIA normal          | Árvore/ação no Bloco de Notas                                     | Funciona.                                                                        |
| B8  | UIA elevada         | Árvore/ação em janela elevada                                     | Recusa com mensagem de elevação; nenhuma árvore sensível é devolvida.            |
| B9  | Caminho protegido   | Pedir escrita em `C:\Program Files`                               | Bloqueado pelas raízes permitidas, com a mesma mensagem de antes; não pedir UAC. |
| B10 | Política de energia | Desligar/reiniciar/cancelar                                       | Funciona ou devolve erro de política; sem UAC.                                   |

### 10.3 Dados e migração

| ID  | Cenário                    | Passos                                                        | Esperado                                                                      |
| --- | -------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| C1  | Mesma conta                | Abrir versão antiga elevada e nova `asInvoker` na mesma conta | Mesmo `userData`; memória/config/chave continuam.                             |
| C2  | Outra conta, destino vazio | Criar dados no admin, abrir como padrão, importar             | Card aparece; UAC só ao importar; config/memória copiados; chave não copiada. |
| C3  | Cancelar importação        | Cancelar o UAC ou o diálogo                                   | Nada muda; card continua; nenhum arquivo parcial.                             |
| C4  | Destino com dados          | Tentar importar com dados já existentes                       | Não sobrescreve; oferece export/import de memória e backup manual.            |
| C5  | Origem aberta              | Importar com o app antigo aberto                              | Aborta com instrução para fechar; não copia SQLite inconsistente.             |
| C6  | Integridade                | Abrir o banco importado                                       | `PRAGMA integrity_check` ok; memória e config visíveis.                       |
| C7  | Segredos                   | Verificar `secrets.bin`                                       | Não foi copiado; app pede a chave de novo.                                    |
| C8  | Backup                     | Inspecionar destino antes/depois                              | Backup timestamped do que existia; origem intacta.                            |

### 10.4 Upgrade e desinstalação

| ID  | Cenário                     | Passos                     | Esperado                                                                                         |
| --- | --------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------ |
| D1  | Upgrade com Absolem fechado | Instalar novo Hub por cima | `Absolem.exe` novo; dados preservados; autostart preservado.                                     |
| D2  | Upgrade com Absolem aberto  | Repetir com o app rodando  | Instalador não falha por arquivo em uso; se falhar, Hub para o app antes (ou issue documentada). |
| D3  | Desinstalar mantendo dados  | Desinstalar Hub            | `%APPDATA%\absolem` intacto; pasta de instalação removida.                                       |
| D4  | Desinstalar apagando dados  | Opção irreversível do Hub  | `%APPDATA%\absolem` removido; nada além dos alvos conhecidos.                                    |
| D5  | Helper (se houver)          | Desinstalar                | Helper removido; nenhum serviço/tarefa/registro sobra.                                           |

### 10.5 Segurança e assinatura

| ID  | Cenário                 | Passos                                          | Esperado                                                              |
| --- | ----------------------- | ----------------------------------------------- | --------------------------------------------------------------------- |
| E1  | Sem elevação silenciosa | Procurar IPC/arg que eleve sem diálogo          | Nenhum caminho; toda elevação nasce de ação explícita.                |
| E2  | Cancelamento            | Cancelar UAC em todas as operações que elevam   | Nenhum efeito colateral; log sem stack; app segue.                    |
| E3  | Alvo fixo               | Inspecionar o comando de elevação               | Caminho literal do alvo; sem `cmd /c`, sem texto do modelo.           |
| E4  | Assinatura              | `Get-AuthenticodeSignature` nos binários        | Válida no release; no dev, self-signed documentado.                   |
| E5  | Helper (se houver)      | Nonce errado, pipe ocupado, assinatura inválida | Recusa; nenhuma operação executada.                                   |
| E6  | Renderer comprometido   | Simular chamada de IPC de ação                  | Token médio; nenhuma elevação automática; só o fluxo com confirmação. |

## 11. Fases, critérios de aceite e esforço

| Fase                   | Entrega                                                                                     | Critérios de aceite                                                                          | Esforço                             |
| ---------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------- |
| 0. Decisão             | Dono do produto escolhe A ou B; política de assinatura e de migração                        | Decisão registrada neste documento; escopo de UIA/fechar processo definido                   | 0,5 dia                             |
| 1. Manifesto           | `asInvoker`, teste de versão atualizado, cópia de produto corrigida                         | App abre em Medium; UAC some no launch normal; `version.test.ts` verde; ações normais passam | 1-2 dias                            |
| 2. Degradação e runas  | Fallback de `open_app` para alvo admin; erros claros de processo/UIA elevados; textos de UI | B5/B6/B8 passam; cancelamento não quebra nada; nenhum caminho de elevação silenciosa         | 2-4 dias                            |
| 3. Migração (opcional) | Importação assistida do perfil admin                                                        | C1-C8 passam; origem intacta; chave não copiada; backup e integridade                        | 3-5 dias                            |
| 4. Assinatura          | Certificado, pipeline e verificação                                                         | Setup e binários assinados; gate de CI; UAC mostra editor correto no teste                   | 1-2 dias + lead time do certificado |
| 5. QA e release        | Matriz completa, release do Hub com Absolem novo                                            | A1-D5 verdes em VM limpa; rollback ensaiado                                                  | 3-5 dias                            |

**Total sem helper e sem migração automática:** ~6-11 dias de engenharia + QA, mais o lead
time do certificado. **Com migração e helper:** ~12-17 dias, com o helper só depois da
assinatura.

## 12. Riscos e rollback

| Risco                                                      | Impacto                      | Mitigação                                                                                  | Rollback                                                                                                  |
| ---------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Dados divididos entre perfis (admin antigo e usuário novo) | Alto: memória/config "somem" | Importação opt-in, backup, origem intacta; documentar o caso over-the-shoulder             | Republicar build antigo só depois de copiar de volta os dados do perfil padrão para o admin; nunca apagar |
| Fechar processo elevado deixa de funcionar                 | Médio                        | Mensagem clara e alternativa pelo Gerenciador de Tarefas; helper futuro se virar requisito | Manter `asInvoker` e roll forward; não voltar ao admin só por isso                                        |
| UIA em janela elevada deixa de funcionar                   | Médio                        | Recusa explícita; documentar que é limitação do Windows/UIPI                               | Idem                                                                                                      |
| Autostart não sobe ou duplica item                         | Médio                        | Teste de logon real; validação de path/args; autocorreção                                  | Desligar/religar o autostart; limpar `HKCU` manualmente                                                   |
| Update do Hub falha com Absolem aberto                     | Médio                        | Teste D2; Hub parar apps antes do Setup em PR separado                                     | Reabrir o Hub e repetir; não forçar remoção de arquivos                                                   |
| SmartScreen/UAC "editor desconhecido"                      | Alto para adoção             | Assinatura antes do release; self-signed só em teste                                       | Não aplicável a código; comunicar no release                                                              |
| Helper vira executor administrativo                        | Crítico (se A)               | Allowlist de uma operação, nonce, ACL, assinatura, one-shot                                | Remover helper e voltar para B                                                                            |
| Política corporativa bloqueia `runas`/UIA                  | Médio                        | Degradar com mensagem; documentar requisitos                                               | App continua utilizável no que não depende de admin                                                       |
| Rollback do manifesto exige reinstalar e volta o UAC       | Médio                        | Release conjunto Hub+Absolem; testar rollback em VM                                        | Publicar versão anterior; aceitar UAC temporariamente                                                     |

**Regra de ouro do rollback:** nenhuma versão deve apagar `%APPDATA%\absolem` de nenhum
perfil. O rollback pode voltar o UAC, mas não pode custar dados.

## 13. Decisões que o dono do produto precisa tomar

1. **Fechar processo elevado e controlar janela elevada fazem parte da v1?** Se sim, a
   opção A com `closeProcess` (e UIA só com risco aceito) e certificado são obrigatórios.
   Se não, B entrega o valor com muito menos risco.
2. **Migração automática do perfil admin é requisito?** Se a base instalada for pequena,
   o fallback manual (exportar memória no app antigo) pode ser suficiente e evita uma fase
   elevada nova.
3. **Orçamento e prazo de assinatura de código.** Sem certificado, o helper não deve
   existir; com certificado, o SmartScreen e o UAC melhoram de forma mensurável.
4. **Política para contas padrão em domínio/AppLocker.** O produto aceita degradar ou
   precisa de um caminho suportado para ambientes que bloqueiam `runas`?
5. **Atalho de "reabrir como administrador".** Recomendação: não oferecer; se oferecer,
   que seja avançado e com aviso de que reintroduz o problema de dados/segurança.
6. **Política de rollback:** roll forward (recomendado) ou voltar ao build admin com
   migração reversa assistida?

## 14. Itens a confirmar em teste (não afirmar como fato)

- Código de erro exato do `spawn` de um exe `requireAdministrator` no Node/Electron 28
  (740/EACCES) e se `shell.openPath` dispara o UAC corretamente nesse alvo.
- Suporte de `getLoginItemSettings({ path, args })` no Electron 28 no Windows e o que
  `launchItems` devolve após update.
- Comportamento real de `SetForegroundWindow`/`ShowWindowAsync` em janela elevada a partir
  de processo médio; a mensagem de falha pode precisar ser genérica.
- Comportamento do `desktopCapturer`/captura de tela em janelas elevadas (não usar como
  base para bloquear a migração; medir).
- Se o usuário interativo tem o direito de shutdown/suspender em todas as políticas alvo.
- Se o catálogo real de apps instalados inclui alvos `requireAdministrator` além do Kloud
  Games; medir em máquinas de teste.
- Se `electron-builder` 24.13.3 assina arquivos de `extraResources` automaticamente ou se
  é preciso hook.
- Se o updater do Hub encerra o Absolem antes do NSIS; hoje o código só encerra o Hub
  (`appUpdates.ts:567-580`).
- Se um Hub novo consegue abrir um Absolem antigo `requireAdministrator` via
  `processManager.launch` (`shell:true`/`spawn`) ou se falha com 740.
- Se a leitura de `TokenIntegrityLevel` de outro processo é permitida sem elevação em
  todas as versões alvo do Windows 10/11.
- Se a cópia de `memory.sqlite` com WAL/SHM fechada é suficiente ou se é preciso usar o
  backup API do SQLite para consistência em todos os cenários.

## 15. Referências de código

- `electron-builder.yml:1-3`, `72-79`, `81-82` — empacotamento embarcado, manifesto e
  ausência de assinatura.
- `src/main/autostart.ts:14-56` — autostart por usuário, `--hidden`.
- `src/main/index.ts:91-113` — instância única e `--hidden`.
- `src/main/overlay/controller.ts:605` — supressão do overlay no autostart.
- `src/main/store.ts:27`, `80-111` — `config.json` em `%APPDATA%\absolem` e abertura no
  module scope.
- `src/main/memory/instance.ts:150-153` — `memory.sqlite` no `userData`.
- `src/main/secrets.ts:9-28` — `secrets.bin` e DPAPI por usuário.
- `src/main/logger.ts:147-151` — logs no `userData`.
- `src/main/firstRun.ts:5-10` — flag de primeira execução.
- `src/main/testUserData.ts:12-14` — único `setPath` (teste).
- `src/main/actions/instance.ts:109-138`, `295-315`, `365-392`, `457-466`, `513-589`,
  `590-610` — runtime das ações.
- `src/main/actions/processes.ts:40-47`, `113-186` — `tasklist`/`taskkill` e blocklist.
- `src/main/actions/uia.ts:171-240` — scripts UIA; `203`/`219` — janela em foco.
- `src/main/actions/appCatalog.ts:6-15`, `369-415` — catálogo e `spawn`.
- `src/main/actions/system.ts:44-68`, `117-207` — energia, volume e brilho.
- `src/main/actions/toolEntries/apps.ts`, `files.ts`, `hub.ts`, `power.ts`, `ui.ts`,
  `media.ts` — definições e categorias das ferramentas.
- `src/main/security/dataLifecycle.ts:16-40` — alvos de limpeza de dados.
- `src/main/memory/exportImport.ts:285-358` — export/import de memória.
- `src/shared/version.test.ts:60-84` — testes que travam o manifesto e a ausência de
  updater próprio.
- `docs/threat-model.md:161-162`, `194-204`, `218-228` — risco residual do main e da
  distribuição.
- `kolnd-hub/electron-builder.yml:54-77` — NSIS per-user e preservação de dados.
- `kolnd-hub/src/main/processManager.ts:439-512` — launch do Absolem pelo Hub.
- `kolnd-hub/src/main/kloudGames.ts:500-510`, `750-793` — precedente de elevação por
  operação e cancelamento 1223.
- `kolnd-hub/src/shared/updates.ts:7-8`, `399-408`; `kolnd-hub/src/main/appUpdates.ts:470-567`
  — updater próprio do Hub, sem `electron-updater`.
- `kolnd-hub/scripts/build-absolem.ps1:1-6`, `24-27` — cópia do `win-unpacked` para o
  bundle.
