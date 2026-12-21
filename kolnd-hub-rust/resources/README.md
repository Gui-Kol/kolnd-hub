# Recursos embutidos no instalador Windows

## Absolem

O Absolem é distribuído junto com o Kolnd Hub, sem instalador próprio (build
Electron `win-unpacked`), e fica em `programs\Absolem` dentro do diretório de
instalação (`$INSTDIR\programs\Absolem\Absolem.exe`). Os dados do Absolem
continuam em `%APPDATA%\absolem` e não são apagados pelo instalador/desinstalador.

- Origem: `Absolem/dist/win-unpacked` (build `npm run build` + `npm run package:dir`).
  O script também aceita o bundle legado `kolnd-hub/resources/programs/Absolem`
  como fallback, apenas leitura.
- Destino no repositório: `resources/programs/Absolem/` (ignorado por
  `resources/.gitignore`; tem ~272 MB, nunca deve ser versionado).
- Mapeamento Tauri (`tauri.conf.json > bundle.resources`):
  `../resources/programs/Absolem` -> `programs/Absolem`. O caminho de origem é
  relativo a `src-tauri/` (diretório do crate), conforme o `tauri-build`/bundler
  resolvem `bundle.resources`; `scripts/build-installer.ps1` converte para
  absoluto na cópia temporária da config usada pelo Tauri CLI.
- A presença desse diretório é exigida pelo `tauri-build` em qualquer build
  (`cargo check`/`test`/`clippy`). Em CI (Task 27) é preciso rodar o espelhamento
  do Absolem (ou o script) antes dos gates de Rust.
- Regerar/atualizar: `powershell -ExecutionPolicy Bypass -File scripts\build-installer.ps1`
  (o script espelha o Absolem e roda `tauri build` NSIS sem assinatura).

## Captura de FPS (PresentMon)

`resources/fps/` contém o motor PresentMon 2.6.0 embarcado (`PresentMon-2.6.0-x64.exe`,
980.320 bytes, SHA-256 `B2A706BC…188F1AF`, licença MIT em `COPYING`), `pins.json` e
`.gitkeep`, copiados de `kolnd-hub/resources/fps/`. O app nunca baixa o motor em
runtime; em produção ele fica em `<resource_dir>/fps`, mapeado por
`../resources/fps` -> `fps` em `tauri.conf.json > bundle.resources`. Em
desenvolvimento o backend também procura `resources/fps` ao lado do executável e
na raiz do projeto. O binário `.exe` casa com `*.exe` do `.gitignore` da raiz —
para versionar, o Orquestrador precisa usar `git add -f`.

## Sensores avançados (PawnIO)

`resources/pawnio/` contém o instalador `PawnIO_setup.exe` (3.410.960 bytes,
SHA-256 `1F519A22…BA3032`), os módulos `IntelMSR.bin`/`AMDFamily17.bin`,
`pins.json` e `COPYING`, copiados de `kolnd-hub/resources/pawnio/`, mapeados em
`bundle.resources` como `../resources/pawnio` -> `pawnio`. A instalação é ação
explícita do usuário (UAC); a aba Monitor apenas relata se o PawnIO está
disponível.

## Ícone

`src-tauri/icons/icon.ico` é usado no executável (`bundle.icon`) e no
instalador/desinstalador NSIS (`bundle.windows.nsis.installerIcon` /
`uninstallerIcon`). `src-tauri/icons/tray-icon.png` é embutido pela bandeja.
