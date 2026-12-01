# Icones do Kolnd Hub

Esta pasta guarda as artes-mestras do icone e os artefatos derivados delas.

## Artes-mestras

- `icon-source.png` -- arte do autor, PNG RGBA 8-bit, 500x500. E a fonte de
  verdade do icone do app. Nao e usada em runtime e nao vai para o pacote (a
  pasta `resources/` e a `buildResources` do electron-builder, que nao e
  empacotada no `app.asar`).
- `tray-source.png` -- arte da bandeja, PNG RGBA 8-bit, 500x500. Versao
  simplificada do badge, com o K em destaque sobre o mesmo fundo navy e aro
  prateado do icone do app. A bandeja usa um recorte so do K (sem o aro
  prateado), preenchendo 96% do quadrado, porque em 16-32 px o badge completo
  com as engrenagens fica ilegivel. Tambem nao vai para o pacote.

## Derivados (gerados)

Gerados por `node scripts/generate-icons.cjs`, sem dependencias externas
(apenas builtins do Node):

- `icon.ico` -- icone do executavel e do instalador/desinstalador NSIS, com 7
  entradas PNG de 16, 24, 32, 48, 64, 128 e 256 px. As entradas de 16 e 24 px
  usam o recorte pequeno do K; de 32 px para cima usam a arte completa de
  `icon-source.png` recortada no bbox alpha (sem margem transparente).
- `icon.png` -- icone do app em 256x256, arte completa recortada no bbox alpha.
- `tray-icon.png` -- icone da bandeja do sistema em 32x32, recorte pequeno de
  `tray-source.png` (o K sem o aro prateado) com preenchimento de 96% do
  quadrado.
- `tray-icon@2x.png` -- icone da bandeja em 64x64 para telas HiDPI, com o mesmo
  recorte pequeno e preenchimento de 96%. Chega ao pacote como
  `<resources>/tray-icon@2x.png`.

## Regras

- Nunca editar os derivados a mao. Para mudar o icone do app, substitua
  `icon-source.png`; para a bandeja, `tray-source.png`. Depois rode
  `node scripts/generate-icons.cjs`.
- O script falha com mensagem clara se alguma arte-mestra estiver ausente ou
  nao for um PNG RGBA 8-bit sem interlace.
- `tray-icon.png` e `tray-icon@2x.png` chegam ao pacote via `extraResources` do
  `electron-builder.yml` (raiz de `<install>/resources/`) e sao lidos em
  `src/main/index.ts` com `nativeImage.createFromPath`.
