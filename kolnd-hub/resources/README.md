# Icones do Kolnd Hub

Esta pasta guarda as artes-mestras do icone e os artefatos derivados delas.

## Artes-mestras

- `icon-source.png` -- arte do autor, PNG RGBA 8-bit, 500x500. E a fonte de
  verdade do icone do app. Nao e usada em runtime e nao vai para o pacote (a
  pasta `resources/` e a `buildResources` do electron-builder, que nao e
  empacotada no `app.asar`).
- `tray-source.png` -- arte da bandeja, PNG RGBA 8-bit, 500x500. Versao
  simplificada do badge, com o K em destaque sobre o mesmo fundo navy e aro
  prateado do icone do app. Existe porque, em 16-32 px, o badge completo com as
  engrenagens fica ilegivel. Tambem nao vai para o pacote.

## Derivados (gerados)

Gerados por `node scripts/generate-icons.cjs`, sem dependencias externas
(apenas builtins do Node):

- `icon.ico` -- icone do executavel e do instalador/desinstalador NSIS, com 7
  entradas PNG de 16, 24, 32, 48, 64, 128 e 256 px.
- `icon.png` -- icone do app em 256x256.
- `tray-icon.png` -- icone da bandeja do sistema em 32x32, derivado de
  `tray-source.png`. O Hub nao usa variante `@2x`.

## Regras

- Nunca editar os derivados a mao. Para mudar o icone do app, substitua
  `icon-source.png`; para a bandeja, `tray-source.png`. Depois rode
  `node scripts/generate-icons.cjs`.
- O script falha com mensagem clara se alguma arte-mestra estiver ausente ou
  nao for um PNG RGBA 8-bit sem interlace.
- `tray-icon.png` chega ao pacote via `extraResources` do
  `electron-builder.yml` (raiz de `<install>/resources/tray-icon.png`) e e lido
  em `src/main/index.ts` com `nativeImage.createFromPath`.
