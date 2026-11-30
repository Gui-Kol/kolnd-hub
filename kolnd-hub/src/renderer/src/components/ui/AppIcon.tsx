// AppIcon — ícone de programa que pode ser emoji/texto (apps padrão) ou uma
// imagem embutida em data URL (ícone extraído do .exe de programas
// personalizados). O wrapper de tamanho continua sendo do chamador; aqui só
// escolhemos entre <img> e texto para o mesmo espaço.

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
  if (/^data:image\//.test(icon)) {
    return (
      <img
        src={icon}
        alt={alt ?? ''}
        className={imgClassName ?? 'h-full w-full object-contain'}
        draggable={false}
      />
    )
  }
  // Emoji é decorativo: o nome do app sempre aparece junto na interface.
  return (
    <span className={className} aria-hidden="true">
      {icon}
    </span>
  )
}
