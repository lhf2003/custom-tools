import { invoke } from '@tauri-apps/api/core';

const executingDocuments = new WeakSet<Document>();

/** Clipboard and editor commands must execute with their owning document focused. */
export async function runNativePopupAction(element: HTMLElement, action: () => void) {
  const doc = element.ownerDocument;
  const id = doc.documentElement.dataset.nativePopup;
  if (id) {
    if (executingDocuments.has(doc)) return;
    executingDocuments.add(doc);
    try { await invoke('native_popup_close', { id, restoreFocus: true }); }
    catch (error) { executingDocuments.delete(doc); throw error; }
  }
  action();
}
