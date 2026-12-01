import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

/**
 * CSP de desenvolvimento: libera o websocket do HMR apenas em `serve`.
 * Em `build` o plugin não é aplicado, então o index.html mantém a CSP de
 * produção (`connect-src 'self'`).
 */
function devCspPlugin(): Plugin {
  return {
    name: 'absolem-dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(
        "connect-src 'self'",
        "connect-src 'self' ws://localhost:* http://localhost:*"
      )
    }
  }
}

export default defineConfig({
  main: {
    // electron-store v8 é CJS: precisa ficar externo ao bundle do main.
    // `linkedom` NÃO fica externo: o entry CJS dele exige `css-select` (ESM),
    // que o Node 18 do Electron 28 não consegue carregar com require. O Vite
    // resolve o entry ESM e empacota o parser no worker de produção (e no
    // bundle de DEV, onde o smoke ainda usa o fallback síncrono).
    plugins: [externalizeDepsPlugin({ exclude: ['linkedom'] })],
    build: {
      rollupOptions: {
        // Dois entries: a main e o `utilityProcess` que roda o `linkedom`
        // (item 10). O worker precisa de caminho estável em `out/main/`, então
        // fixamos `[name].js` em vez de hash; `extractClient.ts` resolve
        // `extractWorker.js` ao lado de `index.js`.
        input: {
          index: resolve('src/main/index.ts'),
          extractWorker: resolve('src/main/search/extractWorker.ts')
        },
        output: {
          entryFileNames: '[name].js',
          chunkFileNames: 'chunks/[name]-[hash].js'
        },
        // `extract.ts` é o fallback síncrono (smoke de DEV/testes). Em produção
        // o único uso em `index.ts` fica dentro de `import.meta.env.DEV` e é
        // removido; sem esta marca o Rollup ainda arrastaria o import (e o
        // `linkedom`) para a main só por efeito colateral. O worker importa a
        // função de verdade e continua com o parser no chunk dele.
        treeshake: {
          moduleSideEffects(id) {
            return !id.replace(/\\/g, '/').endsWith('/src/main/search/extract.ts')
          }
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    resolve: {
      alias: {
        '@': resolve('src/renderer/src')
      }
    },
    build: {
      // O worklet precisa sair como arquivo real em `assets/`: o
      // `addModule` do AudioWorklet não aceita o conteúdo inline como data URL
      // em todos os casos. Não há outros assets pequenos no renderer.
      assetsInlineLimit: 0
    },
    plugins: [react(), devCspPlugin()]
  }
})
