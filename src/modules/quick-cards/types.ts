export type QuickCardId = 'cpu' | 'gpu' | 'memory' | 'todo' | 'focus';

export interface QuickCardSetting {
  id: QuickCardId;
  enabled: boolean;
}

export type QuickCardsSettings = QuickCardSetting[];
