/** Localize plugin chrome only. Syntax, file names, labels and note text are data. */
export type Language = 'auto' | 'zh' | 'en';
let appLocale = '';
let active: Exclude<Language, 'auto'> = 'zh';

export function setLanguage(language: Language, locale = appLocale): void {
  appLocale = locale;
  // getLanguage() is not exposed by Obsidian before 1.8.7. Keep the original
  // language for those installations unless the user explicitly switches.
  active = language === 'auto' ? (!locale || /^zh(?:[-_]|$)/i.test(locale) ? 'zh' : 'en') : language;
}

export function currentLanguage(): 'zh' | 'en' { return active; }
export function t(zh: string, en: string): string { return active === 'zh' ? zh : en; }
