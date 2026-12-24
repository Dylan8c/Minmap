import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'
import { applyTheme } from './lib/themes'
import { useStore } from './store'
import { api } from './lib/api'

applyTheme(useStore.getState().theme)
window.api = api

// 自动化测试/调试入口
;(window as unknown as { __xmindStore: typeof useStore }).__xmindStore = useStore

createRoot(document.getElementById('root')!).render(<App />)
