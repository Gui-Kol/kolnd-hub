import { ipcMain } from 'electron'
import type { IpcContext } from './lifecycle'
import { createOrganizadorDomain, type OrganizadorDomain } from '../organizador'
import { getOrganizador, setOrganizador } from '../store'
import {
  readDailyReviewPayload,
  readFrenteCreatePayload,
  readFrenteUpdatePayload,
  readMilestoneCreatePayload,
  readMilestoneUpdatePayload,
  readPlanSavePayload,
  readRemovePayload,
  readTaskCreatePayload,
  readTaskMovePayload,
  readTaskUpdatePayload,
  readWeeklyReviewPayload
} from './organizadorPayload'

/**
 * IPC do Organizador.
 *
 * Cada handler recebe `unknown`, valida estrutura/tamanho/enums em
 * `organizadorPayload.ts` e só então chama o domínio. Toda escrita bem-sucedida
 * publica `organizador:changed` com o snapshot já normalizado; a UI revalida o
 * que recebe (o renderer nunca é fonte de confiança).
 */

function assertNoArguments(args: unknown[]): void {
  if (args.length > 0) throw new Error('Requisição inválida.')
}

export function createOrganizadorIpcDomain(ctx: IpcContext): OrganizadorDomain {
  return createOrganizadorDomain({
    store: { get: getOrganizador, set: setOrganizador },
    notify: (state) => {
      const window = ctx.getMainWindow()
      if (!window || window.isDestroyed()) return
      try {
        window.webContents.send('organizador:changed', state)
      } catch {
        // Janela fechando entre a checagem e o envio: nada a fazer.
      }
    }
  })
}

export function registerOrganizadorIpc(ctx: IpcContext): void {
  const domain = createOrganizadorIpcDomain(ctx)

  ipcMain.handle('organizador:get', (_event, ...args: unknown[]) => {
    assertNoArguments(args)
    return domain.getState()
  })

  ipcMain.handle('organizador:task:create', (_event, payload: unknown, ...args: unknown[]) => {
    assertNoArguments(args)
    return domain.createTask(readTaskCreatePayload(payload))
  })

  ipcMain.handle('organizador:task:update', (_event, payload: unknown, ...args: unknown[]) => {
    assertNoArguments(args)
    const data = readTaskUpdatePayload(payload)
    return domain.updateTask(data.id, data.patch, data.versaoEsperada)
  })

  ipcMain.handle('organizador:task:move', (_event, payload: unknown, ...args: unknown[]) => {
    assertNoArguments(args)
    const data = readTaskMovePayload(payload)
    return domain.moveTask(data.id, data.lista, data.indice, data.versaoEsperada)
  })

  ipcMain.handle('organizador:task:remove', (_event, payload: unknown, ...args: unknown[]) => {
    assertNoArguments(args)
    const data = readRemovePayload(payload, 'Tarefa inválida.')
    return domain.removeTask(data.id, data.confirmado)
  })

  ipcMain.handle('organizador:frente:create', (_event, payload: unknown, ...args: unknown[]) => {
    assertNoArguments(args)
    return domain.createFrente(readFrenteCreatePayload(payload))
  })

  ipcMain.handle('organizador:frente:update', (_event, payload: unknown, ...args: unknown[]) => {
    assertNoArguments(args)
    const data = readFrenteUpdatePayload(payload)
    return domain.updateFrente(data.id, data.patch)
  })

  ipcMain.handle('organizador:frente:remove', (_event, payload: unknown, ...args: unknown[]) => {
    assertNoArguments(args)
    const data = readRemovePayload(payload, 'Frente inválida.')
    return domain.removeFrente(data.id, data.confirmado)
  })

  ipcMain.handle('organizador:milestone:create', (_event, payload: unknown, ...args: unknown[]) => {
    assertNoArguments(args)
    return domain.createMilestone(readMilestoneCreatePayload(payload))
  })

  ipcMain.handle('organizador:milestone:update', (_event, payload: unknown, ...args: unknown[]) => {
    assertNoArguments(args)
    const data = readMilestoneUpdatePayload(payload)
    return domain.updateMilestone(data.id, data.patch, data.confirmado)
  })

  ipcMain.handle('organizador:milestone:remove', (_event, payload: unknown, ...args: unknown[]) => {
    assertNoArguments(args)
    const data = readRemovePayload(payload, 'Marco inválido.')
    return domain.removeMilestone(data.id, data.confirmado)
  })

  ipcMain.handle('organizador:plan:save', (_event, payload: unknown, ...args: unknown[]) => {
    assertNoArguments(args)
    return domain.savePlan(readPlanSavePayload(payload))
  })

  ipcMain.handle(
    'organizador:review:daily/save',
    (_event, payload: unknown, ...args: unknown[]) => {
      assertNoArguments(args)
      return domain.saveDailyReview(readDailyReviewPayload(payload))
    }
  )

  ipcMain.handle(
    'organizador:review:weekly/save',
    (_event, payload: unknown, ...args: unknown[]) => {
      assertNoArguments(args)
      return domain.saveWeeklyReview(readWeeklyReviewPayload(payload))
    }
  )
}
