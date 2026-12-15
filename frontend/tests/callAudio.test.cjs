const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const filename = require.resolve("../src/lib/voice/callAudio.ts");
const { outputText } = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  fileName: filename,
});
const compiled = { exports: {} };
new Function("exports", "module", outputText)(compiled.exports, compiled);
const { TurnDetector, toWav } = compiled.exports;
const frame = (value) => new Float32Array(800).fill(value);

test("stays quiet in silence and waits for a sustained interruption during playback", () => {
  const detector = new TurnDetector(16000, 700);
  for (let i = 0; i < 1000; i++) assert.deepEqual(detector.push(frame(0.002), true), {});
  for (let i = 0; i < 3; i++) assert.deepEqual(detector.push(frame(0.03), true), {});
  assert.deepEqual(detector.push(frame(0.03), true), { onset: true });
  const turn = detector.finish();
  assert.ok(turn.length <= 9);
  assert.ok(turn.includes(turn.find(f => f[0] > 0.025)));
  assert.equal(detector.finish(), undefined);
});

test("includes the opening audio and ends a Nepali turn after its longer pause", () => {
  const detector = new TurnDetector(16000, 850);
  detector.push(frame(0.003), false);
  const opening = frame(0.012);
  detector.push(opening, false);
  assert.equal(detector.push(frame(0.03), false).onset, true);
  for (let i = 0; i < 16; i++) assert.equal(detector.push(frame(0), false).turn, undefined);
  assert.ok(detector.push(frame(0), false).turn.includes(opening));
});

test("caps long turns and clears partial speech on reset", () => {
  const detector = new TurnDetector(16000, 700);
  let turn;
  for (let i = 0; i < 901 && !turn; i++) turn = detector.push(frame(0.04), false).turn;
  assert.equal(turn.length, 900);
  detector.push(frame(0.04), false);
  detector.finish();
  assert.equal(detector.push(frame(0.04), false).onset, undefined);
});

test("encodes mono 16 kHz signed PCM", async () => {
  const wave = toWav([new Float32Array([-1, -1, 1, 1])], 32000);
  const view = new DataView(await wave.arrayBuffer());
  assert.equal(wave.type, "audio/wav");
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint32(40, true), 4);
  assert.equal(view.getInt16(44, true), -32768);
  assert.equal(view.getInt16(46, true), 32767);
});
