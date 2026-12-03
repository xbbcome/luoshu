// svf 桥接映射测试：名字消歧、未匹配记录、置信度。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Symbol } from '@luoshu/core';
import { mapEdges } from '../src/index.js';

function sym(usr: string, name: string, mangledName?: string): Symbol {
  return {
    usr,
    name,
    qualifiedName: name,
    kind: 'Function',
    file: '/src/test.c',
    line: 1,
    col: 1,
    endLine: 1,
    endCol: 2,
    linkage: 'external',
    isDefinition: true,
    mangledName,
  };
}

test('mangled 名命中：产出 low 置信度边，调用点为空位置（桥接侧无位置，不伪造）', () => {
  const symbols = {
    'c:@F@caller': sym('c:@F@caller', 'caller', '_Z6callerv'),
    'c:@F@callee': sym('c:@F@callee', 'callee', '_Z6calleev'),
  };
  const res = mapEdges([{ caller: '_Z6callerv', callee: '_Z6calleev' }], symbols);
  assert.equal(res.unresolvedCalls.length, 0);
  assert.equal(res.edges.length, 1);
  assert.equal(res.edges[0].kind, 'indirect-svf');
  assert.equal(res.edges[0].confidence, 'low');
  assert.deepEqual(res.edges[0].callSite, { file: '', line: 0, col: 0 });
  // C-04：指向集为解析到的唯一目标
  assert.deepEqual(res.edges[0].pointsToSet, ['c:@F@callee']);
});

test('名字歧义：不产边，记录 ambiguous-name 未解析点', () => {
  const symbols = {
    'c:@F@caller': sym('c:@F@caller', 'caller', '_Z6callerv'),
    'c:@S@A@F@init': sym('c:@S@A@F@init', 'init', '_ZN1A4initEv'),
    'c:@S@B@F@init': sym('c:@S@B@F@init', 'init', '_ZN1B4initEv'),
  };
  const res = mapEdges([{ caller: '_Z6callerv', callee: 'init' }], symbols);
  assert.equal(res.edges.length, 0);
  assert.equal(res.unresolvedCalls.length, 1);
  assert.equal(res.unresolvedCalls[0].reason, 'ambiguous-name');
  assert.equal(res.unresolvedCalls[0].calleeRaw, '_Z6callerv -> init');
});

test('SVF 侧未匹配目标：记录 svf-unmatched，不静默丢弃', () => {
  const symbols = {
    'c:@F@caller': sym('c:@F@caller', 'caller', '_Z6callerv'),
  };
  const res = mapEdges([{ caller: '_Z6callerv', callee: '_Z7missingv' }], symbols);
  assert.equal(res.edges.length, 0);
  assert.equal(res.unresolvedCalls.length, 1);
  assert.equal(res.unresolvedCalls[0].reason, 'svf-unmatched');
});

test('R-07 噪声过滤：命中前缀的桥接边不物化，计入 filteredNoise 且保留记录', () => {
  const symbols = {
    'c:@F@caller': sym('c:@F@caller', 'caller', '_Z6callerv'),
    'c:@F@tp': sym('c:@F@tp', '__SCT__tp_func_rxrpc_receive', '__SCT__tp_func_rxrpc_receive'),
    'c:@F@trace': sym('c:@F@trace', '__do_trace_rxrpc_receive', '__do_trace_rxrpc_receive'),
  };
  const res = mapEdges(
    [
      { caller: '_Z6callerv', callee: '__SCT__tp_func_rxrpc_receive' },
      { caller: '__do_trace_rxrpc_receive', callee: '_Z6callerv' },
      { caller: '_Z6callerv', callee: '_Z6calleev' },
    ].map((e) => ({ ...e })),
    { ...symbols, 'c:@F@callee': sym('c:@F@callee', 'callee', '_Z6calleev') },
  );
  assert.equal(res.filteredNoise, 2);
  assert.equal(res.edges.length, 1);
  assert.equal(res.edges[0].calleeUsr, 'c:@F@callee');
  assert.equal(res.unresolvedCalls.length, 2);
  assert.ok(res.unresolvedCalls.every((u) => u.reason === 'svf-unmatched'));
  assert.ok(res.unresolvedCalls[0].calleeRaw.includes('__SCT__tp_func_'));
});

