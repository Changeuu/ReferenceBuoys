import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph, summarizeGraphFile } from '../src/core/graph';
import { arrange } from '../src/core/graph-layout';
import { GraphMotion } from '../src/core/graph-motion';
import { indexDocument } from '../src/core/parser';

function network() {
  const files = ['A', 'B', 'C', 'D'].map((title, i) => summarizeGraphFile(title + '.md',
    indexDocument('# Topic\n$$x\\tag{1}$$\n@{1} [[#Topic]] [[' + 'ABCD'[(i + 1) % 4] + '#Topic]]')));
  return arrange(buildGraph(files, files[0].path, name => name + '.md', () => true), 'A.md', 1.2);
}

function settle(motion: GraphMotion, fps = 60) {
  let steps = 0;
  while (motion.active && steps++ < 4 * fps) motion.step(1 / fps);
  assert.equal(motion.active, false);
}

test('entry spreads out, then sleeps with the exact deterministic layout at different refresh rates', () => {
  for (const fps of [24, 60, 144]) {
    const layout = network(), motion = new GraphMotion(layout, false);
    const c = layout.clouds[1], before = motion.at(c).r;
    assert.ok(before < c.r);
    motion.step(1 / fps);
    assert.ok(motion.at(c).r > before);
    settle(motion, fps);
    for (const p of [...layout.clouds, ...layout.dots.values()]) {
      const { x, y, r } = motion.at(p);
      assert.deepEqual([x, y, r], [p.x, p.y, p.r]);
    }
  }
});

test('moving a cloud stretches its links, carries its children and releases without changing graph data', () => {
  const layout = network(), motion = new GraphMotion(layout, false);
  settle(motion);
  const a = layout.clouds[0], b = layout.clouds.find(c => c.note.path === 'B.md')!, p = a.points[0];
  motion.grab(a);
  motion.drag(32, 11, false);
  for (let i=0; i<9; i++) motion.step(1/60);
  assert.equal(motion.at(a).x, a.x + 32);
  assert.ok(Math.abs(motion.at(p).x - p.x - 32) < 1e-5);
  assert.ok(Math.hypot(motion.at(b).x - b.x, motion.at(b).y - b.y) > 0.5);
  motion.release();
  motion.step(1/60);
  assert.ok(motion.at(a).x > a.x && motion.at(a).x < a.x + 32);
  settle(motion);
  assert.equal(motion.at(p).x, p.x);
});

test('an extreme drag keeps a small dot inside its parent and comes to rest', () => {
  const layout = network(), motion = new GraphMotion(layout, false);
  settle(motion);
  const p = layout.clouds[0].points[0];
  motion.grab(p); motion.drag(20000, -50000, false);
  for (let i=0; i<120; i++) {
    motion.step(1/60);
    for (const dot of layout.dots.values()) {
      const d = motion.at(dot), c = motion.at(dot.cloud);
      assert.ok(Math.hypot(d.x-c.x, d.y-c.y) + d.r <= c.r + 0.001);
    }
  }
  assert.equal(motion.active, false, 'holding at the rim should not require continuous frames');
  motion.release();
  settle(motion);
});

test('reduced motion supports direct manipulation with no intro or residual animation', () => {
  const layout = network(), motion = new GraphMotion(layout, true);
  const a = layout.clouds[0];
  assert.equal(motion.active, false);
  motion.grab(a); motion.drag(80, 0, true);
  assert.equal(motion.at(a).x, a.x + 80);
  motion.release(true);
  assert.equal(motion.at(a).x, a.x);
  assert.equal(motion.active, false);
});

test('refreshing a running graph picks up the current position instead of replaying the entrance', () => {
  const layout = network(), previous = new GraphMotion(layout, false);
  previous.step(0.04);
  const updated = network(), next = new GraphMotion(updated, false, previous);
  for (const [i,c] of updated.clouds.entries()) {
    assert.equal(next.at(c).x, previous.at(layout.clouds[i]).x);
    assert.equal(next.at(c).y, previous.at(layout.clouds[i]).y);
  }
  settle(next);
});
