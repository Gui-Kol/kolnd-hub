// Base local embutida de requisitos aproximados (feature 12).
//
// Curadoria manual e INDICATIVA: os números são faixas técnicas aproximadas
// para a recomendação do Hub, não uma cópia dos requisitos oficiais. Nada aqui
// é baixado em runtime — a consulta acontece 100% offline.
//
// Tiers de CPU/GPU: 1 (muito antigo/entrada) a 10 (topo de linha), no mesmo
// vocabulário de `shared/compatibilidade.ts`. Ao adicionar jogos, mantenha
// mínimo ≤ recomendado em todos os campos e um `id` estável.

import type { JogosRequisitosDb } from '../../../shared/compatibilidade'

/** Versão do formato/conteúdo da base. Suba ao alterar entradas. */
export const DB_VERSION = 1

/** Aviso exibido junto do resultado (dados aproximados, não oficiais). */
export const AVISO_REQUISITOS =
  'Dados indicativos e aproximados, mantidos localmente pelo Kolnd Hub. Não substituem os requisitos oficiais do jogo — confira a loja ou o fabricante antes de comprar.'

export const JOGOS_REQUISITOS: JogosRequisitosDb = {
  version: DB_VERSION,
  jogos: [
    {
      id: 'counter-strike-2',
      nome: 'Counter-Strike 2',
      aliases: ['CS2', 'CS 2', 'Counter Strike 2'],
      minimo: {
        cpu: { tier: 4, cores: 4 },
        gpu: { tier: 3, vramGb: 1 },
        ramGb: 8,
        storageGb: 85
      },
      recomendado: {
        cpu: { tier: 6, cores: 6 },
        gpu: { tier: 5, vramGb: 4 },
        ramGb: 16,
        storageGb: 85
      }
    },
    {
      id: 'fortnite',
      nome: 'Fortnite',
      aliases: ['Fortnite Battle Royale'],
      minimo: {
        cpu: { tier: 4, cores: 4 },
        gpu: { tier: 3, vramGb: 2 },
        ramGb: 8,
        storageGb: 30
      },
      recomendado: {
        cpu: { tier: 6, cores: 8 },
        gpu: { tier: 5, vramGb: 4 },
        ramGb: 16,
        storageGb: 30
      }
    },
    {
      id: 'league-of-legends',
      nome: 'League of Legends',
      aliases: ['LoL', 'League'],
      minimo: {
        cpu: { tier: 2, cores: 2 },
        gpu: { tier: 1, vramGb: 1 },
        ramGb: 4,
        storageGb: 20
      },
      recomendado: {
        cpu: { tier: 4, cores: 4 },
        gpu: { tier: 3, vramGb: 2 },
        ramGb: 8,
        storageGb: 20
      }
    },
    {
      id: 'valorant',
      nome: 'Valorant',
      aliases: ['VALORANT'],
      minimo: {
        cpu: { tier: 3, cores: 4 },
        gpu: { tier: 2, vramGb: 1 },
        ramGb: 4,
        storageGb: 30
      },
      recomendado: {
        cpu: { tier: 5, cores: 6 },
        gpu: { tier: 4, vramGb: 4 },
        ramGb: 8,
        storageGb: 30
      }
    },
    {
      id: 'minecraft',
      nome: 'Minecraft',
      aliases: ['Minecraft Java', 'Minecraft Java Edition'],
      minimo: {
        cpu: { tier: 3, cores: 4 },
        gpu: { tier: 2, vramGb: 2 },
        ramGb: 4,
        storageGb: 10
      },
      recomendado: {
        cpu: { tier: 6, cores: 8 },
        gpu: { tier: 4, vramGb: 4 },
        ramGb: 8,
        storageGb: 10
      }
    },
    {
      id: 'grand-theft-auto-v',
      nome: 'Grand Theft Auto V',
      aliases: ['GTA V', 'GTA 5', 'Grand Theft Auto 5'],
      minimo: {
        cpu: { tier: 4, cores: 4 },
        gpu: { tier: 3, vramGb: 2 },
        ramGb: 8,
        storageGb: 100
      },
      recomendado: {
        cpu: { tier: 6, cores: 8 },
        gpu: { tier: 5, vramGb: 4 },
        ramGb: 16,
        storageGb: 100
      }
    },
    {
      id: 'red-dead-redemption-2',
      nome: 'Red Dead Redemption 2',
      aliases: ['RDR2', 'Red Dead 2'],
      minimo: {
        cpu: { tier: 5, cores: 4 },
        gpu: { tier: 5, vramGb: 3 },
        ramGb: 8,
        storageGb: 150
      },
      recomendado: {
        cpu: { tier: 7, cores: 8 },
        gpu: { tier: 7, vramGb: 8 },
        ramGb: 16,
        storageGb: 150
      }
    },
    {
      id: 'cyberpunk-2077',
      nome: 'Cyberpunk 2077',
      aliases: ['CP2077', 'Cyberpunk'],
      minimo: {
        cpu: { tier: 5, cores: 4 },
        gpu: { tier: 5, vramGb: 6 },
        ramGb: 8,
        storageGb: 70
      },
      recomendado: {
        cpu: { tier: 7, cores: 8 },
        gpu: { tier: 8, vramGb: 8 },
        ramGb: 16,
        storageGb: 70
      }
    },
    {
      id: 'elden-ring',
      nome: 'Elden Ring',
      aliases: ['Elden Ring Shadow of the Erdtree'],
      minimo: {
        cpu: { tier: 5, cores: 6 },
        gpu: { tier: 5, vramGb: 6 },
        ramGb: 12,
        storageGb: 60
      },
      recomendado: {
        cpu: { tier: 7, cores: 8 },
        gpu: { tier: 7, vramGb: 8 },
        ramGb: 16,
        storageGb: 60
      }
    },
    {
      id: 'the-witcher-3',
      nome: 'The Witcher 3: Wild Hunt',
      aliases: ['The Witcher 3', 'Witcher 3'],
      minimo: {
        cpu: { tier: 4, cores: 4 },
        gpu: { tier: 4, vramGb: 2 },
        ramGb: 8,
        storageGb: 50
      },
      recomendado: {
        cpu: { tier: 6, cores: 8 },
        gpu: { tier: 6, vramGb: 4 },
        ramGb: 16,
        storageGb: 50
      }
    },
    {
      id: 'baldurs-gate-3',
      nome: "Baldur's Gate 3",
      aliases: ['Baldurs Gate 3', 'BG3'],
      minimo: {
        cpu: { tier: 5, cores: 4 },
        gpu: { tier: 5, vramGb: 4 },
        ramGb: 8,
        storageGb: 150
      },
      recomendado: {
        cpu: { tier: 7, cores: 8 },
        gpu: { tier: 7, vramGb: 8 },
        ramGb: 16,
        storageGb: 150
      }
    },
    {
      id: 'hogwarts-legacy',
      nome: 'Hogwarts Legacy',
      aliases: ['Hogwarts'],
      minimo: {
        cpu: { tier: 5, cores: 8 },
        gpu: { tier: 5, vramGb: 6 },
        ramGb: 16,
        storageGb: 85
      },
      recomendado: {
        cpu: { tier: 7, cores: 8 },
        gpu: { tier: 7, vramGb: 8 },
        ramGb: 16,
        storageGb: 85
      }
    },
    {
      id: 'starfield',
      nome: 'Starfield',
      aliases: [],
      minimo: {
        cpu: { tier: 6, cores: 6 },
        gpu: { tier: 6, vramGb: 8 },
        ramGb: 16,
        storageGb: 125
      },
      recomendado: {
        cpu: { tier: 8, cores: 8 },
        gpu: { tier: 8, vramGb: 12 },
        ramGb: 16,
        storageGb: 125
      }
    },
    {
      id: 'forza-horizon-5',
      nome: 'Forza Horizon 5',
      aliases: ['FH5'],
      minimo: {
        cpu: { tier: 5, cores: 4 },
        gpu: { tier: 5, vramGb: 4 },
        ramGb: 8,
        storageGb: 110
      },
      recomendado: {
        cpu: { tier: 7, cores: 8 },
        gpu: { tier: 7, vramGb: 8 },
        ramGb: 16,
        storageGb: 110
      }
    },
    {
      id: 'god-of-war',
      nome: 'God of War',
      aliases: ['God of War 2018', 'GOW'],
      minimo: {
        cpu: { tier: 5, cores: 4 },
        gpu: { tier: 5, vramGb: 4 },
        ramGb: 8,
        storageGb: 70
      },
      recomendado: {
        cpu: { tier: 7, cores: 8 },
        gpu: { tier: 7, vramGb: 8 },
        ramGb: 16,
        storageGb: 70
      }
    },
    {
      id: 'spider-man-remastered',
      nome: "Marvel's Spider-Man Remastered",
      aliases: ['Spider Man', 'Spider-Man Remastered', 'Marvels Spider-Man'],
      minimo: {
        cpu: { tier: 5, cores: 4 },
        gpu: { tier: 5, vramGb: 4 },
        ramGb: 8,
        storageGb: 75
      },
      recomendado: {
        cpu: { tier: 7, cores: 8 },
        gpu: { tier: 7, vramGb: 8 },
        ramGb: 16,
        storageGb: 75
      }
    },
    {
      id: 'apex-legends',
      nome: 'Apex Legends',
      aliases: ['Apex'],
      minimo: {
        cpu: { tier: 4, cores: 4 },
        gpu: { tier: 4, vramGb: 4 },
        ramGb: 6,
        storageGb: 75
      },
      recomendado: {
        cpu: { tier: 6, cores: 8 },
        gpu: { tier: 6, vramGb: 8 },
        ramGb: 16,
        storageGb: 75
      }
    },
    {
      id: 'pubg',
      nome: 'PUBG: Battlegrounds',
      aliases: ['PUBG', "PlayerUnknown's Battlegrounds"],
      minimo: {
        cpu: { tier: 5, cores: 4 },
        gpu: { tier: 5, vramGb: 4 },
        ramGb: 8,
        storageGb: 40
      },
      recomendado: {
        cpu: { tier: 7, cores: 8 },
        gpu: { tier: 7, vramGb: 8 },
        ramGb: 16,
        storageGb: 40
      }
    },
    {
      id: 'rainbow-six-siege',
      nome: 'Rainbow Six Siege',
      aliases: ['R6 Siege', 'R6S', 'Rainbow Six'],
      minimo: {
        cpu: { tier: 4, cores: 4 },
        gpu: { tier: 4, vramGb: 4 },
        ramGb: 8,
        storageGb: 85
      },
      recomendado: {
        cpu: { tier: 6, cores: 8 },
        gpu: { tier: 6, vramGb: 8 },
        ramGb: 16,
        storageGb: 85
      }
    },
    {
      id: 'among-us',
      nome: 'Among Us',
      aliases: [],
      minimo: {
        cpu: { tier: 2, cores: 2 },
        gpu: { tier: 1, vramGb: 1 },
        ramGb: 4,
        storageGb: 1
      },
      recomendado: {
        cpu: { tier: 3, cores: 4 },
        gpu: { tier: 2, vramGb: 2 },
        ramGb: 8,
        storageGb: 1
      }
    },
    {
      id: 'stardew-valley',
      nome: 'Stardew Valley',
      aliases: ['Stardew'],
      minimo: {
        cpu: { tier: 2, cores: 2 },
        gpu: { tier: 1, vramGb: 1 },
        ramGb: 4,
        storageGb: 1
      },
      recomendado: {
        cpu: { tier: 4, cores: 4 },
        gpu: { tier: 2, vramGb: 2 },
        ramGb: 8,
        storageGb: 1
      }
    },
    {
      id: 'terraria',
      nome: 'Terraria',
      aliases: [],
      minimo: {
        cpu: { tier: 2, cores: 2 },
        gpu: { tier: 1, vramGb: 1 },
        ramGb: 4,
        storageGb: 1
      },
      recomendado: {
        cpu: { tier: 4, cores: 4 },
        gpu: { tier: 2, vramGb: 2 },
        ramGb: 8,
        storageGb: 1
      }
    }
  ]
}
