# Banner de atualização do Hub (Task 15)

Componente do novo Hub em vanilla ESM sem dependências (mesma decisão das
Tasks 08–14), consumindo o `Button` (Task 09) e os tokens do tema (Task 08). O
backend Rust fica em `src-tauri/src/updates/` e `src-tauri/src/ipc/updates.rs`.

## Arquivos

| Arquivo                     | Conteúdo                                                     |
| --------------------------- | ------------------------------------------------------------ |
| `updateBanner.mjs`          | Helpers puros + `createUpdateBanner` (controlador do banner) |
| `updateBanner.css`          | Estilos com tokens da Task 08 + classes do `Button`          |
| `updateBanner.test.mjs`     | Testes de lógica pura (`node --test`, sem DOM)               |
| `updateBanner-preview.html` | Smoke manual com `invoke`/eventos mockados (sem Tauri)       |
| `README.md`                 | Este documento                                               |

Dependências de estilo: `../../styles/index.css`, `../../components/button.css`
(nessa ordem) antes de `updateBanner.css`.

## Uso

```js
import { createUpdateBanner } from './screens/updates/updateBanner.mjs'

const banner = createUpdateBanner({
  doc: document,
  win: window,
  container: document.getElementById('update-banner-slot'),
  // invoke é opcional: sem ele, tenta `window.__TAURI__.core.invoke` ou
  // `window.__TAURI_INTERNALS__.invoke` (Tauri 2)
  invoke: (command, args) => window.__TAURI__.core.invoke(command, args),
  onDismiss: () => {
    // "Depois": some só nesta sessão; a próxima abertura avisa de novo
  }
})

await banner.start() // consulta `updates_check` uma vez e mostra o banner se houver release nova
banner.show(release, canAutoInstall) // mostra manualmente (ex.: releitura no shell)
banner.isVisible() // true quando o banner está no DOM
banner.dismiss() // equivale ao botão "Depois" (ignorado durante download/instalação)
banner.destroy() // remove listeners e DOM
```

`start()` é silencioso em falha de rede: sem `updateAvailable`/`release` validados
(ou com `ok: false`), nenhum banner é exibido e nenhum toast é criado.

## Contrato com o backend (comandos Tauri e evento)

| Comando / evento             | Uso no banner                                                                                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `updates_check`              | GET na API pública do GitHub; devolve `{ ok, release, updateAvailable, canAutoInstall, error? }`                                                                         |
| `updates_install(releaseId)` | Reconsulta a release pelo ID, baixa o `.exe`, confere SHA-256/Authenticode, revalida o hash e abre o instalador; devolve `{ ok, action?, pageUrl?, cancelled?, error? }` |
| `updates_cancel`             | Botão "Cancelar": interrompe o download em andamento (`{ ok, cancelled }`)                                                                                               |
| `updates_open_release_page`  | "Ver no GitHub"/"Abrir página do release" (URL da página do repositório oficial)                                                                                         |
| evento `update:progress`     | `{ received, bytesTotal, percent }` durante o download (barra de progresso)                                                                                              |

Todos os comandos devolvem o envelope `{ success, data?, error? }`; o
`unwrapIpcResponse` valida o formato e lança a mensagem pt-BR do backend (sem
ecoar valores). O renderer valida a release/asset recebidos
(`validateReleaseInfo`/`validateReleaseAsset`) e nunca informa URL de download —
apenas o ID numérico da release.

## Fases do banner

- **idle**: mostra a tag da release, detalhe (instalação automática disponível ou
  motivo para abrir a página: release sem hash/instalador ou build não
  empacotado) e botões "Ver no GitHub", "Atualizar agora"/"Abrir página do
  release" e "Depois".
- **downloading**: barra de progresso acessível (`role="progressbar"`,
  `aria-valuenow`/`aria-valuetext`), rótulo "Baixando… N%", botão "Cancelar" no
  lugar de "Depois"; "Ver no GitHub" e "Atualizar agora" desabilitados.
- **installing**: aviso "Instalador aberto — o Hub vai fechar para concluir…";
  botões principais ocultos (o Hub encerra logo em seguida para liberar os
  arquivos).
- **error**: detalhe em `role="alert"` com a mensagem do backend e botão
  "Tentar novamente".

O estado "depois" (`dismissed`) vive só em memória: recarregar o app avisa de
novo. Reduced motion desliga a transição da barra; ponteiro coarse usa alvos de
44 px nos botões.
