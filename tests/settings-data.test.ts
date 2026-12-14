import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSettings, DEFAULT_SETTINGS } from '../src/core/settings';
import { loadProfiles } from '../src/core/conversion';
import { validReferenceNoteName } from '../src/core/model';

test('missing or malformed persisted envelopes load defaults with independent profile state', () => {
  const inputs: unknown[] = [undefined, null, false, 12, 'settings', [], {}, { settings: null },
    { settings: [] }, { settings: 15 }, { settings: 'bad' }];
  for (const input of inputs) assert.deepEqual(loadSettings(input), DEFAULT_SETTINGS);
  const first = loadSettings(null), second = loadSettings(null);
  first.conversionProfiles[0].templates.push({ kind: 'equation', pattern: '式{n}' });
  assert.deepEqual(second.conversionProfiles[0].templates, []);
  assert.deepEqual(DEFAULT_SETTINGS.conversionProfiles[0].templates, []);
});

test('older saved settings retain manual templates, profile selection, switches and valid values', () => {
  const settings = {
    hoverDelay: 450, previewWidth: 620, showContext: true, headingLinks: false, bodyMathScroll: false,
    suggestions: false, mobileSelectionActions: false, penReadingMode: true, buoySide: 'left',
    dragConversion: 'Control', activeConversionProfile: 'book',
    conversionProfiles: [
      { id: 'general', name: '通用', includePresets: true, templates: [] },
      { id: 'book', name: '电动力学', includePresets: false, templates: [
        { kind: 'equation', pattern: '公式 [[#^eq-{*}|({n})]]' },
        { kind: 'equation', pattern: '（${n}$）' }, { kind: 'figure', pattern: 'Fig. {n}' }
      ] }
    ]
  };
  assert.deepEqual(loadSettings({ settings }), {
    ...settings, language: 'auto', showReadingBookmark: true, graphFolders: [], graphSubfolders: true
  });
  const older = loadSettings({ settings: { showContext: true, activeConversionProfile: 'book', conversionProfiles: settings.conversionProfiles } });
  assert.equal(older.activeConversionProfile, 'book');
  assert.equal(older.showContext, true);
  assert.equal(older.penReadingMode, false);
  assert.equal(older.mobileSelectionActions, true);
  assert.equal(older.showReadingBookmark, true);
  assert.equal(loadSettings({settings:{showReadingBookmark:false}}).showReadingBookmark, false);
  assert.deepEqual(loadSettings(JSON.parse(JSON.stringify({ settings: older })) as unknown), older);
});

test('numeric strings remain compatible while corrupt delays and widths cannot enter runtime settings', () => {
  assert.equal(loadSettings({ settings: { hoverDelay: '450', previewWidth: '620' } }).hoverDelay, 450);
  assert.equal(loadSettings({ settings: { previewWidth: '620' } }).previewWidth, 620);
  assert.equal(loadSettings({ settings: { hoverDelay: -1, previewWidth: 9999 } }).hoverDelay, 100);
  assert.equal(loadSettings({ settings: { hoverDelay: -1, previewWidth: 9999 } }).previewWidth, 760);
  for (const value of [null, true, [], [500], {}, { valueOf: () => 500 }, '', 'bad', NaN, Infinity, -Infinity, 0]) {
    const settings = loadSettings({ settings: { hoverDelay: value, previewWidth: value } });
    assert.equal(settings.hoverDelay, 320);
    assert.equal(settings.previewWidth, 460);
  }
});

test('invalid switches and enums fall back without introducing unknown persisted keys', () => {
  const settings = loadSettings({ settings: {
    showContext: 'yes', suggestions: [], headingLinks: 0, bodyMathScroll: null,
    mobileSelectionActions: {}, penReadingMode: 'true', buoySide: 'center',
    dragConversion: 'Meta', activeConversionProfile: 'deleted', unwanted: { key: true },
    conversionProfiles: [{ id: 'book', name: '书', templates: [] }]
  } });
  assert.equal(settings.showContext, false);
  assert.equal(settings.suggestions, true);
  assert.equal(settings.headingLinks, true);
  assert.equal(settings.bodyMathScroll, true);
  assert.equal(settings.mobileSelectionActions, true);
  assert.equal(settings.penReadingMode, false);
  assert.equal(settings.buoySide, 'right');
  assert.equal(settings.dragConversion, 'Alt');
  assert.equal(settings.activeConversionProfile, 'book');
  assert.equal(Object.hasOwn(settings, 'unwanted'), false);
  assert.equal(loadSettings({ settings: { dragConversion: 'off' } }).dragConversion, 'off');
});

test('mixed malformed profile data keeps valid saved entries and returns fresh typed templates', () => {
  const raw = [
    null, false, 7, 'bad', [], { id: '' }, { id: 4 },
    { id: 'book', name: 2, includePresets: false, templates: [
      null, true, [], 'bad', { pattern: 1, kind: 'equation' }, { pattern: 'x{n}', kind: 'constructor' },
      { pattern: 'x{n}', kind: 'unknown' }, { pattern: '公式 [[#^eq-{*}|({n})]]', kind: 'equation' },
      { pattern: 'Def. {n}', kind: 'definition' }
    ] },
    { id: 'book', name: 'duplicate' }, { id: 'other', templates: 'invalid' }
  ];
  const before = structuredClone(raw), profiles = loadProfiles(raw);
  assert.deepEqual(raw, before);
  assert.deepEqual(profiles, [
    { id: 'book', name: '未命名', includePresets: false, templates: [
      { pattern: '公式 [[#^eq-{*}|({n})]]', kind: 'equation' }, { pattern: 'Def. {n}', kind: 'definition' }
    ] },
    { id: 'other', name: '未命名', includePresets: true, templates: [] }
  ]);
  profiles[0].templates[0].pattern = 'changed';
  assert.deepEqual(raw, before);
  assert.equal(loadProfiles([null, 'bad', { id: '' }])[0].id, 'default');
});

test('filename validation still rejects every ASCII control character and Windows-invalid separator', () => {
  for (const code of [...Array.from({ length: 32 }, (_, index) => index), 127]) {
    assert.equal(validReferenceNoteName('Chapter' + String.fromCharCode(code) + '1'), false, String(code));
  }
  for (const value of '<>:"/\\|?*{}') assert.equal(validReferenceNoteName('Chapter' + value + '1'), false);
  for (const name of ['第二章', 'Chapter 2', '1.1.Gauss', '物理（下）.md', 'Chapter–Two']) {
    assert.equal(validReferenceNoteName(name), true, name);
  }
});
