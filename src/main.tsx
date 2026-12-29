import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { MiniApp } from './components/MiniApp.tsx';
import './index.css';

// Les deux fenêtres chargent la même page ; Rust ouvre la mini-fenêtre avec « #mini ».
const isMini = window.location.hash === '#mini';

createRoot(document.getElementById('root')!).render(<StrictMode>{isMini ? <MiniApp /> : <App />}</StrictMode>);
