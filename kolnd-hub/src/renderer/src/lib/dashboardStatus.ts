// Faixa de status do Dashboard derivada do estado real das ferramentas.
//
// O Hub não mede latência nem conversa com um serviço central: a faixa só
// pode afirmar o que `appStates` sabe. Prioridade: erro > em execução > parado.

import type { AppState } from '../types'

export type DashboardStatusTone = 'success' | 'warning' | 'danger' | 'neutral'

export interface DashboardStatus {
  tone: DashboardStatusTone
  label: string
  detail: string
}

/** Resumo puro da faixa: nenhuma métrica é inventada quando não há fonte. */
export function computeDashboardStatus(appStates: Record<string, AppState>): DashboardStatus {
  const estados = Object.values(appStates)
  const total = estados.length
  const emExecucao = estados.filter((estado) => estado.status === 'running').length
  const comErro = estados.filter((estado) => estado.status === 'error').length
  const offline = total - emExecucao

  if (comErro > 0) {
    return {
      tone: 'danger',
      label: `Falha em ${comErro} ${comErro === 1 ? 'ferramenta' : 'ferramentas'}`,
      detail: `${emExecucao} em execução · ${offline} offline`
    }
  }

  if (emExecucao > 0) {
    return {
      tone: 'success',
      label: `${emExecucao} em execução`,
      detail: `${offline} offline`
    }
  }

  return {
    tone: 'neutral',
    label: 'Nenhuma ferramenta em execução',
    detail: total === 0 ? 'Nenhum programa configurado' : `${offline} offline`
  }
}
