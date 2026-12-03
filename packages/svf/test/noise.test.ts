// R-07 噪声前缀单测：命中/不命中/内部链接后缀。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isNoiseSymbol, NOISE_PREFIXES } from '../src/noise.js';

test('噪声前缀：tracepoint/static-call/编译器生成符号命中', () => {
  for (const name of [
    '__SCT__tp_func_rxrpc_receive',
    '__do_trace_rxrpc_receive',
    'trace_rxrpc_skb',
    'traceiter_rxrpc_receive',
    '__probestub_rxrpc_receive',
    'perf_trace_rxrpc_skb',
    '__check_mul_overflow',
    '__compiletime_assert_123',
    '__UNIQUE_ID___addressable_x',
    'trace_rxrpc_receive.c.1',
  ]) {
    assert.equal(isNoiseSymbol(name), true, name);
  }
});

test('噪声前缀：普通业务函数与空名不命中', () => {
  for (const name of ['rxrpc_receive', 'main', 'rxrpc_notify_end_tx', 'rxperf_notify_end_reply_tx', '']) {
    assert.equal(isNoiseSymbol(name), false, name);
  }
});

test('噪声规则清单非空且每项无正则元字符', () => {
  assert.ok(NOISE_PREFIXES.length >= 8);
  for (const p of NOISE_PREFIXES) assert.ok(p.length > 0 && /^[A-Za-z0-9_]+$/.test(p), p);
});
