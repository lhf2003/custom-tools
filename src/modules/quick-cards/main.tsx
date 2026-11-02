import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { WindowAppearanceController } from '@/components/WindowAppearanceController';
import { QuickCardsApp } from './QuickCardsApp';
import './quick-cards.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WindowAppearanceController refreshEvents="quick-cards:window-state" />
    <QuickCardsApp />
  </StrictMode>,
);
