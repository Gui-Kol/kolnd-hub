# Branding do Kloud Games

## Arte-mestra

`icon-source.png` e a arte-mestra do autor (PNG RGBA 8-bit, 256x256,
sem interlace). Ela e a unica fonte dos icones raster do aplicativo e da
bandeja. Nao edite os arquivos derivados a mao.

## Arquivos gerados

O script `scripts/generate-icons.cjs` (Node builtins, sem dependencias) le
`branding/icon-source.png` e gera:

- `KLOUD_GAMES.ico` (raiz): icone do executavel e do instalador, com 7
  entradas PNG de 32 bpp (16, 24, 32, 48, 64, 128 e 256).
- `KLOUD_GAMES.png` (raiz): arte em 256x256.
- `src_assets/common/assets/web/public/images/KLOUD_GAMES.ico`: favicon
  servido pela web, com os mesmos bytes do ICO da raiz.
- `src_assets/common/assets/web/public/images/tray-icon.png`: icone da
  bandeja do sistema em 64x64.
- `src_assets/common/assets/web/public/images/logo-KLOUD_GAMES-16.png`
  e `logo-KLOUD_GAMES-45.png`: versoes em 16x16 e 45x45.

Duplicatas minusculas do snapshot do fork (por exemplo `kloud-games.ico`)
recebem os mesmos bytes quando existem, para que o script de build do Hub
nao sobrescreva a arte nova com uma copia antiga.

## Bandeja do sistema

A bandeja usa `tray-icon.png` em todos os estados (padrao, streaming,
pausado e pareamento). O renderizador SVG do Qt usa o perfil Tiny e nao
rasteriza a arte embutida, por isso o icone da bandeja e PNG.

## Logo vetorial

`KLOUD_GAMES.svg` continua sendo o logo vetorial do projeto (badge do
README e copias de teste) e nao deve ser alterado por este fluxo.

## Como regerar

Na raiz de `kloud-games/`:

```sh
node scripts/generate-icons.cjs
```

Nunca edite `KLOUD_GAMES.ico`, `KLOUD_GAMES.png`, `tray-icon.png`,
`logo-KLOUD_GAMES-16.png` ou `logo-KLOUD_GAMES-45.png` manualmente: rode o
script para manter todos os derivados consistentes com a arte-mestra.
