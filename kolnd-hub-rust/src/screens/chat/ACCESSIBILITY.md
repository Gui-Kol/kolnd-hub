# Acessibilidade do Chat — auditoria e smoke manual (Task 21)

Escopo auditado: tela Chat do Hub Rust/Tauri (`chatScreen.mjs`/`chatScreen.css`),
mídia (`chatMedia.mjs`), seletor de compartilhamento (`shareSourceModal.mjs`) e
o contrato de geometria/zoom em `src-tauri/src/ipc/chat.rs`. A pasta
`kolnd-hub/` (Electron) não foi tocada.

## Mapa etapa → implementação → verificação

| Etapa                                | Implementação                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Verificação                                                                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Nome explícito do webview         | Host de cada guest é `role="region"` com `title` + `aria-label` = "Chat do Go Live"/"Chat do WhatsApp Web" (`resolveChatHostA11y`). Nunca `role="application"`.                                                                                                                                                                                                                                                                                                                                                    | `chatAccessibility.test.mjs`; smoke jsdom confere `role="region"` e ausência de `role="application"` no DOM.                                                                |
| 2. `<h1>` nomeando a região do guest | `<h1 id="kolnd-chat-heading-N" tabindex="-1">Chat</h1>` no cabeçalho; `root` tem `aria-labelledby`; subtítulo mostra "Chat do Go Live"/"Chat do WhatsApp Web" da aba ativa.                                                                                                                                                                                                                                                                                                                                        | Smoke jsdom (`h1.textContent === 'Chat'`, `aria-labelledby`); teste de constantes.                                                                                          |
| 3. Regiões vivas                     | Carregamento/recarga: `[data-chat-loading]` `role="status"` `aria-live="polite"` `aria-atomic="true"` ("Carregando Chat do Go Live…" / "Tentando carregar … novamente…"). Erro: `ErrorState` `role="alert"` com `focusPrimary()` na ação de recuperação. Offline: `.kolnd-chat-offline` `role="status"`/`aria-live="polite"`/`aria-atomic="true"`; travamento/crash segue o `ErrorState` `role="alert"`. Anúncios curtos (zoom/mudo): `[data-chat-live]` `role="status"`/`aria-live="polite"`.                     | `chatLoadingMessage` testado; smoke jsdom cobre loading, erro com foco em "Tentar novamente", offline/online, anúncio de zoom/mudo.                                         |
| 4. Badge de não lidas                | Número/ponto sempre `aria-hidden="true"` (`createChatUnreadBadge`); o botão da aba recebe `aria-label` "Go Live, N não lidas"/"WhatsApp, N não lidas" (`applyChatUnreadAriaLabel`) e o mesmo `title`. Item Chat do shell usa `getChatTabAriaLabel()` → "Chat, N não lidas".                                                                                                                                                                                                                                        | Testes já existentes de `chatNotifications.test.mjs` + smoke jsdom conferindo o rótulo da aba e `aria-hidden` do badge.                                                     |
| 5. Aba/página inativa                | Painéis ficam sempre montados, `position: absolute; inset: 0` no palco `.kolnd-chat-panels`, com tamanho real. Inativo: atributo + propriedade `inert`, `aria-hidden="true"`, `data-chat-active="false"`, CSS `pointer-events: none; opacity: 0.001`. Nunca `display: none`/`visibility: hidden` no painel/host/guest. Ao voltar (`setPageActive(true)`), foco vai ao `<h1>`; nunca ao site. Ao alternar abas, foco volta à aba selecionada após a sincronia de bounds.                                            | Smoke jsdom confere `hidden === false`, `inert`, `aria-hidden`, troca de aba e foco no `h1` ao reativar; CSS sem regra `display:none`/`visibility:hidden` para painel/host. |
| 6. Controles                         | Abas: `aria-label`/`title`; mudo: `aria-pressed` + `aria-label`/`title` ("Silenciar todo o áudio do Chat"/"Ativar o áudio do Chat"); zoom: grupo `role="group"` "Zoom do Chat", botões "Diminuir zoom"/"Aumentar zoom" e "Zoom atual: N%. Restaurar para 100%" (`title` iguais); **Mais opções**: `aria-haspopup="menu"`, `aria-expanded`, `aria-controls`. Controles de mídia: `title`, `aria-describedby` no estado, região `role="group"` "Mídia do Chat"; seletor de fontes: `title` nas fontes e no checkbox. | `chatAccessibility.test.mjs`; smoke jsdom confere atributos e alternância de `aria-expanded`/`aria-pressed`.                                                                |
| 7. Teclado                           | Abas: setas ←/→, Home, End (`resolveTablistNavigation`), Enter/Espaço nativos. Menu: Enter/Espaço/clique abre, ↓/↑ abre e navega, ↓/↑/Home/End no menu, Esc fecha e devolve foco ao gatilho, Tab fecha e segue o fluxo, Enter/Espaço ativa item (`resolveMenuNavigation`). Modal de fontes: Tab preso, Esc fecha, setas/Home/End no radiogroup, Enter/Espaço seleciona. Foco visível global + regras específicas.                                                                                                  | Testes puros de navegação; smoke jsdom cobre setas/Home/End/Esc e foco; `shareSourceModal.test.mjs` cobre foco roving.                                                      |
| 8. Leitor de tela (NVDA)             | Nomes acessíveis pt-BR em abas, região do guest, toolbar, mudo, zoom, menu e mídia; estados anunciados por regiões vivas; ícones/decoração com `aria-hidden="true"`; painel inativo fora da árvore (`aria-hidden` + `inert`); erro assertivo com foco na recuperação.                                                                                                                                                                                                                                              | Revisão de atributos no smoke jsdom; roteiro NVDA abaixo (smoke manual pendente em janela Tauri real).                                                                      |
| 9. Auditoria                         | Checklist abaixo + comandos automatizados.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Ver "Validação executada".                                                                                                                                                  |
| 10. Validação Rust/JS                | `cargo check/test/clippy/fmt --check`, `node --test`, Prettier.                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Ver "Validação executada".                                                                                                                                                  |

## Zoom do guest (backend)

O zoom acessível (50%–200%, passo de 10%) viaja como `zoom` **opcional** no
objeto estrito de `chat_webview_set_bounds` (`{ partition, x, y, width,
height, visible, zoom? }`). Depois de aplicar posição/tamanho, o backend chama
`Webview::set_zoom(zoom)` no WebView da partição; falha de zoom é logada e não
desfaz a geometria. O payload sem `zoom` continua aceito (contrato anterior).
O renderer envia o zoom atual em toda sincronia, então troca de aba, resize e
recriação do guest reaplicam o valor escolhido.

## Limitações conhecidas / pendências

- O WebView2 filho nativo (wry/Tauri 2.13) não expõe API para definir o nome
  acessível do HWND/controlador; o nome explícito fica no host DOM e no
  cabeçalho/subtítulo da tela. Validar no NVDA em janela real se o leitor
  anuncia o nome do host antes de entrar no conteúdo do site.
- O shell/entry (`index.html`) ainda não existe (tasks de frontend); o smoke
  desta task usou jsdom + preview HTML. O smoke com NVDA em janela real fica
  pendente para quando o shell montar a tela.
- `set_chat_bounds`/`set_chat_visible` no backend (`chat/webview.rs`, fora do
  escopo permitido desta task) focam o WebView ao exibir. O frontend devolve o
  foco à aba/cabeçalho depois da sincronia, mas um resize de janela durante o
  uso pode focar o guest; ajustar em `webview.rs` numa task futura se incomodar.
- NVDA não estava instalado nesta máquina; o roteiro manual abaixo não foi
  executado em leitor de tela real nesta sessão.

## Validação executada

- `node --test src/screens/chat/*.test.mjs` → 58 testes verdes (inclui
  `chatAccessibility.test.mjs` com 10 testes).
- Smoke DOM ad-hoc com jsdom (script fora do repositório): cabeçalho/h1, hosts
  `region` com título/rótulo, abas com não lidas, painéis sem `hidden`/`display:
none` com `inert`/`aria-hidden`, mudo (`aria-pressed` + anúncio), zoom
  (payload com `zoom`, rótulo "Zoom atual"), menu (`aria-haspopup`/
  `aria-expanded`, setas/Home/End/Esc e foco), troca de aba por seta, loading,
  erro `role="alert"` com foco em "Tentar novamente", offline/online, página
  inativa e retorno com foco no `h1` — todos os asserts OK.
- Prettier (config de `kolnd-hub/.prettierrc.json`) nos arquivos alterados: OK.
- Rust (toolchain GNU + MSYS2 UCRT64): `cargo check`, `cargo test` (546 passed,
  4 ignored — inclui 2 testes inline novos de zoom em `ipc/chat.rs`),
  `cargo clippy --all-targets` (exit 0), `cargo fmt --check` (exit 0).
- Nenhum arquivo de `kolnd-hub/` foi alterado nesta task.

## Roteiro manual (NVDA + teclado) — pendente de execução

1. Abrir o Hub em build debug/empacotado com o shell montado e ir para o Chat.
2. NVDA: confirmar anúncio do `<h1>` "Chat" e do subtítulo "Chat do Go Live";
   Tab percorre Mudo → Diminuir zoom → Zoom atual (100%) → Aumentar zoom →
   Mais opções → abas Go Live/WhatsApp; o painel inativo não é alcançado.
3. Abas: setas ←/→, Home e End mudam a aba e o foco permanece na aba
   selecionada; o leitor anuncia "Go Live, N não lidas"/"WhatsApp, …".
4. Mudo: Enter/Espaço alterna `aria-pressed` e anuncia "Áudio do Chat
   silenciado"/"Som do Chat ativado" na região viva.
5. Zoom: Enter/Espaço em Diminuir/Aumentar/Reset anuncia "Zoom N%" e altera o
   zoom do guest; botões desabilitam nos limites 50%/200%; o botão central
   anuncia "Zoom atual: N%. Restaurar para 100%".
6. Mais opções: Enter/Espaço/↓ abre o menu (`aria-expanded=true`), ↑/↓/Home/End
   navega, Esc fecha e devolve o foco ao gatilho; Recarregar/Reiniciar/Abrir no
   navegador executam as ações; Tab fecha o menu.
7. Simular erro (ou ficar offline): NVDA anuncia o alerta e o foco vai para
   "Tentar novamente" (carga) ou "Reiniciar Chat" (crash); após recuperar, foco
   vai ao `<h1>`.
8. Offline/online: faixa `role="status"` é anunciada; página carregada não
   recarrega.
9. Compartilhar tela: modal com título/descrição, foco inicial na primeira
   fonte, setas/Home/End no radiogroup, checkbox rotulado, Esc/Cancelar
   devolve foco ao botão "Compartilhar tela".
10. Alternar para outra página do Hub e voltar: painel inativo fica inerte e,
    ao voltar, o foco vai ao `<h1>` (nunca ao site).
