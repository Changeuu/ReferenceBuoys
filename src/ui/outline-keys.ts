import { Scope, type App } from 'obsidian';

/** The built-in Outline handles Enter and Space before keydown reaches its rows. */
export function bindOutlineKeys(app: App, button: HTMLButtonElement, signal: AbortSignal, open: () => void): void {
  let scope: Scope | undefined;
  const release = () => {
    if (!scope) return;
    app.keymap.popScope(scope);
    scope = undefined;
  };
  button.addEventListener('focus', () => {
    if (scope || !app.keymap) return;
    scope = new Scope(app.scope);
    for (const key of ['Enter', ' ']) scope.register([], key, event => {
      if (event.target !== button) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) open();
      return false;
    });
    app.keymap.pushScope(scope);
  }, { signal });
  button.addEventListener('blur', release, { signal });
  signal.addEventListener('abort', release, { once: true });
}
