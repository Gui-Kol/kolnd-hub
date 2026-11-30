# Recursos de empacotamento (buildResources)

Pasta `directories.buildResources` do electron-builder. Os arquivos aqui sao usados
no build e nao ficam empacotados dentro do `app.asar`, exceto o que for copiado
explicitamente por `extraResources`.

## Conteudo

- `icon-source.png` - arte-mestra do icone do app (obra do usuario): PNG RGBA
  8-bit, 256x256, fundo creme opaco e cantos arredondados (lagarta e cogumelo,
  sem texto).
- `tray-source.png` - arte-mestra da bandeja (obra do usuario): PNG RGBA 8-bit,
  256x256, recorte proximo da lagarta, com fundo creme e sem cogumelo nem texto.
- `icon.ico` - icone do app (`win.icon`; o Absolem nao tem instalador proprio — o
  binario e embarcado no Kolnd Hub). Entradas 256, 128, 64, 48, 32, 16, geradas
  a partir de `icon-source.png`.
- `icon.png` - 256x256, tamanho nativo da arte (opcional, futuro Linux), gerado a
  partir de `icon-source.png`.
- `tray-icon.png` - icone da bandeja 32x32, gerado a partir de `tray-source.png`.
  Chega ao pacote como `<resources>/tray-icon.png` via `extraResources`; o main
  le com `nativeImage.createFromPath`.
- `tray-icon@2x.png` - icone da bandeja 64x64 (HiDPI), gerado a partir de
  `tray-source.png`; chega como `<resources>/tray-icon@2x.png`.
- `CREDITS.md` - origem/licenca das artes e dos icones derivados.

## Geracao

Os quatro icones (`icon.ico`, `icon.png`, `tray-icon.png` e `tray-icon@2x.png`)
sao derivados das duas artes-mestras por `scripts/generate-icons.cjs`, que usa
apenas Node builtins (decoder PNG, reamostragem por area e encoders PNG/ICO
proprios). `icon.ico` e `icon.png` vem de `icon-source.png`; `tray-icon.png` e
`tray-icon@2x.png` vem de `tray-source.png`.

```powershell
node scripts/generate-icons.cjs
```

Nao edite os arquivos gerados a mao: altere a arte-mestra correspondente e rode o
script. Ver `CREDITS.md`.
