import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectTurningProfileContact } from '../turn-collision.js';

const lengths = { length: 20, step: 1 };
const component = { component: 'turn-tool-bar', min: [-2, -1, 1], max: [2, 1, 5], rounding: .5 };
const contact = (radius, point, body = component) => inspectTurningProfileContact(
  new Float32Array(21).fill(radius), lengths.length, lengths.step, point, [body],
);

test('车床回转工件相切或仅有轴向端面接触时不触发穿透报警', () => {
  assert.equal(contact(10, [18, 0, -10]), null);
  assert.equal(contact(10, [10, 0, 2]), null);
  assert.equal(contact(10, [17.98, 0, -10]), null);
  const collision = contact(10, [17.9, 0, -10]);
  assert.equal(collision.component, 'turn-tool-bar');
  assert.ok(Math.abs(collision.penetrationMm - .05) < 1e-8);
});

test('压板圆角排除包围盒对角误报，较大交叠仍被发现', () => {
  const clamp = { component: 'turn-tool-clamp', min: [-2, 1, 1], max: [2, 3, 3], rounding: .5 };
  assert.equal(contact(1.55, [0, 0, -10], clamp), null, '包围盒产生的假交叠');
  assert.equal(contact(1.8, [0, 0, -10], clamp).component, 'turn-tool-clamp');
});

test('车刀贴近原毛坯但经过已车细区域时按剩余轮廓通过', () => {
  const profile = new Float32Array(21).fill(10);
  for (let i = 7; i <= 13; i++) profile[i] = 8;
  const point = [16, 0, -10];
  assert.ok(contact(10, point));
  assert.equal(inspectTurningProfileContact(profile, 20, 1, point, [component]), null);
});
