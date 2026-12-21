# Base de conhecimento do Kolnd Hub

Documento da task 35. Explica como o Absolem responde dúvidas sobre o Kolnd Hub
sem inventar recurso, e como atualizar essa base quando o Hub mudar.

## O que é

São duas camadas, com custo de token controlado:

1. **Bloco compacto no prompt** — `buildHubOverview()` em
   `src/main/knowledge/hubKnowledge.ts`. Entra em `buildSystemPrompt()` (via
   `gemini/prompts.ts`) e acompanha **todas** as chamadas (texto e voz),
   trazendo o mapa das telas, onde ficam os dados e as regras de resposta.
2. **Ferramenta `hub_help`** — `src/main/knowledge/hubTool.ts`. Recebe `topic`
   (1 a 120 caracteres) ou `list: true`, consulta a mesma base e devolve no
   máximo **2 seções** (até 1.500 caracteres de corpo no total), mais `overview`,
   `hubVersion`, `knowledgeVersion` e `lastUpdated`. Sem resultado, devolve o
   `overview` e a lista de tópicos disponíveis. Com `list: true`, devolve
   `sections: []` e todos os tópicos, sem consultar o tema.

O autoconhecimento do próprio Absolem segue o mesmo desenho em
`src/main/knowledge/absolemKnowledge.ts`: `buildAbsolemOverview()` no prompt e a
ferramenta `absolem_help` para o detalhe sob demanda.

| Ferramenta     | Parâmetros                      | Resultado                                                                                                       |
| -------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `hub_help`     | `topic` (1–120) ou `list: true` | até 2 seções, `overview`, `hubVersion`, `knowledgeVersion`, `lastUpdated`; `topics` sem resultado ou com `list` |
| `absolem_help` | `topic` (1–120)                 | até 2 seções, `overview`, `knowledgeVersion`, `lastUpdated`; `topics` sem resultado                             |

As duas ferramentas são `internal`, não sensíveis, com timeout de 5 s, e são
registradas no runtime em `actions/instance.ts` junto das ferramentas internas.
Os testes registram as mesmas entradas no `ToolRegistry` para validar schema,
handler e execução.

A versão do Hub no resultado vem de `resolveHubVersion(env, 'desconhecida')`
(`src/shared/version.ts`); o Hub injeta `ABSOLEM_HUB_VERSION` ao abrir o
Absolem. O ambiente é injetável para teste puro.

## Fontes da verdade

O conteúdo é copiado da documentação e das telas reais do repositório — nunca
deduzido:

- `README.md` (raiz): o que tem no Hub, programas gerenciados, acesso remoto,
  instalação, desinstalação e segurança/distribuição.
- `kolnd-hub/README.md`: comandos, primeira execução, UAC,
  desinstalação e solução de problemas.
- `docs/architecture.md`: processos, store, first-run, HUD e IPC.
- `CHANGELOG.md`: recursos das versões recentes.
- `kolnd-hub/src/renderer/src/components/Topbar.tsx` e `MegaMenu.tsx`: nomes das
  páginas.
- `kolnd-hub/src/renderer/src/components/Settings.tsx`: seções reais de
  Configurações.
- `kolnd-hub/src/renderer/src/config/apps.ts`: cards padrão.

Se um assunto não estiver documentado, a resposta correta é dizer que **não está
documentado** e indicar em qual página do app conferir. Não complete a lacuna por
dedução.

## As 20 seções

A base do Hub tem **20 seções** (versão `1.5.0`); a do Absolem tem **8**
(versão `1.1.0`), descritas mais abaixo. No Hub:

`visao-geral`, `ferramentas`, `biblioteca`, `meu-pc`, `hud`,
`acesso-remoto`, `primeira-execucao`, `configuracoes`, `desinstalacao`,
`privacidade-seguranca`, `problemas-comuns`, `limites`, `chat`,
`notificacoes-titulos`, `registro-diagnostico`, `backup-restauracao`, `temas`,
`atalhos-requisitos`, `instalacao-atualizacao` e `organizador`.

Cada seção tem `id`, `title`, `body` e `keywords` (estas só servem à busca e não
vão para o modelo). A busca normaliza maiúsculas e acentos, ignora artigos e
preposições comuns e pontua título, palavras-chave e corpo. O teste de alcance
em `hubKnowledge.test.ts` exige que cada seção seja encontrada por pelo menos
duas consultas reais.

## Limites de tamanho

- `body` de cada seção: **até 600 caracteres**.
- Soma dos `body`: **até 12 KB** em UTF-8 (subiu de 8 KB na task 03 para
  acomodar as sete seções novas, mantendo o limite de 600 por seção).
- `buildHubOverview()`: bloco compacto de **~1,2 a 1,8 KB**; o teste exige até
  1.800 bytes.
- `hub_help`: no máximo **2 seções** e **1.500 caracteres** de corpo somados.

Os limites são verificados em `hubKnowledge.test.ts` e `hubTool.test.ts`.

## Como atualizar

1. Confira a mudança na fonte (README, `docs/architecture.md`, CHANGELOG ou a
   tela real) antes de escrever qualquer coisa.
2. Edite a seção correspondente em `src/main/knowledge/hubKnowledge.ts`, mantendo
   o vocabulário exato das telas: **Ferramentas**, **Biblioteca**, **Chat**,
   **Meu PC**, **Absolem** (com o **Organizador**) e **Configurações**; dentro de Meu PC:
   **Inicialização**, **Tela**, **Atualizações**, **Limpeza**, **Memória**,
   **Benchmark** e **Monitor**.
3. Ajuste as `keywords` se o tema mudou de nome.
4. Suba `HUB_KNOWLEDGE_VERSION` (SemVer da base, hoje `1.5.0`) e a data
   `HUB_KNOWLEDGE_LAST_UPDATED` sempre que o conteúdo mudar. Se o bloco do
   prompt ou as regras em `src/main/gemini/prompts.ts` mudarem, suba também
   `PROMPT_VERSION` e registre a entrada em `docs/prompt-changelog.md`.
5. Rode `npx vitest run src/main/knowledge src/main/gemini/prompts.test.ts` e,
   no fim, `npm run verify`.

## Autoconhecimento do Absolem

O mesmo padrão vale para o próprio assistente, em
`src/main/knowledge/absolemKnowledge.ts` (`ABSOLEM_KNOWLEDGE_VERSION` hoje
`1.1.0`, `ABSOLEM_KNOWLEDGE_LAST_UPDATED` em `2026-12-10`). São 8 seções — voz,
memória, visão de tela, atalhos, temas, permissões, privacidade/dados e limites
—, cada `body` com até 600 caracteres e soma até 8 KB.
`buildAbsolemOverview()` entra no prompt (bloco de até 1.000 bytes) e a
ferramenta `absolem_help` devolve no máximo 2 seções e 1.500 caracteres, mais
`knowledgeVersion`, `lastUpdated` e os tópicos quando não há match. Ela recebe
só `topic` (1–120); a listagem completa é feita pelo `topics` devolvido quando a
busca não casa. As fontes são `Absolem/README.md` e os docs de memória,
consentimentos, ciclo de dados e wake word.

As duas bases são cobertas por teste de alcance: cada seção precisa ser
encontrada por pelo menos **2 consultas reais** (`hubKnowledge.test.ts` e
`absolemKnowledge.test.ts`). Os mesmos testes verificam que os overviews não
citam tela/bloco sem seção correspondente (por exemplo, as abas de Meu PC e os
atalhos do Absolem).

## Regras de resposta (no prompt)

- Usar o bloco e o `hub_help` para perguntas sobre o Hub.
- Responder em passos curtos, no vocabulário das telas.
- Nunca inventar recurso, botão ou caminho; se não estiver na base, dizer que não
  está documentado e indicar onde ver no app.
- Não abrir telas nem alterar configurações por conta própria: é uma ação e
  exige pedido e confirmação do usuário. **Com pedido**, porém, a ação vai para
  a ferramenta correspondente (`hub_control`/`organizer_*`) em vez de virar
  recusa: "ver atualizações" do Hub é `updates.check`, "criar tarefa no
  backlog" é `organizer_task_create` (sem inventar `frenteId` — omitido, usa a
  primeira frente ativa) e "o que você pode fazer?" lista as capacidades das
  ferramentas da chamada.
- Sem emoji, sem segredo, sem caminho pessoal (`C:\Users\...`) e sem token no
  conteúdo.
