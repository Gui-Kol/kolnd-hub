/**
 * Guia da chave do Gemini usada pelo Absolem (atalho do card + modal "Sobre a
 * ferramenta"). Só constantes puras: quem abre o navegador é o componente, com
 * `window.api.openExternal` — aqui não há IPC, estado nem `window.api`.
 */

/** Página oficial para criar/gerenciar chaves de API do Google AI Studio. */
export const GEMINI_API_KEY_URL = 'https://aistudio.google.com/api-keys'

/** Passo a passo exibido no modal de ajuda do Absolem. */
export const geminiKeySteps: string[] = [
  'Clique em "Abrir Google AI Studio" — a página de chaves de API abre no seu navegador.',
  'Entre com a sua conta Google e aceite os termos de uso do AI Studio, se eles aparecerem.',
  'Clique em "Create API key" (Criar chave de API) e escolha um projeto — ou deixe o AI Studio criar um novo.',
  'Copie a chave gerada (ela começa com "AIza"). O Google só mostra o valor completo na hora da criação, então guarde-a.',
  'No Absolem, abra Configurações → Chave e custo, cole a chave e clique em "Salvar chave". Ela fica cifrada pelo Windows neste PC e não aparece nos logs.',
  'Pronto: volte para a conversa. A cota gratuita do Gemini é da sua conta Google; se o Absolem avisar de limite, aguarde o reset ou gere outra chave.'
]
