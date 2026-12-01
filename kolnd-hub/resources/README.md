# Icones do Kolnd Hub

Esta pasta guarda a arte-mestra do icone e os artefatos derivados dela.

## Arte-mestra

- `icon-source.png` -- arte do autor, PNG RGBA 8-bit, 500x500. E a unica fonte
  de verdade do icone do app e da bandeja. Nao e usada em runtime e nao vai
  para o pacote (a pasta `resources/` e a `buildResources` do electron-builder,
  que nao e empacotada no `app.asar`).

## Derivados (gerados)

Gerados por `node scripts/generate-icons.cjs`, sem dependencias externas
(apenas builtins do Node):

- `icon.ico` -- icone do executavel e do instalador/desinstalador NSIS, com 7
  entradas PNG de 16, 24, 32, 48, 64, 128 e 256 px.
- `icon.png` -- icone do app em 256x256.
- `tray-icon.png` -- icone da bandeja do sistema em 32x32. Usa a mesma arte do
  app, mas recortada nas margens transparentes (`cropToContent`) para o desenho
  preencher o quadro — no tamanho da bandeja, o padding deixava o icone pequeno
  demais para reconhecer. O Hub nao usa variante `@2x`.

## Regras

- Nunca editar os derivados a mao. Para mudar o icone, substitua
  `icon-source.png` e rode `node scripts/generate-icons.cjs`.
- O script falha com mensagem clara se a arte-mestra estiver ausente ou nao for
  um PNG RGBA 8-bit sem interlace.
- `tray-icon.png` chega ao pacote via `extraResources` do
  `electron-builder.yml` (raiz de `<install>/resources/tray-icon.png`) e e lido
  em `src/main/index.ts` com `nativeImage.createFromPath`.
