import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';

async function open(page: Page, full: boolean, large = false, examples: [string, string][] = []) {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(
    async ({ full, large, examples }) => {
      const lab = window.lab,
        { plugin, addFile, openFile } = lab;
      const file = 'Graph/A.md';
      addFile(
        file,
        '# Origin\n\nSee @{B}{2.13} and @{B}{2.13}. See [[B#Polarization]] [[#Missing]] @{2.13}\n\n## Other\n\nMore @{B}{2.13}'
      );
      addFile('Graph/B.md', '# Polarization\n$$ x = y \\tag{2.13} $$\n## Next\n\n@{2.13}');
      addFile('Graph/C.md', '# Third\n\n@{B}{2.13} [[A#Origin]]');
      addFile('Graph/sub/Other.md', '@{B}{2.13}');
      lab.reads = [];
      const vault = plugin.app.vault,
        old = vault.cachedRead;
      vault.cachedRead = async (f: any) => {
        lab.reads.push(f.path);
        return old(f);
      };
      if (large) {
        const names = [
          '静电场',
          '电介质',
          '边值问题',
          '静磁场',
          '矢量分析',
          '电磁波',
          '场与势',
          '磁介质',
          '介质实验',
          '习题集'
        ];
        const sections = ['基本关系', '边界条件', '推导', '例题', '讨论', '适用范围', '小结', '拓展'];
        for (let i = 0; i < names.length; i++) {
          const md = sections
            .slice(0, 3 + (i % 6))
            .map(
              (h, j) =>
                '## ' +
                h +
                '\n' +
                Array.from(
                  { length: 3 + (i % 5) },
                  (_, k) =>
                    '$$ F=x \\tag{' + j + '.' + k + '} $$\n@{' + j + '.' + k + '} @{' + (j ? j - 1 : 0) + '.' + k + '}'
                ).join('\n') +
                '\n[[' +
                names[(i + j + 1) % names.length] +
                '#推导]]\n@{' +
                names[0] +
                '}{' +
                (j % 3) +
                '.2}'
            )
            .join('\n');
          addFile('Graph/' + names[i] + '.md', md);
        }
      }
      for (const [path, source] of examples) addFile(path, source);
      await openFile(examples[0]?.[0] ?? file);
      const ws = plugin.app.workspace;
      const original = ws.getLeavesOfType;
      const target: any = {
        app: plugin.app,
        setViewState: async ({ type, state }: any) => {
          const v = plugin.views.get(type)(target);
          target.view = v;
          lab.graph = v;
          Object.assign(v.contentEl.style, {
            position: 'fixed',
            left: '0',
            top: '0',
            zIndex: '30',
            height: '100vh',
            width: full ? '100vw' : '360px'
          });
          document.body.classList.add('theme-dark');
          document.body.appendChild(v.contentEl);
          await v.setState(state, {});
          await v.onOpen();
        }
      };
      ws.getLeavesOfType = (type: string) => (type.startsWith('reference-buoys-') ? [] : original(type));
      ws.getRightLeaf = () => target;
      ws.getLeaf = () => target;
      ws.revealLeaf = async () => {};
      plugin.commands
        .find((c: any) => c.id === (full ? 'open-reference-graph-tab' : 'open-reference-graph'))
        .callback();
    },
    { full, large, examples }
  );
  await expect(page.locator('.reflo-graph-status')).toContainText('引用');
}
test('direct graph handles missing labels, searches, zooms, extends folder scope on demand, and releases its view', async ({
  page
}, info) => {
  await open(page, false);
  const el = page.locator('.reflo-graph');
  await expect(el).toHaveCount(1);
  expect(await page.evaluate(() => window.lab.reads)).not.toContain('Graph/C.md');
  await expect(el.getByText('2 篇 · 5 处引用')).toBeVisible();
  await el.getByRole('button', { name: '待核对 2' }).click();
  await expect(el.locator('.reflo-graph-row')).toHaveCount(2);
  await el.getByRole('button', { name: '包括同文件夹笔记' }).click();
  await expect(el.getByText('3 篇 · 7 处引用')).toBeVisible();
  expect(await page.evaluate(() => window.lab.reads)).not.toContain('Graph/sub/Other.md');
  if (process.env.RB_SCREENSHOTS) await el.screenshot({ path: info.outputPath('sidebar.png') });
  await el.locator('input[type=search]').fill('2.13');
  await el.locator('.reflo-graph-row').first().click();
  await expect(el.getByRole('button', { name: '被引用 5' })).toBeVisible();
  await el.getByRole('button', { name: '查看全图' }).click();
  await el.getByRole('button', { name: '放大' }).click();
  await expect(el.getByText('128%')).toBeVisible();
  await page.evaluate(() => window.lab.graph.onClose());
  await expect(el).toHaveCount(0);
});
test('folder graph highlights a target and previews the correct note, refreshes when the note changes', async ({
  page
}) => {
  await open(page, true);
  const el = page.locator('.reflo-graph');
  await el.locator('input[type=search]').fill('2.13');
  await el.locator('.reflo-graph-row').first().click();
  await el.getByRole('button', { name: '预览', exact: true }).click();
  await expect(page.locator('.reflo-preview-body mjx-container')).toHaveCount(1);
  await page.evaluate(() => window.lab.modifyFile('Graph/B.md', '# Polarization\nNo equation'));
  await expect(el.getByText('3 篇 · 2 处引用')).toBeVisible();
  await expect(el.getByRole('button', { name: '待核对 6' })).toBeVisible();
});
test('a canvas node is reachable by pointer and the dense graph paints in both themes', async ({ page }, info) => {
  await open(page, true, true);
  const canvas = page.locator('.reflo-graph canvas');
  if (process.env.RB_SCREENSHOTS) await canvas.screenshot({ path: info.outputPath('graph.png') });
  const pt = await page.evaluate(() => {
    const plot = window.lab.graph.plot,
      loc = plot.areas.find((a: any) => a.hit.cloud?.note.path === 'Graph/静电场.md');
    return loc.pos;
  });
  await canvas.click({ position: { x: pt.x, y: pt.y } });
  await expect.poll(() => page.evaluate(() => window.lab.graph.plot.path)).toBe('Graph/静电场.md');
  await page.evaluate(() => {
    document.body.classList.remove('theme-dark');
    window.lab.graph.redraw();
  });
  if (process.env.RB_SCREENSHOTS) await canvas.screenshot({ path: info.outputPath('light.png') });
  await expect
    .poll(() => page.evaluate(() => window.lab.graph.plot.areas.filter((a: any) => a.hit.dot).length))
    .toBeGreaterThan(1);
});

test('bundled dielectric examples let the reader follow 2.13 into both source notes', async ({ page }, info) => {
  const notes: [string, string][] = ['束缚电荷', '均匀极化球'].map((title) => [
    '引用图谱/' + title + '.md',
    readFileSync('examples/引用图谱/' + title + '.md', 'utf8')
  ]);
  await open(page, true, false, notes);
  const el = page.locator('.reflo-graph');
  await expect(el.getByRole('button', { name: '待核对 0' })).toBeVisible();
  if (process.env.RB_SCREENSHOTS) await el.screenshot({ path: info.outputPath('pair.png') });
  await el.locator('input[type=search]').fill('2.13');
  await el.locator('.reflo-graph-row').first().click();
  await expect(el.getByRole('button', { name: '被引用 3' })).toBeVisible();
  await expect(el.locator('.reflo-graph-row')).toHaveCount(3);
  await expect(el.locator('.reflo-graph-detail')).toContainText('电位移');
  await expect(el.locator('.reflo-graph-detail')).toContainText('球内电荷');
  if (process.env.RB_SCREENSHOTS) await el.screenshot({ path: info.outputPath('target.png') });
  await el.getByRole('button', { name: '预览', exact: true }).click();
  await expect(page.locator('.reflo-preview-body mjx-container')).toHaveCount(1);
});
