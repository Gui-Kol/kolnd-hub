// Contexto único do modo foco no renderer.
//
// A fonte de verdade é o main (`focus:get`/`focus:changed`); aqui só
// refletimos o estado e marcamos o `<html>` para o CSS e para os componentes.
// Sem `localStorage`: o estado sobrevive ao reinício pelo electron-store.

import { createContext, useContext, useEffect, type ReactNode } from 'react'
import { DEFAULT_FOCUS_MODE, type FocusModeConfig } from '../../../shared/shortcuts'

const FocusModeContext = createContext<FocusModeConfig>(DEFAULT_FOCUS_MODE)

export interface FocusModeProviderProps {
  value: FocusModeConfig
  children: ReactNode
}

/** Provider do estado de foco + efeito que aplica `data-focus-mode` no root. */
export function FocusModeProvider({ value, children }: FocusModeProviderProps): JSX.Element {
  useEffect(() => {
    const root = document.documentElement
    if (value.ativo) root.dataset.focusMode = 'true'
    else delete root.dataset.focusMode
    return (): void => {
      delete root.dataset.focusMode
    }
  }, [value.ativo])

  return <FocusModeContext.Provider value={value}>{children}</FocusModeContext.Provider>
}

/** Estado completo do foco (ativo + auto-saída). */
export function useFocusMode(): FocusModeConfig {
  return useContext(FocusModeContext)
}

/** Atalho booleano para quem só precisa saber se o foco está ligado. */
export function useFocusModeActive(): boolean {
  return useFocusMode().ativo
}
