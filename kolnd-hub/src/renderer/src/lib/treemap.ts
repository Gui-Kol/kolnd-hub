// Layout de treemap squarified — função pura, sem React/DOM/dependências.
//
// A UI desenha retângulos SVG a partir daqui; a tabela acessível usa os mesmos
// itens. Regras: valores ≤ 0 são descartados, a ordem de entrada é preservada
// em empates (label/id) e a área de cada retângulo é proporcional ao valor
// (tolerância de ponto flutuante). Nenhum retângulo sai do quadro.

export interface TreemapItem {
  id: string
  label: string
  value: number
}

export interface TreemapRect extends TreemapItem {
  x: number
  y: number
  width: number
  height: number
}

interface ScaledItem extends TreemapItem {
  area: number
}

function piorProporcao(row: ScaledItem[], areaTotal: number, ladoCurto: number): number {
  if (row.length === 0 || areaTotal <= 0 || ladoCurto <= 0) return Number.POSITIVE_INFINITY
  let min = Number.POSITIVE_INFINITY
  let max = 0
  for (const item of row) {
    if (item.area < min) min = item.area
    if (item.area > max) max = item.area
  }
  if (min <= 0) return Number.POSITIVE_INFINITY
  const lado2 = ladoCurto * ladoCurto
  const total2 = areaTotal * areaTotal
  return Math.max((lado2 * max) / total2, total2 / (lado2 * min))
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

/**
 * Calcula o layout squarified de `itens` dentro de `largura` × `altura`.
 * Retorna `[]` para entrada vazia, total 0 ou dimensões inválidas.
 */
export function layoutTreemap(
  itens: readonly TreemapItem[],
  largura: number,
  altura: number
): TreemapRect[] {
  if (!Number.isFinite(largura) || !Number.isFinite(altura)) return []
  if (largura <= 0 || altura <= 0) return []

  const validos = itens.filter(
    (item) =>
      item &&
      typeof item.id === 'string' &&
      typeof item.label === 'string' &&
      Number.isFinite(item.value) &&
      item.value > 0
  )
  if (validos.length === 0) return []

  const total = validos.reduce((soma, item) => soma + item.value, 0)
  if (!Number.isFinite(total) || total <= 0) return []

  const areaTotal = largura * altura
  const escalados: ScaledItem[] = validos
    .map((item) => ({ ...item, area: (item.value / total) * areaTotal }))
    .sort((a, b) => {
      if (b.value !== a.value) return b.value - a.value
      const porLabel = a.label.localeCompare(b.label, 'pt-BR')
      return porLabel !== 0 ? porLabel : a.id.localeCompare(b.id)
    })

  const resultado: TreemapRect[] = []
  let x = 0
  let y = 0
  let larguraRestante = largura
  let alturaRestante = altura
  let inicio = 0

  while (inicio < escalados.length) {
    const ladoCurto = Math.min(larguraRestante, alturaRestante)
    const row: ScaledItem[] = [escalados[inicio]]
    let areaRow = row[0].area
    let pior = piorProporcao(row, areaRow, ladoCurto)
    let fim = inicio + 1

    while (fim < escalados.length) {
      const candidato = escalados[fim]
      const areaCandidata = areaRow + candidato.area
      const piorCandidato = piorProporcao([...row, candidato], areaCandidata, ladoCurto)
      if (piorCandidato > pior) break
      row.push(candidato)
      areaRow = areaCandidata
      pior = piorCandidato
      fim += 1
    }

    if (larguraRestante >= alturaRestante) {
      const rowWidth = alturaRestante > 0 ? areaRow / alturaRestante : 0
      let cursor = y
      for (const item of row) {
        const h = rowWidth > 0 ? item.area / rowWidth : 0
        const alturaFinal = clamp(h, 0, Math.max(0, y + alturaRestante - cursor))
        resultado.push({
          id: item.id,
          label: item.label,
          value: item.value,
          x: clamp(x, 0, largura),
          y: clamp(cursor, 0, altura),
          width: clamp(rowWidth, 0, Math.max(0, largura - x)),
          height: alturaFinal
        })
        cursor += h
      }
      x += rowWidth
      larguraRestante -= rowWidth
    } else {
      const rowHeight = larguraRestante > 0 ? areaRow / larguraRestante : 0
      let cursor = x
      for (const item of row) {
        const w = rowHeight > 0 ? item.area / rowHeight : 0
        const larguraFinal = clamp(w, 0, Math.max(0, x + larguraRestante - cursor))
        resultado.push({
          id: item.id,
          label: item.label,
          value: item.value,
          x: clamp(cursor, 0, largura),
          y: clamp(y, 0, altura),
          width: larguraFinal,
          height: clamp(rowHeight, 0, Math.max(0, altura - y))
        })
        cursor += w
      }
      y += rowHeight
      alturaRestante -= rowHeight
    }

    inicio = fim
  }

  return resultado
}
