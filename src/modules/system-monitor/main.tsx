import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { SystemMonitorApp } from './SystemMonitorApp';
import './system-monitor.css';

createRoot(document.getElementById('root')!).render(<StrictMode><SystemMonitorApp /></StrictMode>);
