// Talus engine tests: run with `node --test tests/`.
// The verification set (closed forms and published benchmarks) plus behaviour the
// app relies on: every default project solves, mirrored slopes agree, the methods
// order as theory says, slices balance, seismic and water lower F as they should.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CHECKS, runCheck } from "../talus_app/static/engine/verify.js";
import { analyse, newmark } from "../talus_app/static/engine/analyse.js";
import { complete } from "../talus_app/static/engine/project.js";
import { prepare, buildSlices, factors, sliceForces } from "../talus_app/static/engine/lem.js";
import { criticalCircle } from "../talus_app/static/engine/search.js";
import { mirror } from "../talus_app/static/engine/geometry.js";
import { rockArmour, accropode } from "../talus_app/static/engine/armour.js";

for (const c of CHECKS) {
  test(`verification: ${c.title}`, () => {
    for (const r of runCheck(c)) assert.ok(r.pass, `${r.label}: ${r.value} vs ${r.expected} (${r.message || ""})`);
  });
}

const clay = { name: "Clay", gamma: 18, gsat: 19, c: 10, phi: 25, kind: "drained" };
const slope = (extra = {}) => ({
  ground: [[0, 10], [10, 10], [30, 0], [50, 0]], bottom: -8,
  layers: [{ top: null, mat: clay }], face: { crest: [10, 10], toe: [30, 0] }, ...extra,
});

test("every default project solves with finite factors in every case", () => {
  for (const type of ["cut", "embankment", "revetment"]) {
    const r = analyse(complete({ type }));
    assert.ok(r.cases.length >= 3, type);
    for (const c of r.cases) {
      assert.ok(!c.error, `${type} ${c.name}: ${c.error}`);
      assert.ok(Number.isFinite(c.F) && c.F > 0.3 && c.F < 10, `${type} ${c.name} F=${c.F}`);
    }
  }
});

test("a mirrored slope gives the same factor of safety", () => {
  const a = prepare(slope());
  const m = slope();
  m.ground = mirror(m.ground);
  m.face = { crest: [-10, 10], toe: [-30, 0] };
  const b = prepare(m);
  const ca = criticalCircle(a, { method: "mp" }), cb = criticalCircle(b, { method: "mp" });
  assert.ok(Math.abs(ca.F - cb.F) < 2e-3, `${ca.F} vs ${cb.F}`);
});

test("methods order as theory says on a circle: Ordinary < Bishop ≈ Spencer ≈ M-P", () => {
  const P = prepare(slope({ piezo: [[0, 7], [10, 7], [30, 0], [50, 0]] }));
  const best = criticalCircle(P, { method: "mp" });
  const r = factors(P, best.cut, best.circle);
  const v = (m) => (typeof r[m] === "object" ? r[m].F : r[m]);
  assert.ok(v("ordinary") < v("bishop"));
  assert.ok(Math.abs(v("bishop") - v("mp")) / v("mp") < 0.02);
  assert.ok(Math.abs(v("spencer") - v("mp")) / v("mp") < 0.01);
});

test("slices of a rigorous solution balance: interslice force closes to zero", () => {
  const P = prepare(slope());
  const best = criticalCircle(P, { method: "spencer" });
  const r = factors(P, best.cut, best.circle, ["spencer"]);
  const rows = sliceForces(P, best.cut, best.circle, "spencer", r.spencer.F, r.spencer.lambda);
  const last = rows[rows.length - 1];
  const scale = Math.max(...rows.map((s) => Math.abs(s.Er)));
  assert.ok(Math.abs(last.Er) < 1e-6 * Math.max(1, scale), `E_n = ${last.Er}`);
});

test("water and earthquakes lower the factor of safety", () => {
  const F = (m) => criticalCircle(prepare(m), { method: "mp" }).F;
  const dry = F(slope());
  const wet = F(slope({ piezo: [[0, 8], [10, 8], [30, 0], [50, 0]] }));
  const quake = F(slope({ seismic: { kh: 0.1, kv: 0 } }));
  assert.ok(wet < dry, `${wet} < ${dry}`);
  assert.ok(quake < dry, `${quake} < ${dry}`);
});

test("slices are exact: total weight equals area × unit weight", () => {
  const P = prepare(slope());
  const best = criticalCircle(P, { method: "bishop" });
  const W = best.cut.slices.reduce((a, s) => a + s.W, 0);
  const fine = buildSlices(P, best.cut.slip || best.slip, { n: 400, exact: true });
  const W2 = fine.slices.reduce((a, s) => a + s.W, 0);
  assert.ok(Math.abs(W - W2) / W2 < 1e-9, `${W} vs ${W2}`);
});

test("Newmark: no sliding when ky exceeds the peak acceleration", () => {
  assert.equal(newmark(0.3, 0.2).D, 0);
  assert.ok(newmark(0.05, 0.3).D > newmark(0.1, 0.3).D);
});

test("armour: flatter slopes need lighter rock; bigger waves need heavier units", () => {
  const base = { Hs: 2, Tp: 8, hours: 6, h: 6, rhoR: 2650, rhoW: 1025, P: 0.4, S: 2 };
  const steep = rockArmour({ ...base, cot: 1.5 }), flat = rockArmour({ ...base, cot: 3 });
  assert.ok(flat.M50 < steep.M50);
  const a2 = accropode({ ...base, cot: 4 / 3, rhoC: 2400, type: "accropode2" });
  const a3 = accropode({ ...base, Hs: 3, cot: 4 / 3, rhoC: 2400, type: "accropode2" });
  assert.ok(a3.V > a2.V);
});

test("benches: the face follows each bench and berm, crest down", async () => {
  const { faceOf } = await import("../talus_app/static/engine/project.js");
  const f = faceOf(complete({ type: "cut", geom: { berms: { on: true, rows: [{ h: 6, cot: 2.5, berm: 4 }, { h: 5.71, cot: 2 }] } } }));
  assert.deepEqual(f.pts.map((p) => p.map((v) => +v.toFixed(6))), [[0, 0], [11.42, 5.71], [15.42, 5.71], [30.42, 11.71]]);
  assert.ok(Math.abs(f.H - 11.71) < 1e-9);
});

test("benches: a single bench gives the same answer as the plain slope", () => {
  const plain = analyse(complete({ type: "cut", geom: { H: 6, cot: 2 }, seismic: { on: false } }));
  const one = analyse(complete({ type: "cut", geom: { H: 99, cot: 9, berms: { on: true, rows: [{ h: 6, cot: 2 }] } }, seismic: { on: false } }));
  assert.ok(Math.abs(plain.cases[0].F - one.cases[0].F) < 1e-9);
});

test("benches: a berm makes the same slopes safer", () => {
  const F = (berm) => analyse(complete({ type: "cut", seismic: { on: false },
    geom: { berms: { on: true, rows: [{ h: 4, cot: 1.5, berm }, { h: 4, cot: 1.5 }] } } })).cases[0].F;
  assert.ok(F(5) > F(0.01));
});

test("any section: pasted points are read whatever the separator", async () => {
  const { parsePoints } = await import("../talus_app/static/engine/project.js");
  assert.deepEqual(parsePoints("10, 2\n0\t1\n5 1.5\nnot a point\n"), [[0, 1], [5, 1.5], [10, 2]]);
});

test("any section: the WP50 drained section gives the same F as the hand-built model", () => {
  const ground = "-15 11.71\n0 11.71\n15 5.71\n19 5.71\n30.42 0\n62 0";
  const r = analyse(complete({ type: "section", seismic: { on: false }, ground, base: -14.9,
    layers: [
      { soil: { preset: "sand", gamma: 21.68, gsat: 21.68, c: 5, phi: 32 } },
      { soil: { preset: "sand", gamma: 22.37, gsat: 22.37, c: 40, phi: 7 }, top: "-15 6.2\n62 6.2" },
      { soil: { preset: "sand", gamma: 21, gsat: 21, c: 2, phi: 34 }, top: "-15 -6.9\n62 -6.9" }],
    water: { mode: "line", line: ground }, load: { q: 10, x1: -14.6, x2: -1 } }));
  // Talus as built by hand for the WP50 comparison: 1.261 (report: 1.271)
  assert.ok(Math.abs(r.cases[0].F - 1.261) < 0.01, `F = ${r.cases[0].F}`);
});

test("su is capped at its maximum", () => {
  const mat = (suMax) => ({ name: "Clay", gamma: 18, gsat: 18, kind: "undrained", su: 20, suGrad: 10, suMax });
  const F = (suMax) => criticalCircle(prepare(slope({ layers: [{ top: null, mat: mat(suMax) }] })), { method: "bishop" }).F;
  assert.ok(F(30) < F(0));
});

test("block search: a weak seam below the toe governs, both ways round", () => {
  const run = (flip, block) => {
    const g = (s) => flip ? s.split("\n").map((l) => { const [x, y] = l.split(" ").map(Number); return `${70 - x} ${y}`; }).join("\n") : s;
    return analyse(complete({ type: "section", seismic: { on: false }, advanced: { block },
      ground: g("0 10\n20 10\n40 0\n70 0"), base: -10,
      layers: [{ soil: { preset: "denseSand" } },
        { soil: { preset: "softClay", c: 0, phi: 12 }, top: "0 -1\n70 -1" },
        { soil: { preset: "denseSand" }, top: "0 -1.6\n70 -1.6" }],
      water: { mode: "none" }, load: { q: 0 } })).cases[0];
  };
  const circle = run(false, false), block = run(false, true), flipped = run(true, true);
  assert.equal(block.surface.kind, "block");
  // a hand grid of two-wedge blocks on the seam gives 1.303 (MP); circles 1.44
  assert.ok(block.F < 1.31 && block.F > 1.2 && block.F < circle.F - 0.1, `block ${block.F}, circle ${circle.F}`);
  assert.ok(Math.abs(flipped.F - block.F) < 0.02, `mirrored ${flipped.F} vs ${block.F}`);
});

test("Word report: a valid zip with the document, styles and images", async () => {
  const { docx, crc32 } = await import("../talus_app/static/js/docx.js");
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const blob = docx([{ t: "title", text: "T & <b>" }, { t: "p", text: "**F** = 1.50" }, { t: "table", head: ["a", "b"], rows: [{ group: "G" }, [1, "x"]] }, { t: "img", png, w: 10, h: 5 }, { t: "break" }]);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const text = new TextDecoder("latin1").decode(bytes);
  assert.equal(text.slice(0, 4), "PK\u0003\u0004");
  for (const part of ["[Content_Types].xml", "word/document.xml", "word/styles.xml", "word/media/image1.png", "word/_rels/document.xml.rels"]) assert.ok(text.includes(part), part);
  assert.ok(text.includes("T &amp; &lt;b&gt;") && text.includes("<w:b/>"));
  assert.ok(text.includes("PK\u0005\u0006"));
});

test("Hoek-Brown rock: on the critical surface every slice carries the envelope strength", async () => {
  const { hbTangent, hoekBrown } = await import("../talus_app/static/engine/materials.js");
  const c = analyse(complete({ type: "cut", soil: { preset: "rockHB" }, geom: { H: 20, cot: 0.5 }, water: { on: false }, seismic: { on: false }, load: { q: 0 } })).cases[0];
  assert.ok(c.hb && c.hb.gap < 1e-4, "converged");
  const hb = hoekBrown({ GSI: 45, mi: 10, sci: 25, D: 0 });
  for (const s of c.slices.filter((s) => s.Neff > 0)) {
    const tau = hbTangent(hb, Math.max(0, s.Neff / s.l)).tau;
    assert.ok(Math.abs(s.S * c.F / s.l - tau) / tau < 2e-3, `slice τ ${s.S * c.F / s.l} vs ${tau}`);
  }
});

test("reinforcement: a basal geogrid and a pile row make slopes safer", () => {
  const e = { type: "embankment", soil: { preset: "softClay" }, seismic: { on: false }, water: { on: false } };
  const F = (p) => analyse(complete(p)).cases[0].F;
  assert.ok(F({ ...e, grids: { on: true, n: 1, T: 200 } }) > F(e) + 0.2);
  const c = { type: "cut", seismic: { on: false } };
  assert.ok(F({ ...c, piles: { on: true, x: 3, length: 12, Vp: 300, spacing: 2 } }) > F(c) + 0.1);
});

test("probabilistic: a dry frictional slope gives the closed-form lognormal answer", async () => {
  const { probabilistic, normCdf } = await import("../talus_app/static/engine/prob.js");
  // c = 0 and no water: F is proportional to tan φ, so F is lognormal with the COV of tan φ
  const p = { type: "cut", soil: { preset: "looseSand" }, geom: { H: 6, cot: 2 }, water: { on: false }, load: { q: 0 }, seismic: { on: false } };
  const V = 0.15;
  const r = probabilistic(p, { n: 4000, cov: { tanphi: V, gamma: 0 } });
  const s = Math.sqrt(Math.log(1 + V * V));
  const beta = Math.log(r.deterministic / Math.sqrt(1 + V * V)) / s;
  assert.ok(Math.abs(r.mean / r.deterministic - 1) < 0.005, `mean ${r.mean} vs ${r.deterministic}`);
  assert.ok(Math.abs(r.betaLN - beta) < 0.02, `β ${r.betaLN} vs ${beta}`);
  assert.ok(Math.abs(r.pf - normCdf(-beta)) < 3 * r.pfSE + 0.002, `pf ${r.pf} vs ${normCdf(-beta)}`);
  assert.equal(r.sens[0].prop, "tanphi");
});

test("flow net: equal water at both ends gives the hydrostatic water line's F", async () => {
  const { buildCases } = await import("../talus_app/static/engine/project.js");
  const { analyseCase } = await import("../talus_app/static/engine/analyse.js");
  const ground = "0, 10\n20, 10\n40, 0\n70, 0";
  const layers = [{ soil: { preset: "sand" }, top: "" }, { soil: { preset: "firmClay" }, top: "0, -2\n70, -2" }];
  const run = (water) => {
    const b = buildCases({ type: "section", ground, base: -12, layers, water, load: { q: 0 }, seismic: { on: false } });
    return { b, F: analyseCase(b.cases[0], { method: "mp", slices: 40 }).F };
  };
  const line = run({ mode: "line", line: "0, 3\n70, 3" });
  const flow = run({ mode: "flow", left: 3, right: 3 });
  assert.ok(flow.b.geometry.flow.q < 1e-9, `no flow: ${flow.b.geometry.flow.q}`);
  assert.ok(Math.abs(flow.F / line.F - 1) < 2e-3, `flow net ${flow.F} vs line ${line.F}`);
  // a higher level on the left drives seepage towards the face and lowers F
  const wet = run({ mode: "flow", left: 8, right: 0 });
  assert.ok(wet.b.geometry.flow.q > 0 && wet.F < line.F, `seepage F ${wet.F}`);
});

test("flow net: embankment steady seepage and drawdown solve", async () => {
  const { buildCases } = await import("../talus_app/static/engine/project.js");
  const { analyseCase } = await import("../talus_app/static/engine/analyse.js");
  const b = buildCases({ type: "embankment", soil: { preset: "sand" }, water: { on: true, level: 4, low: 0, flow: true }, seismic: { on: false } });
  for (const c of b.cases) {
    const r = analyseCase(c, { method: "mp", slices: 40 });
    assert.ok(Number.isFinite(r.F) && r.F > 0.8 && r.F < 4, `${c.key}: ${r.F}`);
  }
  // water stands on the upstream face and leaves at the downstream toe
  assert.ok(Math.abs(b.geometry.piezo[0][1] - 4) < 1e-6);
  assert.ok(Math.abs(b.geometry.piezo[b.geometry.piezo.length - 1][1]) < 1e-6);
});

test("DXF: layers become the ground, soil tops, water and base of a section", async () => {
  const { readDXF, sectionFromDXF, guessRole, dxfLayers } = await import("../talus_app/static/engine/dxf.js");
  const ent = (t, codes) => `  0\r\n${t}\r\n` + codes.map(([c, v]) => `${String(c).padStart(3)}\r\n${v}`).join("\r\n") + "\r\n";
  let s = "  0\r\nSECTION\r\n  2\r\nHEADER\r\n  9\r\n$ACADVER\r\n  1\r\nAC1009\r\n  0\r\nENDSEC\r\n  0\r\nSECTION\r\n  2\r\nENTITIES\r\n";
  // the ground drawn as two separate lines and a polyline, out of order
  s += ent("LINE", [[8, "EGL"], [10, 40], [20, 0], [11, 70], [21, 0]]);
  s += ent("LWPOLYLINE", [[8, "EGL"], [90, 3], [70, 0], [10, 40], [20, 0], [10, 20], [20, 10], [10, 0], [20, 10]]);
  // a clay region drawn closed: its top is at -2
  s += ent("LWPOLYLINE", [[8, "CLAY"], [90, 4], [70, 1], [10, 0], [20, -2], [10, 70], [20, -2], [10, 70], [20, -12], [10, 0], [20, -12]]);
  s += ent("POLYLINE", [[8, "WL"], [66, 1]]) + ent("VERTEX", [[8, "WL"], [10, 0], [20, 6]]) + ent("VERTEX", [[8, "WL"], [10, 40], [20, 0]]) + ent("VERTEX", [[8, "WL"], [10, 70], [20, 0]]) + ent("SEQEND", [[8, "WL"]]);
  s += ent("TEXT", [[8, "TEXT"], [10, 5], [20, 5], [1, "Section A"]]);
  s += "  0\r\nENDSEC\r\n  0\r\nEOF\r\n";
  const segs = readDXF(s);
  const roles = dxfLayers(segs).map((L) => ({ name: L.name, role: guessRole(L.name), preset: "stiffClay" }));
  assert.deepEqual(Object.fromEntries(roles.map((r) => [r.name, r.role])), { EGL: "ground", CLAY: "layer", WL: "water" });
  const r = sectionFromDXF(segs, roles, { top: "sand" });
  assert.equal(r.ground, "0, 10\n20, 10\n40, 0\n70, 0");
  assert.equal(r.layers.length, 2);
  assert.equal(r.layers[1].top, "0, -2\n70, -2");
  assert.equal(r.base, -12);
  assert.equal(r.water.line, "0, 6\n40, 0\n70, 0");
  // and it analyses
  const { buildCases } = await import("../talus_app/static/engine/project.js");
  const { analyseCase } = await import("../talus_app/static/engine/analyse.js");
  const b = buildCases({ type: "section", ground: r.ground, base: r.base, layers: r.layers, water: r.water, seismic: { on: false } });
  assert.ok(analyseCase(b.cases[0], { method: "mp", slices: 30 }).F > 0.5);
});

test("staged drawdown: free-draining soils give the conventional F; clays give all three stages", async () => {
  const { buildCases } = await import("../talus_app/static/engine/project.js");
  const { analyseCase } = await import("../talus_app/static/engine/analyse.js");
  const { stagedF } = await import("../talus_app/static/engine/drawdown.js");
  const { prepare } = await import("../talus_app/static/engine/lem.js");
  const pr = (fill, extra = {}) => ({ type: "embankment", fill, soil: { preset: "denseSand" }, water: { on: true, level: 4.5, low: 0, staged: true, ...extra }, seismic: { on: false } });
  // a free-draining fill: every slice keeps its drained strength
  const c = buildCases(pr({ preset: "fill", drains: "yes" })).cases.find((k) => k.key === "drawdown");
  const conv = analyseCase({ ...c, staged: undefined }, { method: "mp", slices: 40 });
  const P1 = prepare(c.staged.before), P2 = prepare(c.model);
  const r = stagedF(P1, P2, conv._r.cut.slip, conv._r.circle, "mp", 40);
  assert.ok(Math.abs(r.F / conv.F - 1) < 1e-9, `${r.F} vs ${conv.F}`);
  assert.equal(r.rows.filter(Boolean).length, 0);
  // a clay fill: undrained in stage 2, F3 <= F2, and the case reports its stages
  const cl = analyseCase(buildCases(pr({ preset: "claySilt", cR: 15, phiR: 16 })).cases.find((k) => k.key === "drawdown"), { method: "mp", slices: 40 });
  assert.ok(cl.staged && cl.staged.slices > 0, "staged slices");
  assert.ok(cl.staged.F3 <= cl.staged.F2 + 1e-9 && Math.abs(cl.F - cl.staged.F3) < 0.02, JSON.stringify(cl.staged) + " F " + cl.F);
  // a stronger R envelope cannot lower F
  const strong = analyseCase(buildCases(pr({ preset: "claySilt", cR: 40, phiR: 22 })).cases.find((k) => k.key === "drawdown"), { method: "mp", slices: 40 });
  assert.ok(strong.F >= cl.F - 1e-3, `${strong.F} vs ${cl.F}`);
});

// ---- batch of 2026-11-24: revetment reinforcement, more loads, solving for an input

import { solveFor, goalsFor } from "../talus_app/static/engine/analyse.js";
import { buildCases, seismicCoefficients } from "../talus_app/static/engine/project.js";

test("a revetment takes a pile row and geogrids, and they only help", () => {
  const plain = analyse(complete({ type: "revetment" }));
  const piled = analyse(complete({ type: "revetment", piles: { on: true, x: 15, Vp: 600, spacing: 1 }, grids: { on: true } }));
  for (const c of piled.cases) assert.ok(!c.error && Number.isFinite(c.F), c.name);
  plain.cases.forEach((c, i) => assert.ok(piled.cases[i].F >= c.F - 1e-3, `${c.name}: ${piled.cases[i].F} < ${c.F}`));
  assert.ok(piled.geometry.reinforcement.some((r) => r.kind === "grid") && piled.geometry.reinforcement.some((r) => r.kind === "pile"));
});

test("line loads and extra strips lower F; permanent loads stay whole in the earthquake case", () => {
  const base = { type: "cut", load: { q: 0 } };
  const a = analyse(complete(base));
  const b = analyse(complete({ ...base, loads: [{ kind: "line", at: 1, V: 80, H: 20, permanent: true }, { kind: "strip", at: 4, width: 3, q: 30 }] }));
  assert.ok(b.cases[0].F < a.cases[0].F, `${b.cases[0].F} vs ${a.cases[0].F}`);
  const built = buildCases(complete({ ...base, loads: [{ kind: "line", at: 1, V: 80, permanent: true }, { kind: "line", at: 2, V: 50 }] }));
  const eq = built.cases.find((c) => c.key === "seismic");
  assert.deepEqual(eq.model.lines.map((l) => -l.fy), [80, 15]);
  // the horizontal force points towards the face being checked
  const emb = buildCases(complete({ type: "embankment", loads: [{ kind: "line", at: 4, V: 0, H: 10 }] }));
  const land = emb.cases.find((c) => c.key === "long"), water = emb.cases.find((c) => c.key === "drawdown");
  assert.ok(land.model.lines[0].fx > 0 && water.model.lines[0].fx < 0);
});

test("EC7: variable loads are not factored in the seismic design situation", () => {
  const built = buildCases(complete({ type: "cut", design: { basis: "ec7" } }));
  assert.equal(built.cases.find((c) => c.key === "long").model.factors.variable, 1.3);
  assert.equal(built.cases.find((c) => c.key === "seismic").model.factors.variable, 1);
});

test("solving for an input lands on the target from the safe side", () => {
  const p = complete({ type: "cut", nails: { on: true } });
  assert.ok(goalsFor(p).some((g) => g.k === "nails.length"));
  const r = solveFor(p, "load.q");
  assert.ok(r.value > 0 && r.worst.pass && r.worst.ratio < 1.03, JSON.stringify(r));
  const over = analyse({ ...p, load: { ...p.load, q: r.value + 3 } }, { fast: true });
  assert.ok(!over.pass, "a little more load should fail");
});

// ------------------------------------------------------------------ Talus 1.2 options

test("inputs Talus has to change or leave out are reported", () => {
  const has = (p, re) => buildCases(complete(p)).warnings.some((w) => re.test(w));
  assert.ok(has({ type: "revetment", geom: { crest: 0, toe: 5 } }, /must be above the seabed/));
  assert.ok(has({ type: "revetment", water: { HWL: 0, LWL: 1 } }, /Low water .* above high water/));
  assert.ok(has({ type: "section", base: 20 }, /hard base .* not below the lowest ground/i));
  assert.ok(has({ type: "embankment", water: { on: true, level: 9 } }, /overtop/));
  assert.ok(has({ type: "embankment", grids: { on: true, n: 30, spacing: 0.5 } }, /Only \d+ of the 30 geogrid layers/));
  assert.ok(has({ type: "cut", piles: { on: true, x: 500 } }, /pile row is outside/));
  assert.ok(has({ type: "cut", loads: [{ kind: "strip", at: 200, width: 3, q: 20 }] }, /past the end of the model/));
  assert.ok(has({ type: "section", water: { mode: "flow", left: null, right: null } }, /flow net needs a water level/));
  assert.equal(buildCases(complete({ type: "cut" })).warnings.length, 0, "the defaults need no notes");
  // a revetment drawn upside down still solves, at the corrected levels
  const r = analyse(complete({ type: "revetment", geom: { crest: 0, toe: 5 }, water: { HWL: 5.4, LWL: 5.2 } }), { fast: true });
  assert.ok(r.warnings.length && r.cases.every((c) => c.error || Number.isFinite(c.F)));
});

test("a minimum slip depth keeps the search off a knife-edge punch under a line load", () => {
  const p = { type: "cut", loads: [{ kind: "line", at: 0, V: 100, H: 0, permanent: true }] };
  const shallow = analyse(complete(p), { fast: true }).cases[0];
  assert.ok(shallow.local && shallow.F < 0.8, `flagged as local: F ${shallow.F}`);
  const deep = analyse(complete({ ...p, advanced: { minDepth: 2 } }), { fast: true }).cases[0];
  assert.ok(!deep.local && deep.F > shallow.F + 0.3 && deep.surface.depth >= 2 - 1e-6, `F ${deep.F}, depth ${deep.surface.depth}`);
  // concentrated loads that stop the rigorous methods on every trial still give an answer
  const hard = analyse(complete({ type: "cut", loads: [{ kind: "line", at: -3, V: 100, H: 30, permanent: true }] }), { fast: true });
  assert.ok(hard.cases.every((c) => !c.error && Number.isFinite(c.F)), JSON.stringify(hard.cases.map((c) => c.error || c.F)));
});

test("non-circular surfaces of a revetment stay below the armour and underlayer", () => {
  const p = complete({ type: "revetment", advanced: { noncircular: true } });
  const built = buildCases(p);
  const r = analyse(p, { fast: true });
  for (const c of r.cases) {
    const floor = built.cases.find((k) => k.key === c.key).minDepth;
    assert.ok(c.surface.depth >= floor - 1e-6, `${c.key}: depth ${c.surface.depth} under ${floor}`);
  }
});

test("water in a tension crack pushes the mass out: F falls as it fills", () => {
  const F = (w) => analyse(complete({ type: "cut", advanced: { crack: 2, crackWater: w } }), { fast: true }).cases[0].F;
  const dry = F(0), half = F(50), full = F(100);
  assert.ok(full < half && half <= dry + 1e-9, `${dry} ${half} ${full}`);
});

test("earthquake: kh given directly, kv share and topographic factor", () => {
  const p = (s) => complete({ type: "cut", seismic: { on: true, ag: 0.2, ground: "B", ...s } });
  const kh = seismicCoefficients(p({ mode: "kh", kh: 0.12, kvRatio: 0 }), 6, 20);
  assert.equal(kh.kh, 0.12); assert.equal(kh.kv, 0); assert.ok(kh.direct);
  assert.ok(Math.abs(kh.amax - 0.24) < 1e-12, "ag still gives amax for Newmark");
  const st = seismicCoefficients(p({ ST: "1.4" }), 6, 20);
  assert.ok(Math.abs(st.kh - 0.5 * 0.2 * 1.2 * 1.4) < 1e-12);
  const auto = seismicCoefficients(p({ ST: "auto" }), 40, 30);
  assert.equal(auto.ST, 1.2);
  const noAg = seismicCoefficients(p({ mode: "kh", kh: 0.1, ag: 0 }), 6, 20);
  assert.equal(noAg.amax, null);
  assert.equal(seismicCoefficients(p({ mode: "kh", kh: 0 }), 6, 20), null);
  // a larger kh lowers F
  const a = analyse(p({ mode: "kh", kh: 0.05 }), { fast: true }).cases.find((c) => c.key === "seismic");
  const b = analyse(p({ mode: "kh", kh: 0.2 }), { fast: true }).cases.find((c) => c.key === "seismic");
  assert.ok(b.F < a.F);
});

test("back-analysis: the weakest friction angle that meets every target", () => {
  const p = complete({ type: "cut", seismic: { on: false }, soil: { preset: "sand" }, water: { on: false }, load: { q: 0 }, geom: { H: 6, cot: 2 } });
  const goal = goalsFor(p).find((g) => g.k === "soil.phi");
  assert.ok(goal && goalsFor(p).some((g) => g.k === "soil.c"));
  const r = solveFor(p, "soil.phi");
  assert.ok(r.value > 5 && r.value < 50 && r.worst.pass, JSON.stringify(r));
  // dry sand, no load: F = tan φ / tan β is the infinite-slope bound, so φ ≥ atan(1.5 tan β)
  assert.ok(r.value >= Math.atan(1.5 / 2) * 180 / Math.PI - 0.5, `${r.value}`);
  const less = analyse({ ...p, soil: { ...p.soil, phi: r.value - 1 } }, { fast: true });
  assert.ok(!less.pass, "a degree less should fail");
  // layers of a drawn section can be solved for too
  assert.ok(goalsFor(complete({ type: "section" })).some((g) => g.k === "layers.1.soil.phi"));
});

// ------------------------------------------------------------------ Talus 1.3 options

test("a given surface is checked as it is: the searched circle gives the searched F", () => {
  const a = analyse(complete({ type: "cut" }), { fast: true }).cases[0];
  const g = analyse(complete({ type: "cut", advanced: { given: { on: true, mode: "circle", ...a.surface.circle } } }), { fast: true });
  assert.ok(Math.abs(g.cases[0].F - a.F) < 1e-6, `${g.cases[0].F} vs ${a.F}`);
  assert.ok(g.warnings.some((w) => /Only the given surface/.test(w)));
  const pts = a.surface.slip.map(([x, y]) => `${x}, ${y}`).join("\n");
  const gp = analyse(complete({ type: "cut", advanced: { given: { on: true, mode: "points", points: pts } } }), { fast: true });
  assert.ok(Math.abs(gp.cases[0].F - a.F) < 1e-3, `${gp.cases[0].F} vs ${a.F}`);
  const miss = analyse(complete({ type: "cut", advanced: { given: { on: true, xc: 0, yc: 100, R: 5 } } }), { fast: true });
  assert.ok(miss.cases.every((c) => /does not cut the slope/.test(c.error)));
});

test("search limits keep the slip's ends inside the ranges", () => {
  const r = analyse(complete({ type: "cut", advanced: { limits: { on: true, e1: 36, e2: 42, x1: 6, x2: 9 } } }), { fast: true });
  for (const c of r.cases) {
    const xs = c.surface.slip.map((q) => q[0]);
    assert.ok(Math.min(...xs) >= 6 - 1e-6 && Math.min(...xs) <= 9 + 1e-6 && Math.max(...xs) >= 36 - 1e-6 && Math.max(...xs) <= 42 + 1e-6, `${c.key}: ${Math.min(...xs)} to ${Math.max(...xs)}`);
  }
});

test("su from a ratio of the effective overburden (SHANSEP)", () => {
  const F = (soil) => analyse(complete({ type: "cut", seismic: { on: false }, soil: { preset: "softClay", ...soil } }), { fast: true }).cases.find((c) => c.key === "short").F;
  // a ratio so high that the cap always governs is the same as a constant su
  assert.ok(Math.abs(F({ su: 30, suGrad: 0, suRatio: 10, suMax: 30 }) - F({ su: 30, suGrad: 0 })) < 1e-9);
  assert.ok(F({ su: 2, suRatio: 0.3 }) > F({ su: 2, suRatio: 0.2 }));
});

test("Eurocode design approaches and own partial factors", () => {
  const p = (basis, extra = {}) => complete({ type: "cut", loads: [{ kind: "line", at: 3, V: 60, permanent: true }], design: { basis, ...extra } });
  const long = (q) => buildCases(q).cases.find((c) => c.key === "long");
  assert.equal(long(p("ec7c1")).model.factors.permanent, 1.35);
  assert.equal(long(p("ec7c1")).model.factors.variable, 1.5);
  assert.equal(long(p("ec7da2")).target, 1.1);
  assert.equal(buildCases(p("ec7c1")).cases.find((c) => c.key === "seismic").model.factors.permanent, 1);
  const own = long(p("custom", { factors: { tanphi: 1.2, c: 1.3, permanent: 1.1 } })).model.factors;
  assert.deepEqual([own.tanphi, own.c, own.su, own.permanent, own.variable], [1.2, 1.3, 1, 1.1, 1]);
  // factored permanent loads lower F
  const F = (q) => analyse(q, { fast: true }).cases[0].F;
  assert.ok(F(p("ec7c1")) < F(p("fos")));
});

test("ground anchors keep their full force while the slip passes in front of the bond", () => {
  const base = { type: "cut", nails: { on: true, rows: 3, length: 14, T: 80, qb: 2 } };
  const nail = analyse(complete(base), { fast: true }).cases[0].F;
  const anchor = analyse(complete({ ...base, nails: { ...base.nails, type: "anchor", bond: 5 } }), { fast: true }).cases[0].F;
  assert.ok(anchor > nail, `${anchor} vs ${nail}`);
});

test("concrete armour units and deep-water waves", () => {
  for (const t of ["coreloc", "xbloc", "cube", "tetrapod"]) {
    const r = analyse(complete({ type: "revetment", armour: { type: t }, geom: { cot: 1.5 } }), { fast: true });
    const u = r.extras.armour.unit;
    assert.equal(u.kind, t);
    assert.ok(u.size > 0 && u.thickness > 0 && u.units100 > 0 && r.cases.every((c) => Number.isFinite(c.F)), t);
  }
  const big = analyse(complete({ type: "revetment", waves: { given: "deep", Hs: 8, Tp: 12, seabed: 0.01 } }), { fast: true }).extras.armour;
  assert.ok(big.transform.breaking && big.Hs < 8 && big.Hs / big.h < 0.9, JSON.stringify(big.transform));
  const deep = analyse(complete({ type: "revetment", geom: { toe: -30 }, waves: { given: "deep", Hs: 1, Tp: 5 } }), { fast: true }).extras.armour;
  assert.ok(!deep.transform.breaking && Math.abs(deep.Hs - 1) < 0.1, JSON.stringify(deep.transform));
});

// ------------------------------------------------------------------ Talus 1.4 options

test("trapezoidal strip loads: uniform when q2 = q, heavier near the crest is worse", () => {
  const F = (L) => analyse(complete({ type: "cut", load: { q: 0 }, loads: [L] }), { fast: true }).cases[0].F;
  const u = F({ kind: "strip", at: 1, width: 6, q: 20 });
  assert.ok(Math.abs(F({ kind: "strip", at: 1, width: 6, q: 20, q2: 20 }) - u) < 1e-12);
  assert.ok(F({ kind: "strip", at: 1, width: 6, q: 40, q2: 0 }) < F({ kind: "strip", at: 1, width: 6, q: 0, q2: 40 }));
  // a triangle 40 to 0 carries the same total as a uniform 20
  const b = buildCases(complete({ type: "cut", load: { q: 0 }, loads: [{ kind: "strip", at: 1, width: 6, q: 40, q2: 0 }] }));
  const s = b.cases[0].model.strips[0];
  assert.equal((s.q + s.q2) / 2 * (s.x2 - s.x1), 120);
});

test("construction pore pressures (B̄) lower the end-of-construction F", () => {
  const p = (B) => complete({ type: "embankment", soil: { preset: "silt" }, water: { on: false }, seismic: { on: false }, construction: { on: true, Bfill: B, Bfound: B } });
  const F = (B) => analyse(p(B), { fast: true }).cases.find((c) => c.key === "eocB").F;
  const long = analyse(p(0.5), { fast: true }).cases.find((c) => c.key === "long").F;
  assert.ok(F(0.6) < F(0.2) && F(0.2) < long + 1e-9, `${F(0.6)} ${F(0.2)} ${long}`);
});

test("staged construction: no consolidation is the same as building at once; consolidation helps", () => {
  const base = { type: "embankment", geom: { H: 6, cot: 2.5 }, soil: { preset: "softClay" }, water: { on: false }, seismic: { on: false } };
  const once = analyse(complete(base), { fast: true }).cases.find((c) => c.key === "eoc").F;
  const F = (U) => analyse(complete({ ...base, stages: { on: true, ratio: 0.22, rows: [{ h: 3, U }] } }), { fast: true }).cases.find((c) => c.key === "eoc").F;
  assert.ok(Math.abs(F(0) - once) < 1e-9, `${F(0)} vs ${once}`);
  assert.ok(F(90) > F(50) && F(50) > once);
  const r = analyse(complete({ ...base, stages: { on: true, rows: [{ h: 3, U: 90 }] } }), { fast: true });
  assert.ok(r.cases.some((c) => c.key === "stage1" && c.F > 0));
});

test("joints: circles that do not follow them keep the mass strength; the plane search finds them", () => {
  const rock = { preset: "weakRock", c: 300, phi: 45 };
  const plain = analyse(complete({ type: "cut", water: { on: false }, seismic: { on: false }, load: { q: 0 }, geom: { H: 10, cot: 0.5 }, soil: rock }), { fast: true }).cases[0];
  const joint = analyse(complete({ type: "cut", water: { on: false }, seismic: { on: false }, load: { q: 0 }, geom: { H: 10, cot: 0.5 }, soil: { ...rock, jointDip: 40, jointC: 5, jointPhi: 30 } }), { fast: true }).cases[0];
  assert.equal(joint.surface.kind, "joint");
  assert.ok(joint.F < 0.6 * plain.F, `${joint.F} vs ${plain.F}`);
  // joints dipping into the slope cannot daylight: no plane, and little change
  const into = analyse(complete({ type: "cut", water: { on: false }, seismic: { on: false }, load: { q: 0 }, geom: { H: 10, cot: 0.5 }, soil: { ...rock, jointDip: -40, jointC: 5, jointPhi: 30 } }), { fast: true }).cases[0];
  assert.notEqual(into.surface.kind, "joint");
});

// ------------------------------------------------------------------ Talus 1.5 options

const caseF = (p, key) => { const r = analyse(complete(p), { fast: true }); return (key ? r.cases.find((c) => c.key === key) : r.cases[0]).F; };

test("curved envelope with b = 1, d = 0 and a = tan φ' is the straight Mohr-Coulomb line", () => {
  const base = { type: "cut", soil: { preset: "sand", c: 3, phi: 32 } };
  const mc = caseF(base, "long");
  const curve = caseF({ ...base, soil: { ...base.soil, curveA: Math.tan(32 * Math.PI / 180), curveB: 1, curveD: 0 } }, "long");
  assert.ok(Math.abs(curve - mc) < 1e-6, `${curve} vs ${mc}`);
  assert.ok(caseF({ ...base, soil: { ...base.soil, curveA: 0.3, curveB: 0.9 } }, "long") < mc);
});

test("Barton-Bandis with JRC 0 is the residual friction line", () => {
  const rock = { type: "cut", water: { on: false }, seismic: { on: false }, load: { q: 0 }, geom: { H: 10, cot: 0.5 } };
  const soil = { preset: "weakRock", c: 300, phi: 45, jointDip: 40, jointC: 0, jointPhi: 30 };
  const mc = caseF({ ...rock, soil });
  assert.ok(Math.abs(mc - Math.tan(30 * Math.PI / 180) / Math.tan(40 * Math.PI / 180)) < 2e-3, `${mc}`);
  const bb0 = caseF({ ...rock, soil: { ...soil, jointJRC: 0.0001, jointJCS: 50 } });
  assert.ok(Math.abs(bb0 - mc) < 1e-3, `${bb0} vs ${mc}`);
  assert.ok(caseF({ ...rock, soil: { ...soil, jointJRC: 10, jointJCS: 50 } }) > 1.5 * mc);
});

test("anisotropy: steep bases weaker lowers F, 1 changes nothing", () => {
  const base = { type: "cut", soil: { preset: "firmClay" } };
  const F0 = caseF(base, "short");
  assert.equal(caseF({ ...base, soil: { preset: "firmClay", aniso: 1 } }, "short"), F0);
  assert.ok(caseF({ ...base, soil: { preset: "firmClay", aniso: 0.7 } }, "short") < F0);
  assert.ok(caseF({ ...base, soil: { preset: "firmClay", aniso: 1.3 } }, "short") > F0);
});

test("suction above the water table: φb raises drained F, more with a higher cap", () => {
  const base = { type: "cut", geom: { H: 8, cot: 1.5 }, soil: { preset: "silt" }, water: { on: true, back: 6, front: 0 } };
  const F0 = caseF(base, "long"), F1 = caseF({ ...base, soil: { preset: "silt", phiB: 15, suctionMax: 20 } }, "long"), F2 = caseF({ ...base, soil: { preset: "silt", phiB: 15, suctionMax: 80 } }, "long");
  assert.ok(F0 < F1 && F1 < F2, `${F0} ${F1} ${F2}`);
});

test("passive reinforcement gives a lower F than active when F > 1, and the same with none", () => {
  const nails = { type: "cut", nails: { on: true }, geom: { H: 8, cot: 0.5 }, soil: { preset: "sand" }, seismic: { on: false } };
  const a = caseF(nails), p = caseF({ ...nails, advanced: { reinf: "passive" } });
  assert.ok(a > 1 && p < a && p > 1, `${a} ${p}`);
  const plain = { type: "cut" };
  assert.equal(caseF({ ...plain, advanced: { reinf: "passive" } }), caseF(plain));
});

test("rock wedge: tab data, earthquake lower, and a wedge that cannot daylight", () => {
  const w = analyse(complete({ type: "cut", geom: { H: 20, cot: 0.5 }, wedge: { on: true } }), { fast: true }).extras.wedge;
  assert.equal(w.static.mode, "wedge");
  assert.ok(w.static.F > 0 && w.seismic.F < w.static.F);
  const no = analyse(complete({ type: "cut", geom: { H: 20, cot: 0.5 }, wedge: { on: true, j1: { dip: 50, dir: 330 }, j2: { dip: 55, dir: 30 } } }), { fast: true });
  assert.equal(no.extras.wedge.static.F, null);
  assert.ok(no.warnings.some((s) => s.startsWith("Rock wedge")));
  // water and a bolt
  const wet = analyse(complete({ type: "cut", geom: { H: 20, cot: 0.5 }, wedge: { on: true, water: 100 } }), { fast: true }).extras.wedge;
  const bolt = analyse(complete({ type: "cut", geom: { H: 20, cot: 0.5 }, wedge: { on: true, T: 2000 } }), { fast: true }).extras.wedge;
  assert.ok(wet.static.F < w.static.F && bolt.static.F > w.static.F);
});
