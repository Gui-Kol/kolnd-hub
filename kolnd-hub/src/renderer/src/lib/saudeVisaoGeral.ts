// Agregação pura da seção "Visão geral" do menu Saúde (Meu PC).
//
// A UI só formata o que esta função devolve: nenhum dado é inventado quando uma
// fonte falha ou ainda não foi lida — o item fica "desconhecido" com o motivo.
// O status geral é o pior entre os itens definidos; "desconhecido" só vence
// quando não há nenhum item definido (não sabemos ≠ está ruim). Com leituras
// reais e fontes desconhecidas o resumo é parcial: nunca um "Bom" verde cheio.

import type {
  HwSnapshot,
  RamSnapshot,
  SaudeDisco,
  SaudeDiscosSnapshot,
  SaudeWindowsProgress,
  WingetListResult
} from '../types'

export type SaudeOverviewStatus = 'bom' | 'atencao' | 'critico' | 'desconhecido'

export type SaudeOverviewItemId = 'discos' | 'integridade' | 'ram' | 'temperaturas' | 'atualizacoes'

export type SaudeOverviewAction =
  | { type: 'section'; target: 'discos' | 'integridade' | 'memoria' | 'atualizacoes' }
  | { type: 'tab'; target: 'monitor' }

export interface SaudeOverviewItem {
  id: SaudeOverviewItemId
  label: string
  status: SaudeOverviewStatus
  detalhe: string
  acao?: SaudeOverviewAction
}

export interface SaudeOverview {
  geral: SaudeOverviewStatus
  /** Quantas das cinco fontes ficaram sem leitura (ausentes ou com falha). */
  desconhecidos: number
  /** true quando há leituras reais e pelo menos uma fonte desconhecida. */
  parcial: boolean
  itens: SaudeOverviewItem[]
}

export type SaudeOverviewTone = 'success' | 'warning' | 'danger' | 'neutral'

export interface SaudeOverviewResumo {
  label: string
  tone: SaudeOverviewTone
  descricao: string
}

/** Dados já lidos (ou null quando a fonte falhou/ainda não respondeu). */
export interface SaudeOverviewInput {
  discos?: SaudeDiscosSnapshot | null
  windows?: SaudeWindowsProgress | null
  ram?: RamSnapshot | null
  hwmon?: HwSnapshot | null
  updates?: WingetListResult | null
}

const SEVERIDADE: Record<SaudeOverviewStatus, number> = {
  desconhecido: 0,
  bom: 1,
  atencao: 2,
  critico: 3
}

/**
 * Pior status definido. "desconhecido" é ignorado quando qualquer item tem
 * status real; se todos forem desconhecidos, o resultado também é.
 */
export function piorStatus(statuses: SaudeOverviewStatus[]): SaudeOverviewStatus {
  let pior: SaudeOverviewStatus | null = null
  for (const status of statuses) {
    if (status === 'desconhecido') continue
    if (pior === null || SEVERIDADE[status] > SEVERIDADE[pior]) pior = status
  }
  return pior ?? 'desconhecido'
}

const RESUMO_POR_STATUS: Record<SaudeOverviewStatus, SaudeOverviewResumo> = {
  bom: {
    label: 'Bom',
    tone: 'success',
    descricao: 'Nenhum ponto de atenção encontrado nas leituras atuais.'
  },
  atencao: {
    label: 'Atenção',
    tone: 'warning',
    descricao: 'Há itens que merecem sua atenção antes de virarem problema.'
  },
  critico: {
    label: 'Crítico',
    tone: 'danger',
    descricao: 'Há um problema que pede ação. Abra o item para ver os detalhes.'
  },
  desconhecido: {
    label: 'Desconhecido',
    tone: 'neutral',
    descricao: 'Ainda não há leituras suficientes para avaliar a saúde do PC.'
  }
}

function textoDesconhecidas(total: number): string {
  return total === 1 ? '1 fonte não pôde ser lida.' : `${total} fontes não puderam ser lidas.`
}

/**
 * Rótulo/tom do banner da Visão geral. "Bom" com fonte desconhecida vira
 * "Bom (parcial)" em atenção; atenção/crítico mantêm o pior status e ganham o
 * aviso de leitura parcial. Se nada foi lido, continua "Desconhecido".
 */
export function resumoVisaoGeral(overview: SaudeOverview): SaudeOverviewResumo {
  const base = RESUMO_POR_STATUS[overview.geral]
  if (overview.desconhecidos <= 0) return base

  const aviso = textoDesconhecidas(overview.desconhecidos)
  if (overview.geral === 'bom') {
    return {
      label: 'Bom (parcial)',
      tone: 'warning',
      descricao: `As fontes lidas não têm pontos de atenção. ${aviso}`
    }
  }
  if (overview.geral === 'desconhecido') return base

  return { ...base, descricao: `${base.descricao} ${aviso}` }
}

function statusDoDisco(disco: SaudeDisco): SaudeOverviewStatus {
  const saude: Record<SaudeDisco['saude'], SaudeOverviewStatus> = {
    ok: 'bom',
    atencao: 'atencao',
    critico: 'critico',
    desconhecido: 'desconhecido'
  }
  const desgaste = disco.desgaste.valor
  const desgasteStatus: SaudeOverviewStatus =
    desgaste === null
      ? 'desconhecido'
      : desgaste >= 90
        ? 'critico'
        : desgaste >= 80
          ? 'atencao'
          : 'bom'
  return piorStatus([saude[disco.saude], desgasteStatus])
}

function itemDiscos(snapshot: SaudeDiscosSnapshot | null | undefined): SaudeOverviewItem {
  const acao: SaudeOverviewAction = { type: 'section', target: 'discos' }
  if (!snapshot || !snapshot.supported || snapshot.disks.length === 0) {
    return {
      id: 'discos',
      label: 'Discos',
      status: 'desconhecido',
      detalhe: 'ainda não lido',
      acao
    }
  }

  const statuses = snapshot.disks.map(statusDoDisco)
  const status = piorStatus(statuses)
  const total = snapshot.disks.length
  const criticos = statuses.filter((s) => s === 'critico').length
  const atencao = statuses.filter((s) => s === 'atencao').length
  const desconhecidos = statuses.filter((s) => s === 'desconhecido').length

  const partes = [`${total} ${total === 1 ? 'disco' : 'discos'}`]
  if (criticos > 0) partes.push(`${criticos} crítico${criticos === 1 ? '' : 's'}`)
  if (atencao > 0) partes.push(`${atencao} em atenção`)
  if (criticos === 0 && atencao === 0) {
    partes.push(desconhecidos > 0 ? `${desconhecidos} sem leitura` : 'todos saudáveis')
  }

  return {
    id: 'discos',
    label: 'Discos',
    status,
    detalhe: partes.join('; '),
    acao
  }
}

function itemIntegridade(windows: SaudeWindowsProgress | null | undefined): SaudeOverviewItem {
  const acao: SaudeOverviewAction = { type: 'section', target: 'integridade' }
  const last = windows?.lastResult ?? null

  if (!last) {
    return {
      id: 'integridade',
      label: 'Integridade do Windows',
      status: 'desconhecido',
      detalhe: windows ? 'nunca verificado' : 'ainda não lido',
      acao
    }
  }

  switch (last.status) {
    case 'ok':
      return {
        id: 'integridade',
        label: 'Integridade do Windows',
        status: 'bom',
        detalhe: 'nenhuma corrupção detectada',
        acao
      }
    case 'repaired':
      return {
        id: 'integridade',
        label: 'Integridade do Windows',
        status: 'atencao',
        detalhe: 'reparos aplicados',
        acao
      }
    case 'repair-needed':
      return {
        id: 'integridade',
        label: 'Integridade do Windows',
        status: 'critico',
        detalhe: 'reparos pendentes',
        acao
      }
    case 'failed':
      return {
        id: 'integridade',
        label: 'Integridade do Windows',
        status: 'atencao',
        detalhe: 'verificação não concluída',
        acao
      }
    case 'cancelled':
      return {
        id: 'integridade',
        label: 'Integridade do Windows',
        status: 'atencao',
        detalhe: 'verificação cancelada',
        acao
      }
  }
}

function itemRam(ram: RamSnapshot | null | undefined): SaudeOverviewItem {
  const acao: SaudeOverviewAction = { type: 'section', target: 'memoria' }

  if (!ram || !ram.ok || !Number.isFinite(ram.usedPercent)) {
    return {
      id: 'ram',
      label: 'Memória',
      status: 'desconhecido',
      detalhe: 'leitura indisponível',
      acao
    }
  }

  const percent = Math.round(ram.usedPercent)
  const status: SaudeOverviewStatus = percent >= 90 ? 'critico' : percent >= 75 ? 'atencao' : 'bom'

  return {
    id: 'ram',
    label: 'Memória',
    status,
    detalhe: `${percent}% em uso`,
    acao
  }
}

function itemTemperaturas(hwmon: HwSnapshot | null | undefined): SaudeOverviewItem {
  const acao: SaudeOverviewAction = { type: 'tab', target: 'monitor' }
  const cpu = hwmon?.cpu?.tempC ?? null
  const gpu = hwmon?.gpu?.tempC ?? null
  const leituras: Array<{ label: string; valor: number }> = []

  if (typeof cpu === 'number' && Number.isFinite(cpu)) leituras.push({ label: 'CPU', valor: cpu })
  if (typeof gpu === 'number' && Number.isFinite(gpu)) leituras.push({ label: 'GPU', valor: gpu })

  if (leituras.length === 0) {
    return {
      id: 'temperaturas',
      label: 'Temperaturas',
      status: 'desconhecido',
      detalhe: 'sensores indisponíveis',
      acao
    }
  }

  const maior = Math.max(...leituras.map((leitura) => leitura.valor))
  const status: SaudeOverviewStatus = maior >= 85 ? 'critico' : maior >= 75 ? 'atencao' : 'bom'
  const detalhe = leituras
    .map((leitura) => `${leitura.label} ${Math.round(leitura.valor)} °C`)
    .join(' · ')

  return {
    id: 'temperaturas',
    label: 'Temperaturas',
    status,
    detalhe,
    acao
  }
}

function itemAtualizacoes(updates: WingetListResult | null | undefined): SaudeOverviewItem {
  const acao: SaudeOverviewAction = { type: 'section', target: 'atualizacoes' }

  if (!updates || !updates.ok || updates.wingetMissing) {
    const detalhe = !updates
      ? 'ainda não verificado'
      : updates.wingetMissing
        ? 'winget não encontrado'
        : 'verificação indisponível'
    return {
      id: 'atualizacoes',
      label: 'Atualizações',
      status: 'desconhecido',
      detalhe,
      acao
    }
  }

  const total = updates.items?.length ?? 0
  return {
    id: 'atualizacoes',
    label: 'Atualizações',
    status: total > 0 ? 'atencao' : 'bom',
    detalhe:
      total > 0 ? `${total} pendente${total === 1 ? '' : 's'}` : 'nenhuma atualização pendente',
    acao
  }
}

/** Monta o resumo da Visão geral: status geral + um item por fonte. */
export function computeSaudeOverview(input: SaudeOverviewInput): SaudeOverview {
  const itens = [
    itemDiscos(input.discos),
    itemIntegridade(input.windows),
    itemRam(input.ram),
    itemTemperaturas(input.hwmon),
    itemAtualizacoes(input.updates)
  ]

  const desconhecidos = itens.filter((item) => item.status === 'desconhecido').length

  return {
    geral: piorStatus(itens.map((item) => item.status)),
    desconhecidos,
    parcial: desconhecidos > 0 && desconhecidos < itens.length,
    itens
  }
}
