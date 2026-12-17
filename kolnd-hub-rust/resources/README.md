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

## Ícone

`src-tauri/icons/icon.ico` é usado no executável (`bundle.icon`) e no
instalador/desinstalador NSIS (`bundle.windows.nsis.installerIcon` /
`uninstallerIcon`). `src-tauri/icons/tray-icon.png` é embutido pela bandeja.
