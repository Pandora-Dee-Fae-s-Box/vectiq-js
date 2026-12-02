import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { setup, ALICE } from "./fake.js";
import { QuantumCircuit, simulate, fromQasm, angleText } from "../src/modules/market/quantum/microqiskit.js";
import * as qtext from "../src/modules/market/quantum/qtext.js";
import { Runner, SnippetError } from "../src/modules/market/quantum/safepy.js";
import { card, blochVectors } from "../src/modules/market/quantum/render.js";

const MODULE = fileURLToPath(new URL("../src/modules/market/quantum/index.js", import.meta.url));

async function started(yaml = "") {
  const t = setup("modules:\n  quantum: true\n" + yaml);
  t.bot.registry.push({ name: "quantum", label: "Quantum", group: "Education", help: "Quantum circuits", default: false, provides: "", ported: true, file: MODULE });
  await t.bot.applySettings();
  return t;
}

const bell = () => {
  const qc = new QuantumCircuit(2, 2);
  qc.h(0);
  qc.cx(0, 1);
  qc.measure(0, 0);
  qc.measure(1, 1);
  return qc;
};

test("microqiskit: a Bell state has only 00 and 11, and a seed repeats", () => {
  const qc = bell();
  const counts = simulate(qc, 200, "counts", 7);
  assert.deepEqual([...counts.keys()], ["00", "11"]);
  assert.equal([...counts.values()].reduce((a, b) => a + b, 0), 200);
  assert.deepEqual([...simulate(qc, 200, "counts", 7)], [...counts]);
  const probs = simulate(qc, 1024, "probabilities");
  assert.equal(probs.get("00"), 0.5);
  assert.equal(probs.get("11"), 0.5);
  const state = simulate(qc, 1024, "statevector");
  assert.equal(state.length, 4);
  assert.ok(Math.abs(state[0][0] - Math.SQRT1_2) < 1e-9);
  assert.match(qc.qasm(), /h q\[0\];/);
  assert.match(qc.qasm(), /c\[1\] = measure q\[1\];/);
  assert.match(qc.draw(), /q0 \|0⟩/);
  assert.match(qc.draw(), /●[\s\S]*\(\+\)/);
});

test("qtext: Q text and the console build the same circuits", () => {
  const qc = qtext.fromText("H-X#0-M\nI-X#1-M");
  assert.equal(qc.num_qubits, 2);
  assert.deepEqual(qc.data.map((o) => o[0]), ["h", "cx", "measure", "measure"]);
  assert.match(qtext.toText(qc), /H-X#0-M/);
  assert.match(qtext.toPython(qc), /qc = QuantumCircuit\(2, 2\)/);
  assert.equal(qtext.fmtAngle(Math.PI / 2), "pi/2");
  assert.equal(angleText(-Math.PI), "-pi");

  const [ops, n] = qtext.applyConsole([], 1, "h 0\ncx 0 1\nrz pi/2 1\nmeasure");
  const built = qtext.build(ops, n);
  assert.equal(n, 2);
  assert.deepEqual(built.data.map((o) => o[0]), ["h", "cx", "rz", "measure", "measure"]);
  assert.ok(qtext.looksLikeConsole("h 0; cx 0 1"));
  assert.throws(() => qtext.applyConsole([], 1, "h"), /say which qubit/);
  assert.throws(() => qtext.fromText("H-BAD"), /I do not know the gate/);
});

test("micro QASM: OpenQASM 3 and 2 style input, angles included", () => {
  const qc = fromQasm('OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[1] c;\nh q[0];\nrz(pi/2) q[1];\ncx q[0], q[1];\nc[0] = measure q[0];');
  assert.equal(qc.num_qubits, 2);
  assert.equal(qc.num_clbits, 1);
  assert.deepEqual(qc.data[1], ["rz", Math.PI / 2, 1]);
  assert.throws(() => fromQasm("gate foo q { }"), /does not support/);
  assert.throws(() => fromQasm("h q[0];"), /there is no qubit called q/);
});

test("safepy: runs MicroQiskit snippets but nothing else", () => {
  const run = new Runner({ maxQubits: 6, maxGates: 50 }).run(`
from microqiskit import QuantumCircuit, simulate
from math import pi
qc = QuantumCircuit(2, 2)
qc.h(0)
qc.cx(0, 1)
qc.measure_all()
print(simulate(qc, 100, 'counts', 3))
`);
  assert.equal(run.circuit().num_qubits, 2);
  assert.match(run.printed(), /^\{'00': \d+, '11': \d+\}\n$/);
  assert.throws(() => new Runner().run("import os"), /Only microqiskit and math/);
  assert.throws(() => new Runner().run("while True:\n  pass"), /While isn't supported/);
  assert.throws(() => new Runner().run("qc = QuantumCircuit(30)"), /too many/);
  assert.throws(() => new Runner().run("for i in range(3000):\n  x = 1"), /2000 turns/);

  const loops = new Runner().run("qc = QuantumCircuit(3)\nfor i in range(3):\n    qc.x(i)\nprint(qc.num_qubits)\n");
  assert.equal(loops.circuit().data.length, 3);
  assert.equal(loops.printed(), "3\n");

  const t = new Runner().run("qc = QuantumCircuit(1, 1)\nqc.ry(pi, 0)\nqc.measure(0, 0)\nprint(simulate(qc, 20, 'counts'))\n");
  assert.match(t.printed(), /\{'1': 20\}/);
});

test("quantum: help, a code block in text mode, and the step-by-step console", async () => {
  const t = await started("quantum:\n  output: text\n  shots: 100\n");
  assert.match((await t.say("alice", "!qc")).join(), /Quantum circuits/);
  assert.match((await t.say("alice", "!qc\n```\nH-X#0-M\nI-X#1-M\n```")).join(), /Circuit[\s\S]*q0 \|0⟩/);
  assert.match((await t.say("alice", "!qc h 0")).join(), /Your circuit/);
  assert.match((await t.say("alice", "!qc cx 0 1")).join(), /Your circuit/);
  assert.match((await t.say("alice", "!qc measure")).join(), /Your circuit/);
  const run = (await t.say("alice", "!qc run")).join();
  assert.match(run, /Measured, 100 shots/);
  assert.match(run, /Circuit/);
  assert.match((await t.say("alice", "!qc explain h")).join(), /Hadamard/);
  assert.match((await t.say("alice", "!qc -> qasm")).join(), /OpenQASM 3[\s\S]*OPENQASM 3.0/);
  assert.match((await t.say("alice", "!qc -> qasm2")).join(), /OPENQASM 2.0[\s\S]*qreg q\[2\]/);
  assert.match((await t.say("alice", "!qc reset")).join(), /empty again/);
  assert.match((await t.say("alice", "!qc undo")).join(), /Nothing to undo/);
  assert.match((await t.say("alice", "!qc h")).join(), /say which qubit/);
  assert.match((await t.say("alice", "!qc\n```\nH-BAD\n```")).join(), /I do not know the gate/);
});

test("quantum: channel restriction and unknown conversion", async () => {
  const t = await started("quantum:\n  output: text\n  channels: [staff]\n");
  assert.match((await t.say("alice", "!qc h 0")).join(), /not allowed to use this command/);
  const t2 = await started("quantum:\n  output: text\n");
  assert.match((await t2.say("alice", "!qc -> nope")).join(), /I can convert to qasm, qasm2, python, q, diagram/);
  const allowed = started("quantum:\n  output: text\n  channels: [general]\n");
  assert.match((await allowed.then((x) => x.say("alice", "!qc h 0"))).join(), /Your circuit/);
});

test("quantum: the picture card is a 1080x1440 PNG", async () => {
  const state = simulate(new QuantumCircuit(2), 1024, "statevector");
  const png = await card({ qc: bell(), dist: simulate(bell(), 50, "counts", 1), state, title: "Bell", chartTitle: "Measured" });
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  const vecs = blochVectors(state, 2);
  assert.equal(vecs.length, 2);
  assert.ok(vecs.every((v) => Math.hypot(...v) < 1.01));
});
