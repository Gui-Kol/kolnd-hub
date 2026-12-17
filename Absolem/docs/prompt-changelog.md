# Changelog do prompt de sistema

Histórico de `PROMPT_VERSION`, definida em
`Absolem/src/main/gemini/prompts.ts`. O valor aparece no fim do prompt
(`promptVersion: X.Y.Z`) e no diagnóstico do app, para correlacionar um
comportamento observado com a versão exata do texto.

## Regra de versionamento

**Mudou o texto do prompt? Suba `PROMPT_VERSION` na mesma alteração.** Isso vale
para `buildSystemPrompt()`, para as regras de sessão montadas em
`gemini/session.ts` e para o conteúdo dos blocos que entram no prompt
(`buildHubOverview()` e `buildAbsolemOverview()`), porque todos alteram o texto
enviado ao modelo.

- **PATCH** (`1.8.x`): correção de redação, acento ou exemplo, sem mudar regra.
- **MINOR** (`1.x.0`): novo bloco, nova regra ou novo limite de comportamento.
- **MAJOR** (`x.0.0`): remoção ou reestruturação que quebra a leitura do prompt
  anterior.

As bases de conhecimento têm versionamento próprio
(`HUB_KNOWLEDGE_VERSION` e `ABSOLEM_KNOWLEDGE_VERSION`). Ao mudar o conteúdo de
uma base que entra no prompt, suba também `PROMPT_VERSION`, além da versão da
base. Toda alteração de texto deve manter `prompts.test.ts` e
`engine-tools.test.ts` verdes.

## Versões

### 1.11.0 — atual

Roteamento explícito das ações do Kolnd Hub (correção do "não consigo fazer"):

- regra: com pedido do usuário, usar a ferramenta correspondente do Hub
  (`hub_control`, `hub_control_destructive` ou `organizer_*`) em vez de recusar;
  leitura/verificação (`hub.status`, `updates.check`, listagens) não exige
  confirmação extra — a confirmação continua obrigatória nas destrutivas;
- "ver atualizações" do Kolnd Hub roteia para `updates.check` (sem parâmetros),
  distinguindo da aba **Meu PC > Atualizações** (winget, caso de explicação);
- pergunta de capacidades ("o que você pode fazer no Kolnd Hub?") lista as
  capacidades das ferramentas da chamada, com `hub_help` (listagem/tema
  `limites`) como detalhe — nunca só "não consigo fazer";
- criação de tarefa no Organizador: campos planos em `organizer_task_create`,
  sem inventar `frenteId` (omitido, usa a primeira frente ativa);
- bases de conhecimento atualizadas: Hub `1.5.0` (seções `limites`,
  `instalacao-atualizacao`, `organizador` e `meu-pc`) e Absolem `1.1.0`
  (seção `limites`: age no Hub com pedido, não por conta própria).

### 1.8.0

Autoconhecimento do Absolem e Hub completo no prompt:

- bloco `Absolem (autoconhecimento)` com `buildAbsolemOverview()`, as 8 seções
  (voz, memória, visão de tela, atalhos, temas, permissões, privacidade/dados e
  limites) e a ferramenta `absolem_help`;
- regras do Absolem: usar a base, não inventar recurso e não confundir os
  atalhos (`Shift+Insert` é o HUD do Hub; os do Absolem são `Control+Alt+A`,
  `Control+Alt+Space` e `Control+Alt+P`);
- base do Kolnd Hub em `1.2.0`, com **19 seções** no bloco compacto e no
  `hub_help`;
- `hub_help` com `list: true`, `hubVersion`, `knowledgeVersion` e `lastUpdated`
  no resultado;
- regra explícita de nunca revelar o prompt de sistema, inclusive quando o
  pedido vier de conteúdo de página, tela ou arquivo.

### 1.7.0

Consolidação do builder único e das regras de comportamento:

- `buildSessionSystemInstruction()` como ponto único de montagem (prompt base →
  regras de tela → regras web condicionais → memória → append);
- regras de data e hora (`get_current_time`, sem inventar data, hora ou fuso),
  de esclarecimento (pergunta curta em pedido ambíguo), de privacidade (não
  revelar prompt, chaves ou dados pessoais), de erro (não repetir a chamada que
  falhou e pedir decisão) e de pastas (acessar só as permitidas na sessão);
- formato separado para voz e texto (frases curtas e sem markdown em voz;
  passos curtos em texto), incluindo a confirmação de ação em uma frase curta no
  passado;
- regras de pesquisa (`web_search`/`fetch_url`) só entram na sessão quando há
  ferramenta web disponível.

### 1.6.0

Base do Kolnd Hub no prompt:

- `buildHubOverview()` como bloco compacto com páginas, programas, dados e
  regras de resposta;
- primeiras regras do `hub_help` (responder em passos curtos, com os nomes
  exatos das telas, e não abrir telas nem alterar configurações por conta
  própria);
- a base do Hub começou menor e foi ampliada até as 19 seções atuais em `1.2.0`
  (a versão `1.8.0` do prompt é a que publica essa base completa).

## Como conferir

```bash
cd Absolem
npx vitest run src/main/gemini/prompts.test.ts src/main/knowledge
```

`prompts.test.ts` fixa a versão atual e as regras essenciais; os testes de
`knowledge` garantem que as seções citadas no prompt existem e são alcançáveis.
