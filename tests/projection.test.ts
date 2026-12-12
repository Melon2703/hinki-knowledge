import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogPreview } from "../src/projection.ts";

test("offline Hinki previews keep candidate identity and route order without private evidence", () => {
  const place = {
    id: "058d4eb8-0255-45a1-adee-207d08ad2bbc",
    kind: "place" as const, name: "Мартвильский каньон", region: "Самегрело",
    claims: [{ conditions: "Особенно летом", rationale: "После обеда много туристов", authorId: 101 }],
    evidence: { original: "private synthetic marker", submissionId: "tg-42-101-1" },
  };
  const route = {
    id: "43b0cff3-a3d7-4beb-9de5-30b3ee91cd67",
    kind: "route" as const, name: "Утро в Мартвили", region: "Самегрело",
    stops: [
      { kind: "place" as const, name: place.name, entityId: place.id, optional: null },
      { kind: "activity" as const, name: "Обед", entityId: null, optional: true },
      { kind: "transfer" as const, name: "Переезд", entityId: null, optional: null },
    ],
  };
  const projectedPlace = catalogPreview(place);
  const projectedRoute = catalogPreview(route);
  assert.equal(projectedPlace.localCandidateId, place.id);
  assert.equal(projectedPlace.publication_status, "draft");
  assert.equal(projectedPlace.existingProductId, null);
  assert.ok(projectedPlace.blockers.includes("approved_source_and_rights"));
  assert.ok("orderedStops" in projectedRoute);
  assert.deepEqual(projectedRoute.orderedStops.map((s) => [s.position, s.kind, s.pendingPlaceCandidate, s.optional]), [
    [0, "place", place.id, null], [1, "activity", null, true], [2, "transfer", null, null],
  ]);
  assert.ok(projectedRoute.blockers.includes("approved_place_references"));
  assert.equal(projectedRoute.text.description, null);
  assert.doesNotMatch(JSON.stringify([projectedPlace, projectedRoute]), /private synthetic marker|tg-42-101-1|authorId|Особенно летом/);
  assert.equal(place.claims[0].conditions, "Особенно летом");
});
