# Página IA (Task 22) — sub-abas Absolem e OpenCode

Página principal **IA** do novo Hub em vanilla ESM sem dependências (mesma decisão
das Tasks 08–21), consumindo os componentes base (`Button`) e os tokens do tema
(Task 08). A entrada substitui o antigo item "Absolem" da topbar: o Absolem agora
vive na sub-aba `absolem` da aba IA, sem mudança funcional no aplicativo separado;
a sub-aba `opencode` mostra o placeholder "Disponível em breve" até a Task 23
(terminal PowerShell com PTY/ConPTY).

## Arquivos

| Arquivo               | Conteúdo                                                          |
| --------------------- | ----------------------------------------------------------------- |
| `iaPage.mjs`          | Helpers puros + `createIaPage` (controlador da página e sub-abas) |
| `iaPage.css`          | Estilos com tokens da Task 08 + classes do Button                 |
| `iaPage.test.mjs`     | Testes de lógica pura (`node --test`, sem DOM)                    |
| `iaPage-preview.html` | Smoke manual com topbar, mega menu, busca e IPC mockado           |
| `README.md`           | Este documento                                                    |

Estilos dependem de `../../styles/index.css` e `../../components/button.css`
(carregados antes de `iaPage.css`). A navegação principal fica em
`../../navigation/` (`navigation.css`).

## Uso

```js
import { createIaPage } from './screens/ia/iaPage.mjs'

const iaPage = createIaPage({
  doc: document,
  win: window,
  container: document.getElementById('app'),
  // invoke é opcional: sem ele, tenta `window.__TAURI__.core.invoke` ou
  // `window.__TAURI_INTERNALS__.invoke` (Tauri 2)
  absolemState: { status: 'stopped' },
  absolemApp: { appId: 'absolem', command: 'Absolem.exe', cwd: 'resources/programs/Absolem' },
  onLaunchAbsolem: async (args) => {
    // args já validados pelo backend (app_validate_launch)
  },
  onStopAbsolem: async (appId) => {},
  onTabChange: (tab) => {}
})

iaPage.getElement() // <section class="kolnd-ia">
iaPage.selectTab('absolem') // ou 'opencode'
iaPage.openAbsolemTab()
iaPage.setAbsolemState({ status: 'running', startedAt, source: 'hub' })
iaPage.destroy()
```

### Sub-abas

- `ia: 'absolem' | 'opencode'`, com `absolem` como padrão. A barra usa
  `role="tablist"`/`role="tab"`/`role="tabpanel"`, `aria-selected`, foco "roving"
  e setas ←/→, Home e End. Painéis usam `hidden` (não há WebView nativo aqui).
- **Absolem**: entrada/visualização do aplicativo separado — status
  (`Parado`/`Em execução`/`Parando…`/`Erro`), descrição, botões Iniciar/Parar,
  horário/origem quando em execução, aviso de erro e observação de que o app
  mantém o mesmo comportamento. Nenhum Kanban/backend novo é simulado.
- **OpenCode**: estado vazio com selo "Em breve" e texto "Disponível em breve"
  (constante `IA_OPENCODE_TEXTS`), preenchido na Task 23.

### Lançamento do Absolem via IPC validado

`launchAbsolem()`/`validateAndLaunchAbsolem()`:

1. Monta `{ appId: 'absolem', command, cwd }` e valida localmente os mesmos
   limites do backend (`appId` 100, `command` 4096, `cwd` 1024 bytes UTF-8;
   `appId` precisa ser `absolem`).
2. Chama o IPC `app_validate_launch({ args })` (Task 04) e confere a resposta
   `{ success, data }` (`parseValidatedLaunchArgs`).
3. Só com a validação aceita chama o gancho `onLaunchAbsolem(args)` do shell.
   Falha no IPC, resposta inválida ou ausência do gancho bloqueiam o lançamento
   e mostram erro acessível (`role="alert"`).

O backend Rust ainda não tem comando de execução de apps (`app_launch`); o gancho
`onLaunchAbsolem` é o ponto de integração do shell/backend futuro. O botão Parar
usa o mesmo gancho opcional `onStopAbsolem` e nunca executa nada sozinho.

## Testes

```powershell
node --test kolnd-hub-rust/src/screens/ia/iaPage.test.mjs
node --test kolnd-hub-rust/src/navigation/navigation.test.mjs
```

Cobrem: sub-abas, navegação por teclado, estado do Absolem, formatação de
horário/origem, validação de argumentos, parsing da resposta IPC, fluxo
validate-before-launch e bloqueio em falha; na navegação: ausência de "Absolem"
na topbar/mega menu, IA presente, busca por IA/Absolem/OpenCode e continuidade do
controle (`page.open` com `absolem`/`organizador` → IA + sub-aba Absolem).

## Smoke manual

Servir `kolnd-hub-rust/src` por HTTP (módulos ESM não carregam via `file://`) e
abrir `screens/ia/iaPage-preview.html`. Conferir:

1. Topbar mostra **IA** (sem item Absolem); "Mais" abre o mega menu com IA.
2. Sub-aba Absolem mostra status Parado; Iniciar chama `app_validate_launch` e o
   mock muda para Em execução; Parar volta para Parado.
3. Sub-aba OpenCode mostra "Disponível em breve".
4. "Buscar…" acha "IA", "Absolem" e "OpenCode"; escolher OpenCode abre a sub-aba.
5. "Simular pedido do Absolem (controle)" navega para IA e abre a sub-aba Absolem.
