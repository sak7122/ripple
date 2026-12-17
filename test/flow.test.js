import test from 'node:test';
import assert from 'node:assert/strict';
import { flowOf } from '../src/core/flow.js';

const impact = (key, path, extra = {}) => ({
  key,
  status: 'open',
  code: path && { kind: path.length === 2 ? 'direct' : 'downstream', tech: path.at(-1), path, stage: 'review' },
  ...extra,
});

test('draws callers underneath the component they call, underneath what was dropped', () => {
  const { tree, unlinked } = flowOf([
    impact('OB-3', ['checkoutservice', 'cartservice', 'redis']),
    impact('OB-2', ['cartservice', 'redis']),
    impact('OB-6', ['frontend', 'cartservice', 'redis']),
    impact('OB-1', ['cartservice', 'redis']),
  ]);
  assert.deepEqual(unlinked, []);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].tech, 'redis');
  const [cart] = tree[0].components;
  assert.equal(cart.name, 'cartservice');
  assert.deepEqual(cart.impacts.map((i) => i.key), ['OB-2', 'OB-1']);
  assert.deepEqual(cart.callers.map((c) => [c.name, c.impacts.map((i) => i.key)]), [
    ['checkoutservice', ['OB-3']],
    ['frontend', ['OB-6']],
  ]);
});

test('a component appears even when only its callers have tickets', () => {
  const { tree } = flowOf([impact('OB-3', ['checkoutservice', 'cartservice', 'redis'])]);
  assert.deepEqual(tree[0].components[0].impacts, []);
});

test('tickets matched on words alone are kept apart', () => {
  const { tree, unlinked } = flowOf([impact('OB-9', null)]);
  assert.deepEqual(tree, []);
  assert.deepEqual(unlinked.map((i) => i.key), ['OB-9']);
});

test('dismissed tickets are not drawn', () => {
  const { tree, unlinked } = flowOf([
    impact('OB-2', ['cartservice', 'redis'], { status: 'dismissed' }),
    impact('OB-9', null, { status: 'dismissed' }),
  ]);
  assert.deepEqual([tree, unlinked], [[], []]);
});

test('a resolved ticket is left out of the flow', () => {
  const { tree, unlinked } = flowOf([{ key: 'A-1', status: 'resolved', code: null }]);
  assert.deepEqual(tree, []);
  assert.deepEqual(unlinked, []);
});
