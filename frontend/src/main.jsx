import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import Live from './Live.jsx'

// http://localhost:5173        -> full Dispatch Desk UI (sample data)
// http://localhost:5173/#live  -> Live pages wired to the FastAPI backend
const Root = window.location.hash === '#live' ? Live : App

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
