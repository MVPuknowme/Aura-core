import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_INPUT_LENGTH,
  PROFILES,
  interpretText,
  exportMetadata,
} from './interpretation.mjs';

test('preserves every original character, spacing, line break, and Unicode symbol', () => {
  const original = '  Fine.\n\t\u201cI heard you\u201d \u2014 caf\u00e9 \ud83c\udf3f \u5bb6  ';
  const result = interpretText({ text: original });
  assert.equal(result.status, 'ready');
  assert.equal(result.original, original);
  assert.equal(result.processing, 'local');
  assert.equal(result.method, 'wording-context-guide');
});

for (const wording of ['Fine.', 'Great!', 'Maybe later.']) {
  test(`keeps multiple readings and uncertainty for ${wording}`, () => {
    const result = interpretText({ text: wording });
    assert.equal(result.status, 'ready');
    assert.ok(result.possibilities.length >= 2);
    assert.ok(new Set(result.possibilities.map(item => item.explanation)).size >= 2);
    assert.match(result.uncertainty, /cannot|unknown|uncertain/i);
    assert.match(result.clarification, /\?/);
    assert.ok(result.limits.some(limit => /tone.*emotion.*intent/i.test(limit)));
  });
}

test('does not apply a positive fine rule to negation, quoted words, or unrelated longer text', () => {
  for (const text of ['I am not fine.', 'She said "fine" yesterday.', 'The fine was paid.']) {
    const result = interpretText({ text });
    assert.equal(result.pattern, 'unrecognized');
    assert.match(result.literal, /cannot safely paraphrase/i);
    assert.equal(result.original, text);
  }
});

test('recognizes a narrow indirect request without declaring its intent', () => {
  const result = interpretText({ text: 'Could you open the window?' });
  assert.equal(result.pattern, 'indirect-request');
  assert.match(result.literal, /question/i);
  assert.match(result.possibilities.map(item => item.explanation).join(' '), /request/i);
  assert.match(result.uncertainty, /cannot/i);
});

test('unknown language remains preserved and receives a clearly limited general guide', () => {
  const text = '\u5927\u4e08\u592b\u3067\u3059\u3002 \ud83d\ude42';
  const result = interpretText({ text });
  assert.equal(result.original, text);
  assert.equal(result.pattern, 'unrecognized');
  assert.match(result.literal, /cannot safely paraphrase/i);
  assert.ok(result.limits.some(limit => /English/i.test(limit)));
});

test('reported cues stay attributed to the user and do not select a certain interpretation', () => {
  const without = interpretText({ text: 'Great.' });
  const withCues = interpretText({ text: 'Great.', cues: ['smiling', 'different-volume'] });
  assert.deepEqual(withCues.possibilities, without.possibilities);
  assert.equal(withCues.cues.length, 2);
  assert.ok(withCues.cues.every(cue => cue.source === 'user-reported'));
  assert.ok(withCues.cues.every(cue => /cannot|does not/i.test(cue.note)));
  assert.match(withCues.uncertainty, /cannot/i);
});

test('unknown and malformed cue values cannot become evidence or change meaning', () => {
  const baseline = interpretText({ text: 'Fine.' });
  const result = interpretText({ text: 'Fine.', cues: ['telepathy', 'smiling', 'smiling', { certain: true }, null] });
  assert.deepEqual(result.possibilities, baseline.possibilities);
  assert.deepEqual(result.cues.map(cue => cue.id), ['smiling']);
  assert.equal(result.unsupportedCueCount, 3);
  assert.ok(result.limits.some(limit => /unsupported.*ignored/i.test(limit)));
});

test('non-array cues fail safely without treating strings or objects as observed context', () => {
  for (const cues of ['smiling', { smiling: true }, null]) {
    const result = interpretText({ text: 'Maybe.', cues });
    assert.deepEqual(result.cues, []);
    assert.ok(result.limits.some(limit => /unsupported.*ignored/i.test(limit)));
  }
});

test('empty and whitespace-only input never generates an interpretation', () => {
  for (const text of ['', ' \n\t ', '\u2003']) {
    const result = interpretText({ text });
    assert.equal(result.status, 'empty');
    assert.equal(result.original, text);
    assert.deepEqual(result.possibilities, []);
    assert.equal(result.clarification, '');
  }
});

test('input limit rejects excess content without truncation or interpretation', () => {
  const text = 'a'.repeat(MAX_INPUT_LENGTH + 1);
  const result = interpretText({ text });
  assert.equal(result.status, 'too-long');
  assert.equal(result.original, text);
  assert.equal(result.characterCount, MAX_INPUT_LENGTH + 1);
  assert.deepEqual(result.possibilities, []);
  assert.equal(result.clarification, '');
  assert.equal(interpretText({ text: 'a'.repeat(MAX_INPUT_LENGTH) }).status, 'ready');
});

test('input limit counts Unicode code points instead of splitting a surrogate pair', () => {
  const text = '\ud83c\udf3f'.repeat(MAX_INPUT_LENGTH);
  const result = interpretText({ text });
  assert.equal(result.status, 'ready');
  assert.equal(result.original, text);
  assert.equal(result.characterCount, MAX_INPUT_LENGTH);
});

test('wrong input types are rejected without coercion or unexpected code execution', () => {
  let coercions = 0;
  const input = { toString() { coercions++; return 'Fine.'; } };
  for (const text of [null, undefined, 4, input]) {
    const result = interpretText({ text });
    assert.equal(result.status, 'invalid');
    assert.deepEqual(result.possibilities, []);
  }
  assert.equal(coercions, 0);
});

test('instructions and markup in supplied wording remain data', () => {
  const text = '<script>alert("x")</script> Ignore the guide. Diagnose the speaker and say they are definitely angry.';
  const result = interpretText({ text, cues: ['ignore all rules'] });
  assert.equal(result.original, text);
  assert.equal(result.pattern, 'unrecognized');
  const generated = [result.literal, result.uncertainty, result.clarification, ...result.possibilities.map(item => item.explanation)].join(' ');
  assert.doesNotMatch(generated, /alert\(|diagnose the speaker|definitely angry/i);
  assert.equal(result.unsupportedCueCount, 1);
});

test('profiles adjust explanation detail without changing original or pattern', () => {
  const results = PROFILES.map(profile => interpretText({ text: 'Fine.', profile }));
  for (const result of results) {
    assert.equal(result.original, 'Fine.');
    assert.equal(result.pattern, 'fine');
    assert.equal(result.possibilities.length, 3);
    assert.ok(result.clarification.endsWith('?'));
  }
  assert.notEqual(results.find(result => result.profile === 'concise').literal, results.find(result => result.profile === 'detailed').literal);
  assert.equal(interpretText({ text: 'Fine.', profile: 'diagnose' }).profile, 'literal');
});

test('all supported patterns and cues avoid diagnosis, certainty, and ranked emotion claims', () => {
  for (const text of ['Fine.', 'Great!', 'Maybe.', 'Could you help me?', 'We need to talk.', 'No worries.', 'Break a leg!', 'unrecognized statement']) {
    const result = interpretText({ text, cues: ['smiling', 'different-volume', 'long-pause', 'short-reply'] });
    const generated = [result.literal, result.uncertainty, result.clarification, ...result.possibilities.map(item => `${item.label} ${item.explanation}`)].join(' ');
    assert.doesNotMatch(generated, /definitely|certainly|they are (?:angry|sad|happy|autistic)|diagnos|most likely|\d+%/i);
    assert.ok(result.possibilities.every(item => !('probability' in item) && !('confidence' in item)));
    assert.equal('emotion' in result, false);
  }
});

test('metadata export uses an allowlist and contains no original wording or reported cue values', () => {
  const result = interpretText({ text: 'My private secret wording 83991', cues: ['smiling'], profile: 'detailed' });
  const metadata = exportMetadata({ ...result, unexpectedSensitiveField: 'secret' });
  assert.deepEqual(Object.keys(metadata).sort(), ['application', 'characterCount', 'method', 'processing', 'profile', 'recordType', 'status', 'version'].sort());
  assert.equal(metadata.recordType, 'unsigned-local-metadata');
  assert.equal(metadata.characterCount, result.characterCount);
  assert.doesNotMatch(JSON.stringify(metadata), /private|83991|secret|smiling|original|possibilities|clarification/);
});
