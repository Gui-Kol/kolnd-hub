// Mapa das chaves de ícone persistidas (`SECTION_ICON_KEYS`) para componentes
// lucide. Fica no renderer porque o shared não importa React/pacotes de UI —
// o main só precisa validar a chave.
import {
  Layers,
  Video,
  Music,
  Image,
  Code,
  Terminal,
  Gamepad2,
  Monitor,
  Cloud,
  Server,
  Wrench,
  Briefcase,
  BookOpen,
  Camera,
  Mic,
  Globe,
  Shield,
  FlaskConical,
  Cpu,
  Palette,
  Download,
  Folder,
  Star,
  Zap,
  Sparkles,
  Radio,
  Tv,
  Headphones,
  Keyboard,
  Database
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { SECTION_ICON_KEYS, type SectionIconKey } from '../../../../shared/sections'

/** Todo ícone selecionável na criação/edição de uma tabela personalizada. */
export const SECTION_ICONS: Record<SectionIconKey, LucideIcon> = {
  layers: Layers,
  video: Video,
  music: Music,
  image: Image,
  code: Code,
  terminal: Terminal,
  gamepad: Gamepad2,
  monitor: Monitor,
  cloud: Cloud,
  server: Server,
  wrench: Wrench,
  briefcase: Briefcase,
  book: BookOpen,
  camera: Camera,
  mic: Mic,
  globe: Globe,
  shield: Shield,
  flask: FlaskConical,
  cpu: Cpu,
  palette: Palette,
  download: Download,
  folder: Folder,
  star: Star,
  zap: Zap,
  sparkles: Sparkles,
  radio: Radio,
  tv: Tv,
  headphones: Headphones,
  keyboard: Keyboard,
  database: Database
}

/** Rótulos pt-BR na MESMA ordem das chaves (usados em title/aria-label). */
const SECTION_ICON_LABELS: Record<SectionIconKey, string> = {
  layers: 'Camadas',
  video: 'Vídeo',
  music: 'Música',
  image: 'Imagem',
  code: 'Código',
  terminal: 'Terminal',
  gamepad: 'Controle',
  monitor: 'Monitor',
  cloud: 'Nuvem',
  server: 'Servidor',
  wrench: 'Ferramentas',
  briefcase: 'Trabalho',
  book: 'Livros',
  camera: 'Câmera',
  mic: 'Microfone',
  globe: 'Internet',
  shield: 'Segurança',
  flask: 'Laboratório',
  cpu: 'Processador',
  palette: 'Criatividade',
  download: 'Downloads',
  folder: 'Pasta',
  star: 'Favoritos',
  zap: 'Rápido',
  sparkles: 'Destaques',
  radio: 'Rádio',
  tv: 'TV',
  headphones: 'Áudio',
  keyboard: 'Teclado',
  database: 'Banco de dados'
}

export const SECTION_ICON_OPTIONS: Array<{ key: SectionIconKey; label: string }> =
  SECTION_ICON_KEYS.map((key) => ({ key, label: SECTION_ICON_LABELS[key] }))
