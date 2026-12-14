// Vault paths use '/', even on Windows. Keep the original case and any
// interior spaces, and never interpret a saved folder as a filesystem path.
function vaultPath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return;
  const path = raw.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!path || path.startsWith('/') || /^[a-z]:/i.test(path) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) return;
  if (Array.from(path).some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) return;
  return path.replace(/\/+/g, '/');
}

export function cleanGraphFolders(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const folders = new Set<string>();
  for (const item of raw as unknown[]) {
    const folder = vaultPath(item);
    if (folder) folders.add(folder);
  }
  return [...folders];
}

/** Only compare complete directory names. An empty selection leaves the
 * regular graph scope (active note or sibling notes) in charge. */
export function inGraphFolders(path: string, folders: readonly string[], recursive: boolean): boolean {
  if (!folders.length) return true;
  const slash = path.lastIndexOf('/');
  if (slash < 1 || /(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) return false;
  const parent = path.slice(0, slash);
  return folders.some(folder => parent === folder || (recursive && parent.startsWith(folder + '/')));
}

export function renamedGraphFolders(folders: readonly string[], oldPath: string, newPath: string): string[] {
  const from = vaultPath(oldPath), to = vaultPath(newPath);
  if (!from || !to || from === to) return [...folders];
  return cleanGraphFolders(folders.map(path =>
    path === from || path.startsWith(from + '/') ? to + path.slice(from.length) : path
  ));
}
