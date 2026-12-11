/**
 * Schema declarativo do `config.json` (item 19 do relatório técnico).
 *
 * Antes, a configuração era descrita três vezes: os tipos em `config.ts`, a
 * forma aceita pelo ajv em `main/store.ts` e os normalizadores manuais (também
 * em `store.ts`). Este módulo passa a ser a fonte única da **forma persistida**
 * e da **versão do schema**; o `store.ts` fornece as transformações nomeadas
 * (`normalize`) e deriva os defaults delas.
 *
 * Regras que valem para todo mundo aqui:
 * - `shape` é o subconjunto de JSON Schema usado pelo electron-store/ajv. Nada
 *   de enum/faixa: um valor editado à mão precisa continuar válido no arquivo.
 *   A faixa real é aplicada pelos normalizadores.
 * - `default` NÃO é declarado aqui de propósito: o store o deriva do
 *   normalizador (`normalize(undefined)`), o que impede default e normalizador
 *   de divergirem.
 * - Campos legados continuam com forma válida porque o electron-store valida o
 *   arquivo ANTES de rodar as migrações. As migrações é que descartam.
 * - Nenhum import de `src/main`: o renderer também compila esta pasta.
 */

import type { AbsolemConfig, StoreKey } from './config'

/** Versões em ordem; a última é a versão corrente do schema persistido. */
export const SCHEMA_VERSIONS = [
  '1.0.0',
  '1.1.0',
  '1.2.0',
  '1.3.0',
  '1.4.0',
  '1.5.0',
  '1.6.0',
  '1.7.0',
  '1.8.0',
  '1.9.0',
  '1.10.0',
  '1.11.0',
  '1.12.0',
  '1.13.0',
  '1.14.0',
  '1.15.0',
  '1.16.0',
  '1.17.0'
] as const

export type StoreSchemaVersion = (typeof SCHEMA_VERSIONS)[number]

/** Versão do schema independente da versão do app (lida pelo electron-store). */
// `SCHEMA_VERSIONS` é uma tupla literal não vazia; o último item sempre existe.
export const STORE_SCHEMA_VERSION: StoreSchemaVersion = SCHEMA_VERSIONS[SCHEMA_VERSIONS.length - 1]!

/** Tipos JSON aceitos. Arrays representam uniões (`['string', 'null']`). */
export type SchemaType = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null'

/** Subconjunto de JSON Schema que o schema do store usa. */
export interface SchemaNode {
  type?: SchemaType | readonly SchemaType[]
  properties?: Record<string, SchemaNode>
  items?: SchemaNode
  additionalProperties?: boolean | SchemaNode
}

/**
 * Metadados de uma chave: forma persistida, transformação que a normaliza e
 * versão do schema em que ela nasceu.
 */
export interface ConfigKeySchema<K extends keyof AbsolemConfig = keyof AbsolemConfig> {
  shape: SchemaNode
  /** Transformação em `store.ts`; o nome é a própria chave (sem switch solto). */
  normalize: K
  /** Migração que introduziu a chave (`1.0.0` é a baseline). */
  since: StoreSchemaVersion
}

/**
 * Fonte única das chaves e da forma persistida.
 *
 * O `satisfies` abaixo falha em tempo de compilação se faltar uma chave de
 * `AbsolemConfig`, se sobrar uma chave desconhecida ou se `normalize` não for o
 * nome da própria chave.
 */
export const CONFIG_SCHEMA = {
  overlay: {
    normalize: 'overlay',
    since: '1.0.0',
    shape: {
      type: 'object',
      properties: {
        visible: { type: 'boolean' },
        position: { type: 'string' },
        offsetX: { type: 'number' },
        offsetY: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        shortcut: { type: 'string' },
        hideOnFullscreen: { type: 'boolean' },
        // Formato legado da 1.1.0. Precisa continuar válido no schema porque o
        // electron-store valida o arquivo ANTES de rodar as migrações; a 1.2.0
        // converte e descarta estes dois campos.
        enabled: { type: 'boolean' },
        scale: { type: 'number' }
      },
      additionalProperties: false
    }
  },
  theme: {
    normalize: 'theme',
    since: '1.0.0',
    shape: {
      type: 'object',
      properties: {
        version: { type: 'number' },
        presetId: { type: 'string' },
        primaryColor: { type: 'string' },
        effectColor: { type: 'string' },
        // Campos do tema v2 (task 21). Opcionais de propósito: o electron-store
        // valida o arquivo ANTES de rodar as migrações, então um tema v1 salvo
        // precisa continuar válido; a 1.11.0 normaliza e preenche os ausentes.
        bellyColor: { type: 'string' },
        detailColor: { type: 'string' },
        look: { type: 'string' },
        outlineStrength: { type: 'number' },
        glowIntensity: { type: 'number' },
        style: { type: 'string' },
        outfit: { type: 'string' },
        accessories: { type: 'array', items: { type: 'string' } },
        particleDensity: { type: 'string' },
        scale: { type: 'number' },
        reducedMotion: { type: 'boolean' },
        // Formato legado da 1.2.0. Precisa continuar válido no schema porque o
        // electron-store valida o arquivo ANTES de rodar as migrações; a 1.3.0
        // converte `accent` em `primaryColor` e descarta `mode`.
        mode: { type: 'string' },
        accent: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  voice: {
    normalize: 'voice',
    since: '1.0.0',
    shape: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        inputDeviceId: { type: ['string', 'null'] },
        outputDeviceId: { type: ['string', 'null'] },
        outputVolume: { type: 'number' },
        maxSessionMinutes: { type: 'number' },
        silenceTimeoutSeconds: { type: 'number' },
        bargeIn: { type: 'boolean' },
        shortcut: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  gemini: {
    normalize: 'gemini',
    since: '1.0.0',
    shape: {
      type: 'object',
      properties: {
        model: { type: 'string' },
        liveModel: { type: 'string' },
        temperature: { type: 'number' },
        monthlyTokenCap: { type: 'number' },
        unlimitedUsage: { type: 'boolean' }
      },
      additionalProperties: false
    }
  },
  privacy: {
    normalize: 'privacy',
    since: '1.0.0',
    shape: {
      type: 'object',
      properties: {
        telemetry: { type: 'boolean' },
        screen: {
          type: 'object',
          properties: {
            mode: { type: 'string' },
            blocklist: { type: 'array', items: { type: 'string' } },
            proactive: { type: 'boolean' }
          },
          additionalProperties: false
        },
        // Formato legado (1.5.0). Precisa continuar válido no schema porque o
        // electron-store valida o arquivo ANTES de rodar as migrações; a 1.6.0
        // converte `screenCapture` em `screen.mode` e descarta o campo.
        screenCapture: { type: 'boolean' }
      },
      additionalProperties: false
    }
  },
  permissions: {
    normalize: 'permissions',
    since: '1.0.0',
    shape: {
      type: 'object',
      properties: {
        microphone: { type: 'boolean' },
        paused: { type: 'boolean' },
        categories: {
          type: 'object',
          properties: {
            'apps.launch': { type: 'string' },
            'apps.close': { type: 'string' },
            'files.read': { type: 'string' },
            'files.write': { type: 'string' },
            'system.power': { type: 'string' },
            'uia.control': { type: 'string' },
            'web.search': { type: 'string' },
            'memory.delete': { type: 'string' },
            organizer: { type: 'string' }
          },
          additionalProperties: false
        },
        // Formato legado (até 1.6.0). Continua válido no ajv porque o
        // electron-store valida o arquivo ANTES das migrações; a 1.7.0
        // normaliza as categorias novas e descarta estes campos.
        screenVision: { type: 'boolean' },
        computerControl: { type: 'boolean' },
        fileAccess: { type: 'boolean' }
      },
      additionalProperties: false
    }
  },
  ui: {
    normalize: 'ui',
    since: '1.0.0',
    shape: {
      type: 'object',
      properties: {
        language: { type: 'string' },
        reducedMotion: { type: 'boolean' },
        startMinimized: { type: 'boolean' },
        lastSettingsTab: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  usage: {
    normalize: 'usage',
    since: '1.4.0',
    shape: {
      type: 'object',
      properties: {
        days: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: {
              input: { type: 'number' },
              output: { type: 'number' },
              calls: { type: 'number' }
            },
            additionalProperties: false
          }
        },
        warnedMonths: { type: 'array', items: { type: 'string' } }
      },
      additionalProperties: false
    }
  },
  chat: {
    normalize: 'chat',
    since: '1.4.0',
    shape: {
      type: 'object',
      properties: {
        turns: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              role: { type: 'string' },
              text: { type: 'string' },
              at: { type: 'number' },
              interrupted: { type: 'boolean' }
            },
            additionalProperties: false
          }
        }
      },
      additionalProperties: false
    }
  },
  memory: {
    normalize: 'memory',
    since: '1.8.0',
    shape: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        autoExtract: { type: 'boolean' },
        lastConsolidationAt: { type: ['number', 'null'] },
        note: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  web: {
    normalize: 'web',
    since: '1.9.0',
    shape: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' }
      },
      additionalProperties: false
    }
  },
  routines: {
    normalize: 'routines',
    since: '1.7.0',
    shape: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          enabled: { type: 'boolean' },
          when: {
            type: 'object',
            properties: {
              type: { type: 'string' },
              time: { type: 'string' },
              weekday: { type: 'number' }
            },
            additionalProperties: false
          },
          action: {
            type: 'object',
            properties: {
              tool: { type: 'string' },
              args: { type: 'object' }
            },
            additionalProperties: false
          }
        },
        additionalProperties: false
      }
    }
  }
} satisfies { [K in keyof AbsolemConfig]: ConfigKeySchema<K> }

export type ConfigSchemaKey = keyof typeof CONFIG_SCHEMA

/** Chaves do schema na ordem de `AbsolemConfig` (derivadas de `CONFIG_SCHEMA`). */
export const CONFIG_KEYS = Object.keys(CONFIG_SCHEMA) as readonly ConfigSchemaKey[]

/**
 * Garantia de compilação de que `STORE_KEYS` (chaves do IPC genérico) é
 * exatamente o schema menos `routines`, que tem setter dedicado.
 */
type SchemaCoversStoreKeys = [ConfigSchemaKey] extends [StoreKey | 'routines']
  ? [StoreKey | 'routines'] extends [ConfigSchemaKey]
    ? true
    : false
  : false

/** Exportado para o teste provar em runtime o que o tipo já garante. */
export const CONFIG_SCHEMA_COVERS_STORE_KEYS: SchemaCoversStoreKeys = true

function matchesType(type: SchemaNode['type'], value: unknown): boolean {
  if (type === undefined) return true
  const types = Array.isArray(type) ? type : [type]
  return types.some((entry) => {
    switch (entry) {
      case 'object':
        return value !== null && typeof value === 'object' && !Array.isArray(value)
      case 'array':
        return Array.isArray(value)
      case 'null':
        return value === null
      case 'string':
      case 'number':
      case 'boolean':
        return typeof value === entry
    }
  })
}

/**
 * Validador mínimo da forma declarada (sem dependência nova).
 *
 * Cobre só o subconjunto usado acima: `type`, `properties`, `items` e
 * `additionalProperties`. Propriedades não listadas são opcionais, como no ajv
 * sem `required`; é usado pelos testes para provar que defaults e valores
 * normalizados respeitam a forma persistida.
 */
export function matchesSchemaShape(shape: SchemaNode, value: unknown): boolean {
  if (!matchesType(shape.type, value)) return false

  if (Array.isArray(value)) {
    const items = shape.items
    return items === undefined || value.every((entry) => matchesSchemaShape(items, entry))
  }

  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const properties = shape.properties ?? {}
    for (const [key, nested] of Object.entries(properties)) {
      if (record[key] !== undefined && !matchesSchemaShape(nested, record[key])) return false
    }
    const extra = shape.additionalProperties
    if (extra !== undefined) {
      for (const [key, entry] of Object.entries(record)) {
        if (key in properties) continue
        if (extra === false) return false
        if (typeof extra === 'object' && !matchesSchemaShape(extra, entry)) return false
      }
    }
  }

  return true
}
