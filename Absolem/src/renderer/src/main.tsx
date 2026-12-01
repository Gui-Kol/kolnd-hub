import React from 'react'
import ReactDOM from 'react-dom/client'
import { isRegionHash } from './capture/regionRoute'
import { isOverlayHash } from './overlay/overlayFlags'
import { isSettingsHash } from './settings/settingsFlags'
import './index.css'

// Um único entry do electron-vite: a janela do overlay carrega a origem com
// `#overlay`, a janela principal (Configurações) com `#settings`, e a rota sem
// hash mantém a tela de fundação da task 00. A classe no <html> permite deixar o
// body transparente SOMENTE na rota do overlay. Flags de desenvolvimento viajam
// no próprio hash (`#overlay?debug=1`), nunca na URL.
const isOverlayRoute = isOverlayHash(window.location.hash)
const isSettingsRoute = isSettingsHash(window.location.hash)
const isRegionRoute = isRegionHash(window.location.hash)
if (isOverlayRoute) document.documentElement.classList.add('overlay-route')
if (isRegionRoute) document.documentElement.classList.add('region-route')

// Cada raiz vira um chunk próprio e só é baixada/avaliada na rota ativa. A
// janela do overlay fica residente e não paga mais o parse da Configuração
// inteira (MemoryPanel, PermissionsTab, ...).
const App = React.lazy(() => import('./App').then((mod) => ({ default: mod.App })))
const OverlayApp = React.lazy(() =>
  import('./overlay/OverlayApp').then((mod) => ({ default: mod.OverlayApp }))
)
const SettingsApp = React.lazy(() =>
  import('./settings/SettingsApp').then((mod) => ({ default: mod.SettingsApp }))
)
const RegionSelectApp = React.lazy(() =>
  import('./capture/RegionSelectApp').then((mod) => ({ default: mod.RegionSelectApp }))
)

// Mesmo critério e precedência do roteamento anterior: overlay > settings >
// region > fundação.
let route = <App />
if (isOverlayRoute) route = <OverlayApp />
else if (isSettingsRoute) route = <SettingsApp />
else if (isRegionRoute) route = <RegionSelectApp />

// Fallback vazio: o `body` (index.css) já pinta o fundo padrão e as classes de
// rota deixam overlay/region transparentes, então não há flash branco antes do
// chunk da rota resolver.
const routeFallback = <div />

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <React.Suspense fallback={routeFallback}>{route}</React.Suspense>
  </React.StrictMode>
)
