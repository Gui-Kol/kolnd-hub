// Progresso individual de uma atualização do winget (`winget upgrade --id`).
//
// FRONTEIRA: importável por `main/`, `preload/` e `renderer/` (mesmo padrão de
// `shared/updates.ts`). Só tipos — o main mede/emite e o renderer só exibe.
//
// Por que `percent: null`: o winget não garante percentual em toda saída (e não
// há flag para forçá-lo). `null` é a informação honesta de "não sei o quanto
// falta"; a UI mostra a barra indeterminada em vez de inventar um número.

/** Fases de `upgradeOne`, do disparo ao desfecho. */
export type WingetUpgradePhase = 'starting' | 'working' | 'done' | 'error'

export interface WingetUpgradeProgress {
  /** Id do pacote (`PackageIdentifier`) — é a chave do item na lista. */
  id: string
  /** 0–100 quando o winget expõe o progresso; null = indeterminado. */
  percent: number | null
  phase: WingetUpgradePhase
  /** Tempo desde o spawn do processo, em milissegundos. */
  elapsedMs: number
}
