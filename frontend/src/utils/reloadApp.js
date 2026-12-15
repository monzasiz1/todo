// Der gebündelte iOS-Build lädt seine Dateien relativ (Vite-Base './').
// Ein Reload auf einer Unterseite wie /app/pricing sucht sie dann unter
// /app/assets/… und die App bleibt schwarz. Dort deshalb von der Wurzel neu
// laden; das Routing führt eingeloggte Nutzer von dort wieder in die App.
export const isBundledNativeBuild = import.meta.env.BASE_URL === './';

export function reloadUrl(searchParams = {}) {
  const url = new URL(window.location.href);
  if (isBundledNativeBuild) {
    url.pathname = '/';
    url.search = '';
    url.hash = '';
  }
  for (const [key, value] of Object.entries(searchParams)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

export function reloadApp() {
  if (isBundledNativeBuild) {
    window.location.replace(reloadUrl());
    return;
  }
  window.location.reload();
}
