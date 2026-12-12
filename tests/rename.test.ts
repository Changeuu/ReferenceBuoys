import test from 'node:test';
import assert from 'node:assert/strict';
import { canSync, editedTarget, labelRange, occurrences, planRevisions, revise, type HeadingResolver, type Rename } from '../src/core/rename';
import { indexDocument } from '../src/core/parser';

const resolver: HeadingResolver = {
  headingPath(link, path) { return link ? link + '.md' : path; },
  navigationTargets(index, key) {
    const segment = key.split('\0')[1].split('#').at(-1);
    const target = index.headings.find(h => h.label === segment);
    return target ? [target] : [];
  }
};
function edit(source: string, original: string, replacement: string): Rename {
  const from = source.indexOf(original);
  const before = indexDocument(source), after = indexDocument(source.replace(original, () => replacement));
  const old = editedTarget(before, { from, to: from + original.length });
  const next = editedTarget(after, { from, to: from + replacement.length });
  assert.ok(old && next);
  return { path: 'book/chapter.md', before, after, old, next };
}

test('manual heading renames preserve aliases, hierarchical paths and paths relative to the source note', () => {
  const change = edit('# Mechanics\n## Energy\n### Kinetic\n[[#Energy|E]]\n[[#Mechanics#Energy#Kinetic]]', 'Energy', 'Energy accounting');
  const local = planRevisions(change, change.path, change.after, resolver);
  assert.deepEqual(local.map(e => e.replacement), ['[[#Energy accounting|E]]', '[[#Mechanics#Energy accounting#Kinetic]]']);
  const other = indexDocument('[[#Energy]] [[other#Energy]] [[book/chapter#Energy|same alias]] [[book/chapter#Energy#Kinetic]]');
  assert.deepEqual(planRevisions(change, 'elsewhere/note.md', other, resolver).map(e => e.replacement),
    ['[[book/chapter#Energy accounting|same alias]]', '[[book/chapter#Energy accounting#Kinetic]]']);
});

test('stale, ambiguous, structural or unsafe edits produce no rename plan', () => {
  for (const [source, before, after] of [
    ['## Intro\n# INTRO\n[[#Intro]]', 'Intro', 'Changed'],
    ['## Intro\n# Conclusion\n[[#Intro]]', 'Intro', 'Conclusion'],
    ['## Intro\n[[#Intro]]', 'Intro', 'A|B'],
    ['## Intro\n[[#Intro]]', 'Intro', 'A#B'],
    ['## Intro\n[[#Intro]]', 'Intro', '## new\n# Title'],
    ['$$a\\tag{1.1}$$ $$b\\tag{1.2}$$ @{1.1}', '1.1', '1.2']
  ]) {
    const change = edit(source, before, after.split('\n')[0]);
    if (after.includes('\n')) {
      change.after = indexDocument(source.replace(before, after)); change.next = change.after.headings[0];
    }
    assert.equal(canSync(change), false);
  }
  const plan = edit('# Intro\n[[#Intro]]', 'Intro', 'Opening');
  assert.equal(planRevisions(plan, plan.path, plan.after, { ...resolver, navigationTargets: () => [] }).length, 0);
});

test('renaming one of two tags on the same line preserves adjacent labels and other kinds', () => {
  const plan = edit('$$a\\tag{1.1} \\\\ b\\tag*{1.1.b}$$\n@{1.1} @{ 1.1.b } @fig{1.1.b} `@{1.1.b}` $@{1.1.b}$', '1.1.b', '1.1.Gauss');
  const token = labelRange(plan.before, plan.old);
  assert.equal(plan.before.source.slice(token?.from, token?.to), '1.1.b');
  const edits = planRevisions(plan, plan.path, plan.after, resolver);
  assert.deepEqual(edits.map(e => e.replacement), ['@{ 1.1.Gauss }']);
  assert.equal(revise(plan.after.source, edits), plan.after.source.replace('@{ 1.1.b }', '@{ 1.1.Gauss }'));
  assert.throws(() => revise('!' + plan.after.source, edits));
  assert.throws(() => revise(plan.after.source, [...edits, ...edits]));
  const sibling = indexDocument('@{1.1.b} @{chapter.md}{1.1.b} @{chapter}{1.1.b} @{other}{1.1.b} [[note|@{chapter}{1.1.b}]]');
  assert.deepEqual(planRevisions(plan, 'book/next.md', sibling, resolver).map(e => e.replacement),
    ['@{chapter.md}{1.1.Gauss}', '@{chapter}{1.1.Gauss}']);
  assert.equal(planRevisions(plan, 'elsewhere/next.md', sibling, resolver).length, 0);
});

test('numbered content renames never change definition markers, heading text or code examples', () => {
  const plan = edit('![x](image.png)\n@#fig{3.2}\n## @fig{3.2}\n@fig{3.2} @{图 3.2} @tab{3.2}\n```\n@fig{3.2}\n```', '3.2', '3.2a');
  assert.deepEqual(planRevisions(plan, plan.path, plan.after, resolver).map(e => e.replacement), ['@fig{3.2a}', '@{图 3.2a}']);
  assert.equal(occurrences(plan.after, plan.next).length, 1);
});

test('a formula label cannot inject syntax into a Markdown table or hide other citations', () => {
  const sibling = indexDocument('| First | Second |\n| --- | --- |\n| @{chapter}{A} | @{chapter}{A} |');
  for (const name of ['A|B', 'A$B', 'A%%B', 'A[B]', 'A`B', 'A<B>']) {
    const plan = edit('$$ x \\tag{A} $$', 'A', name);
    assert.equal(canSync(plan), false, name);
    assert.deepEqual(planRevisions(plan, 'book/other.md', sibling, resolver), []);
  }
});
