// Einwilligung zur Übermittlung von Eingaben an den KI-Dienst (Mistral AI).
// App Store Guideline 5.1.2(i): Vor der ersten Weitergabe personenbezogener
// Daten an einen Drittanbieter-KI-Dienst muss der Nutzer zustimmen.
//
// ensureAiConsent() liefert ein Promise<boolean>. Ist noch keine Zustimmung
// gespeichert, wird über ein Event der <AiConsentDialog/> geöffnet.

const STORAGE_KEY = 'beequ_ai_consent_v1';
const listeners = new Set();
let pending = null;

export function hasAiConsent() {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'granted';
  } catch {
    return false;
  }
}

export function revokeAiConsent() {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
}

export function ensureAiConsent() {
  if (hasAiConsent()) return Promise.resolve(true);
  // Ohne gemounteten Dialog nicht blockieren, sondern ablehnen – so hängt
  // nie ein Request für immer.
  if (listeners.size === 0) return Promise.resolve(false);
  if (pending) return pending.promise;
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  pending = { promise, resolve };
  listeners.forEach((fn) => fn(true));
  return promise;
}

export function answerAiConsent(granted) {
  if (granted) {
    try { localStorage.setItem(STORAGE_KEY, 'granted'); } catch { /* ignore */ }
  }
  const p = pending;
  pending = null;
  listeners.forEach((fn) => fn(false));
  p?.resolve(Boolean(granted));
}

// Für den Dialog: wird mit true/false aufgerufen, wenn er sich öffnen/schließen soll.
export function subscribeAiConsent(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function isAiEndpoint(endpoint) {
  return typeof endpoint === 'string'
    && (endpoint.startsWith('/ai/') || endpoint.startsWith('/help/chat'));
}
