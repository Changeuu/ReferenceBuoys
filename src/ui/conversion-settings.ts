import { t } from '../i18n';
import type ReferenceBuoysPlugin from '../main';
import { kindName, type TargetKind } from '../core/model';
import { analyzeSelectedReference, suggestTemplate, PRESET_TEMPLATES, templateError, type ConversionProfile, type DragModifier } from '../core/conversion';

// Translating the built-in name must not change the saved profile.
function profileName(profile: ConversionProfile): string {
  return profile.id === 'default' && profile.name === '通用' ? t('通用', 'General') : profile.name;
}

export function renderConversionSettings(parent: HTMLElement, host: ReferenceBuoysPlugin): void {
  const root = parent.createDiv({ cls: 'reflo-conversion-settings' });
  const save = () => { void host.saveSettings(); };
  const select = (parent: HTMLElement, label: string, options: Array<[string, string]>, value: string) => {
    const el = parent.createEl('select', { attr: { 'aria-label': label } });
    for (const [value, text] of options) el.createEl('option', { text, value });
    el.value = value;
    return el;
  };
  const draw = () => {
    root.empty();
    root.createEl('p', { cls: 'setting-item-description', text: host.isMobile
      ? t('选中一个完整引用，点选区工具中的“转换引用”。也可执行“转换选中的引用”命令，或将它添加到 Obsidian 移动端工具栏。', 'Select a full reference and tap Convert reference. You can also add the Convert selected reference command to the mobile toolbar.')
      : t('拖选一个完整引用，执行“转换选中的引用”。可在 Obsidian 的快捷键设置中绑定按键，也可以使用右键菜单。', 'Select one full reference and run Convert selected reference. You can assign a hotkey or use the context menu.') });
    if (!host.isMobile) {
      const dragRow = root.createDiv({ cls: 'reflo-conversion-row' });
      dragRow.createSpan({ text: t('按住修饰键拖选', 'Drag to convert') });
      const drag = select(dragRow, t('拖选转换修饰键', 'Drag modifier'), [['off', t('关闭', 'Off')], ['Alt', t('Alt（默认）', 'Alt (default)')], ['Control', 'Ctrl']], host.settings.dragConversion);
      drag.addEventListener('change', () => { host.settings.dragConversion = drag.value as DragModifier; save(); });
      root.createEl('p', { cls: 'setting-item-description', text: t('按住修饰键拖选，松开鼠标转换为引用；按住 Ctrl+Alt 拖选内容块下方行首的编号，直接生成目标标记（如 @#fig{1.3}）。两种操作共用当前模板组，关闭拖选会同时关闭。提前松开任一所需修饰键或按 Esc 取消，Ctrl+Z 撤销。公式目标仍使用 \\tag{编号}。', 'Hold the modifier while dragging to convert a reference. Ctrl+Alt+drag a label below an image, table or block to create a target such as @#fig{1.3}. Both use the current profile and turn off together. Release a modifier early or press Esc to cancel. Ctrl+Z undoes the change. Equations still use \\tag{label}.') });
    }

    const profiles = host.settings.conversionProfiles;
    const profile = profiles.find(p => p.id === host.settings.activeConversionProfile) ?? profiles[0];
    const groupRow = root.createDiv({ cls: 'reflo-conversion-row' });
    groupRow.createSpan({ text: t('当前模板组', 'Active profile') });
    const groups = select(groupRow, t('当前模板组', 'Active profile'), profiles.map(p => [p.id, profileName(p) || t('未命名', 'Untitled')]), profile.id);
    groups.addEventListener('change', () => { host.settings.activeConversionProfile = groups.value; save(); draw(); });
    const addGroup = groupRow.createEl('button', { text: t('新建模板组', 'New profile'), attr: { type: 'button' } });
    addGroup.addEventListener('click', () => {
      const profile: ConversionProfile = { id: `group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, name: t('新模板组', 'New profile'), includePresets: true, templates: [] };
      profiles.push(profile); host.settings.activeConversionProfile = profile.id;
      save(); draw(); root.querySelector<HTMLInputElement>('.reflo-profile-name')?.select();
    });
    const nameRow = root.createDiv({ cls: 'reflo-conversion-row' });
    const name = nameRow.createEl('input', { type: 'text', value: profileName(profile), cls: 'reflo-profile-name', attr: { 'aria-label': t('模板组名称', 'Profile name'), placeholder: t('例如：电动力学教材', 'Example: Electrodynamics') } });
    name.addEventListener('input', () => { profile.name = name.value; groups.selectedOptions[0].textContent = name.value || t('未命名', 'Untitled'); });
    name.addEventListener('change', save);
    const removeGroup = nameRow.createEl('button', { text: t('删除此组', 'Delete profile'), attr: { type: 'button' } });
    removeGroup.disabled = profiles.length <= 1;
    removeGroup.addEventListener('click', () => {
      host.settings.conversionProfiles = profiles.filter(p => p.id !== profile.id);
      host.settings.activeConversionProfile = host.settings.conversionProfiles[0].id;
      save(); draw();
    });
    const presetsLabel = root.createEl('label', { cls: 'reflo-conversion-row' });
    const presets = presetsLabel.createEl('input', { type: 'checkbox' }); presets.checked = profile.includePresets;
    presetsLabel.createSpan({ text: t('包含常用预设', 'Include built-in templates') });
    const details = root.createEl('details', { cls: 'reflo-conversion-presets' });
    details.createEl('summary', { text: t('查看预设模板', 'View built-in templates') });
    for (const kind of Object.keys(kindName) as TargetKind[]) {
      details.createEl('p', { text: `${kindName[kind]}${t("：", ": ")}${PRESET_TEMPLATES.filter(t => t.kind === kind).map(t => t.pattern).join(t('、', ', '))}` });
    }

    root.createEl('p', { cls: 'setting-item-description', text: t('{n} 提取编号，可出现多次，但编号必须一致。{*} 忽略变化内容。括号兼容全角和半角；一次只匹配整个选区。', 'Use {n} for the label. Repeated {n} values must match. Use {*} to skip variable text. Both full-width and half-width brackets work. Templates must match the entire selection.') });
    const rows = root.createDiv({ cls: 'reflo-conversion-templates' });
    let refreshSample = () => {};
    profile.templates.forEach((template, i) => {
      const wrap = rows.createDiv();
      const row = wrap.createDiv({ cls: 'reflo-conversion-row' });
      const kind = select(row, t(`模板 ${i + 1} 的类型`, `Type of template ${i + 1}`), Object.entries(kindName), template.kind);
      const pattern = row.createEl('input', { type: 'text', value: template.pattern, cls: 'reflo-template-pattern', attr: { 'aria-label': t(`模板 ${i + 1}`, `Template ${i + 1}`), placeholder: t('例如：方程({n})', 'Example: Equation ({n})') } });
      pattern.setAttribute('autocapitalize', 'off'); pattern.setAttribute('autocorrect', 'off'); pattern.spellcheck = false;
      const remove = row.createEl('button', { text: t('移除', 'Remove'), attr: { type: 'button', 'aria-label': t(`移除模板 ${i + 1}`, `Remove template ${i + 1}`) } });
      const error = wrap.createDiv({ cls: 'reflo-conversion-error', attr: { 'aria-live': 'polite' } });
      const validate = () => {
        const message = templateError(template.pattern);
        error.textContent = message ?? ''; error.hidden = !message;
        pattern.setAttribute('aria-invalid', String(Boolean(message)));
      };
      validate();
      pattern.addEventListener('input', () => { template.pattern = pattern.value; validate(); refreshSample(); });
      pattern.addEventListener('change', save);
      kind.addEventListener('change', () => { template.kind = kind.value as TargetKind; refreshSample(); save(); });
      remove.addEventListener('click', () => { profile.templates.splice(i, 1); save(); draw(); });
    });
    const add = root.createEl('button', { text: t('添加模板', 'Add template'), attr: { type: 'button' } });
    add.addEventListener('click', () => {
      profile.templates.push({ kind: 'equation', pattern: '' }); save(); draw();
      root.querySelector<HTMLInputElement>('.reflo-conversion-templates > :last-child .reflo-template-pattern')?.focus();
    });

    const generator = root.createEl('details', { cls: 'reflo-template-generator' });
    generator.createEl('summary', { text: t('从示例生成模板', 'Generate a template from an example') });
    generator.createEl('p', { cls: 'setting-item-description', text: t('粘贴一处原文并填写实际编号，生成后可继续修改，确认试配结果再添加。', 'Paste one reference and enter its label. You can edit the generated template and check the result before adding it.') });
    const example = generator.createEl('input', { type: 'text', attr: { 'aria-label': t('原始引用示例', 'Original reference'), placeholder: t('公式 [[#^eq-1-1-4|(1.1.4)]]', 'Eq. [[#^eq-1-1-4|(1.1.4)]]') } });
    const generatorRow = generator.createDiv({ cls: 'reflo-conversion-row' });
    const label = generatorRow.createEl('input', { type: 'text', attr: { 'aria-label': t('实际编号', 'Actual label'), placeholder: t('实际编号，例如 1.1.4', 'Label, e.g. 1.1.4') } });
    const generatedKind = select(generatorRow, t('生成模板的类型', 'Type for the generated template'), Object.entries(kindName), 'equation');
    const generate = generatorRow.createEl('button', { text: t('生成模板', 'Generate template'), attr: { type: 'button' } });
    const draft = generator.createEl('input', { type: 'text', attr: { 'aria-label': t('生成的模板', 'Generated template'), placeholder: t('生成后可在这里修改', 'Edit the generated template here') } });
    for (const input of [example, label, draft]) {
      input.setAttribute('autocapitalize', 'off'); input.setAttribute('autocorrect', 'off'); input.spellcheck = false;
    }
    const status = generator.createDiv({ cls: 'reflo-generator-result', attr: { role: 'status', 'aria-live': 'polite' } });
    const accept = generator.createEl('button', { text: t('添加到当前模板组', 'Add to active profile'), attr: { type: 'button' } });
    accept.disabled = true;
    const validateDraft = () => {
      accept.disabled = true;
      const invalid = templateError(draft.value);
      if (invalid) { status.textContent = draft.value ? invalid : ''; return; }
      const trial = analyzeSelectedReference(example.value, { id: '', name: '', includePresets: false,
        templates: [{ pattern: draft.value, kind: generatedKind.value as TargetKind }] });
      const match = trial.matches[0];
      if (trial.matches.length !== 1 || match.label !== label.value.trim()) {
        status.textContent = trial.error ?? t('模板未提取出填写的实际编号，请检查示例和模板。', 'The extracted label differs from the one you entered. Check the example and template.'); return;
      }
      status.textContent = `→ ${match.replacement}`; accept.disabled = false;
    };
    generate.addEventListener('click', () => {
      const suggestion = suggestTemplate(example.value, label.value, generatedKind.value as TargetKind);
      draft.value = suggestion.pattern ?? '';
      validateDraft();
      if (suggestion.error) status.textContent = suggestion.error;
    });
    for (const input of [example, label, draft]) input.addEventListener('input', validateDraft);
    generatedKind.addEventListener('change', validateDraft);
    accept.addEventListener('click', () => {
      validateDraft(); if (accept.disabled) return;
      const pattern = draft.value.trim(), kind = generatedKind.value as TargetKind;
      if (!profile.templates.some(t => t.pattern === pattern && t.kind === kind)) profile.templates.push({ pattern, kind });
      save(); draw();
      const sample = root.querySelector<HTMLInputElement>('.reflo-conversion-test input');
      if (sample) { sample.value = example.value; sample.dispatchEvent(new Event('input')); }
    });

    const test = root.createDiv({ cls: 'reflo-conversion-test' });
    test.createEl('label', { text: t('试配一段引用', 'Test a reference') });
    const sample = test.createEl('input', { type: 'text', value: t('式（1.13a）', 'Eq. (1.13a)'), attr: { 'aria-label': t('试配引用', 'Test reference'), placeholder: t('粘贴原书中的引用文字', 'Paste the original reference') } });
    const output = test.createEl('output', { attr: { 'aria-live': 'polite' } });
    refreshSample = () => {
      const { matches, error } = analyzeSelectedReference(sample.value, profile);
      output.textContent = matches.length === 1 ? `→ ${matches[0].replacement}` : matches.length ? `${t('有多个结果：', 'Multiple matches: ')}${matches.map(m => m.replacement).join(t('、', ', '))}` : error ?? t('未匹配；请检查模板或添加一个自定义模板。', 'No match. Check the template or add a custom one.');
    };
    sample.addEventListener('input', refreshSample);
    presets.addEventListener('change', () => { profile.includePresets = presets.checked; refreshSample(); save(); });
    refreshSample();
  };
  draw();
}
