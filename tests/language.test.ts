import test from 'node:test';
import assert from 'node:assert/strict';
import { currentLanguage, setLanguage, t } from '../src/i18n';
import { loadSettings } from '../src/core/settings';
import { displayName, displayReference, referenceSource } from '../src/core/model';
import { indexDocument } from '../src/core/parser';
import { contextMarkdown } from '../src/core/context';
import { analyzeSelectedReference, templateError } from '../src/core/conversion';

test('the language setting accepts explicit choices and follows the app locale by default', () => {
  assert.equal(loadSettings({ settings: { language: 'en' } }).language, 'en');
  assert.equal(loadSettings({ settings: { language: 'zh' } }).language, 'zh');
  for (const language of [null, [], 'English', 0, true, 'auto', undefined]) {
    assert.equal(loadSettings({ settings: { language } }).language, 'auto');
  }
  for (const locale of ['zh', 'zh-cn', 'zh-TW', 'zh_Hant', '']) {
    setLanguage('auto', locale);
    assert.equal(currentLanguage(), 'zh');
  }
  setLanguage('auto', 'fr');
  assert.equal(currentLanguage(), 'en');
  setLanguage('zh');
  assert.equal(t('正文', 'Body'), '正文');
  setLanguage('auto');
  assert.equal(currentLanguage(), 'en');
  setLanguage('auto', '');
});

test('changing the UI language preserves Markdown, IDs, file names and template recognition', () => {
  const source = '见 @{1.1.Gauss} @fig{Chapter 2}{1.13a} @def{2} @thm{3}';
  const index = indexDocument(source);
  const range = { from: 0, to: source.length };
  const before = index.references.map(referenceSource);
  const profile = loadSettings(undefined).conversionProfiles[0];
  setLanguage('en');
  try {
    assert.equal(contextMarkdown(index, range), '见 (Eq. 1.1.Gauss) (Fig. 1.13a) (Def. 2) (Theorem 3)');
    assert.equal(displayName({ kind: 'heading', label: '正文' }), '正文');
    assert.equal(displayReference({ kind: 'table', label: '2', definition: true }), 'Table 2');
    assert.equal(displayReference({ kind: 'addon', label: '3' }), '(Note 3)');
    assert.equal(analyzeSelectedReference('式（1.13a）', profile).matches[0]?.replacement, '@{1.13a}');
    assert.match(templateError('')!, /Enter a template/);
    assert.deepEqual(index.references.map(referenceSource), before);
    assert.equal(index.source, source);
  } finally { setLanguage('auto', 'zh'); }
  assert.equal(contextMarkdown(index, range), '见 （式 1.1.Gauss） （图 1.13a） （定义 2） （定理 3）');
});
