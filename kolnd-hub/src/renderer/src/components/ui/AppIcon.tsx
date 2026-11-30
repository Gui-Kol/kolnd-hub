// AppIcon — ícone de programa que pode ser emoji/texto (apps padrão) ou uma
// imagem embutida em data URL (ícone extraído do .exe de programas
// personalizados). O wrapper de tamanho continua sendo do chamador; aqui só
// escolhemos entre <img> e texto para o mesmo espaço.

/** Maior "texto" aceito como ícone — emoji composto (família, bandeira) cabe folgado. */
const MAX_TEXT_ICON_LENGTH = 16

export type IconKind = 'image' | 'text' | 'fallback'

/**
 * Decide como renderizar o ícone. É função pura de propósito: dá para testar a
 * classificação sem DOM.
 *
 * Um valor longo que não seja data URL (base64 salvo sem o prefixo
 * `data:image/`, por exemplo) NÃO pode cair no ramo de texto: o card não corta
 * o conteúdo do ícone, então a string transborda para fora da caixa e cobre a
 * tela inteira (foi o sintoma relatado com o build antigo).
 */
export function classifyIcon(icon: string): IconKind {
  if (/^data:image\//.test(icon)) return 'image'
  if (icon.trim().length > 0 && icon.length <= MAX_TEXT_ICON_LENGTH) return 'text'
  return 'fallback'
}

export interface AppIconProps {
  /** Emoji, texto curto ou `data:image/...` salvo no config do app. */
  icon: string
  /** Texto alternativo da imagem; omitido = decorativo (nome fica ao lado). */
  alt?: string
  /** Classes do texto (emoji) — o wrapper controla o tamanho da caixa. */
  className?: string
  /** Classes da imagem; padrão preenche a caixa mantendo proporção. */
  imgClassName?: string
}

export function AppIcon({ icon, alt, className, imgClassName }: AppIconProps): JSX.Element {
  const kind = classifyIcon(icon)

  if (kind === 'image') {
    return (
      <img
        src={icon}
        alt={alt ?? ''}
        className={imgClassName ?? 'h-full w-full object-contain'}
        draggable={false}
      />
    )
  }

  if (kind === 'text') {
    // Emoji é decorativo: o nome do app sempre aparece junto na interface.
    return (
      <span className={className} aria-hidden="true">
        {icon}
      </span>
    )
  }

  // Ícone ausente/corrompido: mesma caixa do pacote usada como placeholder na
  // biblioteca, em vez de despejar dados crus na tela.
  return (
    <span className={className} aria-hidden="true">
      📦
    </span>
  )
}
