import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { WorkbenchApp } from './WorkbenchApp';
import { WindowAppearanceController } from '@/components/WindowAppearanceController';
import './workbench.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WindowAppearanceController refreshEvents="workbench:window-state" />
    <WorkbenchApp />
  </StrictMode>,
);
