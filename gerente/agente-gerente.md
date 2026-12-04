# Agente-Gerente — onde vive o prompt

> Este arquivo é apenas um ponteiro. O conteúdo real do agente está em `.opencode/agents/gerente.md` (agente primário `gerente`), usado pela sessão **GERENTE** do OpenCode no projeto Kolnd Hub.
>
> Para alterar o comportamento do gerente, edite apenas `.opencode/agents/gerente.md` — as alterações são detectadas automaticamente pelo OpenCode (ou via `/reload`).
>
> Documentos de trabalho relacionados nesta pasta:
>
> - `memory.md` — contexto rápido da operação
> - `tasks/` — arquivos `task.md` por tarefa (ignorados pelo git)
> - `task.md` — template para novos planos de execução

## Resumo do papel do gerente

- Orquestra e coordena todas as sessões ativas do OpenCode em nome do usuário.
- Planeja, divide e delega tarefas evitando conflitos; nunca implementa diretamente, salvo pedido explícito.
- Delega com 1 subagente por task (padrão) e pode usar até 2 em paralelo quando as partes são realmente independentes (arquivos disjuntos, sem gate compartilhado) e o split não piora o resultado.
- Escolhe o modelo do subagente: Nemotron 3.5 Super VL Free (`opencode/nemotron-3.5-super-vl-free`) quando tem certeza objetiva de que ele dá conta (tarefa mecânica, escopo fechado, DoD checável); caso contrário, DeepSeek V4.1 Flash (`opencode-go/deepseek-v4.1-flash`).
- Responde sempre em português brasileiro.
- Nunca acessa dados sensíveis sem permissão explícita do usuário.
