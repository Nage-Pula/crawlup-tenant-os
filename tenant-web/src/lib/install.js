import { useSyncExternalStore } from 'react';
import { isStandalone } from './pwa.js';

// The browser fires beforeinstallprompt once, often before React has mounted, so this module is imported by main.jsx
// and starts listening at page load. The event is kept until the person taps Install app in the account menu.
let deferredPrompt = null;
let installed = isStandalone();
const listeners = new Set();

function emit() {
  listeners.forEach((listener) => listener());
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installed = true;
    emit();
  });
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function canInstallNow() {
  return deferredPrompt !== null && !installed;
}

async function promptInstall() {
  if (!deferredPrompt) return;
  const event = deferredPrompt;
  deferredPrompt = null;
  emit();
  try {
    await event.prompt();
    await event.userChoice;
  } catch {
    // The person closed the prompt or the browser refused. Nothing to undo.
  }
}

export function useInstall() {
  const canInstall = useSyncExternalStore(subscribe, canInstallNow, () => false);
  return { canInstall, promptInstall };
}
