import { expect, test } from '@playwright/test';

for (const mode of ['legacy', 'declarative'] as const) {
  test(`language changes refresh visible references without editing the note (${mode})`, async ({ page }) => {
    await page.goto(mode === 'legacy' ? '/?api=1.8.0' : '/?api=1.13.0');
    await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
    const source = await page.evaluate(() => window.lab.cm.state.doc.toString());
    await page.evaluate(api => window.lab.showSettings(api), mode);
    const select = page.locator('.test-modal .setting-item').filter({ hasText: /界面语言|Language/ }).locator('select');
    await select.selectOption('en');
    await expect(page.getByRole('button', { name: 'New profile', exact: true })).toBeVisible();
    await expect(page.locator('.cm-content .reflo-equation').first()).toHaveText('(Eq. 1.13a)');
    await expect(page.getByRole('combobox', { name: 'Active profile' })).toHaveValue('default');
    expect(await page.evaluate(() => (window as any).savedData.settings.language)).toBe('en');
    await select.selectOption('auto');
    await expect(page.locator('.cm-content .reflo-equation').first()).toHaveText('（式 1.13a）');
    expect(await page.evaluate(() => window.lab.cm.state.doc.toString())).toBe(source);
  });
}
