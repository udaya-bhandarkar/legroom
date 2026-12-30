import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import './style.css'
import { App } from './App.tsx'
if (import.meta.env.PROD) navigator.serviceWorker?.register('./sw.js')
createRoot(document.getElementById('root')!).render(<App />)
