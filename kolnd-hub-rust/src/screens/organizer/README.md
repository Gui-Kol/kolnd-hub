# Tela Organizador (Kanban)

Paridade do Organizador do Electron (`kolnd-hub/src/shared/organizador.ts`,
`src/main/organizador.ts`, `src/main/ipc/organizador.ts` e
`src/renderer/src/components/organizer/*`) com o backend Rust em
`src-tauri/src/organizador/`.

## Arquivos

| Arquivo                    | Conteúdo                                                                 |
| -------------------------- | ------------------------------------------------------------------------ |
| `organizadorModel.mjs`     | Regras puras: normalizadores do contrato, Kanban, validações e sugestões |
| `organizador.mjs`          | Controlador da página (`createOrganizadorScreen`) e helpers de IPC       |
| `organizador.css`          | Estilos com os tokens de `styles/tokens.css` (tema escuro/acento âmbar)  |
| `organizador.test.mjs`     | Testes de lógica pura (`node --test`, sem DOM)                           |
| `organizadorFlow.test.mjs` | Testes de fluxo com o fake DOM de `src/test/fakeDom.mjs`                 |
| `organizador-preview.html` | Smoke manual isolado com `invoke`/eventos simulados em memória           |
| `README.md`                | Este documento                                                           |

Dependências de estilo: `../../styles/index.css`, `../../components/button.css`,
`../../components/modal.css`, `../../components/toast.css`,
`../../components/errorState.css`, `../../components/actionHelp.css`, nesta
ordem, antes de `organizador.css`.

## Uso no shell

```js
import { createOrganizadorScreen } from './screens/organizer/organizador.mjs'

const screen = createOrganizadorScreen({
  doc: document,
  win: window,
  container: document.getElementById('page-organizador')
})
await screen.start() // assina `organizador:changed` e carrega `organizador_get`
screen.destroy() // remove listeners/modais/DOM
```

Em `dist/index.html`/`dist/app.mjs` a página aparece como
`#page-organizador`; a navegação chega por:

- botão **Organizador** na topbar (`data-topbar-action="organizador"`);
- item **Organizador** no mega menu;
- busca global (`Organizador`, `Kanban`, `tarefas`, `frentes`, `marcos`,
  `plano diário`, `revisões`);
- controle local `page.open` com `page: 'organizador'` (migrado de
  `IA > Absolem` para a página própria nesta fase).

## Canais IPC (backend Rust)

O Tauri não aceita `:` no nome de comando; os canais `organizador:*` do
Electron viram:

| Canal Electron                   | Comando Tauri                    | Payload                                              |
| -------------------------------- | -------------------------------- | ---------------------------------------------------- |
| `organizador:get`                | `organizador_get`                | —                                                    |
| `organizador:task:create`        | `organizador_task_create`        | `{ payload: {...} }`                                 |
| `organizador:task:update`        | `organizador_task_update`        | `{ payload: { id, patch, versaoEsperada } }`         |
| `organizador:task:move`          | `organizador_task_move`          | `{ payload: { id, lista, indice, versaoEsperada } }` |
| `organizador:task:remove`        | `organizador_task_remove`        | `{ payload: { id, confirmado: true } }`              |
| `organizador:frente:create`      | `organizador_frente_create`      | `{ payload: {...} }`                                 |
| `organizador:frente:update`      | `organizador_frente_update`      | `{ payload: { id, patch } }`                         |
| `organizador:frente:remove`      | `organizador_frente_remove`      | `{ payload: { id, confirmado: true } }`              |
| `organizador:milestone:create`   | `organizador_milestone_create`   | `{ payload: {...} }`                                 |
| `organizador:milestone:update`   | `organizador_milestone_update`   | `{ payload: { id, patch, confirmado? } }`            |
| `organizador:milestone:remove`   | `organizador_milestone_remove`   | `{ payload: { id, confirmado: true } }`              |
| `organizador:plan:save`          | `organizador_plan_save`          | `{ payload: { plano: {...} } }`                      |
| `organizador:review:daily/save`  | `organizador_review_daily_save`  | `{ payload: { revisao: {...} } }`                    |
| `organizador:review:weekly/save` | `organizador_review_weekly_save` | `{ payload: { revisao: {...} } }`                    |

Todas as respostas seguem `IpcResponse<T>`
(`{ success: true, data }` ou `{ success: false, error: { code, message } }`),
com mensagens pt-BR fixas (nunca ecoam o valor cru recebido). O evento
`organizador:changed` é emitido para a janela `main` após cada escrita
persistida, com o snapshot normalizado completo; o renderer revalida o snapshot
em `readOrganizerEvent` e ignora eventos malformados.

Persistência: arquivo próprio `%APPDATA%\kolnd-hub\organizador.json`
(escrita atômica via temporário + `sync_all` + rename), FORA do `ConfigStore`
de 11 chaves — mesma separação do `store.ts` do Electron.

## Recursos da tela

- **Abas**: Quadro, Plano do dia e Revisões (`role="tablist"`/`tabpanel`).
- **Quadro Kanban**: colunas fixas Backlog, Executando, Pronto e Finalizado;
  cards com título, descrição, frente (cor), prioridade, prazo, origem Absolem,
  marco, aviso "Parada há mais de 7 dias" e etiquetas. Cards aceitam arrastar e
  soltar na coluna (move para o fim) e o seletor acessível "Mover para…"
  (início/fim de cada lista). O move é otimista; falha recarrega o snapshot e
  mostra toast de erro; ao entrar em `Executando` acima do WIP da frente
  (`wipLimit ?? 1`) o aviso inclui a contagem.
- **Filtros de sessão**: texto (título/descrição, sem diferenciar caixa),
  frente e prioridade, com "Limpar filtros"; contadores mostram `X de Y` com
  filtro ativo.
- **Tarefas**: modal de criação/edição com validação local espelhando o
  contrato; edição envia `versaoEsperada` (concorrência otimista). Em conflito
  (`alterada por outra sessão`) a tela recarrega, notifica e reabre o modal
  com a versão fresca. Exclusão usa modal destrutivo com confirmação explícita
  (`confirmado: true`).
- **Frentes e marcos**: modal com criação, edição inline, ativar/desativar,
  remoção com confirmação inline (frente só sai sem tarefas/marcos) e marcos
  com status/data-alvo; ao salvar com status `congelado` envia
  `confirmado: true`.
- **Plano do dia**: data (`YYYY-MM-DD`), MIT (única prioridade máxima), blocos
  com título, HH:MM início/fim, tipo, tarefa/frente opcionais; valida
  sobreposição/horários/título antes do IPC; salvar preserva `criadoEm` no
  upsert (feito pelo backend).
- **Revisões**: diária (planejadas, concluídas, taxa derivada pelo backend,
  gargalos separados por vírgula/ponto-e-vírgula/linha, MIT do próximo dia,
  observações) e semanal (início da semana, contagens por frente sugeridas a
  partir do quadro atual, tarefas paradas há mais de 7 dias com decisão
  `executar`/`agendar`/`congelar`).

## Acessibilidade

Título da página com `aria-labelledby`, abas com `aria-selected`/`tabIndex`,
colunas com `aria-labelledby` e lista `role="list"`, cards `role="listitem"`
com botão no título (Tab + Enter/Espaço abrem a edição), seletores de mover com
`aria-label` contextual, região viva `role="status"` (`aria-live="polite"`,
`aria-atomic="true"`) para anúncios e toasts, erros de formulário
`role="alert"`, modal base com focus trap/Esc/retorno de foco da Task 11.
Foco visível usa os tokens `--focus-ring-*`; `prefers-reduced-motion` desliga
transições e `pointer: coarse` eleva alvos para 44 px.

## Testes

```bash
node --test kolnd-hub-rust/src/screens/organizer
node --test --experimental-test-coverage kolnd-hub-rust/src
```

- `organizador.test.mjs`: 15 testes puros (constantes, normalizadores, datas,
  ordens/move, MIT, plano/revisões, validações locais, sugestões, helpers IPC e
  listener Tauri).
- `organizadorFlow.test.mjs`: 8 testes de fluxo com fake DOM e servidor fake
  em memória cobrindo carga/erro/retry, filtros/abas, CRUD de tarefa com
  validação/conflito, drag/drop, WIP, gestão de frentes/marcos, plano,
  revisões, evento e `destroy`.

## Limites conhecidos

- Drag-and-drop insere sempre no fim da coluna de destino; posições
  intermediárias são escolhidas pelo seletor "Mover para…" (início/fim).
- O painel de gestão local valida nome/título vazios e mostra erros do backend
  no próprio modal; ao errar, os campos em edição são limpos pela re-renderização.
- Sem histórico/visualização das revisões e planos anteriores em lista: o dia
  escolhido carrega o plano/revisão salvo para edição.
