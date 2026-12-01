# Plano de criptografia do banco de memória (P0 #5)

**Status: plano técnico. Nada foi implementado.** Este documento não altera
`src/**`, `package.json`, `package-lock.json`, `vitest.config.ts` nem
`electron-builder.yml`; a implementação vai em PR separado. Toda afirmação sobre
o estado atual aponta `arquivo:linha`; o que é proposta está marcado como tal.

Alvo: `%APPDATA%\absolem\memory.sqlite` e os arquivos `-wal`/`-shm` ao lado.
O risco aceito atual está em `docs/threat-model.md:84-88` e a decisão de produto
em `docs/memory.md:14-24`. Base verificada nesta árvore: Electron 28.3.3,
`better-sqlite3` 11.10.0, schema de memória na versão 2.

## Resumo das opções

| Opção | O que protege                                                     | Dependência nova      | Esforço | Risco de migração | Veredito          |
| ----- | ----------------------------------------------------------------- | --------------------- | ------- | ----------------- | ----------------- |
| A     | Banco, WAL e SHM inteiros, com chave em DPAPI                     | Troca o módulo nativo | Alto    | Alto              | Fazer depois do C |
| B     | Só as colunas escolhidas; metadados e índices continuam expostos  | Nenhuma               | Alto    | Alto              | Não fazer         |
| C     | Nada contra cópia com o usuário logado; reduz exposição acidental | Nenhuma               | Baixo   | Nenhum            | Fazer agora       |

Recomendação: **C agora → A + DPAPI no PR de criptografia → testes, migração e
rollback**. A opção B não resolve a busca e protege menos por mais código.

## 1. Estado atual

### 1.1 Abertura, caminho e pragmas

- O caminho é `join(app.getPath('userData'), 'memory.sqlite')`
  (`src/main/memory/instance.ts:150-154`). No app empacotado isso é
  `%APPDATA%\absolem\memory.sqlite` (`docs/memory.md:8`).
- O banco é aberto uma única vez, na criação do runtime de memória
  (`src/main/memory/instance.ts:152-155`), que é chamado no registro do IPC
  (`src/main/ipc/index.ts:105`), depois de `app.whenReady()`
  (`src/main/index.ts:105-115`).
- O driver de produção carrega `better-sqlite3` sob demanda e abre com
  `{ timeout: 3000 }` (`src/main/memory/db.ts:219-228`, `256-259`).
- Pragmas de toda abertura (`src/main/memory/db.ts:366-370`):

| Pragma         | Valor          | Efeito                                                      |
| -------------- | -------------- | ----------------------------------------------------------- |
| `journal_mode` | `WAL`          | faz o SQLite manter `-wal` e `-shm` ao lado do banco        |
| `foreign_keys` | `ON`           | por conexão                                                 |
| `busy_timeout` | `3000`         | espera por lock; repetido no construtor                     |
| `synchronous`  | não é definido | o default compilado para conexões que abrem em WAL é NORMAL |

O `SQLITE_DEFAULT_WAL_SYNCHRONOUS=1` vem de
`node_modules/better-sqlite3/deps/defines.gypi:16`; o app não força `synchronous`
em nenhum momento, então o valor efetivo é o default da conexão.
`SQLITE_ENABLE_FTS5` também está ligado no binário
(`node_modules/better-sqlite3/deps/defines.gypi:24`), o que importa para a
migração: o FTS5 atual precisa continuar existindo dentro do banco cifrado.

### 1.2 Schema e migrações

- Versão 2 (`src/main/memory/db.ts:13`).
- `memories` na v1 (`src/main/memory/db.ts:110-125`).
- v2 cria `memories_fts` como tabela virtual FTS5 external-content sobre
  `content`/`tags`, com triggers de insert/update/delete e `rebuild`
  (`src/main/memory/db.ts:132-155`, `206`), além de `memories_archive`, `turns`,
  `sessions`, `memory_meta`, `memory_maintenance` e índices
  (`src/main/memory/db.ts:156-204`).
- Migrações são aditivas e imutáveis, cada uma em transação própria
  (`src/main/memory/db.ts:209-212`, `272-301`). Banco mais novo que o app lança
  erro em vez de abrir (`src/main/memory/db.ts:278-282`).
- Qualquer falha de abertura vira `{ ok:false }` e o app segue com a memória
  desabilitada, sem derrubar o boot (`src/main/memory/db.ts:359-399`).

### 1.3 WAL, SHM e checkpoint

- `-wal` e `-shm` nascem do `PRAGMA journal_mode = WAL`
  (`src/main/memory/db.ts:367`) na primeira escrita; o `-shm` é o índice de
  memória compartilhada do WAL, não uma cópia das páginas.
- No encerramento o app roda `PRAGMA wal_checkpoint(TRUNCATE)` antes de fechar
  (`src/main/memory/instance.ts:384-390`; implementação em
  `src/main/memory/maintenance.ts:61-74`). O `TRUNCATE` pode falhar se houver
  leitor; nesse caso o WAL é recuperado na abertura seguinte.
- Na medição desta máquina, com o app fechado, só existia `memory.sqlite` em
  `%APPDATA%\absolem`; `-wal`/`-shm` não ficaram para trás. Em crash ou kill,
  eles podem sobreviver com transações recentes.
- Não há `secure_delete`, `temp_store` nem `synchronous` explícitos na árvore
  (busca em `src/**` não encontrou).

### 1.4 Leitura, busca e recuperação

- A busca é lexical: `MATCH` no FTS5 com `bm25()`
  (`src/main/memory/repository.ts:591-631`); a consulta é montada em
  `buildFtsQuery` (`src/main/memory/repository.ts:329-341`), com prefixo por
  token. A lista também filtra por subconsulta no FTS
  (`src/main/memory/repository.ts:573-580`).
- A recuperação combina relevância normalizada do `bm25`, recência, uso e
  prioridade `pinned`/`profile` (`src/main/memory/retrieve.ts:38-68`,
  `96-165`).
- **Não existe** busca semântica, embeddings ou banco vetorial; está fora de
  escopo da v1 (`docs/memory.md:135-139`). Isso muda a análise da opção B.

### 1.5 Backup, exportação e importação

- Não há backup automático nem sincronização (`docs/memory.md:11-12`).
- O único backup oferecido é a exportação manual em JSON
  (`src/main/memory/exportImport.ts:260-318`), em texto plano UTF-8
  (`src/main/memory/exportImport.ts:303-306`). Transcrições só entram se o
  usuário marcar a opção (`src/main/memory/exportImport.ts:273-281`).
- A importação valida `app`, `kind`, versão e cada linha, com teto de 16 MB
  (`src/main/memory/exportImport.ts:320-358`), roda em transação única e faz
  `VACUUM` depois (`src/main/memory/exportImport.ts:411-454`).
- "Apagar tudo" remove linhas, reconstrói o FTS e roda `VACUUM`
  (`src/main/memory/privacy.ts:139-160`).
- O `VACUUM` devolve páginas livres, mas não é garantia forense; backup do
  Windows ou recuperação de disco ainda pode conter páginas antigas
  (`docs/memory.md:21-24`).

### 1.6 Chave e DPAPI hoje

- `safeStorage` já é usado, **só para a chave Gemini**:
  `secrets.bin` em `userData` (`src/main/secrets.ts:18`, `27-29`), leitura com
  `safeStorage.decryptString` (`src/main/secrets.ts:45-61`), gravação com
  `safeStorage.encryptString` e `mode: 0o600` (`src/main/secrets.ts:64-94`).
- Sem `safeStorage.isEncryptionAvailable()` a gravação é recusada; não existe
  fallback para texto plano (`src/main/secrets.ts:12-13`, `31-37`, `65-72`).
- O blob é amarrado ao usuário do Windows: trocar de conta ou restaurar o
  perfil em outra máquina exige redigitar a chave (`src/main/secrets.ts:14-15`).
- `secrets.bin` está no `.gitignore` (`.gitignore:10`); `*.sqlite*` também
  (`.gitignore:11`). **`memory-key.bin` não está** — se for o nome escolhido,
  precisa entrar no `.gitignore` no PR.
- A ACL medida em `%APPDATA%\absolem` nesta máquina é a herdada do perfil:
  `SYSTEM`, `Administrators` e o usuário atual, sem `Users`/`Everyone`
  (verificado com `icacls`; nome do usuário omitido).

### 1.7 Empacotamento e testes

- O `postinstall` próprio baixa o prebuild `electron-v119-win32-x64` para
  Electron 28.3.3 e falha de propósito se o download falhar
  (`scripts/postinstall-sqlite.cjs:1-13`, `19-25`, `57-78`). O marcador instalado
  nesta árvore é `electron-v119-28.3.3-win32-x64`.
- `better-sqlite3` está fixado em `11.10.0` (`package.json:38`); o `.node` fica
  fora do asar (`electron-builder.yml:65-67`).
- Os testes unitários usam `node:sqlite` embutido no Node, justamente para não
  carregar o binário do Electron
  (`src/main/memory/testing/nodeSqlite.ts:4-10`; `docs/memory.md:130-133`).
  **Consequência para o plano:** teste de banco cifrado de verdade não roda no
  `vitest` atual; precisa de smoke sob Electron 28.
- O app é instância única: o lock é pedido antes do bootstrap e a segunda
  instância encerra sem criar janela, IPC nem abrir o banco
  (`src/main/index.ts:89-107`).

### 1.8 O que continua exposto mesmo depois da opção A

- `config.json` guarda até 200 turnos de conversa em `chat.turns`
  (`src/shared/config.ts:143-154`; o comentário de chaves quentes em
  `src/main/store.ts` registra o teto de 200; também citado em
  `docs/threat-model.md:23`). **Cifrar `memory.sqlite` não cifra esse arquivo.**
- A exportação JSON é texto plano por desenho
  (`src/main/memory/exportImport.ts:293-318`).
- Enquanto o app roda, páginas decifradas vivem no page cache do SQLite e em
  strings do processo; a chave vive na memória do processo.
- Cópia de `%APPDATA%` com o usuário desbloqueado, malware com o mesmo token,
  administrador local e backup/restauração do perfil continuam fora do alcance
  da opção A (mesmo modelo de `docs/threat-model.md:39-41`).

## 2. Opção A — esquema SQLCipher via `better-sqlite3-multiple-ciphers`

Não é a biblioteca oficial SQLCipher; é o `better-sqlite3` com o
SQLite3MultipleCiphers, que implementa o esquema SQLCipher (AES-256) e outros.
A versão `11.10.0` do fork empacota `better-sqlite3` 11.10.0, SQLite 3.49.2 e
SQLite3MultipleCiphers 2.1.1 (README do projeto, release `v11.10.0`).

### 2.1 Troca de dependência (proposta, não executar)

| Arquivo                          | Mudança                                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `package.json:38`                | trocar `better-sqlite3` por `better-sqlite3-multiple-ciphers@11.10.0`                                         |
| `package-lock.json`              | regenerar no PR (lockfile fixo, `npm ci`)                                                                     |
| `src/main/memory/db.ts:221`      | `require('better-sqlite3-multiple-ciphers')`                                                                  |
| `src/main/memory/db.ts:104-107`  | tipagem do construtor (o fork acrescenta `key`/`rekey`, mas o wrapper só precisa de `exec`/`prepare`/`close`) |
| `scripts/postinstall-sqlite.cjs` | `PACKAGE_DIR` e marcador passam a apontar para o fork                                                         |
| `electron-builder.yml:47,65-67`  | caminho do `asarUnpack` para o novo pacote                                                                    |
| `package.json:70-74`             | `allowScripts` do novo pacote                                                                                 |
| `docs/licenses.md`               | inventário de licença (MIT) e origem do binário                                                               |

O resto do código não muda: o driver já é abstraído por `SqlDatabase`
(`src/main/memory/db.ts:15-34`), então repositório, FTS, exportação e
consolidação continuam falando o mesmo SQL.

### 2.2 ABI e prebuild para Electron 28

- Electron 28.3.3 usa ABI **119** (`electron-v119`), como o próprio script
  registra (`scripts/postinstall-sqlite.cjs:5`, `19-20`; marcador instalado
  `electron-v119-28.3.3-win32-x64`).
- A release `v11.10.0` do fork publica o asset
  `better-sqlite3-multiple-ciphers-v11.10.0-electron-v119-win32-x64.tar.gz`
  (verificado na API de releases do GitHub em 2026-12-01).
- O `install` do pacote é `prebuild-install || node-gyp rebuild` (metadados do
  npm). O `postinstall` do Absolem deve continuar chamando
  `prebuild-install --runtime=electron --target=28.3.3 --arch=x64`, como hoje
  (`scripts/postinstall-sqlite.cjs:57-68`), e validar `build/Release/better_sqlite3.node`.
- O marcador `.absolem-abi` deve incluir nome do pacote, versão, ABI, target e
  arch; sem isso, trocar de fork com o mesmo ABI pode reutilizar o binário
  errado.

### 2.3 Abertura, chave e pragmas

Sequência proposta, na conexão crua, **antes** de `journal_mode` e das
migrações (`src/main/memory/db.ts:366-373`):

```sql
PRAGMA cipher = 'sqlcipher';        -- seleciona o esquema SQLCipher
PRAGMA legacy = 4;                  -- parâmetros do SQLCipher 4
PRAGMA key = "x'<64 hex>'";         -- chave crua de 32 bytes (sem KDF)
SELECT count(*) FROM sqlite_master; -- primeira leitura: aqui a chave é validada
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 3000;
PRAGMA temp_store = MEMORY;
```

- `cipher_compatibility` é o nome do pragma na SQLCipher oficial. O
  SQLite3MultipleCiphers usa `legacy` para o mesmo papel; `legacy = 4` é o
  equivalente ao `cipher_compatibility = 4` (documentação do
  SQLite3MultipleCiphers, "SQL Pragmas").
- O binário é compilado com `SQLITE_DQS=0`
  (`node_modules/better-sqlite3/deps/defines.gypi:17`), então o literal
  `"x'...'"` com aspas duplas precisa ser validado no spike. Se o `exec`/pragma
  não aceitar a forma documentada, usar `PRAGMA hexkey = '<64 hex>'` (ou a API
  `key(Buffer)` do fork): o KDF passa a rodar na abertura, o que continua seguro
  e tem custo único por conexão (medir; a SQLCipher usa 256.000 iterações por
  padrão). A mesma escolha vale para o `rekey` na migração
  (`hexrekey`/`rekey(Buffer)`).
- A ordem importa: selecionar cifra → ajustar parâmetros → `key`
  (documentação do SQLite3MultipleCiphers). `PRAGMA key` retorna `ok` mesmo com
  chave errada; quem falha é a primeira leitura, por isso o
  `SELECT count(*) FROM sqlite_master`.
- `PRAGMA key` vale por conexão. Hoje só existe um opener de produção
  (`src/main/memory/db.ts:256-259`), então o ponto único é suficiente; qualquer
  conexão futura precisa repetir a sequência.
- `PRAGMA temp_store = MEMORY` é a mitigação explícita porque o pacote empacota
  SQLite3MultipleCiphers **2.1.1**, anterior à 2.6.0, quando arquivos temporários
  passaram a ser cifrados. Sem isso, ordenação/`VACUUM`/import podem gravar
  temporários em texto plano (o prebuild pode já usar memória, mas não contar
  com isso). O custo é RAM; o banco é pequeno (tetos em
  `docs/memory.md:47`, `74`; import de até 16 MB em
  `src/main/memory/exportImport.ts:331-338`), então é aceitável, mas medir.
- Não usar `plaintext_header_size`: ele manteria o começo do arquivo legível e
  facilitaria identificar o banco. O padrão cifra o header inteiro.
- A chave nunca deve entrar em SQL concatenado com log, em erro de IPC ou em
  auditoria. O `PRAGMA` é executado no main, com a string hexadecimal validada
  (64 caracteres `[0-9a-f]`); o valor não é logado.

### 2.4 Migração de um banco existente em texto plano

**O caminho canônico do SQLCipher (`sqlcipher_export`) não está documentado
neste fork.** As funções SQL documentadas do SQLite3MultipleCiphers 2.1.1 são
`sqlite3mc_config` e `sqlite3mc_codec_data`; não há `sqlcipher_export` na
documentação. Também não serve `VACUUM INTO`: o arquivo de destino herda as
configurações de cifra da conexão de origem, e uma conexão em texto plano não
tem chave — o resultado seria outra cópia em texto plano. Se o time exigir o
fluxo `ATTACH ... KEY` + exportação, isso é SQLCipher de verdade (outra
dependência/API), não este fork.

O caminho suportado neste pacote é `PRAGMA rekey` em um banco ainda em texto
plano. Atenção: a SQLCipher oficial diz explicitamente que `rekey` **não** cifra
um banco SQLite comum e manda usar `sqlcipher_export`; é o SQLite3MultipleCiphers
que estende o `rekey` para esse caso ("criptografar um banco não criptografado"
está na lista de usos da documentação dele). Como o fork usa essa implementação,
o fluxo abaixo é o que existe; validar no spike antes de escrever código. Duas
restrições:

1. O pacote traz a 2.1.1; o suporte a `rekey` em WAL só veio na 2.4.0, e mesmo
   assim a documentação manda usar journal não-WAL para **criptografar** um
   banco em texto plano. Portanto: `wal_checkpoint(TRUNCATE)` e
   `PRAGMA journal_mode = DELETE` antes do `rekey`.
2. `rekey` reescreve o banco inteiro. Crash no meio é o pior caso desta tarefa;
   a cópia de segurança é obrigatória.

Procedimento proposto (roda uma vez, no main, antes de abrir o IPC):

1. Adquirir o lock de instância única (`src/main/index.ts:91`) e um lock de
   migração próprio (`memory.migrate.lock`, com PID e horário).
2. Abrir o banco atual em texto plano, rodar `PRAGMA wal_checkpoint(TRUNCATE)`
   e `PRAGMA integrity_check`. Contar `memories`, `memories_archive`, `turns`,
   `sessions` e ler `schema_version`.
3. Fechar. Copiar `memory.sqlite` (sem WAL depois do checkpoint) para
   `memory.plaintext-backup-<timestamp>.sqlite`; verificar que a cópia abre e
   tem as mesmas contagens. O `.gitignore` já cobre `*.sqlite*`.
4. Reabrir o original, `PRAGMA journal_mode = DELETE`; fechar. Isso remove
   `-wal`/`-shm`.
5. Abrir com o driver novo, sem `key`, e executar `PRAGMA cipher = 'sqlcipher'`,
   `PRAGMA legacy = 4`, `PRAGMA rekey = "x'<64 hex>'"`. Conferir
   `PRAGMA integrity_check` e as contagens.
6. Fechar e reabrir **com** `PRAGMA key`; validar `SELECT count(*) FROM sqlite_master`
   e as contagens. Só então aplicar `PRAGMA journal_mode = WAL`.
7. Gravar o sentinela `memory.encrypted` (arquivo vazio com a versão/formato da
   chave) de forma atômica. O sentinela evita repetir a migração e diferencia
   "banco cifrado" de "banco em texto plano" sem inspecionar conteúdo.
8. Manter o backup em texto plano até a primeira abertura cifrada bem-sucedida
   e a confirmação de contagens. A política de apagar esse backup é decisão de
   produto (ver §6.5); não apagar automaticamente no mesmo boot.

Detecção de estado: banco em texto plano começa com o magic
`SQLite format 3\0`; com header cifrado (padrão, sem `plaintext_header_size`)
esse magic não aparece. Arquivo inexistente ou de 0 byte é banco novo: criar já
com a chave e pular a migração. Usar o header como primeira checagem, **nunca**
como única: o sentinela e a contagem são a confirmação. Se o header é de texto
plano e o sentinela existe, o estado é inconsistente: restaurar o backup com o
usuário, não "adivinhar".

Se o processo morrer no meio do `rekey`, a expectativa é que o journal do
SQLite desfaça a escrita parcial; isso precisa ser provado com um teste de kill
(§7). Até a prova existir, o backup é o plano de recuperação.

### 2.5 WAL, checkpoint e manutenção

- Com SQLCipher, o WAL é cifrado pelo mesmo esquema; o `-shm` continua sendo
  índice de memória compartilhada, sem páginas de conteúdo. Ainda assim, o
  `-shm` e o tamanho dos arquivos são metadados visíveis.
- O checkpoint de encerramento continua igual
  (`src/main/memory/instance.ts:384-390`; `src/main/memory/maintenance.ts:61-74`).
  Acrescentar um `wal_checkpoint(TRUNCATE)` logo após a migração e após
  "apagar tudo", para reduzir a janela de WAL.
- Toda conexão que abrir o banco precisa da chave **antes** de qualquer leitura.
  Um driver em texto plano não pode nem tocar no arquivo cifrado; a falha
  esperada é `file is not a database`, que o `openMemoryDatabase` já converte em
  `{ ok:false }` (`src/main/memory/db.ts:389-398`).
- `PRAGMA optimize`/`ANALYZE` (`src/main/memory/maintenance.ts:40-55`) continuam
  válidos; medir o custo no banco cifrado.

### 2.6 Impacto em backup, exportação e importação

- A exportação JSON continua em texto plano
  (`src/main/memory/exportImport.ts:293-318`). Cifrar o banco **não** cifra o
  arquivo exportado; é preciso avisar no diálogo e na documentação. Um export
  protegido por senha é uma decisão separada (não está no escopo deste PR).
- A importação continua igual: validação, transação, `rebuild` e `VACUUM`
  (`src/main/memory/exportImport.ts:411-454`). O `VACUUM` precisa manter a
  cifra; validar no teste de integração.
- Backup do arquivo do banco deixa de ser portátil: sem `memory-key.bin` **e**
  sem o perfil DPAPI do mesmo usuário, o arquivo não abre. O JSON exportado
  passa a ser o único backup portátil. Isso precisa estar no
  `docs/data-lifecycle.md` e no README no PR de implementação.
- `removeAll` + `VACUUM` (`src/main/memory/privacy.ts:139-160`) continuam
  funcionando e não devem deixar páginas em texto plano no arquivo cifrado;
  testar com um marcador conhecido.

### 2.7 Custo de CPU, memória e disco

- O esquema SQLCipher faz AES por página e HMAC-SHA512 por página; o custo
  acompanha I/O de páginas, não o número de linhas. O banco é pequeno (5.000
  memórias ativas, 400 caracteres por memória; turnos de até 8.000 caracteres),
  então o custo absoluto tende a ser baixo, mas **não há medição neste
  documento**.
- Medir no spike, na mesma máquina e com `ABSOLEM_TEST_USERDATA` temporário
  (padrão de `docs/perf-budget.md:116-127`): abertura fria, primeira busca em
  5.000 memórias, consolidação, import de 16 MB e export.
- Proposta de orçamento inicial, a calibrar: abertura e busca até 1,5× o
  baseline; consolidação/import até 1,3×; RSS do main sem crescimento
  perceptível além do page cache atual. `temp_store = MEMORY` pode elevar o RSS
  durante `VACUUM`/import em até o tamanho do banco (≤16 MB no import).
- `PRAGMA memory_security = 1` (limpeza de buffers) é opcional e só funciona se
  compilado; não contar com ele como garantia.

### 2.8 Plano B se o prebuild falhar no Windows

1. **Compilar da fonte** com o fallback do próprio pacote
   (`node-gyp rebuild --release`), usando Visual Studio Build Tools (MSVC v143)
   e Python 3, com os headers do Electron 28
   (`--runtime=electron --target=28.3.3 --dist-url=https://electronjs.org/headers`).
   É o mesmo tipo de dependência de build que o projeto evitou até aqui; exige
   máquina/CI com MSVC.
2. **Binário vendorizado**: gerar em CI, publicar com SHA-256 e licença, e
   baixar no `postinstall` com verificação. Aumenta o custo de manutenção e a
   superfície de supply chain.
3. **Adiar A e manter C**: se o prebuild/build da fonte não for confiável, não
   mergear a troca; a release continua em texto plano com o aviso da opção C.
   Nunca publicar uma build que, sem o binário, também não abra o banco em texto
   plano; e um banco já cifrado nunca pode ser aberto sem chave.

Não usar `@journeyapps/sqlcipher` como "plano B barato": a API é a do
`node-sqlite3` (assíncrona), não a do `better-sqlite3`; o wrapper atual
(`src/main/memory/db.ts:15-34`) teria que ser reescrito, e o trabalho deixa de
ser uma troca de dependência.

### 2.9 Mapa de mudanças do PR de criptografia

- `package.json`, `package-lock.json`, `scripts/postinstall-sqlite.cjs`,
  `electron-builder.yml`, `docs/licenses.md`.
- `src/main/memory/db.ts`: opção de chave no `DatabaseOpener`/
  `OpenMemoryDatabaseOptions`, sequência de pragmas antes de `journal_mode`,
  classificação de erro de chave, detecção de header.
- `src/main/memory/instance.ts`: carregar a chave antes de abrir, decidir
  migrar, expor estado "protegida/não protegida" para diagnóstico.
- Novos: `src/main/memory/key.ts` (DPAPI + envelope + rotação),
  `src/main/memory/encryptedMigration.ts` (backup, rekey, sentinela).
- `.gitignore`: `memory-key.bin` (se esse for o nome) e locks de migração.
- Testes e documentação (§7).

## 3. Chave + DPAPI

### 3.1 Geração e formato

- Chave aleatória de 32 bytes (`randomBytes(32)`), sem senha do usuário e sem
  derivação de senha. Guardar como 64 caracteres hex; abrir com
  `PRAGMA key = "x'<hex>'"` (chave crua).
- Não usar a mesma chave da Gemini: rotação, perda e auditoria são
  independentes.

### 3.2 Onde guardar

- Arquivo novo `%APPDATA%\absolem\memory-key.bin`, não `secrets.bin`. Motivo:
  `secrets.bin` hoje é o blob cru da chave Gemini (`src/main/secrets.ts:18`,
  `45-61`); misturar os dois exigiria migrar o formato atual e arriscaria
  quebrar a chave Gemini.
- O conteúdo é o blob do `safeStorage.encryptString` sobre um JSON versionado:

```json
{ "v": 1, "current": "<64 hex>", "previous": "<64 hex>|null", "rotatedAt": "ISO" }
```

- Gravar de forma atômica: arquivo temporário no mesmo diretório, `fsync`,
  `rename`; `mode: 0o600`. No Windows o `mode` é limitado; a ACL do diretório é
  que vale.
- O arquivo é opaco (DPAPI); não colocar magic/hex em texto plano fora do blob.
- Adicionar `memory-key.bin` ao `.gitignore` no PR (hoje só `secrets.bin` e
  `*.sqlite*` estão lá: `.gitignore:10-11`).

### 3.3 `safeStorage.isEncryptionAvailable()` falso

- Chamar depois de `app.whenReady()` (o runtime já nasce nesse ponto:
  `src/main/index.ts:105-115`).
- **Nunca** cair para texto plano em um banco já cifrado. Sem chave, a memória
  fica indisponível, com erro acionável ("a proteção de credenciais do Windows
  não está disponível; a memória protegida não pode ser aberta"), e o app segue
  funcionando (`src/main/memory/instance.ts:96-114`,
  `src/main/memory/db.ts:389-398`).
- Banco ainda em texto plano e DPAPI indisponível: manter o comportamento atual
  (memória em texto plano) com o aviso da opção C, e tentar a migração em uma
  próxima execução. Não criar um banco **novo** em texto plano na fase A:
  falhar fechado é mais seguro e a mensagem explica o motivo. Essa escolha é
  decisão de produto (§6.5).
- `encryptString` pode lançar mesmo com `isEncryptionAvailable()` verdadeiro
  (perfil quebrado, política); tratar como indisponível, sem apagar o arquivo
  existente.

### 3.4 Rotação

Com SQLite3MultipleCiphers 2.1.1, `rekey` em WAL não é suportado; a rotação
precisa do mesmo cuidado da migração:

1. Abrir com a chave atual, checkpoint `TRUNCATE`, `journal_mode = DELETE`,
   fechar.
2. Gravar o envelope com `current = nova`, `previous = antiga` (atômico). A
   abertura tenta `current` e, se falhar, reabre a conexão com `previous`. Isso
   cobre o crash entre a troca da chave do banco e a troca do arquivo.
3. Abrir com a chave antiga, `PRAGMA rekey = "x'<nova>'"`, `integrity_check`,
   contagens.
4. Reabrir com a nova, validar, voltar para WAL.
5. Gravar o envelope final com `current = nova`, `previous = null`.

Nunca apagar a chave antiga antes de a nova abrir o banco com sucesso. Guardar
o envelope anterior em backup até a confirmação.

### 3.5 O que ainda fica exposto

- A chave em memória enquanto o app roda (string/Buffer do V8; não há
  `mlock`/zeroização confiável em JS). O SQLite mantém a chave derivada e o page
  cache decifrado.
- Pagefile/hibernação, crash dumps e ferramentas de diagnóstico do processo.
- O mesmo usuário do Windows (ou quem tiver o token dele) consegue decifrar o
  blob via DPAPI; a ACL da conta é a barreira, não a criptografia.
- `config.json`/`chat.turns`, o JSON exportado, logs de terceiros e cópias de
  backup em texto plano feitas antes da migração.
- Administrador local/malware com o mesmo token: fora do modelo
  (`docs/threat-model.md:39-41`).

## 4. Opção B — criptografia por campo

### 4.1 Escopo e colunas

Cifrar no main, antes de gravar, com AES-256-GCM e AAD ligado a `id` + coluna:

- `memories.content`, `memories.tags`
- `memories_archive.content`, `memories_archive.tags`
- `turns.content`
- `sessions.summary`

Metadados continuariam em texto plano: `kind`, `source`, `confidence`,
`created_at`, `updated_at`, `last_used_at`, `use_count`, `expires_at`, `pinned`,
`archived_at`, `reason`, contagem de linhas, estrutura de sessões/turnos e
tamanho do banco.

### 4.2 O que quebra na busca

Hoje a busca é FTS5 lexical, não semântica:

- `memories_fts` é external-content sobre `content`/`tags`, mantido por
  triggers (`src/main/memory/db.ts:132-155`).
- `MATCH`/`bm25` alimentam a lista e a recuperação
  (`src/main/memory/repository.ts:591-631`; `src/main/memory/retrieve.ts:38-68`,
  `96-165`).
- O filtro da lista usa uma subconsulta no FTS
  (`src/main/memory/repository.ts:573-580`).

Se `content` virar ciphertext, o trigger indexa base64 de ciphertext, que não
casa com nada. As saídas conhecidas são todas piores:

| Alternativa                              | Problema                                                                                                                     |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Indexar ciphertext                       | Busca não encontra nada; inútil                                                                                              |
| Índice cego (HMAC de tokens)             | Só igualdade; o `buildFtsQuery` usa prefixo (`repository.ts:329-341`), que exigiria HMAC de todos os prefixos e vazaria mais |
| Descriptografar tudo e filtrar em JS     | Perde BM25/ranking/triggers; a lista e a recuperação teriam que ser reescritas; O(n) a cada consulta                         |
| Manter uma cópia em texto plano para FTS | Anula a criptografia                                                                                                         |
| Embeddings                               | Não existem hoje (`docs/memory.md:135-139`); exigiriam enviar conteúdo a um provedor e o vetor ainda vazaria semântica       |

Além da busca, cada caminho que lê conteúdo teria que decifrar: exportação e
deduplicação (`src/main/memory/exportImport.ts:190-219`), consolidação por
similaridade (`src/main/memory/consolidate.ts:196`), formatação do prompt
(`src/main/memory/retrieve.ts:154-165`), estatísticas e a tela de memória.
Qualquer caminho esquecido grava ou exibe ciphertext.

### 4.3 Por que é inferior à opção A

- Mesmo problema de chave/DPAPI, com cobertura menor (metadados, índice FTS,
  páginas livres e WAL antigo continuam legíveis em parte).
- Superfície de mudança muito maior: schema, triggers, repositório, export,
  import, consolidação, busca e testes.
- Degrada a busca, que é o valor central da memória.
- Não protege `turns`/`sessions` como um todo sem cifrar também os metadados, e
  não resolve o `config.json`.
- A opção A cifra o arquivo inteiro com uma mudança concentrada no opener.

Veredito: **não fazer B**. Se no futuro for preciso cifrar campos específicos
por outro motivo (ex.: export seletivo), isso é complemento, não substituto.

## 5. Opção C — mínimo viável agora

### 5.1 ACL restrita no diretório e no arquivo

- A ACL herdada nesta máquina já é `SYSTEM`, `Administrators` e o usuário, sem
  `Users`/`Everyone`. A ação de C é **verificar** e, se houver herança frouxa,
  remover a herança e conceder só esses três. Usar SIDs para não depender do
  idioma do Windows:

```powershell
# Executar no main, uma vez, de forma idempotente e best-effort.
$dir = Join-Path $env:APPDATA 'absolem'
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
icacls $dir /inheritance:r /grant:r "*${sid}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"
```

- `(OI)(CI)` faz os arquivos novos (`memory.sqlite`, `-wal`, `-shm`) herdarem.
- Falha de `icacls` não pode derrubar o boot; logar só um booleano, sem caminho
  pessoal (o logger mascara caminho, mas não custa).
- Limite honesto: administrador local e `SYSTEM` podem ler; malware com o token
  do usuário pode ler; a ACL não protege contra cópia com a sessão desbloqueada.
  O ganho é evitar herança frouxa e exposição acidental (backup/cloud sync de
  `AppData`, pacote de suporte, outro usuário na mesma pasta).

### 5.2 Aviso claro no primeiro uso

- A memória nasce ligada (`docs/consent-matrix.md:145`), então o aviso precisa
  ser explícito, não um item escondido.
- Texto mínimo, na aba Memória e no primeiro uso: "O banco de memória fica em
  texto plano no seu perfil do Windows. A proteção é a sua conta; quem usar a
  sua sessão ou copiar `%APPDATA%` consegue ler. Evite em computador
  compartilhado. A exportação em JSON também é texto plano."
- Persistir um "entendi" (campo novo em `config.json`) e mostrar de novo só se
  o usuário pedir. Isso toca `src/shared/config.ts`/`store.ts`, que estão com
  outro agente; coordenar antes.
- Não prometer criptografia no texto do aviso.

### 5.3 Backup protegido

- Não existe backup automático (`docs/memory.md:11-12`); não criar um em texto
  plano agora.
- A exportação manual é texto plano (`src/main/memory/exportImport.ts:293-318`);
  incluir no diálogo de salvar e na documentação: "este arquivo não é cifrado;
  guarde-o como guardaria um documento pessoal".
- Se o usuário exportar com transcrições
  (`src/main/memory/exportImport.ts:273-281`), o aviso é o mesmo; o arquivo
  contém conversa.

### 5.4 Limpeza de `-wal`

- O checkpoint `TRUNCATE` no encerramento já existe
  (`src/main/memory/instance.ts:384-390`; `src/main/memory/maintenance.ts:61-74`).
- Acrescentar o mesmo checkpoint logo após abrir (antes da consolidação) e
  depois de "apagar tudo", para reduzir o WAL residual.
- Em crash, o `-wal` pode conter transações recentes em texto plano; a próxima
  abertura recupera e o checkpoint encurta. `secure_delete` não resolve o WAL
  antigo e não é garantia forense; o `VACUUM` já existente
  (`src/main/memory/privacy.ts:139-160`) continua sendo a compactação.

### 5.5 Custos e limites

| Item   | Custo                                     | Limite                                               |
| ------ | ----------------------------------------- | ---------------------------------------------------- |
| ACL    | ~1 chamada `icacls`, sem dependência nova | Não para admin/SYSTEM/malware com o token do usuário |
| Aviso  | Texto + um campo de config + teste de UI  | Educa, não protege                                   |
| Backup | Só aviso no export                        | O JSON continua texto plano                          |
| WAL    | Um checkpoint a mais                      | Crash ainda deixa resíduo até a próxima abertura     |

C é higiene e transparência, não criptografia. Serve para o intervalo até A.

## 6. Recomendação, fases e critérios

### 6.1 Fases

| Fase | Conteúdo                                                                                          | Depende de                         |
| ---- | ------------------------------------------------------------------------------------------------- | ---------------------------------- |
| 1    | Opção C: ACL verificada/restrita, aviso no primeiro uso, aviso no export, checkpoint extra de WAL | Nada; PR pequeno                   |
| 2    | Opção A: troca de dependência, chave DPAPI, migração, abertura cifrada                            | Fase 1 e spike de prebuild/medição |
| 3    | Testes de integração sob Electron, migração real, rollback e runbook                              | Fase 2                             |

Fase 1 não deve esperar a fase 2: ela reduz exposição acidental e deixa o risco
explícito para o usuário. Fase 2 só começa depois que o prebuild
`electron-v119-win32-x64` for validado no CI e que o spike de migração provar
`rekey` + FTS5 + WAL em uma cópia de banco real.

### 6.2 Critérios de aceite

Fase 1:

1. Em perfil limpo, `icacls` do diretório não tem `Users`/`Everyone`; arquivos
   novos herdam a ACL; falha de ACL não impede o app de abrir.
2. O aviso aparece uma vez, é compreensível e não afirma que o banco é cifrado;
   o "entendi" persiste.
3. O diálogo de exportação avisa que o JSON é texto plano.
4. Após fechar normalmente, `-wal` está truncado/ausente; após kill, a próxima
   abertura recupera e trunca.
5. Nenhum comportamento de memória muda (testes atuais passam).

Fase 2:

1. `memory.sqlite`, `-wal` e `-shm` não contêm um marcador de texto conhecido
   (varredura binária no teste de integração), e o header do banco não começa
   com `SQLite format 3\0`.
2. Abrir sem chave ou com chave errada devolve `{ ok:false }` em tempo curto,
   não derruba o app, não apaga nem altera o arquivo (hash antes/depois).
3. Abrir com a chave correta funciona em reabertura, após reinício do app e
   após kill com WAL pendente.
4. FTS5 continua funcionando: `MATCH`, `bm25`, triggers, `rebuild` e a lista
   com filtro (`repository.ts:573-580`, `591-631`).
5. Migração de uma cópia de banco v1 e v2 reais preserva contagens de
   `memories`, `memories_archive`, `turns`, `sessions` e `schema_version`;
   `PRAGMA integrity_check` = `ok`.
6. Exportar de um banco cifrado e importar em outro banco cifrado preserva
   memórias, sessões e turnos; `removeAll` + `VACUUM` continuam funcionando.
7. `memory-key.bin` está no `.gitignore`; o conteúdo não revela a chave em
   texto; apagar o arquivo desabilita a memória sem apagar o banco.
8. A chave não aparece em log, auditoria, diagnóstico nem erro de IPC.
9. Orçamento de desempenho da §2.7 medido e registrado em
   `docs/perf-budget.md` (ou documento equivalente) com data e máquina.
10. Build antigo (sem cifra) aberto contra o banco cifrado falha sem alterar o
    arquivo (hash igual) e exibe a mensagem de memória indisponível que ela já
    tem; a build antiga não conhece a causa, então o runbook cobre o suporte.

Fase 3:

1. Teste de upgrade a partir de uma instalação real da versão anterior, com
   memórias e transcrições, em máquina limpa.
2. Teste de downgrade e de restauração do backup em texto plano.
3. Teste de dois usuários Windows na mesma máquina e de perfil restaurado em
   outra máquina (documentar o que acontece).
4. Runbook de suporte: chave perdida, DPAPI indisponível, banco corrompido,
   backup em texto plano, como exportar antes de migrar.

### 6.3 Riscos

| Risco                                     | Impacto | Probabilidade | Mitigação                                                                 |
| ----------------------------------------- | ------- | ------------- | ------------------------------------------------------------------------- |
| Perda de dados no `rekey` (crash/energia) | Alto    | Baixa         | Backup verificado, `integrity_check`, teste de kill, sentinela, rollback  |
| Banco corrompido ou chave errada          | Alto    | Média         | Não apagar/renomear automaticamente; manter o arquivo; restaurar backup   |
| Downgrade para build sem cifra            | Alto    | Média         | Bloquear downgrade no updater da Hub; teste de hash; aviso no release     |
| Chave perdida (perfil/arquivo apagado)    | Alto    | Média         | Documentar que o JSON é o backup portátil; decisão de "começar do zero"   |
| Dois processos/bandeja durante a migração | Médio   | Baixa         | Lock único (`index.ts:91`), lock de migração com PID, migrar antes do IPC |
| Prebuild indisponível no Windows          | Médio   | Média         | Spike no CI; build da fonte; binário vendorizado; senão manter C          |
| Desempenho pior em import/consolidação    | Baixo   | Média         | Medir com 5.000 memórias e import de 16 MB; orçamento relativo            |
| Exportar JSON pensando que está cifrado   | Alto    | Alta          | Aviso no diálogo e na doc; avaliar export com senha em PR separado        |
| `chat.turns` continuar em texto plano     | Alto    | Certo         | Fora do escopo deste PR; decisão de produto e follow-up                   |
| Supply chain do fork                      | Médio   | Baixa         | Versão fixa, lockfile, SHA-256 do binário, revisão de licença             |

### 6.4 Migração de usuários existentes (passo a passo)

1. Atualizar o app; na primeira execução, o lock de instância única já impede
   uma segunda cópia de rodar (`src/main/index.ts:89-107`). Na implementação, a
   migração deve rodar **antes** de
   `registerIpc`/`ensureMemoryRuntime` (`src/main/index.ts:115`;
   `src/main/ipc/index.ts:105`).
2. Verificar espaço livre para a cópia em texto plano + o novo arquivo cifrado
   (aproximadamente 2× o tamanho do banco; hoje, dezenas de KB a poucos MB).
3. Se o `-wal` existir, checkpoint; se um antivírus/backup estiver com o
   arquivo aberto, falhar com mensagem clara e tentar no próximo boot, sem
   tocar no banco.
4. Fazer o backup em texto plano, migrar, validar e só então marcar o
   sentinela. Se qualquer etapa falhar, manter o banco original e o backup,
   registrar o erro sem conteúdo e seguir com a memória desabilitada.
5. Na bandeja: o usuário pode fechar a janela e o app continuar rodando; a
   atualização da Hub deve pedir para sair antes de substituir os arquivos.
   Se a nova versão iniciar com a antiga ainda na bandeja, o lock faz a segunda
   encerrar; a migração acontece na próxima inicialização, depois que a antiga
   sair.
6. Duas contas Windows: cada uma tem `%APPDATA%` e DPAPI próprios; não há
   conflito, mas o backup de uma não abre na outra. Documentar.
7. Perfil móvel/roaming ou `%APPDATA%` copiado: não garantir que o DPAPI abra
   em outra máquina; testar e documentar como "não suportado" se falhar.

### 6.5 Decisões do dono do produto

1. **Portabilidade:** aceitar que o banco deixa de abrir em outra máquina/conta
   sem exportar? (Hoje copiar `memory.sqlite` funciona; depois de A, não.)
2. **Chave perdida:** oferecer "começar do zero" (renomear o banco e criar
   outro) ou bloquear a memória até o usuário recuperar o perfil?
3. **Backup em texto plano pós-migração:** apagar automaticamente depois de N
   dias, apagar só com confirmação, ou manter? Qual o prazo?
4. **Exportação:** manter só o aviso ou incluir export com senha no mesmo PR?
5. **Downgrade:** bloquear builds antigos no updater da Hub ou exigir export
   antes de qualquer downgrade?
6. **Aviso da fase C:** modal no primeiro uso ou texto na aba Memória? A
   memória está ligada por default (`docs/consent-matrix.md:145`).
7. **`chat.turns`:** entra no próximo escopo de criptografia (config.json) ou
   fica aceito como risco separado?
8. **Dependência:** aprovar o fork `better-sqlite3-multiple-ciphers` (MIT) e o
   binário pré-compilado como parte da cadeia de suprimentos?

## 7. Plano de teste (não implementar agora)

Nada abaixo existe hoje. Os testes unitários atuais usam `node:sqlite`
(`src/main/memory/testing/nodeSqlite.ts:4-10`), que **não** abre SQLCipher;
por isso a divisão entre unitário e integração é obrigatória.

### 7.1 Unitários (vitest, sem binário do Electron)

| Teste                                                                         | O que prova                                                                |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Validação da chave                                                            | Aceita 64 hex; rejeita tamanho/caracteres; não loga o valor                |
| Envelope DPAPI (mock de `safeStorage`, como `src/main/secrets.test.ts:16-17`) | Lê/grava/rotaciona; `previous` cobre crash; indisponível recusa sem apagar |
| Classificação de erro                                                         | Chave ausente/errada vira erro acionável, não stack crua                   |
| `PRAGMA key` errada (driver fake)                                             | Falha limpa, `{ ok:false }`, sem fallback para texto plano                 |
| Detecção de header                                                            | Texto plano vs cifrado vs arquivo vazio; sentinela inconsistente           |
| Plano de migração                                                             | Idempotente; backup com nome/hash; contagens; não apaga em falha           |
| Abertura sem chave                                                            | `{ ok:false }`, sem escrever no arquivo (hash antes/depois)                |
| Export/import com driver fake                                                 | A camada JSON não depende de cifra; aviso e limites intactos               |

### 7.2 Integração (Electron 28 + módulo nativo real)

Criar um smoke separado (script + `ABSOLEM_MEMORY_ENCRYPTION_SMOKE=1`, no
padrão de `scripts/smoke-bundle.mjs:111` e `src/main/dev/smoke.ts:329-354`),
porque o binário é `electron-v119` e não carrega no Node do vitest.

| Cenário                      | Asserções                                                                                    |
| ---------------------------- | -------------------------------------------------------------------------------------------- |
| Criar/abrir/reabrir          | Insere, fecha, reabre com a chave, lê; contagens iguais                                      |
| Sem chave / chave errada     | Falha limpa; arquivo intacto (hash); app não cai                                             |
| FTS5 dentro do banco cifrado | `MATCH`, `bm25`, triggers, `rebuild` e filtro da lista                                       |
| WAL e crash                  | Escreve, mata o processo sem checkpoint, reabre e recupera; `-wal`/`-shm` sem marcador plano |
| Migração v1 e v2             | Banco real em texto plano → cifrado; contagens e `integrity_check`                           |
| Exportar/importar            | Exporta de um banco cifrado, importa em outro, contagens e transcrições                      |
| `removeAll`/`VACUUM`         | Apaga tudo, `VACUUM`, varre o arquivo por marcador; nada em texto plano                      |
| Varredura de arquivos        | Marcador conhecido não aparece em `memory.sqlite`, `-wal`, `-shm` nem temporários            |
| Desempenho                   | Abertura/busca/consolidação/import dentro do orçamento da §2.7                               |

### 7.3 Manual de upgrade/downgrade

1. Instalar a versão anterior (sem cifra), criar memórias e transcrições,
   fechar pelo menu da bandeja (não matar).
2. Atualizar para a build com cifra; confirmar que a tela mostra as memórias e
   que `-wal`/`-shm` não contêm o marcador.
3. Matar o processo durante a migração (com uma cópia descartável); reiniciar e
   confirmar que o backup/rollback funciona.
4. Reinstalar a build antiga apontando para o banco cifrado; confirmar que ela
   falha com mensagem clara, desabilita a memória e **não altera** o arquivo.
5. Restaurar o backup em texto plano e confirmar que a build antiga volta a ler.
6. Apagar `memory-key.bin` e confirmar que a memória cifrada fica indisponível
   sem apagar o banco; restaurar a chave e confirmar que volta.
7. Repetir em uma segunda conta Windows (dados separados) e em um perfil
   copiado para outra máquina (documentar a falha esperada do DPAPI).

## 8. Referências

- Estado atual: `src/main/memory/db.ts`, `src/main/memory/instance.ts`,
  `src/main/memory/maintenance.ts`, `src/main/memory/privacy.ts`,
  `src/main/memory/exportImport.ts`, `src/main/memory/repository.ts`,
  `src/main/memory/retrieve.ts`.
- Chave/DPAPI: `src/main/secrets.ts`, `src/main/secrets.test.ts`,
  `docs/threat-model.md:59-71`.
- Risco aceito: `docs/threat-model.md:84-88`; `docs/memory.md:14-24`.
- Empacotamento: `scripts/postinstall-sqlite.cjs`, `electron-builder.yml:65-67`.
- Fork: `better-sqlite3-multiple-ciphers` v11.10.0 (README, release e
  `deps/defines.gypi`); SQLite3MultipleCiphers, "SQL Pragmas", "Temporary Files"
  e "Database Encryption" (documentação oficial).
- SQLCipher: `cipher_compatibility`, `sqlcipher_export` e `VACUUM INTO` na
  documentação oficial da Zetetic (usados aqui só para explicar por que o fluxo
  deste fork é diferente).
