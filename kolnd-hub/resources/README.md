# Icones do Kolnd Hub

Esta pasta guarda a arte-mestra do icone e os artefatos derivados dela.

## Arte-mestra

- `tray-source.png` -- PNG RGBA 8-bit, 500x500, com o K em destaque sobre fundo
  navy e aro prateado. E a fonte unica de todos os icones do Hub. O recorte usa
  somente o K, sem o aro prateado, preenchendo 96% do quadrado para continuar
  legivel na bandeja e na barra de tarefas. Nao vai para o pacote.
- `icon-source.png` -- arte original com engrenagens, preservada apenas como
  referencia historica. Nao participa da geracao nem e usada em runtime.

## Derivados (gerados)

Gerados por `node scripts/generate-icons.cjs`, sem dependencias externas
(apenas builtins do Node), todos com o mesmo recorte do K:

- `icon.ico` -- icone do executavel e do instalador/desinstalador NSIS, com 7
  entradas PNG de 16, 24, 32, 48, 64, 128 e 256 px. Os atalhos e a barra de
  tarefas do Windows usam essas entradas conforme o tamanho necessario.
- `icon.png` -- icone do app em 256x256.
- `tray-icon.png` -- icone compartilhado pela janela/barra de tarefas e pela
  bandeja do sistema em 32x32.
- `tray-icon@2x.png` -- variante em 64x64 para telas HiDPI. Chega ao pacote como
  `<resources>/tray-icon@2x.png`.

## Regras

- Nunca editar os derivados a mao. Para mudar qualquer icone do Hub, substitua
  `tray-source.png` e rode `node scripts/generate-icons.cjs`.
- O script falha com mensagem clara se a arte-mestra estiver ausente ou nao for
  um PNG RGBA 8-bit sem interlace.
- `tray-icon.png` e `tray-icon@2x.png` chegam ao pacote via `extraResources` do
  `electron-builder.yml` (raiz de `<install>/resources/`). `src/main/index.ts`
  usa o mesmo arquivo no `BrowserWindow` e no `Tray`.
