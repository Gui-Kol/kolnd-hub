# Creditos dos recursos de empacotamento

## Icones e arte

As duas artes-mestras sao obra do usuario/autor do projeto Absolem, sem asset de
terceiros, sem download externo e sem imagem de referencia de terceiros:

- `icon-source.png` - arte do app: PNG RGBA 8-bit de 500x500, fundo transparente,
  lagarta azul com narguile sobre base de madeira, sem texto.
- `tray-source.png` - arte da bandeja: PNG RGBA 8-bit de 500x500, a mesma arte do
  app (na geracao, a bandeja usa um recorte so da cabeca da lagarta, reamostrado
  para 32x32 e 64x64).

Os arquivos abaixo sao gerados a partir delas por `scripts/generate-icons.cjs`
(Node builtins, sem dependencias novas):

- `icon.ico` - entradas 256, 128, 64, 48, 32, 24, 16; as de 16/24/32 sao o
  recorte pequeno da cabeca de `tray-source.png` e as de 48+ a arte completa de
  `icon-source.png` recortada no bbox alpha.
- `icon.png` - 256x256 (para uso futuro / Linux); arte completa de
  `icon-source.png` recortada no bbox alpha.
- `tray-icon.png` - icone da bandeja 32x32; recorte pequeno da cabeca de
  `tray-source.png`.
- `tray-icon@2x.png` - icone da bandeja 64x64 (HiDPI); mesmo recorte pequeno da
  cabeca de `tray-source.png`.

Para regerar (a partir das artes-mestras, sem editar os derivados a mao):

```powershell
node scripts/generate-icons.cjs
```

## Fontes

Nenhuma fonte empacotada. A UI usa a pilha de fontes do sistema.

## Licenca

Obra do projeto Absolem; distribuida sob a mesma licenca MIT do app
(ver `LICENSE` na raiz do pacote). Sem componentes de terceiros nestes arquivos.
