import { performance } from "node:perf_hooks";
import { localModel, ollamaConfiguration, promptVersion, proposalSchema } from "../src/proposal.ts";
import type { Claim } from "../src/proposal.ts";
import { baseline, holdout } from "./fixtures.ts";

const [model, digest, selection = "all", repeatArgument = "1"] = process.argv.slice(2);
const repeats = Number(repeatArgument);
const correctionFocus = process.env.HINKI_EVAL_FOCUS === "1";
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 5) throw new Error("Repeat count must be 1 through 5.");
const cases = selection === "all" ? [...baseline, ...holdout]
  : selection === "baseline" ? baseline : selection === "holdout" ? holdout
    : [...baseline, ...holdout].filter((item) => selection.split(",").includes(item.id));
if (!cases.length) throw new Error("No eval cases selected.");
let timing: Record<string, unknown>;
const configuration = ollamaConfiguration();
const provider = localModel(model, digest, (result) => { timing = result; });
const ratio = (correct: number, total: number) => ({ correct, total });
const total = { valid: 0, cases: 0, extracted: 0, expected: 0, matched: 0, qualifiers: 0,
  expectedQualifiers: 0, actions: 0, forbidden: 0, routes: 0, routeCases: 0, entities: 0, entityCases: 0,
  corrections: 0, correctionCases: 0 };
const latencies: number[] = [];
console.log(JSON.stringify({ model, digest, ...configuration, promptVersion, selection, repeats, correctionFocus }));

for (let repeat = 1; repeat <= repeats; repeat++) {
  for (const item of cases) {
    const start = performance.now();
    const failures: string[] = [];
    const sources = item.lines.map((text, index) => ({ source: index + 1, text }));
    let claims: Claim[] = [];
    let dialogue: { action: string; response: string; question: string | null } | undefined;
    total.cases++;
    try {
      timing = {};
      const proposal = proposalSchema.parse(await provider({
        sources, candidates: item.candidates ?? [], linkedReview: item.linkedReview,
        focus: correctionFocus && item.correction ? "correction" : undefined,
      }, AbortSignal.timeout(configuration.timeoutMs + 5000)));
      claims = proposal.claims;
      dialogue = { action: proposal.action, response: proposal.response, question: proposal.question };
      const valid = claims.every((claim) => claim.evidence.every(({ source, quote }) => sources[source - 1]?.text.includes(quote)));
      if (valid) total.valid++;
      else failures.push("grounding");
      if (proposal.action === item.action) total.actions++;
      else failures.push("action");
      const material = claims.map((claim) => [claim.content, claim.conditions, claim.rationale].filter(Boolean).join(" "));
      if (item.forbid?.test([proposal.question, ...material].join(" "))) {
        total.forbidden++;
        failures.push("forbidden inference");
      }
      const used = new Set<number>();
      for (const [index, unit] of item.units.entries()) {
        const found = claims.findIndex((claim, pos) => !used.has(pos) && unit.pattern.test(material[pos])
          && (!unit.kind || claim.kind === unit.kind)
          && claim.evidence.every(({ source, quote }) => sources[source - 1]?.text.includes(quote)));
        if (found >= 0) { total.matched++; used.add(found); }
        else failures.push(`unit ${index + 1}`);
        for (const qualifier of unit.qualifiers) {
          if (found >= 0 && qualifier.test(material[found])) total.qualifiers++;
          else failures.push(`qualifier ${qualifier.source}`);
        }
      }
      if (item.stops) {
        const actual = claims.find((claim) => claim.stops.length)?.stops;
        if (actual?.length === item.stops.length && actual.every((stop, i) => {
          const expected = item.stops![i];
          return stop.name.toLowerCase() === expected.name.toLowerCase() && stop.kind === expected.kind
            && (expected.optional !== true || stop.optional === true);
        })) total.routes++;
        else failures.push("route order or optionality");
      }
      if (item.match !== undefined) {
        const match = item.match ? claims.some((c) => c.subject.match === item.match)
          : proposal.action === "question" && claims.every((c) => c.subject.match === null);
        if (match) total.entities++;
        else failures.push("entity resolution");
      }
      if (item.correction) {
        if (claims.some((c) => c.corrects === item.correction)) total.corrections++;
        else failures.push("correction linkage");
      }
    } catch (error) {
      failures.push(error instanceof Error ? error.message : "generation failure");
    }
    total.extracted += claims.length;
    total.expected += item.units.length;
    total.expectedQualifiers += item.units.reduce((n, unit) => n + unit.qualifiers.length, 0);
    if (item.stops) total.routeCases++;
    if (item.match !== undefined) total.entityCases++;
    if (item.correction) total.correctionCases++;
    const ms = Math.round(performance.now() - start);
    latencies.push(ms);
    console.log(JSON.stringify({ case: item.id, repeat, ms, ...timing!, dialogue, failures, claims }));
  }
}
latencies.sort((a, b) => a - b);
console.log(JSON.stringify({
  structuralAndGrounded: ratio(total.valid, total.cases), precisionProxy: ratio(total.matched, total.extracted),
  recallProxy: ratio(total.matched, total.expected), qualifiers: ratio(total.qualifiers, total.expectedQualifiers),
  actions: ratio(total.actions, total.cases), forbidden: total.forbidden,
  routeOrder: ratio(total.routes, total.routeCases), entities: ratio(total.entities, total.entityCases),
  corrections: ratio(total.corrections, total.correctionCases),
  medianMs: latencies[Math.ceil(latencies.length / 2) - 1], p95Ms: latencies[Math.ceil(latencies.length * 0.95) - 1],
}));
