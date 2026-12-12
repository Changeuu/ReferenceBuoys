import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildGraph, graphDestination, summarizeGraphFile, type GraphFile } from '../src/core/graph';
import { arrange } from '../src/core/graph-layout';
import { headingKey } from '../src/core/headings';
import { indexDocument } from '../src/core/parser';
import { orderedOverlaps } from '../src/core/ranges';

const file = (path: string, text: string) => summarizeGraphFile(path, indexDocument(text));
const local = (...files: GraphFile[]) => buildGraph(files, files[0].path, name => name + '.md', () => false);
const equation = (tag: string) => '$$x\\tag{' + tag + '}$$';

test('independent exclusion cursors match half-open intervals on unsorted, nested and unclosed ranges', () => {
  const spans = Object.freeze([
    { from: 24, to: 27 }, { from: 2, to: 5 }, { from: 18, to: 26 }, { from: 39, to: 1000 },
    { from: 11, to: 17 }, { from: 10, to: 17 }, { from: 10, to: 12 }, { from: 13, to: 14 }
  ]);
  const original = structuredClone(spans);
  for (const ranges of [spans, [...spans].sort((a, b) => a.from - b.from), []]) {
    const blocked = orderedOverlaps(ranges);
    for (let from = 0; from <= 1001; from++) for (const width of [1, 20, 2]) {
      const to = from + width;
      assert.equal(blocked(from, to), ranges.some(r => r.from < to && r.to > from), 'range ' + from + '..' + to);
    }
  }
  assert.deepEqual(spans, original);
  const again = orderedOverlaps(spans);
  assert.equal(again(1, 2), false);
  assert.equal(again(2, 5), true);
  assert.equal(again(5, 10), false);
  assert.equal(again(17, 18), false);
  assert.equal(again(27, 39), false);
});

test('mixed math, comments, code and an unfinished display exclude all kinds of links without hiding earlier tags', () => {
  const raw = [
    '# Chapter', '$$ @{}, [[Ghost]], [[#No]], @{math} $$', '$x\\tag{inline}$',
    '$$', '    a&=b\\tag*{1.b}', '    $$', '%% @{comment} [[#No]] %%',
    '@{1.b} [[#Chapter]] [[Chapter]]', '$$', '    x=1', '`@{literal}`',
    '## Hidden', '[[#Hidden]] [[Another]] @{hidden}', '```', '[[more]]', '```'
  ].join('\r\n');
  const index = indexDocument(raw);
  assert.deepEqual(index.headings.map(r => r.label), ['Chapter']);
  assert.deepEqual(index.targets.map(r => r.label), ['inline', '1.b']);
  for (const item of index.targets) {
    assert.ok(item.labelRange);
    assert.equal(raw.slice(item.labelRange.from, item.labelRange.to), item.label);
    assert.equal(item.heading, 'Chapter');
  }
  assert.deepEqual(index.references.map(r => r.label), ['1.b']);
  assert.deepEqual(index.headingLinks.map(r => r.label), ['Chapter']);
  const summary = summarizeGraphFile('here.md', index);
  assert.deepEqual(summary.citations.map(c => c.raw), ['@{1.b}', '[[#Chapter]]', '[[Chapter]]']);
  assert.ok(summary.citations.every(c => c.line === 7 && raw.slice(c.from, c.to) === c.raw));
});

test('graph excludes literal, escaped, embedded and block links, but accepts even runs of backslashes', () => {
  const line = (n: number) => ['[[Note]]', '[[Note#Cell|Alias]]', '@{1.b}'].map(token => '\\'.repeat(n) + token).join(' ');
  const raw = [
    '---', 'a: [[Ignored]]', '---', '    [[Indented]]',
    '<!-- [[Comment]] --> `[[Code]]` %% [[Comment]] %%', '![[Figure]] ![[Note#Cell]] [[#^block]] [[Note#^block]]',
    line(1), line(2), line(3), line(4)
  ].join('\n');
  const summary = file('book/Here.md', raw);
  assert.deepEqual(summary.citations.map(r => r.line), [7, 7, 7, 9, 9, 9]);
  assert.deepEqual(summary.citations.map(r => r.kind), ['note', 'heading', 'equation', 'note', 'heading', 'equation']);
  assert.equal(summary.citations[1].raw, '[[Note#Cell|Alias]]');
});

test('heading stacks close at the next equal or shallower heading and keep nested Setext sections intact', () => {
  const raw = 'Intro\r\n=====\r\nText\r\n### Deep\r\n#### Child\r\nS\r\n---\r\n## Repeat\r\n# Last\r\nTail';
  const sections = indexDocument(raw).headings;
  assert.deepEqual(sections.map(r => r.level), [1, 3, 4, 2, 2, 1]);
  assert.deepEqual(sections.map(r => r.to), [
    raw.indexOf('# Last'), raw.indexOf('S\r\n---'), raw.indexOf('S\r\n---'),
    raw.indexOf('## Repeat'), raw.indexOf('# Last'), raw.length
  ]);
  assert.ok(sections.every(h => raw.slice(h.from, h.to).trimEnd() === h.markdown));
});

test('summaries retain compact snippets and locations, without TeX bodies or Markdown source documents', () => {
  const raw = '# H\n$$' + 'longtex'.repeat(1000) + '\\tag{A}$$\n' + 'left '.repeat(100) + '@{A}' + ' right'.repeat(100);
  const summary = file('a.md', raw);
  assert.ok(!JSON.stringify(summary).includes('longtex'));
  assert.ok(summary.citations[0].excerpt.length <= 182);
  assert.match(summary.citations[0].excerpt, /@\{A\}/);
  assert.equal(summary.citations[0].line, 2);
  assert.equal(summary.citations[0].from, raw.indexOf('@{A}'));
  assert.equal(summary.targets[0].line, 1);
});

test('graph connects citation sections to actual targets, collapses repeated edges and never infers derivation order', () => {
  const chapter = file('book/B.md', [
    '@{1}', '# Theory', equation('1'), equation('2'), equation('unused'),
    '![[picture.png]]', '@#fig{1} Caption', '## Proof', '@{1} and @{2}.', '@{1} and @fig{1}', '## Consequences', '@{1}'
  ].join('\n'));
  const graph = local(chapter, file('unconnected.md', '# Unused'));
  assert.deepEqual(graph.issues, []);
  assert.equal(graph.notes.length, 1);
  assert.equal(graph.edges.length, 5);
  assert.equal(graph.edges[0].source, graph.notes[0].root);
  assert.ok(graph.edges.every(e => e.source.kind === 'heading' || e.source.kind === 'note'));
  assert.ok(!graph.nodes.some(n => n.label === 'unused'));
  const first = graph.nodes.find(n => n.kind === 'equation' && n.label === '1')!;
  assert.equal(first.parent?.label, 'Theory');
  assert.equal(first.incoming.length, 3);
  assert.deepEqual(first.incoming.find(e => e.source.label === 'Proof')?.hits.map(r => r.line), [8, 9]);
  assert.equal(graph.nodes.find(n => n.kind === 'figure')?.incoming[0].source.label, 'Proof');
  assert.ok(graph.edges.every(e => e.source.outgoing.includes(e) && e.target.incoming.includes(e)));
});

test('numbered links never consult the native resolver or cross folders, while native headings and plain notes can', () => {
  const here = file('B/Third.md', ['# Here', equation('1'), '@{1} @{Second.md}{1} @fig{Second}{1}',
    '[[#Here]] [[Other/Second#Heading]] [[Other/Second|whole note]]'].join('\n'));
  const sibling = file('B/Second.md', [equation('1'), '![[f.png]]', '@#fig{1}'].join('\n'));
  const other = file('Other/Second.md', '# Heading\n' + equation('1'));
  const resolver = (name: string, context: string) => {
    assert.equal(name, 'Other/Second');
    assert.equal(context, here.path);
    return other.path;
  };
  assert.deepEqual(here.citations.map(r => graphDestination(here.path, r, resolver)), [
    here.path, sibling.path, sibling.path, here.path, other.path, other.path
  ]);
  const graph = buildGraph([here, sibling, other], here.path, resolver, () => false);
  assert.equal(graph.issues.length, 0);
  assert.deepEqual(graph.edges.map(e => [e.target.note.path, e.target.kind]), [
    [here.path, 'equation'], [sibling.path, 'equation'], [sibling.path, 'figure'],
    [here.path, 'heading'], [other.path, 'heading'], [other.path, 'note']
  ]);
});

test('unresolved, ambiguous, duplicate and invalid markers are distinct from unfetched notes and attachments', () => {
  const source = ['# Sources', equation('A'), equation('A'), 'See @{A} @{B}', '@#fig{bad}',
    '[[Missing]] [[Deferred#Heading]] @{Deferred}{A} [[photo.png]]'].join('\n');
  const graph = buildGraph([file('here.md', source)], 'here.md', name => name + '.md', p => p === 'Deferred.md');
  assert.deepEqual([...graph.unchecked], ['Deferred.md']);
  assert.deepEqual(graph.issues.map(r => r.kind).sort(), ['ambiguous', 'duplicate', 'duplicate', 'invalid', 'missing', 'missing']);
  assert.deepEqual(graph.issues.filter(r => r.kind === 'duplicate').map(r => r.line), [1, 2]);
  assert.equal(graph.issues.find(r => r.kind === 'invalid')?.raw, '@#fig{bad}');
  assert.equal(graph.issues.find(r => r.kind === 'ambiguous')?.raw, '@{A}');
  assert.equal(graph.edges.length, 0);
  assert.ok(graph.issues.every(i => graph.nodes.includes(i.source)));
});

test('duplicate labels in the same align block have separate node identities without a fabricated target', () => {
  const chapter = file('same.md', '$$\na\\tag{2.13}\\\\\nb\\tag{2.13}\n$$\n@{2.13}');
  const graph = local(chapter);
  assert.deepEqual(graph.issues.filter(i => i.kind === 'duplicate').map(i => i.line), [1, 2]);
  assert.equal(graph.edges.length, 0);
  assert.equal(new Set(graph.nodes.map(n => n.id)).size, graph.nodes.length);
});

test('hierarchical heading resolution is cached, plain duplicate headings stay ambiguous and bad parents do not match', () => {
  const source = '# First\n## Gauss\n# Second\n## Gauss\n# Reading\n[[#Gauss]] [[#Second#Gauss]] [[#Second#Gauss]] [[#Missing#Gauss]]';
  const chapter = file('physics.md', source);
  const calls: string[] = [];
  const graph = buildGraph([chapter], chapter.path, () => undefined, () => false, (f, key) => {
    assert.equal(f, chapter);
    calls.push(key);
    if (key === headingKey('Second#Gauss')) return source.lastIndexOf('## Gauss');
    if (key === headingKey('Gauss')) return source.indexOf('## Gauss');
  });
  assert.equal(calls.length, 3);
  assert.equal(graph.edges[0].target.line, 3);
  assert.equal(graph.edges[0].hits.length, 2);
  assert.deepEqual(graph.issues.map(i => i.kind), ['ambiguous', 'missing']);
});

test('the empty current note stays available while idle neighbors are omitted', () => {
  const graph = local(file('empty.md', ''), file('other.md', '# Nothing to cite'));
  assert.equal(graph.notes.length, 1);
  assert.deepEqual(graph.nodes, [graph.notes[0].root]);
  const layout = arrange(graph, 'empty.md', .55);
  assert.equal(layout.paths.length, 0);
  assert.equal(layout.dots.size, 1);
});

test('a compact network is stable across repeated layouts and every strand retains its original source and target', () => {
  const chapters = Array.from({ length: 8 }, (_, i) => file('N' + i + '.md',
    '# Energy\n' + equation('1') + '\n@{1} @{N' + ((i + 1) % 8) + '}{1} [[N' + ((i + 2) % 8) + '#Energy]]'));
  const graph = local(...chapters);
  for (const aspect of [.45, 1.75]) {
    const layout = arrange(graph, 'N3.md', aspect), second = arrange(graph, 'N3.md', aspect);
    assert.equal(layout.clouds[0].note.path, 'N3.md');
    assert.equal(layout.clouds.length, 8);
    assert.equal(layout.dots.size, graph.nodes.length);
    assert.equal(layout.paths.length, graph.edges.length);
    for (const { a, b, edge, score } of layout.paths) {
      assert.equal(a.node, edge.source); assert.equal(b.node, edge.target);
      assert.ok(Number.isFinite(score));
    }
    for (const [node, dot] of layout.dots) {
      assert.ok(Number.isFinite(dot.x + dot.y + dot.r) && dot.r > 0);
      const other = second.dots.get(node)!;
      assert.deepEqual([dot.x, dot.y, dot.rank], [other.x, other.y, other.rank]);
      assert.equal(dot.cloud.note, node.note);
    }
  }
});

test('large notes keep every linked label and position each dot inside its containing chapter', () => {
  for (const count of [25, 180, 350]) {
    const chapter = file('main.md', Array.from({ length: count }, (_, i) => equation(String(i)) + '\n@{' + i + '}').join('\n'));
    const graph = local(chapter);
    const layout = arrange(graph, chapter.path, 1.6);
    const cloud = layout.clouds[0];
    assert.equal(cloud.points.length, count + 1);
    assert.equal(layout.paths.length, count);
    assert.ok(cloud.points.every(dot => Math.hypot(dot.x - cloud.x, dot.y - cloud.y) + dot.r <= cloud.r + 1e-6),
      'all dots fit in the cloud with ' + count + ' linked equations');
  }
});
