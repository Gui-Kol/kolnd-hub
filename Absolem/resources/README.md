# Recursos de empacotamento (buildResources)

Pasta `directories.buildResources` do electron-builder. Os arquivos aqui sao usados
no build e nao ficam empacotados dentro do `app.asar`, exceto o que for copiado
explicitamente por `extraResources`.

## Conteudo

- `icon-source.png` - arte-mestra do icone do app (obra do usuario): PNG RGBA
  8-bit, 500x500, fundo transparente (lagarta azul com narguile sobre base de
  madeira, sem texto).
- `tray-source.png` - arte-mestra da bandeja (obra do usuario): PNG RGBA 8-bit,
  500x500, a mesma arte do app, sem recorte. Na geracao, a bandeja usa um recorte
  so da cabeca da lagarta (antenas, olhos e sorriso), preenchendo 96% do quadrado,
  porque em 16-32 px a arte completa com narguile e base fica ilegivel.
- `icon.ico` - icone do app (`win.icon`; o Absolem nao tem instalador proprio — o
  binario e embarcado no Kolnd Hub). Entradas 256, 128, 64, 48, 32, 24, 16: as de
  16, 24 e 32 usam o recorte pequeno da cabeca; de 48 para cima, a arte completa
  de `icon-source.png` recortada no bbox alpha.
- `icon.png` - 256x256 (opcional, futuro Linux), arte completa de
  `icon-source.png` recortada no bbox alpha.
- `tray-icon.png` - icone da bandeja 32x32, recorte pequeno da cabeca de
  `tray-source.png` com preenchimento de 96% do quadrado. Chega ao pacote como
  `<resources>/tray-icon.png` via `extraResources`; o main le com
  `nativeImage.createFromPath`.
- `tray-icon@2x.png` - icone da bandeja 64x64 (HiDPI), com o mesmo recorte
  pequeno da cabeca e preenchimento de 96%; chega como
  `<resources>/tray-icon@2x.png`.
- `CREDITS.md` - origem/licenca das artes e dos icones derivados.

## Geracao

Os quatro icones (`icon.ico`, `icon.png`, `tray-icon.png` e `tray-icon@2x.png`)
sao derivados das duas artes-mestras por `scripts/generate-icons.cjs`, que usa
apenas Node builtins (decoder PNG, reamostragem por area e encoders PNG/ICO
proprios). `icon.ico` e `icon.png` vem de `icon-source.png`, recortado no bbox
alpha; `tray-icon.png` e `tray-icon@2x.png` vem do recorte pequeno da cabeca em
`tray-source.png`.

```powershell
node scripts/generate-icons.cjs
```

Nao edite os arquivos gerados a mao: altere a arte-mestra correspondente e rode o
script. Ver `CREDITS.md`.
