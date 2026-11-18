import test from 'node:test';
import assert from 'node:assert/strict';
import { mockMinutes, parseCard } from '../src/model.ts';

test('结构不合规：旧两段 JSON 不收，没步骤时流程图为空', () => {
  assert.equal(parseCard('{"summary":"甲","carry":"乙"}'), null);
  assert.equal(parseCard('{"summary":"","carry":""}'), null);
  const noSteps = parseCard(mockMinutes('今天写了一点日记，没有先后步骤。'));
  assert.ok(noSteps);
  assert.equal(noSteps!.flow, '');
  const withSteps = parseCard(mockMinutes('先读原稿，然后归纳，最后落卡。'));
  assert.ok(withSteps);
  assert.match(withSteps!.topics![0].flow?.[0] ?? '', /先读原稿/);
});

test('模拟档的纪要式整理：一段一个主题，有先后才有流程，明天继续的算还要做', () => {
  const card = parseCard(mockMinutes('先读原稿，然后归纳，最后落卡。明天继续核对。'));
  assert.ok(card?.topics?.length);
  assert.deepEqual(card!.topics![0].flow, ['先读原稿', '然后归纳', '最后落卡']);
  assert.deepEqual(card!.todos, ['明天继续核对']);
});
