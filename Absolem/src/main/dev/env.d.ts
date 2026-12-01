/**
 * Tipos do `import.meta.env` no main/preload.
 *
 * O renderer referencia `vite/client` em `src/renderer/src/env.d.ts`; o
 * tsconfig.node (main) não inclui esse pacote, então declaramos aqui só o que
 * o gating de dev do smoke usa. O electron-vite substitui `import.meta.env.DEV`
 * por `true` no serve e por `false` no build.
 */
export {}

declare global {
  interface ImportMetaEnv {
    readonly DEV: boolean
    readonly PROD: boolean
    readonly MODE: string
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv
  }
}
