import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { WindowAppearanceController } from '@/components/WindowAppearanceController';
import { ToastContainer } from '@/components/Toast';
import { SystemMonitorApp } from './SystemMonitorApp';
import '@/index.css';
import './system-monitor.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WindowAppearanceController refreshEvents="system-monitor:window-state" />
    <SystemMonitorApp />
    <ToastContainer />
  </StrictMode>,
);
