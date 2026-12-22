import assert from 'node:assert/strict';
import test from 'node:test';
import { createExtractionUsage } from '../lib/extraction-usage.js';

test('idle usage history is bounded, active calls survive and repeated completions are harmless', () => {
	const usage = createExtractionUsage();
	const finish = usage.begin('running');
	for(let i=0;i<1030;i++)usage.begin('s'+i)();
	assert.equal(usage.snapshot('s0').calls,0);
	assert.equal(usage.snapshot('s1029').calls,1);
	assert.equal(usage.snapshot('running').inFlight,1);
	finish({inputTokens:12,outputTokens:1,cacheReadTokens:0});
	finish({inputTokens:45,outputTokens:2,cacheReadTokens:10});
	assert.equal(usage.snapshot('running').inputTokens,12);
	assert.equal(usage.snapshot('running').inFlight,undefined);
});

test('out-of-order completions keep in-flight counts separate and only pair known cache reads with input', () => {
	const usage = createExtractionUsage();
	const one = usage.begin('a'), two = usage.begin('a'), three = usage.begin('a');
	const other = usage.begin('b');
	assert.equal(usage.snapshot('a').inFlight, 3);
	assert.equal(usage.snapshot('a').incomplete, false);
	two({ inputTokens: 80, cacheReadTokens: 20, cacheWriteTokens: 100, outputTokens: 30, reasoningTokens: 10, totalTokens: 230 });
	one({ inputTokens: 200, outputTokens: 2, totalTokens: 502 });
	assert.deepEqual(usage.snapshot('a'), { calls: 3, inFlight: 1, inputTokens: 700, cacheReadTokens: 20,
		hitRate: .1, outputTokens: 32, incomplete: true });
	three({ inputTokens: 50, outputTokens: 10, totalTokens: 60 });
	assert.deepEqual(usage.snapshot('a'), { calls: 3, inputTokens: 750, cacheReadTokens: 20,
		hitRate: .08, outputTokens: 42, incomplete: true });
	other({ inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 });
	assert.deepEqual(usage.snapshot('b'), { calls: 1, inputTokens: 0, cacheReadTokens: 0,
		hitRate: null, outputTokens: 0, incomplete: false });
	assert.equal(usage.snapshot('unseen').calls, 0);
});

test('contradictory, unsafe or null inputs preserve independent output without polluting the rate', () => {
	const usage = createExtractionUsage();
	const sample = { inputTokens: 20, cacheReadTokens: 10, cacheWriteTokens: 5, outputTokens: 5, totalTokens: 40 };
	for (const fields of [
		{ totalTokens: 39 }, { totalTokens: 41 }, { totalTokens: null }, { inputTokens: null },
		{ cacheReadTokens: null }, { cacheWriteTokens: -1 }, { inputTokens: Number.MAX_SAFE_INTEGER },
		{ inputTokens: .25 }, { cacheReadTokens: '10' }, { cacheWriteTokens: undefined, totalTokens: 34 },
	]) {
		usage.begin('test')({ ...sample, ...fields });
	}
	assert.deepEqual(usage.snapshot('test'), { calls: 10, inputTokens: null, cacheReadTokens: null,
		hitRate: null, outputTokens: 50, incomplete: true });
	usage.begin('test')(sample);
	assert.deepEqual(usage.snapshot('test'), { calls: 11, inputTokens: 35, cacheReadTokens: 10,
		hitRate: 10 / 35, outputTokens: 55, incomplete: true });
});

test('unknown output and absent cache reporting keep available values and never imply a zero rate', () => {
	const usage = createExtractionUsage();
	usage.begin('test')();
	usage.begin('test')({ inputTokens: 20, outputTokens: null });
	assert.deepEqual(usage.snapshot('test'), { calls: 2, inputTokens: 20, cacheReadTokens: null,
		hitRate: null, outputTokens: null, incomplete: true });
	usage.begin('test')({ inputTokens: 10, cacheReadTokens: 0, outputTokens: 0 });
	assert.equal(usage.snapshot('test').hitRate, 0);
});
