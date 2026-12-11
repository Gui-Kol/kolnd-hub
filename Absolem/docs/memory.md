# Memória de longo prazo do Absolem

Onde os dados ficam, limites de privacidade da v1 e como gerenciar memórias.

## Onde ficam os dados

- Banco: `%APPDATA%\absolem\memory.sqlite` (`app.getPath('userData')`), modo WAL (`-wal`, `-shm`).
- Auditoria: `%APPDATA%\absolem\audit\memory.jsonl` (append-only, rotação 5 MB, 2 arquivos antigos).
- Backup automático e sincronização não existem na v1. Exportação em JSON pela tela de memória.

## O banco NÃO é cifrado na v1

Proteção é a ACL do perfil do Windows. Quem lê o arquivo com a conta do usuário lê as memórias. Não prometa sigilo além disso. Cifragem (SQLCipher) fica para a task 13.
`VACUUM` após "apagar tudo" e importação em massa. Apagar não é garantia forense (exclusão lógica + compactação).

## Modelo de dados

- `memories`: `id`, `kind` (`fact`, `preference`, `profile`, `temporary`), conteúdo, tags, confiança, origem, datas, uso, expiração, `pinned`.
- `memories_fts`: FTS5 external-content (`content`, `tags`) mantido por triggers; `rebuild` em remove/import/remove-all.
- `memories_archive`: mesma forma + `archived_at` e `reason`; somente leitura na tela, nunca apagado por conta própria.
- `turns` e `sessions`: transcrições finais da voz (`interrupted` se cortado), gravadas apenas quando `memory.enabled`.
- `memory_meta`: `last_extraction_at`; `memory_maintenance`: relatório visível na tela.
- `schema_version`: migrações aditivas (1, 2, ...); migração lançada não é editada.

## Extração automática

- Fim da sessão de voz e, no máximo, a cada 6 turnos. Gemini com schema JSON, no máximo 5 candidatos/rodada.
- Custo no medidor mensal da task 05. Confiança mínima 0.6; conteúdo máximo 400 caracteres.
- Candidato sensível (chave, token, senha, cartão) descartado com log `candidato sensível descartado` (sem o valor).
- Duplicata por trigramas > 0.85 atualiza a memória existente. `temporary` expira em 7 dias; demais tipos permanentes.
- Turno `interrupted` não entra na transcrição enviada à extração. `memory.autoExtract = false` mantém o existente e desliga a extração.

## Recuperação e custo de prompt

- Busca BM25 normalizada, decaimento exponencial de 30 dias, frequência de uso e `pinned`.
- `pinned` e `kind = profile` entram sempre primeiro. No máximo 8 memórias e 1.200 caracteres no bloco do prompt.
- Marcador `[memória]`; cabeçalho diz que é informação registrada, não verdade absoluta. Banco inteiro nunca no prompt.

## Consolidação (uma vez por dia / na abertura quando atrasada, sem modelo)

1. remove `temporary` expiradas; 2. mescla duplicatas restantes; 3. reduz confiança do não usado > 90 dias;
2. arquiva abaixo de 0.2; 5. limita a 5.000 memórias ativas, arquivando o excedente.
   Toda remoção/arquivamento gera linha no relatório de manutenção. Arquivar preserva conteúdo; apagar de verdade é ato explícito do usuário.

## Pausar, editar, apagar

- `memory.enabled = false`: interrompe extração/recuperação, não grava turnos, não apaga nada na tela.
- Editar altera conteúdo, tags, tipo, confiança e fixação. `id` e `created_at` nunca editáveis.
- Apagar uma memória remove a linha, reconstrói FTS e audita sem conteúdo.
- "Apagar tudo" exige texto literal `APAGAR TUDO`, apaga memórias e arquivo, pode apagar `turns`/`sessions` se marcado; depois `VACUUM`.

## Exportar e importar

Formato JSON com `app: "absolem"`, `kind: "memory"`, `version: 1`, `exportedAt`, `memories[]`, `sessions[]` (sessões só se o usuário marcar "incluir transcrições").
Import valida `app`, `kind`, versão (futura recusada) e cada linha. Prévia informa novas/duplicadas/inválidas; aplicação após confirmação no diálogo nativo. Deduplica por conteúdo normalizado; nunca sobrescreve por `id` (linha importada recebe id novo).

## Módulo nativo e empacotamento

- `better-sqlite3` fixado em `11.10.0`. `postinstall` próprio (`scripts/postinstall-sqlite.cjs`) baixa prebuild `electron-v119-win32-x64` (`prebuild-install --runtime=electron --target=28.3.3`); postinstall padrão bloqueado em `allowScripts`.
- `electron-builder.yml` marca `node_modules/better-sqlite3/**` como `asarUnpack`.
- Testes unitários usam `node:sqlite` (nunca o binário do Electron). Smoke empacotado com `ABSOLEM_MEMORY_SMOKE=1` prova que o módulo nativo carrega e `memory:stats` responde com banco vazio.

## Fora de escopo da v1

- Embeddings, banco vetorial e RAG semântico.
- Sincronização entre máquinas, backup automático e memória compartilhada.
- Cifragem com SQLCipher.
- Sumarização de conversas antigas por modelo.
