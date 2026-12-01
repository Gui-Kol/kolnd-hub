import { app } from 'electron'
import { fetchReleaseForVersion } from './appUpdates'
import { isFirstRun } from './firstRun'
import { logger } from './logger'
import { getWhatsNewSeenVersion, isStoreAvailable, setWhatsNewSeenVersion } from './store'
import { isNewerThanLastSeen, type WhatsNewResult } from '../shared/updates'

/**
 * Modal "Novidades" depois de o Hub ser atualizado.
 *
 * A versão instalada (`app.getVersion()`) é comparada com a última versão cujas
 * notas já foram mostradas (`whatsNewSeenVersion` no electron-store). Só quando
 * ela é mais nova o main consulta as releases do GitHub e devolve a descrição
 * da versão instalada para o renderer exibir no centro da janela.
 *
 * Regras de decisão:
 * - primeira execução do app (flag de first-run ausente): registra a versão em
 *   silêncio — quem acabou de instalar não vê "novidades" de algo que nunca usou;
 * - instalação existente sem a chave (atualização para a versão que introduziu
 *   este recurso): mostra as notas uma vez;
 * - falha de rede/consulta: NÃO registra a versão, para tentar de novo na
 *   próxima abertura;
 * - release sem descrição: registra a versão e não abre um modal vazio;
 * - `KOLND_HUB_FORCE_WHATS_NEW=1`: ignora a comparação (hook de teste manual).
 */
export async function takeWhatsNew(): Promise<WhatsNewResult> {
  // E2E (`KOLDND_HUB_TEST_USERDATA`): sem rede e sem modal, como em
  // `checkForUpdate` — os testes de UI não dependem das releases do GitHub.
  if (process.env.KOLDND_HUB_TEST_USERDATA) return { release: null }

  // Sem store confiável não há como saber o que já foi mostrado; abrir o modal
  // toda abertura seria pior do que não abrir.
  if (!isStoreAvailable()) return { release: null }

  const installedVersion = app.getVersion()
  const seenVersion = getWhatsNewSeenVersion()
  const forced = process.env.KOLND_HUB_FORCE_WHATS_NEW === '1'
  const shouldAnnounce =
    forced ||
    (seenVersion === null ? !isFirstRun() : isNewerThanLastSeen(installedVersion, seenVersion))

  if (!shouldAnnounce) {
    // Normaliza o valor (ex.: `v1.3` salvo por uma versão futura do app) para
    // não repetir a mesma decisão a cada abertura.
    if (seenVersion !== installedVersion) setWhatsNewSeenVersion(installedVersion)
    return { release: null }
  }

  try {
    const release = await fetchReleaseForVersion(installedVersion)
    // Registra só depois da consulta: erro de rede não "consome" o anúncio.
    setWhatsNewSeenVersion(installedVersion)
    if (!release || !release.notes.trim()) return { release: null }

    logger.info('updates', `novidades da ${release.tag} exibidas (release ${release.id})`)
    return { release }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.info('updates', `novidades indisponíveis: ${message}`)
    return { release: null }
  }
}
