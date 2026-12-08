import { expect, test } from '@playwright/test';

for (const keepActive of [false, true]) test('cancelled cross-note navigation ' + (keepActive ? 'preserves a destination the reader selected' : 'removes only its inactive destination tab'), async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(() => {
    const { plugin, app, cm, replace, addFile } = window.lab;
    replace(0, cm.state.doc.length, '# Source\n\n[[Target#Section|Remote section]]\n');
    cm.dispatch({ selection: { anchor: 0 } });
    addFile('Target.md', '# Target\n\n## Section\n\nDestination content.\n');
    // Deliberately provide no workspace.activeLeaf property. Cancellation must
    // consult the public active-view API, including a manual tab switch.
    const getLeaf = app.workspace.getLeaf.bind(app.workspace);
    app.workspace.getLeaf = (mode?: string | boolean) => {
      const leaf = getLeaf(mode);
      if (mode === 'tab' || mode === true) {
        const openFile = leaf.openFile.bind(leaf);
        leaf.openFile = async (...args: unknown[]) => {
          await openFile(...args);
          window.lab.pendingDestination = leaf;
          await new Promise<void>(resolve => { window.lab.releaseDestination = resolve; });
        };
      }
      return leaf;
    };
    const jump = plugin.jump.bind(plugin);
    window.lab.navigationFinished = false;
    plugin.jump = async (...args: unknown[]) => {
      try { return await jump(...args); }
      finally { window.lab.navigationFinished = true; }
    };
  });
  await page.locator('.cm-hmd-internal-link').filter({ hasText: 'Remote section' }).click();
  await page.waitForFunction(() => typeof window.lab.releaseDestination === 'function');
  expect(await page.evaluate(() => window.lab.leaves.length)).toBe(2);
  await page.evaluate(keepActive => {
    if (keepActive) window.lab.app.workspace.setActiveLeaf(window.lab.pendingDestination);
    window.lab.plugin.onunload();
    window.lab.plugin.unload();
    window.lab.releaseDestination();
  }, keepActive);
  await page.waitForFunction(() => window.lab.navigationFinished);
  expect(await page.evaluate(() => window.lab.leaves.includes(window.lab.pendingDestination))).toBe(keepActive);
  expect(await page.evaluate(() => window.lab.leaves.length)).toBe(keepActive ? 2 : 1);
  expect(await page.evaluate(() => window.lab.cm.state.doc.toString())).toBe('# Source\n\n[[Target#Section|Remote section]]\n');
  expect(await page.evaluate(() => window.lab.app.workspace.getActiveFile().path)).toBe(keepActive ? 'Target.md' : '引用浮标体验.md');
});
