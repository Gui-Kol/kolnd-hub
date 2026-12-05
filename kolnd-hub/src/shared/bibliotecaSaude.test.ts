import { describe, expect, it } from 'vitest'
import type { SaudeDiscoVolume } from './saude-discos'
import {
  BIBLIOTECA_SAUDE_EXE_PATH_MAX_LENGTH,
  buildBibliotecaSaude,
  driveLetterFromExePath,
  findVolumeForGame,
  GIB,
  groupDuplicates,
  isPoucoEspaco,
  LIMIAR_LIVRE_BYTES,
  LIMIAR_LIVRE_PERCENT,
  type BibliotecaSaudeGame
} from './bibliotecaSaude'

function game(overrides: Partial<BibliotecaSaudeGame> = {}): BibliotecaSaudeGame {
  return {
    id: 'jogo-1',
    name: 'Jogo Um',
    exePath: 'C:\\Games\\Jogo Um\\game.exe',
    origin: 'custom',
    ...overrides
  }
}

function volume(overrides: Partial<SaudeDiscoVolume> = {}): SaudeDiscoVolume {
  return {
    letra: 'C:',
    rotulo: 'Sistema',
    sistemaArquivos: 'NTFS',
    tamanhoBytes: { valor: 500 * GIB },
    livreBytes: { valor: 100 * GIB },
    livrePercent: { valor: 20 },
    tipoUnidade: 'Fixed',
    ...overrides
  }
}

describe('driveLetterFromExePath', () => {
  it('aceita barra invertida e normal, em qualquer caixa', () => {
    expect(driveLetterFromExePath('C:\\Games\\game.exe')).toBe('C:')
    expect(driveLetterFromExePath('d:/Games/game.exe')).toBe('D:')
  })

  it('recusa UNC, relativo, letra sozinha e tipos errados', () => {
    expect(driveLetterFromExePath('\\\\servidor\\share\\game.exe')).toBeNull()
    expect(driveLetterFromExePath('Games\\game.exe')).toBeNull()
    expect(driveLetterFromExePath('..\\game.exe')).toBeNull()
    expect(driveLetterFromExePath('C:')).toBeNull()
    expect(driveLetterFromExePath('')).toBeNull()
    expect(driveLetterFromExePath(null)).toBeNull()
  })
})

describe('findVolumeForGame', () => {
  it('acha o volume pela letra, ignorando caixa e formato', () => {
    const c = volume({ letra: 'C:' })
    expect(findVolumeForGame('c:/Games/game.exe', [volume({ letra: 'D:' }), c])).toBe(c)
  })

  it('devolve null quando o volume não existe ou a lista está ausente', () => {
    expect(findVolumeForGame('C:\\Games\\game.exe', [volume({ letra: 'D:' })])).toBeNull()
    expect(findVolumeForGame('\\\\servidor\\share\\game.exe', [volume()])).toBeNull()
    expect(findVolumeForGame('C:\\Games\\game.exe', undefined)).toBeNull()
  })
})

describe('isPoucoEspaco', () => {
  it('marca abaixo do limite de bytes ou de percentual', () => {
    expect(isPoucoEspaco(volume({ livreBytes: { valor: 9 * GIB } }))).toBe(true)
    // Sem o tamanho do volume, o percentual informado é a única fonte.
    expect(
      isPoucoEspaco(
        volume({
          tamanhoBytes: { valor: null },
          livreBytes: { valor: 100 * GIB },
          livrePercent: { valor: 4 }
        })
      )
    ).toBe(true)
  })

  it('não marca exatamente no limite', () => {
    expect(
      isPoucoEspaco(
        volume({
          tamanhoBytes: { valor: null },
          livreBytes: { valor: LIMIAR_LIVRE_BYTES },
          livrePercent: { valor: null }
        })
      )
    ).toBe(false)
    expect(
      isPoucoEspaco(
        volume({
          tamanhoBytes: { valor: null },
          livreBytes: { valor: 100 * GIB },
          livrePercent: { valor: LIMIAR_LIVRE_PERCENT }
        })
      )
    ).toBe(false)
  })

  it('sem leitura confiável não marca', () => {
    expect(
      isPoucoEspaco(volume({ livreBytes: { valor: null }, livrePercent: { valor: null } }))
    ).toBe(false)
    expect(isPoucoEspaco(null)).toBe(false)
    // Valores fora da faixa são inválidos, não "quase cheios".
    expect(isPoucoEspaco(volume({ livreBytes: { valor: -1 }, livrePercent: { valor: 150 } }))).toBe(
      false
    )
  })

  it('usa o percentual quando só ele está disponível', () => {
    expect(isPoucoEspaco(volume({ livreBytes: { valor: null }, livrePercent: { valor: 2 } }))).toBe(
      true
    )
  })

  it('calcula 4,6% pela razão livre/tamanho mesmo com livrePercent arredondado', () => {
    expect(
      isPoucoEspaco(
        volume({
          tamanhoBytes: { valor: 1000 * GIB },
          livreBytes: { valor: 46 * GIB },
          livrePercent: { valor: 5 }
        })
      )
    ).toBe(true)
  })

  it('a razão em bytes tem precedência sobre um percentual enganoso', () => {
    expect(
      isPoucoEspaco(
        volume({
          tamanhoBytes: { valor: 1000 * GIB },
          livreBytes: { valor: 200 * GIB },
          livrePercent: { valor: 4 }
        })
      )
    ).toBe(false)
  })
})

describe('groupDuplicates', () => {
  it('agrupa por Steam App ID válido e ignora appid 0/negativo/NaN', () => {
    const groups = groupDuplicates([
      game({ id: 'a', name: 'A', exePath: 'C:\\A\\a.exe', steamAppId: 10 }),
      game({ id: 'b', name: 'B', exePath: 'C:\\B\\b.exe', steamAppId: 10 }),
      game({ id: 'c', name: 'C', exePath: 'C:\\C\\c.exe', steamAppId: 0 }),
      game({ id: 'd', name: 'D', exePath: 'C:\\D\\d.exe', steamAppId: -1 }),
      game({ id: 'e', name: 'E', exePath: 'C:\\E\\e.exe', steamAppId: Number.NaN })
    ])
    expect(groups).toEqual([{ gameIds: ['a', 'b'], motivo: 'appid', possivel: false }])
  })

  it('agrupa pelo executável normalizado (caixa e barras)', () => {
    const groups = groupDuplicates([
      game({ id: 'a', name: 'A', exePath: 'C:\\Games\\X\\game.exe' }),
      game({ id: 'b', name: 'B', exePath: 'c:/games/x/GAME.EXE' })
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ gameIds: ['a', 'b'], possivel: false })
  })

  it('pasta sozinha é só possível duplicata quando os nomes diferem', () => {
    const groups = groupDuplicates([
      game({ id: 'a', name: 'Emulador', exePath: 'C:\\Games\\X\\launcher.exe' }),
      game({ id: 'b', name: 'Jogo Distinto', exePath: 'C:\\Games\\X\\game.exe' })
    ])
    expect(groups).toEqual([{ gameIds: ['a', 'b'], motivo: 'pasta', possivel: true }])
  })

  it('pasta + mesmo nome normalizado continua sinal forte', () => {
    const groups = groupDuplicates([
      game({ id: 'a', name: 'Portal 2', exePath: 'C:\\Games\\X\\launcher.exe' }),
      game({ id: 'b', name: 'pÓrtal  2', exePath: 'C:\\Games\\X\\game.exe' })
    ])
    expect(groups).toEqual([{ gameIds: ['a', 'b'], motivo: 'pasta', possivel: false }])
  })

  it('nome + mesma origem é só possível duplicata', () => {
    const groups = groupDuplicates([
      game({ id: 'a', name: 'Portal 2', exePath: 'C:\\A\\a.exe', origin: 'steam' }),
      game({ id: 'b', name: 'pÓrtal  2', exePath: 'D:\\B\\b.exe', origin: 'Steam' })
    ])
    expect(groups).toEqual([{ gameIds: ['a', 'b'], motivo: 'nome-origem', possivel: true }])
  })

  it('mesmo nome com origens diferentes não é duplicata', () => {
    expect(
      groupDuplicates([
        game({ id: 'a', name: 'Portal 2', exePath: 'C:\\A\\a.exe', origin: 'steam' }),
        game({ id: 'b', name: 'Portal 2', exePath: 'D:\\B\\b.exe', origin: 'epic' })
      ])
    ).toEqual([])
  })

  it('não agrupa caminhos vazios, raiz do volume ou volumes diferentes', () => {
    expect(
      groupDuplicates([
        game({ id: 'a', name: 'A', exePath: '' }),
        game({ id: 'b', name: 'B', exePath: '' })
      ])
    ).toEqual([])
    expect(
      groupDuplicates([
        game({ id: 'a', name: 'A', exePath: 'C:\\one.exe' }),
        game({ id: 'b', name: 'B', exePath: 'D:\\two.exe' })
      ])
    ).toEqual([])
    // A raiz do volume não é pasta de jogo: não pode agrupar tudo em C:\.
    expect(
      groupDuplicates([
        game({ id: 'a', name: 'A', exePath: 'C:\\one.exe' }),
        game({ id: 'b', name: 'B', exePath: 'C:\\two.exe' })
      ])
    ).toEqual([])
  })

  it('normaliza UNC real: mesmo executável continua duplicata forte', () => {
    const groups = groupDuplicates([
      game({ id: 'a', name: 'A', exePath: '\\\\servidor\\share\\Jogo\\game.exe' }),
      game({ id: 'b', name: 'B', exePath: '\\\\SERVIDOR\\Share\\Jogo\\GAME.EXE' })
    ])
    expect(groups).toEqual([{ gameIds: ['a', 'b'], motivo: 'exePath', possivel: false }])
  })

  it('appid une o componente forte e a pasta com nome distinto vira sinal fraco', () => {
    const groups = groupDuplicates([
      game({ id: 'a', name: 'A', exePath: 'C:\\A\\a.exe', steamAppId: 10 }),
      game({ id: 'b', name: 'B', exePath: 'C:\\B\\b.exe', steamAppId: 10 }),
      game({ id: 'c', name: 'C', exePath: 'C:\\B\\c.exe' })
    ])
    expect(groups).toEqual([
      { gameIds: ['a', 'b'], motivo: 'appid', possivel: false },
      { gameIds: ['b', 'c'], motivo: 'pasta', possivel: true }
    ])
  })

  it('sinal fraco já coberto por um grupo forte não duplica o item', () => {
    const groups = groupDuplicates([
      game({ id: 'a', name: 'Mesmo Nome', exePath: 'C:\\A\\a.exe', steamAppId: 10 }),
      game({ id: 'b', name: 'mesmo nome', exePath: 'C:\\B\\b.exe', steamAppId: 10 })
    ])
    expect(groups).toEqual([{ gameIds: ['a', 'b'], motivo: 'appid', possivel: false }])
  })

  it('lista vazia e dados inválidos não lançam', () => {
    expect(groupDuplicates([])).toEqual([])
    expect(
      groupDuplicates([
        null,
        42,
        { id: '', name: 'Sem id' },
        { id: 'x', name: '' }
      ] as unknown as BibliotecaSaudeGame[])
    ).toEqual([])
  })
})

describe('buildBibliotecaSaude', () => {
  it('lista vazia → estado ok e resumo zerado', () => {
    expect(buildBibliotecaSaude({ games: [] })).toEqual({
      resumo: {
        totalJogos: 0,
        totalProblemas: 0,
        totalInformativos: 0,
        porCheck: { 'exe-ausente': 0, 'pouco-espaco': 0, 'arte-ausente': 0, duplicado: 0 },
        estado: 'ok'
      },
      itens: []
    })
  })

  it('gera executável ausente como crítico', () => {
    const result = buildBibliotecaSaude({
      games: [game()],
      missingExeIds: new Set(['jogo-1'])
    })
    expect(result.itens).toHaveLength(1)
    expect(result.itens[0]).toMatchObject({
      id: 'exe-ausente:jogo-1',
      check: 'exe-ausente',
      severidade: 'critico',
      gameIds: ['jogo-1'],
      acao: 'corrigir-exe'
    })
    expect(result.resumo.estado).toBe('critico')
    expect(result.resumo.totalProblemas).toBe(1)
  })

  it('marca pouco espaço por volume e ignora volume desconhecido', () => {
    const result = buildBibliotecaSaude({
      games: [
        game({ id: 'a', name: 'A', exePath: 'C:\\Games\\A\\a.exe' }),
        game({ id: 'b', name: 'B', exePath: 'C:\\Games\\B\\b.exe' }),
        game({ id: 'c', name: 'C', exePath: 'E:\\Games\\c.exe' })
      ],
      volumes: [volume({ letra: 'C:', livreBytes: { valor: 5 * GIB } })]
    })
    expect(result.itens).toHaveLength(1)
    expect(result.itens[0]).toMatchObject({
      id: 'pouco-espaco:C:',
      check: 'pouco-espaco',
      severidade: 'atencao',
      gameIds: ['a', 'b'],
      acao: 'informativo'
    })
    expect(result.itens[0].detalhe).toContain('C:')
  })

  it('capa null sem appid é atenção; capa null com appid é info; undefined não marca', () => {
    const result = buildBibliotecaSaude({
      games: [
        game({ id: 'sem-appid', name: 'Sem Appid', exePath: 'C:\\A\\a.exe' }),
        game({ id: 'com-appid', name: 'Com Appid', exePath: 'C:\\B\\b.exe', steamAppId: 10 }),
        game({ id: 'desconhecida', name: 'Desconhecida', exePath: 'C:\\C\\c.exe' })
      ],
      covers: { 'sem-appid': null, 'com-appid': null }
    })
    expect(result.itens).toHaveLength(2)
    expect(result.itens.find((item) => item.gameIds[0] === 'sem-appid')).toMatchObject({
      check: 'arte-ausente',
      severidade: 'atencao',
      acao: 'definir-capa'
    })
    expect(result.itens.find((item) => item.gameIds[0] === 'com-appid')).toMatchObject({
      check: 'arte-ausente',
      severidade: 'info'
    })
    expect(result.resumo.totalProblemas).toBe(1)
    expect(result.resumo.totalInformativos).toBe(1)
    // Informação não escala o estado geral.
    expect(result.resumo.estado).toBe('atencao')
  })

  it('duplicata gera item de atenção com ação de remoção', () => {
    const result = buildBibliotecaSaude({
      games: [
        game({ id: 'a', name: 'A', steamAppId: 10 }),
        game({ id: 'b', name: 'B', steamAppId: 10 })
      ]
    })
    expect(result.itens).toHaveLength(1)
    expect(result.itens[0]).toMatchObject({
      id: 'duplicado:a+b',
      check: 'duplicado',
      severidade: 'atencao',
      gameIds: ['a', 'b'],
      acao: 'remover'
    })
  })

  it('ordena por severidade, check e nome', () => {
    const result = buildBibliotecaSaude({
      games: [
        game({ id: 'z', name: 'Zeta', exePath: 'C:\\Z\\z.exe' }),
        game({ id: 'a', name: 'Alfa', exePath: 'C:\\A\\a.exe' }),
        game({ id: 'm', name: 'Meio', exePath: 'C:\\M\\m.exe' })
      ],
      missingExeIds: ['z'],
      covers: { a: null }
    })
    expect(result.itens.map((item) => item.id)).toEqual(['exe-ausente:z', 'arte-ausente:a'])
  })

  it('resumo por check soma todos os itens, inclusive informativos', () => {
    const result = buildBibliotecaSaude({
      games: [
        game({ id: 'a', name: 'A', steamAppId: 10, exePath: 'C:\\A\\a.exe' }),
        game({ id: 'b', name: 'B', exePath: 'C:\\B\\b.exe' })
      ],
      missingExeIds: ['b'],
      covers: { a: null },
      volumes: [volume({ livreBytes: { valor: 1 * GIB } })]
    })
    expect(result.resumo.porCheck).toEqual({
      'exe-ausente': 1,
      'pouco-espaco': 1,
      'arte-ausente': 1,
      duplicado: 0
    })
    expect(result.resumo.totalProblemas).toBe(2)
    expect(result.resumo.totalInformativos).toBe(1)
    expect(result.resumo.estado).toBe('critico')
  })

  it('dados malformados não lançam nem viram falso positivo', () => {
    const malformed = [
      null,
      undefined,
      42,
      'jogo',
      [],
      {},
      { id: '', name: 'Sem id' },
      { id: 'sem-nome' },
      { id: 'bom', name: 'Bom', exePath: 42, origin: 7, steamAppId: '10' }
    ] as unknown as BibliotecaSaudeGame[]

    const result = buildBibliotecaSaude({ games: malformed })
    expect(result.resumo.totalJogos).toBe(1)
    expect(result.itens).toEqual([])
    expect(result.resumo.estado).toBe('ok')
  })

  it('aceita missingExeIds como Set ou array e ignora id inexistente', () => {
    const base = {
      games: [game({ id: 'a', name: 'A', exePath: 'C:\\A\\a.exe' })],
      covers: { a: 'data:image/png;base64,x' }
    }
    expect(buildBibliotecaSaude({ ...base, missingExeIds: new Set(['a']) }).itens).toHaveLength(1)
    expect(buildBibliotecaSaude({ ...base, missingExeIds: ['a'] }).itens).toHaveLength(1)
    expect(buildBibliotecaSaude({ ...base, missingExeIds: new Set(['nao-existe']) }).itens).toEqual(
      []
    )
    expect(buildBibliotecaSaude({ ...base, missingExeIds: ['nao-existe'] }).itens).toEqual([])
  })

  it('marca somente o id presente no missingExeIds (flags false do check-exes)', () => {
    // `findMissingGameIds` já é coberto em `renderer/src/lib/games.test.ts`
    // (flags false/true/undefined); aqui validamos o consumo do conjunto.
    const result = buildBibliotecaSaude({
      games: [
        game({ id: 'a', name: 'A', exePath: 'C:\\A\\a.exe' }),
        game({ id: 'b', name: 'B', exePath: 'C:\\B\\b.exe' }),
        game({ id: 'c', name: 'C', exePath: 'C:\\C\\c.exe' })
      ],
      missingExeIds: new Set(['a']),
      covers: { a: null, b: null, c: null }
    })
    const exeItems = result.itens.filter((item) => item.check === 'exe-ausente')
    expect(exeItems).toHaveLength(1)
    expect(exeItems[0].gameIds).toEqual(['a'])
  })

  it('covers ausente não gera check de arte', () => {
    const result = buildBibliotecaSaude({
      games: [game({ id: 'a', name: 'A', exePath: 'C:\\A\\a.exe' })]
    })
    expect(result.itens.some((item) => item.check === 'arte-ausente')).toBe(false)
  })

  it('steamAppId 0/negativo/NaN não conta como banner online', () => {
    for (const appid of [0, -1, Number.NaN]) {
      const result = buildBibliotecaSaude({
        games: [game({ id: 'a', name: 'A', exePath: 'C:\\A\\a.exe', steamAppId: appid })],
        covers: { a: null }
      })
      expect(result.itens[0]).toMatchObject({ check: 'arte-ausente', severidade: 'atencao' })
    }
  })

  it('capa presente (dataURL) não gera item', () => {
    const result = buildBibliotecaSaude({
      games: [game({ id: 'a', name: 'A', exePath: 'C:\\A\\a.exe' })],
      covers: { a: 'data:image/png;base64,abc' }
    })
    expect(result.itens).toEqual([])
  })

  it('capa não-string ou string vazia é ausente, não "tem capa"', () => {
    const result = buildBibliotecaSaude({
      games: [
        game({ id: 'numero', name: 'Numero', exePath: 'C:\\A\\a.exe' }),
        game({ id: 'vazia', name: 'Vazia', exePath: 'C:\\B\\b.exe' })
      ],
      covers: { numero: 42, vazia: '   ' } as unknown as Record<string, string | null>
    })
    expect(result.itens.filter((item) => item.check === 'arte-ausente')).toHaveLength(2)
  })

  it('capa string sem espaços nas pontas conta como presente', () => {
    const result = buildBibliotecaSaude({
      games: [game({ id: 'a', name: 'A', exePath: 'C:\\A\\a.exe' })],
      covers: { a: '  data:image/png;base64,abc  ' }
    })
    expect(result.itens.filter((item) => item.check === 'arte-ausente')).toEqual([])
  })

  it('buildBibliotecaSaude(null) não lança e devolve resumo zerado', () => {
    const result = buildBibliotecaSaude(
      null as unknown as Parameters<typeof buildBibliotecaSaude>[0]
    )
    expect(result.resumo.totalJogos).toBe(0)
    expect(result.resumo.estado).toBe('ok')
    expect(result.itens).toEqual([])
  })

  it('exePath é limitado ao mesmo teto do store e não quebra o agrupamento', () => {
    expect(BIBLIOTECA_SAUDE_EXE_PATH_MAX_LENGTH).toBe(1024)
    const longTail = 'a'.repeat(2000)
    expect(() =>
      groupDuplicates([
        game({ id: 'a', name: 'A', exePath: `C:\\Games\\X\\${longTail}\\game.exe` }),
        game({ id: 'b', name: 'B', exePath: 'C:\\Games\\Y\\game.exe' })
      ])
    ).not.toThrow()
  })

  it('caminho UNC/relativo/vazio não gera pouco espaço nem duplicata', () => {
    const result = buildBibliotecaSaude({
      games: [
        game({ id: 'unc', name: 'UNC', exePath: '\\\\servidor\\share\\game.exe' }),
        game({ id: 'rel', name: 'Relativo', exePath: 'Games\\game.exe' }),
        game({ id: 'vazio', name: 'Vazio', exePath: '' })
      ],
      volumes: [volume({ letra: 'C:', livreBytes: { valor: 1 * GIB } })]
    })
    expect(result.itens.filter((item) => item.check === 'pouco-espaco')).toEqual([])
    expect(result.itens.filter((item) => item.check === 'duplicado')).toEqual([])
  })

  it('volume sem bytes nem percentual não marca (desconhecido ≠ problema)', () => {
    const result = buildBibliotecaSaude({
      games: [game({ exePath: 'C:\\A\\a.exe' })],
      volumes: [volume({ livreBytes: { valor: null }, livrePercent: { valor: null } })]
    })
    expect(result.itens.filter((item) => item.check === 'pouco-espaco')).toEqual([])
  })

  it('só informativos não escalam o estado geral', () => {
    const result = buildBibliotecaSaude({
      games: [game({ id: 'a', name: 'A', exePath: 'C:\\A\\a.exe', steamAppId: 10 })],
      covers: { a: null }
    })
    expect(result.resumo.estado).toBe('ok')
    expect(result.resumo.totalProblemas).toBe(0)
    expect(result.resumo.totalInformativos).toBe(1)
  })

  it('id repetido é deduplicado antes dos checks', () => {
    const result = buildBibliotecaSaude({
      games: [
        game({ id: 'a', name: 'A', steamAppId: 10 }),
        game({ id: 'a', name: 'A2', steamAppId: 10 })
      ]
    })
    expect(result.resumo.totalJogos).toBe(1)
    expect(result.itens).toEqual([])
  })

  it('não lança com volumes nulos/inválidos na lista', () => {
    expect(() =>
      buildBibliotecaSaude({
        games: [game({ exePath: 'C:\\A\\a.exe' })],
        volumes: [null, 42, {}] as unknown as SaudeDiscoVolume[]
      })
    ).not.toThrow()
  })
})
