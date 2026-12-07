# ⚡ Kolnd Hub

Hub centralizado para iniciar, parar e monitorar os programas do ecossistema Kolnd, com interface desktop moderna (glassmorphism), bandeja do sistema e logs ao vivo.

> Contribuidores e agentes: regras operacionais em [AGENTS.md](AGENTS.md) e arquitetura técnica (processos, IPC, store, first-run, segurança) em [../docs/architecture.md](../docs/architecture.md). O histórico de mudanças fica em [../CHANGELOG.md](../CHANGELOG.md) (atualizado a cada release — ver "Como manter" lá).

## Stack

- Electron 28 + electron-vite
- React 18 + TypeScript
- Tailwind CSS 3 + Framer Motion
- lucide-react (ícones)

## Pré-requisitos

- **Node.js 22 LTS** (ou superior) e npm 10+ — a versão alvo está declarada em `.nvmrc`/`.node-version` (`22`) e em `engines` no `package.json`; com [nvm](https://github.com/nvm-sh/nvm) (ou fnm/volta), rode `nvm use` na pasta `kolnd-hub/` para ativar a versão certa
- O `.npmrc` do projeto define `engine-strict=true`: `npm install`/`npm ci` com Node abaixo do mínimo falha cedo, com erro claro de `engines`, em vez de quebrar em silêncio no toolchain (electron-vite, ESLint, Vitest)
- Windows (o gerenciamento de processos usa `tree-kill`/`taskkill`)

## Comandos

```bash
npm install       # instala as dependências
npm run dev       # abre o app em modo desenvolvimento (HMR)
npm run build     # gera os bundles em out/
npm run package   # gera os bundles + instalador NSIS em dist/

npm run typecheck # tsc --noEmit nos projetos main e renderer
npm test          # testes unitários (Vitest) de renderer/lib e main
npm run test:coverage # testes + relatório de cobertura (V8) em ./coverage
npm run test:e2e   # smoke E2E do Hub: build + Playwright no Electron real
npm run lint      # ESLint (flat config, typescript-eslint + react-hooks)
npm run format    # Prettier --write

npm run verify    # typecheck → lint → format:check → testes (gate único pré-commit)
npm run verify:build # verify + build (gate completo antes de empacotar)
```

### Recursos embarcados

- **PresentMon 2.6.0 x64 (MIT)** — motor da faixa de FPS do HUD. O binário não vai
  para o git: `scripts/fetch-presentmon.ps1` baixa do release oficial, confere
  tamanho/SHA-256/Authenticode e grava `resources/fps/pins.json`. O app **nunca**
  baixa o motor em runtime e o instalador o embute via `extraResources`.

### Sobreposição (HUD)

- Painel translúcido com **um único fundo** `rgba(8, 12, 17)` (cartão arredondado, sem borda nem cartões internos). A **opacidade do fundo** vai de 0% a 100% (padrão **60%**) e é aplicada na hora pelo controle **Opacidade do fundo** da aba Monitor; em 0% ficam só os textos. Todo texto mantém contorno escuro nas 8 direções para permanecer legível sobre cenas claras ou escuras, e as seções têm cores próprias — FPS em verde, CPU em laranja, GPU em amarelo, RAM em verde e energia em ciano. A VRAM aparece em GB (`2,2/8,0 GB`) para caber com a fonte maior. Sem `backdrop-filter`/blur.
- Abre e fecha pelo atalho global (padrão `Shift+Insert`, configurável e desativável em **Configurações → Atalhos e modo foco**) ou pelo switch da aba **Meu PC → Monitor**. Fica sempre no topo, no canto superior esquerdo, sem roubar foco e com os cliques atravessando para o jogo.
- O bloco **Itens exibidos** do card liga/desliga cada informação na hora — FPS, CPU, GPU, RAM, energia e hora da atualização — e oferece **Restaurar itens padrão**. Cada grupo (FPS, CPU, GPU, RAM, Energia e Rodapé) tem uma **chave mestra** que liga/desliga todos os itens daquele grupo de uma vez, mostrando estado misto quando só parte está ligada. A preferência fica em `hud.items` no electron-store; configuração antiga sem a chave abre com o padrão (FPS, CPU, GPU, uso da RAM e consumo total ligados; ocupação/clocks/tensão da RAM, consumo de CPU/GPU/plataforma e hora da atualização desligados), sem migração. É permitido desligar tudo (a janela fica vazia, respeitando o mínimo de 120 px).
- Largura (180–560 px), escala (`compacta`, `normal`, `grande`) e opacidade do fundo (`hud.backgroundOpacity`, sem migração) continuam configuráveis; a altura acompanha o conteúdo.

### Atalhos e modo foco

- Em **Configurações → Atalhos e modo foco**, grave, troque ou **desative** os atalhos globais de **HUD**, **abrir Big Picture** e **alternar modo foco**. A gravação pede pelo menos um modificador (Ctrl, Alt, Shift ou Win), **Esc** cancela, o botão **Desativar** deixa a ação sem atalho e uma combinação já usada pelo próprio Hub ou por outro programa é recusada sem perder o atalho anterior. Os atalhos funcionam com o Hub em segundo plano e ficam no electron-store (`hud.shortcut`, `atalhos`, sem migração).
- O **modo foco** silencia **somente** as notificações nativas do próprio Hub, entrega o badge de não lidas do Chat como zero, esconde os toasts do app e reduz as animações decorativas para o caminho de movimento reduzido. O **Focus Assist do Windows não é alterado** nesta versão e as notificações do site do Chat continuam sob controle do próprio site.
- O foco pode ser ligado/desligado pela UI ou pelo atalho e **continua ativo depois de reiniciar o Hub**. Com **Sair do modo foco quando o jogo terminar** ligado (padrão), o Hub só encerra o foco depois de ter visto um jogo em execução, espera um ciclo de 10 s e reconfere a lista; se outro jogo aparecer, a saída é cancelada. Sem jogo visto, a saída é manual.

### Suspender o Hub durante o jogo

- Em **Configurações → Desempenho**, o switch **Suspender tarefas do Hub durante o jogo** (padrão **desligado**) reduz o trabalho automático enquanto um jogo **cadastrado na Biblioteca** está aberto — não importa se foi aberto pelo Hub, Steam, Epic ou outro launcher.
- **Pausa:** limpeza automática de RAM, coleta do histórico de saúde e a verificação automática de atualização feita na abertura (a checagem **manual** continua). **Continua:** FPS/PresentMon, HUD, sensores do Monitor, tempo de jogo (com flush nas transições), ações iniciadas por você (winget, Saúde, Limpeza, Benchmark, Rede/DNS) e **toda** desinstalação — que também bloqueia a entrada em suspensão. Nada de prioridade/afinidade agressiva: o Hub só deixa de iniciar trabalho novo.
- Ao fechar o jogo, tudo retoma automaticamente; a checagem automática de atualização roda **uma vez** por abertura. O aviso por notificação é opt-in separado e silencioso (no máximo uma vez por sessão).
- A detecção reaproveita o **mesmo agendador de processos** do Hub, sem polling novo; com a feature ligada, a janela oculta sobe de 60 s para 30 s (visível continua 15 s), então a latência é de até 30 s. A preferência fica em `gameSuspension` no electron-store, com default + normalizador e **sem migração**. Só jogos da Biblioteca são detectados e **nada sai deste PC**; desligue no mesmo card a qualquer momento.

## Qualidade e CI

- **Vitest** cobre a lógica pura (`lib/startup.ts`, `lib/appsConfig.ts`, `main/commandLine.ts`, `main/steamScanner.ts`, `main/wingetUpdater.ts`) — sem Electron, sem DOM.
- **ESLint 10** (flat config) + **Prettier** mantêm o estilo consistente.
- **GitHub Actions** (`.github/workflows/ci.yml`, `windows-latest`): `npm ci` → **Audit (informativo)** → typecheck → lint → format:check → testes → **Coverage (informativo)** → build → `npm run package` → **Generate SHA256SUMS** (informativo; gera `dist/SHA256SUMS.txt`). Artefatos: `dist/Kolnd Hub Setup *.exe` + `dist/SHA256SUMS.txt` e `coverage/` (ambos 7 dias).
- **PR automático `Dev` → `main`** (`.github/workflows/dev-to-main-pr.yml`): cada push em `Dev` mantém **um único** PR aberto para `main`. Se ainda não existe PR, ele é criado; se já existe, **só a descrição é atualizada** (os commits novos entram sozinhos, porque o head do PR é a própria `Dev`). O bloco automático fica entre os marcadores `<!-- dev-to-main:auto:start -->` / `<!-- dev-to-main:auto:end -->`, então texto escrito à mão fora deles é preservado. Requer **"Allow GitHub Actions to create and approve pull requests"** em Settings → Actions → General (ou o secret `PR_TOKEN`, PAT com `pull-requests: write`; com o `GITHUB_TOKEN` o PR não dispara os checks de `pull_request` — limitação do GitHub —, mas o push em `Dev` continua rodando o CI).

- **Baseline de bundle do renderer (16/11/2026)**: números e comando de reprodução (`$env:BUNDLE_ANALYZE='1'; npm run build`, gera `dist/bundle-report.html`, gitignored) em [`../docs/bundle-baseline.md`](../docs/bundle-baseline.md).

### Cobertura de testes (V8)

- `npm run test:coverage` roda `vitest run --coverage` (provider **V8**, reporters `text`/`html`/`lcov`, saída em `kolnd-hub/coverage/`, gitignored).
- **Medição atual (24/11/2026, 1.893 testes passando):** `src/main` **93,83%** linhas (86,68% branches, 97,13% funções); `src/shared` **98,13%** linhas; `src/preload` **100%** (contrato de `window.api`); `renderer/src/lib` **98,97%** linhas; `renderer/src/hooks` **99,64%** linhas. "All files" ≈ **95,06%**.
- **Limiares** (`vitest.config.ts`): `src/main/**` ≥ **90%** linhas/statements, ≥84% branches, ≥94% funções; `src/shared/**`, `src/preload/**` e `renderer/src/lib/**` ≥ **95%** linhas; `renderer/src/hooks/**` ≥ **96%** linhas — margem de ~2–4 p.p. abaixo do medido. Bootstrap/glue (`src/main/index.ts`, `App.tsx`, `main.tsx`, `components/**`, arquivos só de tipos) ficam fora da medição e são cobertos pelo e2e. No CI o step **Coverage (informativo)** continua com `continue-on-error: true` (falha de limiar = sinal de regressão, não build quebrado).
- `npm test` (sem coverage) permanece inalterado e é o gate de `npm run verify`.

### Smoke E2E (Playwright)

- `npm run test:e2e` encadeia `npm run build` + `playwright test --config=tests/e2e/playwright.config.ts`. O smoke (`tests/e2e/smoke.spec.ts`) abre o Hub no **Electron real**, espera o Dashboard, clica no 1º card e confere o modal de detalhe (abre; `Esc` fecha); ao final exige zero invocações de `winget`/`msiexec` (via `stubs.log`).
- O `tests/e2e/big-picture.spec.ts` cobre a entrada pela topbar, a tela cheia real (`BrowserWindow.isFullScreen()` lido no main), o estado vazio ou o carrossel, a navegação por `ArrowRight` e a saída com `Esc` restaurando a janela. O teste semeia jogos de mentira e não abre jogo real; **gamepad não é simulado** (a Gamepad API não recebe eventos confiáveis pelo Playwright), então o controle fica na checklist manual.
- **Pré-requisitos:** Windows com display disponível (o Electron abre janela real — não é headless-first) e o build em `out/` (o script já faz `npm run build` antes). `npx playwright install` **não** é necessário: o smoke usa o Electron do próprio projeto, não navegadores baixados.
- **Isolamento:** `userData` vai para um diretório temporário com `first-run-complete.flag` semeada (via env `KOLDND_HUB_TEST_USERDATA`, ver o hook documentado em `src/main/index.ts`) — nada em `%APPDATA%\kolnd-hub` real é lido/gravado; o teardown (`global-teardown.ts`) remove o diretório.
- **Stubs:** `winget.exe`/`msiexec.exe` são PEs compilados em runtime via Add-Type do .NET Framework (`tests/e2e/stubs.ts`) — `spawn('winget')` sem shell exige executável de verdade no Windows. Cada stub anexa `<nome> <args>` a `stubs.log` e sai com 0. O smoke não invoca nenhum dos dois; o stub existe como mecanismo para futuros fluxos E2E.
- `tests/e2e/` fica **fora** do Vitest (`vitest.config.ts` intacto) e dos testes unitários.
- **Job `e2e` no CI: NÃO habilitado** (decisão à parte do usuário — tarefa 04-4.1, T9). `windows-latest` tem sessão com display, mas o custo/runner é uma decisão separada; por padrão o smoke roda localmente.

### Auditoria de dependências e segurança (CI)

- **Audit (informativo)** — o step `npm audit --audit-level=high` roda em todo push/PR, mas tem `continue-on-error: true`: **não reprova o build**. Ele existe para dar visibilidade a CVEs conhecidas em dependências (ex.: Electron 28 fora de suporte); cada vulnerabilidade high/critical encontrada vira item/issue próprio, não é corrigida no CI. **Bloqueante é uma promoção futura**: só tornar o step bloqueante depois de zerar os highs atuais — até lá, falha de audit no log = sinal de atenção, não de build quebrado.
- **CodeQL** (`.github/workflows/codeql.yml`) — análise estática `javascript-typescript` em push (`main`/`Dev`), PRs e schedule semanal (`ubuntu-latest`, build-mode `none`). O repositório é **público**, então o CodeQL roda gratuitamente; resultados aparecem na aba **Security** → code scanning (primeiro run em 13/11/2026: verde, 0 alertas).

### Acessibilidade (a11y)

- **Acessibilidade de cor/foco (8.2 — 16/11/2026)**: tokens de texto acessível no `tailwind.config.js` (`muted` #cbd5e1 · `subtle` #94a3b8 · `nintendo-400` · `playstation-300/400` · `steam-blue-light` · `neon-purple-light`) e `:focus-visible` global no `index.css` (anel 2px neon-cyan + offset 2px). Pares texto/fundo medidos pela fórmula WCAG: ver `../docs/a11y-contrast-audit.md`.
- **Lint de a11y** — `eslint-plugin-jsx-a11y` (perfil `recommended` via flat config, `eslint.config.mjs`) cobre **só `src/renderer/**/*.{ts,tsx}`**; main/preload não têm JSX. Rode com `npm run lint` (o mesmo gate de sempre — as regras a11y são parte dele, sem script separado).
- **Estado (8.1 — 16/11/2026)**: 0 erros do plugin. Modais do Hub usam o focus trap compartilhado em `src/renderer/src/lib/useFocusTrap.ts` (foco inicial no `[data-autofocus]` ou no 1º focável, Tab/Shift+Tab ciclam, foco devolvido a quem abriu; Esc fica a cargo de cada modal). Regiões de status de processo e logs ao vivo usam `aria-live="polite"` (Dashboard, `AppDetailModal`, passos de desinstalação).
- **Exceção de peer dep conhecida**: o plugin ainda não declara suporte a ESLint 10, então o `.npmrc` carrega `legacy-peer-deps=true` (necessário para `npm ci` reproduzir o lockfile). Reavaliar quando sair release com peer `eslint@^10`.
- **Teste manual com leitor de tela (NVDA): pendente** — ver checklist no PR/commit da tarefa 8.1. `prefers-reduced-motion` (8.4) é tarefa à parte. Contraste/foco visível (8.2): implementado — ver `../docs/a11y-contrast-audit.md`.

## Verificação pré-commit: `npm run verify`

Um único comando roda toda a porta de qualidade local, na ordem:

```bash
npm run verify        # typecheck && lint && format:check && test
npm run verify:build  # verify + build (gate completo antes de empacotar)
```

Falha no primeiro gate interrompe a sequência no lugar certo (typecheck antes de lint, lint antes de format, format antes dos testes). Exit code ≠ 0 se qualquer gate falhar.

Checklist antes de **todo commit/PR**:

- [ ] `npm run verify` verde (obrigatório)
- [ ] `npm run verify:build` verde se você mexeu em build/empacotamento/dependências
- [ ] README/docs atualizados quando o comportamento mudou

> **Sessões de agente (OpenCode e afins):** nunca commite — nem declare uma tarefa concluída — sem `npm run verify` ter passado. É o gate único que substitui rodar os quatro comandos à mão e deve preceder qualquer `git commit`/`git push`.
>
> Não há husky/lint-staged configurados (decisão: zero dependência nova); o hook local é a disciplina de quem commita. Se o projeto quiser hooks automáticos no futuro, é uma decisão à parte (nova devDependency).

## Primeira execução

Na primeira abertura, o app detecta a ausência do marcador `first-run-complete.flag` (salvo em `%APPDATA%\kolnd-hub`) e exibe uma tela de instalação com as etapas:

1. **Verificação de dependências** — Python e pip;
2. **Python** — instala silenciosamente via `winget` (`--silent --accept-package-agreements`), apenas se necessário;
3. **Kloud Games** — instala o MSI embutido em `resources/programs/kloud-games/KLOUD_GAMES.msi` via UAC (assistente visível: `msiexec /i … /norestart`, elevado com `Start-Process -Verb RunAs` — não usa `/quiet`). Falha aqui **não bloqueia** o uso do Hub;
4. **Programas** — verifica a implantação do Kloud Games e do Absolem;
5. **Finalização** — salva os comandos/diretórios padrão e grava o marcador de primeira execução.

Nas próximas aberturas o app vai direto para o dashboard. A flag fica em `%APPDATA%\kolnd-hub\first-run-complete.flag`.

O roteiro de validação desse fluxo em máquina/VM limpa — pré-requisitos, passos com checkbox, cenários de falha (winget ausente, UAC negado), logs a observar e limitações — está em [`../docs/FIRST-RUN-CHECKLIST.md`](../docs/FIRST-RUN-CHECKLIST.md). **Status real: checklist preparado (15/11/2026); execução em VM pendente — o fluxo ainda não foi validado em ambiente limpo.**

## Gerando o instalador com tudo embutido

> O processo completo de release — bump de versão, teste em máquina limpa, build, verificação da desinstalação e publicação com checksum — está em [`../docs/RELEASE.md`](../docs/RELEASE.md) (fonte única do processo; este README não o duplica).

### Convenção de tags do updater

O updater compara a tag da release com o `version` do `package.json` por SemVer. A tag canônica continua `vX.Y.Z`; tags `vX.Y` também são aceitas e normalizadas para `X.Y.0` (compatibilidade com o histórico `v1.0`…`v1.3`). **Republicar a mesma versão não gera banner** (`1.3.0 == 1.3.0`) — toda re-publicação exige bump de patch. Detalhes no Passo 7 de [`../docs/RELEASE.md`](../docs/RELEASE.md).

O instalador único (`Kolnd Hub Setup <versão>.exe`) embute os programas que o Hub precisa, via `extraResources` no `electron-builder.yml` (eles ficam em `<instalação>/resources/programs/...`):

| Programa    | Origem                         | Status                                                                                                                                            |
| ----------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Absolem     | `Absolem/` (Electron)          | ✅ Embutido no instalador em `resources/programs/Absolem` (build `win-unpacked`, roda da pasta; dados em `%APPDATA%\absolem`)                     |
| Kloud Games | `kloud-games/` (CMake + MSYS2) | ✅ Embutido como MSI (`resources/programs/kloud-games/KLOUD_GAMES.msi`, ~53 MB), instalado na primeira execução em `C:\Program Files\KLOUD_GAMES` |

Na raiz do repositório, `build-installer.bat` faz tudo em um comando: compila o Kloud Games e gera o MSI (`scripts/build-kloud-games.ps1`), depois empacota o Hub (`npm run package`) e, ao final, gera `dist/SHA256SUMS.txt` (passo best-effort — falha do hash não quebra o build). Para o passo a passo:

```bash
# 1) compilar o Kloud Games e gerar o MSI (heavy: MSYS2 + toolchain, ~30-60 min)
powershell -ExecutionPolicy Bypass -File scripts\build-kloud-games.ps1

# 2) reconstruir o Absolem (opcional, Electron; -SkipBuild reaproveita o dist\win-unpacked)
powershell -ExecutionPolicy Bypass -File scripts\build-absolem.ps1

# 3) gerar o instalador
npm run package
```

Ou tudo de uma vez (Kloud Games + Absolem + instalador):

```bash
powershell -ExecutionPolicy Bypass -File scripts\build-all.ps1
# opções: -SkipKloudGames, -SkipAbsolem, -SkipPackage
```

Depois de rodar a build de um programa, rode `npm run package` de novo para que o instalador pegue a versão nova.

> Verificação pós-package (confere o payload do bundle real no instalador): `powershell -NoProfile -File scripts\verify-release.ps1` — ver [`../docs/RELEASE.md`](../docs/RELEASE.md).

> **Dados do Absolem**: o app grava os dados em `%APPDATA%\absolem` (fora da instalação). Desinstalar o Kolnd Hub remove o programa em `resources\programs\Absolem`; a pasta `%APPDATA%\absolem` é apagada somente se você escolher a opção irreversível **"Apagar também meus dados e configurações"** no botão do Hub.

## Verificar integridade

O build (`build-installer.bat`, passo final) e o CI geram `kolnd-hub/dist/SHA256SUMS.txt` com o SHA-256 dos artefatos finais — `KLOUD_GAMES.msi` e `Kolnd Hub Setup <versão>.exe` — uma linha por arquivo presente, no formato `<hash>  <nome do arquivo>`. A verificação de autenticidade do MSI (Authenticode + SHA-256 no log de build, e SHA-256 no log do app antes do `msiexec` elevado) é **informativa** até a assinatura de código (02-2.4) — não bloqueia build nem instalação. Na release, anexe o `SHA256SUMS.txt` junto com os binários (ver [`../docs/RELEASE.md`](../docs/RELEASE.md), Passo 7). Para gerar/regerar manualmente:

```powershell
powershell -NoProfile -File scripts\gen-sha256sums.ps1
```

Para conferir um artefato baixado:

```powershell
Get-FileHash -Algorithm SHA256 "Kolnd Hub Setup <versao>.exe"
# compare o Hash exibido com a linha correspondente em SHA256SUMS.txt
```

## Como usar

1. Abra o app e clique em **Iniciar** no card do programa.
2. Clique no card para ver detalhes, abrir a pasta e acompanhar os **logs**.
3. Use o botão **?** no card para ver a explicação da ferramenta e dicas de uso.
4. O botão **X** (e Alt+F4) manda o app para a bandeja; use o ícone da bandeja para reabrir.
   Para encerrar de verdade, use **Mais → Encerrar Hub** ou o **Sair** da bandeja.
5. Em **Configurações**, ajuste comando e diretório de trabalho de cada programa.

### Big Picture

- Abra pelo botão **Big Picture** da topbar, pelo item do mega menu **Mais**, pelo card **Big Picture** em Configurações → **Abrir Big Picture** ou por um atalho global configurável em **Configurações → Atalhos e modo foco** (o atalho usa a mesma entrada do botão).
- Também abre direto pela linha de comando: `Kolnd Hub.exe --bigpicture` inicia já no modo. Com o Hub aberto, uma segunda instância com a mesma flag foca a janela existente e entra no Big Picture em vez de abrir outro processo; a flag vence `--hidden` e é ignorada na primeira execução (o assistente de instalação sempre aparece).
- A janela principal vai para **tela cheia** no monitor escolhido e o Hub fica coberto por um carrossel com um jogo em foco por vez. O `Layout` e o Chat continuam montados atrás do overlay — login e sala são preservados.
- Navegue com **D-pad ←/→**, analógico esquerdo, teclado **←/→**, roda do mouse ou clique em um vizinho; **LB/RB** pulam 5 jogos.
- O ícone em foco é 10% maior que antes (264 px) e os vizinhos continuam em 62,5%/50% do tamanho, sem sobrepor o foco nem serem cortados.
- **A/Enter/clique no centro** abre o jogo. **Esc** ou **Menu/Start** abrem o **menu de opções**; **B** (com o menu fechado) sai do modo.
- O menu de opções tem **Continuar**, **HUD ligado/desligado**, **Configurações do Big Picture**, **Definir banner…**, **Remover banner** (só quando o jogo em foco tem capa), **Sair do Big Picture**, **Desligar o PC** e **Fechar o Kolnd Hub**. As duas últimas pedem confirmação dentro do próprio menu.
- No menu, navegue com **↑/↓**, **←/→** ou as teclas **A**/**D** (e D-pad/analógico no controle); **Enter/Espaço/A** confirmam e **Esc/B** voltam um nível (cancelam a confirmação ou fecham o menu).
- **Desligar o PC** chama `shutdown.exe /s /t 0` sem shell e **sem `/f`** — o Windows avisa os aplicativos e o Hub não encerra a si mesmo. Durante uma desinstalação em andamento o pedido é recusado.
- O **fundo** usa a capa do jogo em foco com **blur leve**; sem capa e sem banner online, mantém o ícone desfocado de sempre. Nesta versão a arte de capa/banner ficou bem mais visível: blur de 2 px e opacidade 85% (sem a ampliação 1,15× que existia para esconder a borda do blur); o ícone desfocado continua igual (34 px/opacidade 35%). **O banner é a mesma capa da Biblioteca**: "Definir banner…" reaproveita o pipeline de capa (`pick-cover` → `set-cover` → `games:update`) e o fundo troca na hora. Quando o jogo tem `steamAppId` e nenhuma capa escolhida, o fundo usa a arte horizontal da Steam por appid (`library_hero.jpg`, com plano B em `header.jpg`), entregue como `data:` URL pelo main — a CSP não muda.
- O botão configurado (padrão **R3**) alterna o HUD de desempenho; a tecla **H** faz o mesmo sem controle.
- Em **Configurações → Big Picture**, escolha o monitor (com **Atualizar**), capture o botão do HUD e ligue/desligue os efeitos sonoros. Sem monitor configurado/conectado, o modo abre no principal.
- Ao sair, a janela volta ao tamanho, posição e estado maximizado/tela cheia anteriores. A entrada dura **~1,7 s**: a captura da tela antiga se desintegra em **32.400 partículas em 1080p** (célula 8 px, teto 48.000; 1080p = 240×135; ~10,5k no tier `low`, célula 14 px/teto 14.000) em WebGL2 que remontam a **própria composição do Big Picture** (fundo, foco, vizinhos, textos e acento) em tela cheia, com crossfade curto no fim — **sem moldura nem miniatura**. A **saída dura ~1,1 s** e faz o caminho inverso B→A: a composição do BP se desintegra e remonta a captura da tela do app (`direction: exit`), sem fade para o BP; a captura feita na entrada é mantida até o fim da saída. Sem WebGL2, alvo/captura falhando ou FPS abaixo de 30, vira um **fade de 250 ms** (captura ausente/inválida mantém a coreografia antiga: 1,18 s na entrada e 500 ms na saída); pode ser pulada por qualquer tecla e vira um **fade de 150 ms** nas duas direções com `prefers-reduced-motion`. O áudio tem camadas distintas por direção — riser + shimmer + impacto na entrada (≤ 0,35) e whoosh reverso + fechamento na saída (≤ 0,30) — e em reduced toca só o impacto a 40%.
- Controles são suportados pelo mapeamento **standard** da Gamepad API; controles fora desse mapeamento podem não responder. O botão Guide/PS não é usado.

### Saúde da biblioteca

- Na **Biblioteca**, o card **Saúde da biblioteca** resume os problemas acionáveis dos jogos já cadastrados. Ele só aparece com a biblioteca carregada e não vazia; some durante o carregamento, em erro de leitura ou com a biblioteca vazia.
- São quatro verificações, todas com dados locais: **executável ausente**, **pouco espaço no disco do jogo**, **capa ausente** e **entradas duplicadas**. O resumo mostra os jogos verificados, a quantidade por tipo e o estado geral (saudável, atenção ou crítico); a lista detalha cada item e a ação recomendada.
- **Pouco espaço** usa o snapshot local de volumes e marca o disco quando há menos de **10 GiB livres** **ou** menos de **5%** do volume. Volume sem leitura confiável não é marcado (desconhecido não vira problema). O check é informativo: nada é limpo automaticamente.
- **Capa** usa o cache da própria grade: sem capa e sem `steamAppId`, o item é de atenção; sem capa com `steamAppId`, vira um aviso informativo de banner online possível, recolhido e fora da contagem de problemas. Nenhum banner é baixado.
- **Duplicatas** agrupam por sinais fortes (mesmo `steamAppId`, mesmo executável ou mesma pasta normalizada) e, como sinal fraco, mesmo nome + mesma origem ("possível duplicata"). O painel nunca mescla nem apaga sozinho: cada jogo do grupo tem **Editar** e **Remover**.
- As ações abrem os modais existentes: **Corrigir** abre **Editar Game**; **Definir capa** abre o mesmo modal já focado na capa; **Remover** (inclusive duplicata) passa pelo **modal de confirmação** e remove só o jogo confirmado. O modo de seleção em lote continua removendo exatamente os itens marcados.
- **Verificar de novo** relê os executáveis e o espaço em disco **sem UAC** e sem rede. Se a leitura de discos falhar, o painel avisa que o check de espaço ficou de fora, em vez de considerar os jogos saudáveis ou doentes por omissão. O painel é somente leitura por padrão e não persiste histórico.

### Análise de espaço (treemap)

- Em **Meu PC → Saúde → Discos**, o botão **Analisar espaço** abre um modal para escolher um volume ou outra pasta. A varredura é **somente leitura**: lê nomes e tamanhos de arquivos, nunca o conteúdo, e não apaga, move, renomeia nem altera nada — também não pede administrador (UAC).
- O resultado mostra o total lido, as maiores pastas filhas em um **treemap** (com a alternativa acessível **Ver como lista**), os maiores arquivos e as contagens de itens sem acesso, pastas protegidas e links ignorados. A navegação permite analisar uma pasta filha ou a pasta acima, além de **Abrir no Explorer**.
- A análise é **cancelável** e tem limites explícitos: profundidade de 12 níveis, 250.000 entradas e 60 segundos, com progresso atualizado no máximo a cada 150 ms. Ao atingir um limite ou cancelar, o que já foi lido é preservado e a tela marca o resultado como **Parcial** ou **Cancelada** — nunca apresenta um total incompleto como definitivo.
- Pastas do sistema (`Windows`, `$Recycle.Bin` e `System Volume Information`) não são varridas e aparecem contadas no resumo; se a própria raiz escolhida for uma delas, a análise é recusada. Links e junctions nunca são seguidos.
- Volumes removíveis, de rede e caminhos UNC pedem confirmação antes de começar, porque podem ser lentos ou ficar indisponíveis no meio da leitura.
- **Abrir no Explorer** só funciona para caminhos da última raiz analisada: o main revalida o caminho, abre pastas e apenas revela arquivos — nunca executa o arquivo. Nenhum caminho, nome de arquivo ou resultado é enviado para fora da máquina ou gravado no store.

### Tendência e alertas de saúde

- Em **Meu PC → Saúde → Visão geral**, a seção **Tendência** mostra o histórico local de temperatura de CPU/GPU e de desgaste dos discos, com gráficos SVG acessíveis (resumo textual e tabela em “Ver dados”) e o botão **Limpar histórico**. O Hub coleta **uma amostra a cada 30 minutos** (e uma imediatamente ao abrir), só enquanto está aberto.
- O histórico é **agregado e limitado**: no máximo **500 amostras ou 30 dias**, com poda em toda gravação. Ficam apenas métricas (temperaturas, uso de RAM, id do disco/DeviceId, saúde, desgaste, temperatura e letra/percentual livre dos volumes). **Nunca** são gravados nome do PC/usuário, serial, nome do disco, rótulo do volume, IP ou MAC, e nada é enviado para fora da máquina.
- **Desgaste/temperatura de disco** só entram no histórico quando já existe uma leitura **autorizada com administrador** (o clique em “Detalhes com administrador” grava uma amostra). O amostrador automático usa só a leitura básica/cache e **nunca abre UAC sozinho**.
- **Alertas nativos opt-in** (default **desligado**): CPU/GPU ≥ 85 °C, desgaste ≥ 80% (crítico ≥ 90%) e volume com menos de 10% livre. Há histerese para não repetir o aviso todo dia, no máximo **1 notificação por dia por tipo**, e a notificação é agregada. O clique abre **Meu PC → Saúde** na seção certa (Visão geral para CPU/GPU, Discos para qualquer alerta de disco). Durante uma desinstalação ou no modo foco, nada é notificado.
- Em **Meu PC → Saúde → Discos**, cada card mostra o histórico de desgaste/temperatura daquele disco (mini-gráfico e “82% → 84% em N leituras”) quando existem pelo menos duas leituras autorizadas; sem elas, nada é inventado. Com o jogo em execução (suspensão opt-in), a coleta é adiada e acontece imediatamente ao retomar.

### Rede e DNS

- Em **Meu PC → Saúde → Rede e DNS**, clique em **Testar** para medir o gateway padrão (latência, perda e jitter), a conectividade TCP neutra (1.1.1.1 e 8.8.8.8 na porta 443) e o tempo de resolução DNS.
- O ranking compara **Cloudflare**, **Google**, **Quad9**, **OpenDNS** e o **DNS atual do adaptador** em domínios neutros (`example.com`, `cloudflare.com` e `wikipedia.org`), com mediana, p95 e taxa de sucesso. Candidatos sem resposta aparecem por último, sem número inventado.
- **Usar melhor DNS** aplica os servidores do primeiro colocado no adaptador escolhido com **um único UAC**. O DNS anterior é salvo localmente antes da alteração; **Desfazer** restaura a configuração anterior pelo mesmo caminho elevado e limpa o backup. Se você cancelar o UAC, nada muda.
- Adaptadores **ZeroTier, Hyper-V, VPN, TAP e loopback** são listados como ignorados e nunca recebem DNS — o acesso remoto e o Kloud Games continuam funcionando. Com mais de um adaptador físico, um seletor define onde aplicar.
- **Privacidade**: o teste consulta somente os domínios neutros acima; nenhum domínio seu, histórico ou URL é lido, logado ou enviado. Depois de aplicar, apenas as consultas normais do sistema passam pelo provedor escolhido. Não há speedtest de download nem DoH nesta versão.

### Caches de jogos

- Em **Meu PC → Saúde → Limpeza**, abaixo dos arquivos temporários, a seção **Caches de jogos** pré-visualiza os caches conhecidos e seguros: DirectX (`%LOCALAPPDATA%\D3DSCache`), NVIDIA (`DXCache` e `GLCache`), AMD (`DxCache`) e o shadercache de todas as bibliotecas Steam descobertas.
- O preview mostra o caminho com marcadores (`%LOCALAPPDATA%`/`%USERPROFILE%`), o tamanho, a quantidade de arquivos e se o cache está em uso. A medição pode ser parcial (`≥`) quando estoura os limites de tempo/profundidade/entradas — o tamanho exibido nunca é inventado.
- A seleção é sempre explícita (checkboxes desmarcados) e a limpeza só começa depois de um **modal de confirmação próprio**. O renderer envia somente **ids da allowlist**; o main resolve os caminhos, revalida raiz/prefixo e nunca apaga a pasta raiz — apenas o conteúdo.
- Arquivos **em uso ou sem permissão** são mantidos e contados no resultado; o Hub **não pede UAC** nesta feature. Saves, `Documents`, `Saved Games`, `steamapps\common`, `steamapps\workshop`, `userdata`, configurações de jogos, `Windows`, `Prefetch` e o registro ficam fora do escopo por construção.
- **Steam**: o shadercache só é liberado quando nenhum jogo da biblioteca está em execução e a checagem de processos funcionou. Com jogo aberto ou checagem indisponível, o alvo fica bloqueado com o motivo. Só diretórios de appid numéricos são limpos; `temp` e symlinks/junctions são ignorados. O modal avisa que o jogo pode engasgar na primeira execução enquanto recompila os shaders.
- Nada é enviado para fora da máquina, não há telemetria nem persistência nova e os logs registram apenas ids/contadores agregados — nunca o caminho completo do usuário.

Caminhos aceitam:

- caminhos relativos (resolvidos a partir do diretório do Hub), ex.: `../Absolem`
- caminhos absolutos, ex.: `C:\Program Files\KLOUD_GAMES`
- variáveis de ambiente, ex.: `%USERPROFILE%\Documents\My Games\kloud-games`

As configurações são salvas no **electron-store** (`%APPDATA%\kolnd-hub\config.json`, com schema e migrações versionadas — a mais recente é a **'1.14.0'**, que remove as chaves do antigo modo Big Picture), sem mais sumir ao limpar os dados do navegador. Na primeira execução de uma versão com o store novo, o Hub migra automaticamente o que estava no `localStorage` (as chaves antigas viram `.bak`). Se o store estiver indisponível/corrompido, o app cai de volta no `localStorage` e funciona normalmente.

Por padrão os comandos rodam via **shell (cmd.exe)** — preserva aspas e argumentos. Desative "Executar via shell" em Configurações apenas para comandos simples, sem aspas/argumentos complexos: nesse caso a linha é separada em argv e o processo é executado **sem** interpretação de shell.

> ⚠️ A instalação do MSI do Kloud Games na primeira execução **ainda não foi validada em máquina limpa** (sem Python/winget pré-instalados e com UAC aprovado). O checklist reutilizável para essa validação está em [`../docs/FIRST-RUN-CHECKLIST.md`](../docs/FIRST-RUN-CHECKLIST.md) — **preparado (15/11/2026); execução em VM pendente**. Até que ela seja executada e registrada, qualquer afirmação de que o fluxo foi validado seria falsa. O roteiro do processo de release está em [`../docs/RELEASE.md`](../docs/RELEASE.md) (seção "Passo 2 — Teste em máquina limpa").

### Relatório de hardware

- Em **Configurações → Diagnóstico**, os botões **Exportar TXT** e **Exportar JSON** gravam um relatório com CPU, GPU (VRAM e driver), RAM, placa-mãe, discos físicos (modelo, tipo, saúde, tamanho e volumes), as últimas 5 execuções do benchmark (scores e perfis Games/IA/Geral) e o último resultado da Saúde do Windows.
- O arquivo é salvo **somente** no caminho escolhido no diálogo nativo; cancelar não cria arquivo. Nada é copiado para a área de transferência, enviado para a internet ou aberto automaticamente.
- O relatório passa por duas camadas de redação (segredos + dados pessoais): nome do PC/usuário, caminhos `C:\Users\…`, IP/MAC, e-mail, GUID, product key e tokens são removidos, e o próprio arquivo avisa isso.
- Os discos são lidos **sem UAC**. Desgaste, horas ligado e temperatura só existem na leitura com administrador e aparecem como **"não disponível (requer administrador)"** na leitura básica. A **BIOS** aparece como **"não disponível nesta versão"** — o Hub não inventa o dado.

## Primeira execução, UAC e antivírus

Pontos de atenção para quem instala ou distribui o app:

### Prompts de UAC na primeira execução

A instalação do Hub em si (NSIS) é **por usuário** e não pede administrador. Mas a primeira execução dispara dois processos elevados:

1. **Python** — instalado via `winget` (`--silent --accept-package-agreements`), apenas se faltar no sistema;
2. **Kloud Games** — o MSI embutido é instalado com `msiexec /i … /norestart` elevado via `Start-Process -Verb RunAs` — assistente **visível**, sem `/quiet` (instala o serviço `KLOUD_GAMESsvc`, regras de firewall e o autostart).

Se você **negar o UAC do Kloud Games**, a etapa falha mas não bloqueia o uso do Hub — o MSI continua disponível em `<instalação>/resources/programs/kloud-games/KLOUD_GAMES.msi` para instalação manual posterior (`msiexec /i …` como administrador).

### Abrir o Kloud Games sempre pede UAC

**Toda** abertura do Kloud Games pelo Hub é elevada (`Start-Process -Verb RunAs`), em qualquer conta do Windows — não é só na primeira execução. O motivo é a instalação em `C:\Program Files\KLOUD_GAMES`: o app grava todo o estado em `config\` (log, `apps.json`, `state.json`) e guarda os certificados em `config\credentials`, pasta que o `migrate-config.bat` protege de forma que usuários comuns **não conseguem nem ler os `.pem`**. Sem elevação, o `KLOUD_GAMES.exe` morre logo ao subir o HTTPS com `use_certificate_chain_file: Acesso negado` (e o log nem pode ser rotacionado). Se você negar o UAC, o Hub mostra o erro e o app não abre; o processo elevado não é rastreado pelo Hub, então o status "Ativo" vem da detecção por nome (`tasklist`) e o botão **Parar** também pede UAC (`taskkill` elevado).

### Antivírus / falso positivo

Um `.exe` único que dispara outros instaladores pode ser sinalizado como suspeito por heurísticas (comportamento típico de downloader/dropper):

- **Distribua por canal oficial** com o hash SHA-256 publicado junto — facilita a conferência manual.
- **Assine o código** (certificado de assinatura para executáveis). Sem assinatura, o SmartScreen provavelmente exibirá "aplicativo não reconhecido". Com assinatura, alertas heurísticos caem bastante.
- Máquinas corporativas com políticas rígidas (AppLocker, bloqueio de `powershell.exe` com `-Verb RunAs`) podem impedir a instalação silenciosa do MSI — nesse caso, instale o MSI manualmente como administrador.

Um `.exe` sinalizável também pode ser evitado compilando/assinando o instalador e o próprio `KLOUD_GAMES.msi` (WiX). Para distribuição pública, a assinatura de código é pré-requisito prático.

## Desinstalação

Em **Configurações**, no fim da página, a zona **"Zona de perigo"** tem dois botões. Nenhuma desinstalação acontece sem confirmação digitada (`KLOUD_GAMES` ou `Kolnd Hub`, sem diferenciar maiúsculas/minúsculas).

### Desinstalar Kloud Games

Fluxo elevado via UAC — o MSI é per-machine e a limpeza das configurações precisa de Administrador. Um **único UAC** eleva o script inteiro, que roda `msiexec /x {ProductCode} /qn /norestart` **e** a remoção das configurações no mesmo processo (antes, só o `msiexec` era elevado e a limpeza falhava em `Program Files`). Remove:

- Programa e dados em `C:\Program Files\KLOUD_GAMES` (incluindo `config\` e `config\credentials` — usuário, senha e dispositivos pareados);
- Configurações fora da instalação: `%LOCALAPPDATA%\LizardByte\KLOUD_GAMES` (serviço) e `%ProgramData%\KLOUD_GAMES` (undo do driver NVIDIA);
- Serviço `KLOUD_GAMESsvc`;
- Regras de firewall, `PATH` e atalhos do Menu Iniciar.

A pasta `config\` da instalação é criada em runtime — o MSI não a conhece —, então o Hub a apaga no **mesmo processo elevado** do `msiexec` (sem um segundo UAC), somente quando o produto foi removido de fato. Antes do MSI e da limpeza, o Hub para o serviço `KLOUD_GAMESsvc` e encerra o `KLOUD_GAMES.exe` (o serviço pode reerguer o app no meio do `msiexec` e segurar arquivos); a remoção usa **novas tentativas** para arquivos momentaneamente travados. Se algum item de configuração sobreviver — inclusive usuário, senha ou dispositivos pareados —, o laudo final **falha** e instrui a reiniciar o PC e tentar de novo. Uma versão mais nova já instalada (código 1638) preserva as configurações.

O Hub encerra o `KLOUD_GAMES.exe` antes de chamar o MSI — streams Moonlight em andamento são interrompidas; se não conseguir encerrá-lo (duas tentativas falharam), o MSI não é chamado e o erro aparece na tela com a instrução para fechar o Kloud Games manualmente. Se a desinstalação estiver em execução, a seção fica travada (sem clique duplo/segundo botão) e a janela não fecha até o fim.

Se a instalação estiver quebrada, a confirmação oferece saídas honestas em vez de fingir que funcionou: "Remover somente os arquivos restantes" (apaga somente a pasta de instalação detectada — `C:\Program Files\KLOUD_GAMES` — e as configurações por usuário; nunca fora dela, com trava de alvo e de nome da pasta), "Desinstalar pelo registro" (o MSI ainda consta), ou, se só restou o serviço, "Remover serviço agora" (elevado, com confirmação própria).

Este botão **nunca** apaga `%APPDATA%\kolnd-hub` — suas preferências do Hub continuam salvas. Erros/UAC negado aparecem na tela com a causa e a opção de tentar de novo; a desinstalação é idempotente (executar de novo após sucesso parcial converge).

### Desinstalar Kolnd Hub

Funciona **apenas no app empacotado** com desinstalador NSIS presente — em `npm run dev` o botão fica desabilitado de propósito. O desinstalador do Hub é **per-user e não exige administrador**.

Sequência, nesta ordem:

1. **Resolver o desinstalador** (antes de qualquer destruição); se ele não for encontrado, o erro aparece na hora e nada é apagado;
2. **Kloud Games** — o mesmo fluxo do botão acima (com UAC). Se falhar ou você negar o UAC, a sequência pausa e pergunta: **"Desinstalar só o Hub"** (segue sem o Kloud Games) ou **"Cancelar"** (nada é alterado);
3. **Backup** — se você clicou em "Fazer backup dos meus dados" antes de confirmar (opcional, manual), ele já aconteceu e o caminho é registrado no log do fluxo;
4. **Spawn** — inicia o desinstalador NSIS desanexado e o Hub se encerra sozinho (killAll + destroy + `app.quit`). Se o spawn falhar, o Hub **não** fecha e **nada é apagado** — o erro aparece na tela com a instrução: desinstale pelo aplicativo **Configurações do Windows → Aplicativos → Kolnd Hub**;
5. **Wipe** — somente se você escolheu "Apagar também meus dados e configurações (irreversível)": depois do spawn confirmado, encerra os programas abertos pelo Hub e apaga o **conteúdo inteiro** de `%APPDATA%\kolnd-hub` e a pasta `%APPDATA%\absolem` item a item, tolerando falhas individuais (antivírus/arquivo travado) — os itens que falharem são listados no final. Com "Manter meus dados", as duas pastas ficam intactas.

O **NSIS não mudou**: `deleteAppDataOnUninstall: false` no `electron-builder.yml` permanece — o desinstalador do Windows **não** apaga `%APPDATA%\kolnd-hub` nem `%APPDATA%\absolem` por conta própria, ou seja, `config.json` (electron-store), a flag de primeira execução e `logs\kolnd-hub.log` sobrevivem por padrão. A decisão de apagar ou manter os dados é sempre sua, na confirmação do Hub ("Apagar também meus dados e configurações" é a única coisa que os remove). Em compensação, **o NSIS sempre remove o diretório de instalação inteiro** (`%LOCALAPPDATA%\Programs\Kolnd Hub`), incluindo `resources\programs\Absolem`. O texto completo está na seção "O que acontece com seus dados" do README raiz.

### Dados do usuário e logs

- `%APPDATA%\kolnd-hub` e `%APPDATA%\absolem` são **preservados por padrão** — inclusive `config.json`, `first-run-complete.flag`, `logs\kolnd-hub.log`, a memória SQLite e a chave cifrada do Absolem. Apagados **somente** pela opção irreversível acima (ou manualmente por você). O que o NSIS **sempre** remove é o diretório de instalação (`%LOCALAPPDATA%\Programs\Kolnd Hub`), incluindo `resources\programs\Absolem` (ver a seção "Desinstalar Kolnd Hub" acima e o README raiz).
- **"Fazer backup dos meus dados"** copia `%APPDATA%\kolnd-hub` para `Documentos\KolndHub-Backup-AAAAMMDD-HHmmss`; execuções repetidas criam sufixos `-2`, `-3`, … — nunca sobrescreve um backup existente. O backup **não** inclui `%APPDATA%\absolem`.
- **Logs**: `%APPDATA%\kolnd-hub\logs\kloud-games-uninstall.log` registra o fluxo do Kloud Games (etapas, código de retorno do `msiexec`, laudo final) — inclusive a pausa da etapa do Kloud no fluxo do Hub (UAC negado etc.). O log completo do fluxo do Hub aparece **ao vivo** no modal de progresso; não há arquivo próprio para ele além desse. O botão **"Abrir pasta de logs"** (nas telas de resultado/erro) abre `%APPDATA%\kolnd-hub\logs` no Explorer.
- **Registro de uso local**: `%APPDATA%\kolnd-hub\logs\usage-AAAA-MM-DD.jsonl` guarda um evento JSON por linha (sessões, páginas, programas/jogos abertos e exportar/importar configuração), com duração da sessão. A retenção é configurável em **Configurações → Registro de uso** (7/30/90 dias, padrão 30) e a poda apaga **somente** `usage-*.jsonl` — `kolnd-hub.log*` nunca é tocado. Fica só neste PC, sem rede/telemetria; nunca grava comandos, caminhos de executáveis, IPs ou tokens. No mesmo lugar você pode desligar o registro, ver/filtrar os eventos, exportar JSON/CSV e limpar o histórico.
- A preferência **"Iniciar Kloud Games junto com o Kolnd Hub"** (`launchKloudOnStart`) fica no `config.json` — sobrevive à desinstalação se os dados forem mantidos; quem decide apagá-la é a opção irreversível.
- Códigos de retorno **3010** e **1641** do `msiexec` significam "reinício necessário" — sucesso com aviso, não erro.

## Programas gerenciados

| Programa    | Comando padrão                                 | Observação                                                                                                           |
| ----------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Absolem     | `Absolem.exe`                                  | Embutido no instalador em `resources/programs/Absolem` (build Electron; dados em `%APPDATA%\absolem`)                |
| Kloud Games | `"%ProgramFiles%\KLOUD_GAMES\KLOUD_GAMES.exe"` | Embutido como MSI; instalado na primeira execução em `C:\Program Files\KLOUD_GAMES` (serviço + firewall + autostart) |

## Estrutura

```
src/
├── main/          # processo principal, janela, tray, IPC, primeira execução
│                  # (firstRun*, dependencyChecker, silentInstaller,
│                  #  programsDeployer, store), gerenciamento de processos
├── preload/       # bridge segura (contextBridge; sandbox habilitado)
├── shared/        # tipos/consts compartilhados main/preload/renderer
└── renderer/      # React (Dashboard, Settings, Inicialização, FirstRunInstall…)
                   # config via electron-store com fallback localStorage (lib/hubConfig.ts)
```

## Solução de problemas

- **Desinstalação do Kloud Games (dev)**: os botões "Desinstalar Kloud Games" e "Desinstalar Kolnd Hub" ficam em Configurações → **Zona de perigo**. O Kloud Games pode ser desinstalado normalmente mesmo em `npm run dev`; o desinstalador do Hub (NSIS) **só funciona no app empacotado** (em dev o botão fica desabilitado de propósito). Após qualquer desinstalação do Kloud Games, na próxima abertura o Hub reinstala o MSI normalmente — o fluxo de 1ª execução não depende de nada além do estado zerado em `%APPDATA%\kolnd-hub\kloud-games.paths.json` (`exePath: null` é gravado pelo `resetKloudGamesState()`, inclusive nos caminhos de erro de remoção manual parcial).
- **Instalação quebrada do Kloud Games** (arquivos sem registro): o fluxo normal via MSI não funciona — a confirmação oferece **"Remover somente os arquivos restantes"** (apaga somente `C:\Program Files\KLOUD_GAMES` e zera o estado salvo; nunca altera o registro). Se o registro constar sem o executável, a desinstalação **pelo registro** funciona normalmente. Se só o serviço `KLOUD_GAMESsvc` restou, use o botão **"Remover serviço agora"** na tela de resultado (ação elevada, com confirmação própria).

- **"Diretório não encontrado"**: confira o campo _Diretório de trabalho_ em Configurações. Variáveis como `%LOCALAPPDATA%` são expandidas automaticamente.
- **Programa inicia e para com "Erro"**: abra o card e clique no ícone de logs para ver a saída do processo.
- **Logs persistentes por app (opt-in)**: em Configurações → Gerenciador de títulos, o toggle **"Gravar logs em arquivo para este app"** grava a saída do processo em `%APPDATA%\kolnd-hub\logs\<appId>.log` (um arquivo por app, acumulado entre sessões). Rotação automática em 1 MB — o arquivo atual vira `<appId>.log.1` (no máximo 2 arquivos por app). O botão **"Abrir pasta de logs"** no detalhe do app abre `%APPDATA%\kolnd-hub\logs` no Explorer.
- Os arquivos de log de app podem conter dados do próprio app (inclusive conteúdo sensível que ele imprima). Estão no seu disco, visíveis a qualquer processo local — revise antes de anexá-los em bug reports.
- **Comando não encontrado**: confirme que o executável está no `PATH` ou use o caminho completo no campo _Comando_.
- **Kloud Games não inicia**: confirme que o MSI foi instalado na primeira execução (`%ProgramFiles%\KLOUD_GAMES`). Se necessário, execute `msiexec /i resources\programs\kloud-games\KLOUD_GAMES.msi` manualmente como administrador.
- **Instalador sinalizado como falso positivo**: o `.exe` instala outros programas na primeira execução; veja a seção **Primeira execução, UAC e antivírus** acima antes de distribuir.
- **Configurações "sumiram"**: desde a versão com electron-store, elas ficam em `%APPDATA%\kolnd-hub\config.json`. Se o arquivo estiver corrompido, o app usa o fallback de `localStorage` — se você limpar `%APPDATA%\kolnd-hub`, perde a flag de primeira execução (o app roda o fluxo de instalação de novo) e as configurações. Mantenha backup do `config.json` a cada atualização manual.
- **"Não foi possível iniciar" / processo com aspas**: confira se "Executar via shell" está como desejado em Configurações (ver seção "Como usar").

> Branch de desenvolvimento: `Dev` (o `main` é mantido estável e não recebe commits diretos)
