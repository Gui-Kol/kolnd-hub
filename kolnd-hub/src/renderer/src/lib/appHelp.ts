import type { AppConfig } from '../types'

/**
 * Dicas de uso exibidas no modal "Sobre a ferramenta" (botão **?** do card).
 * Texto puro, gerado a partir do contrato do app: nenhum estado, IPC ou acesso
 * a `window.api` — só o que o Hub já sabe sobre o programa.
 */
export function appHelpTips(app: AppConfig): string[] {
  const tips = [
    `Clique em Iniciar para abrir ${app.name} pelo Hub — o mesmo botão encerra o programa.`,
    'Clique no card para ver o comando, a pasta e a saída do programa.'
  ]

  if (app.url) {
    tips.push('Com o programa aberto, use Abrir no navegador para acessar a interface web.')
  }

  if (app.id === 'absolem') {
    tips.push(
      'A chave do Gemini é gratuita e gerada no Google AI Studio — use o atalho Obter API Key do card e siga o passo a passo da seção Chave do Gemini.'
    )
    tips.push('Peça para ele olhar a tela quando precisar de ajuda com o que está vendo.')
  }

  if (app.id === 'kloud-games') {
    tips.push('Pareie o Moonlight com este PC pelo endereço exibido no card.')
    tips.push('Ative o Modo remoto para jogar de fora da sua rede local (ZeroTier).')
  }

  return tips
}
