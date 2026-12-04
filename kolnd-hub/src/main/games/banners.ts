import { getStoredGames } from '../store'
import { isValidId } from './naming'
import { fetchSteamBanner } from './iconOnline'
import { logger } from '../logger'

/**
 * Banner online do jogo para o fundo do Big Picture.
 *
 * Só a arte horizontal da Steam por **appid numérico** (`library_hero.jpg` com
 * plano B em `header.jpg`) — nenhuma busca por nome, nenhuma outra fonte. O
 * jogo sem `steamAppId` inteiro > 0 devolve `null` **sem tocar na rede**.
 *
 * O resultado é sempre um `data:` URL: o renderer não precisa de nenhuma
 * mudança de CSP (nenhuma URL remota entra no `<img>`).
 */

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp'
} as const

/** data URL do banner online do jogo; null = sem appid, sem arte ou falha. */
export async function getGameBannerAsync(id: unknown): Promise<string | null> {
  if (!isValidId(id)) return null
  const trimmedId = id.trim()
  const game = getStoredGames().find((item) => item.id === trimmedId)
  if (!game) return null
  const appid = game.steamAppId
  if (typeof appid !== 'number' || !Number.isInteger(appid) || appid <= 0) return null

  const art = await fetchSteamBanner(appid).catch((err) => {
    // Handler de leitura nunca derruba o mount do Big Picture por causa de rede.
    logger.warn('games', `Falha ao buscar o banner do jogo ${trimmedId}:`, err)
    return null
  })
  if (!art) return null
  const mime = MIME_BY_EXT[art.ext]
  if (!mime) return null
  return `data:${mime};base64,${art.buffer.toString('base64')}`
}
