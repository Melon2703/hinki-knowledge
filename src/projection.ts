type Candidate = {
  id: string;
  kind: "place" | "route";
  name: string;
  region: string | null;
  productId?: string;
  stops?: { kind: "place" | "activity" | "transfer"; name: string; entityId: string | null; optional: boolean | null }[];
};

// A synthetic offline preview of catalog row shapes. Explicit selection keeps
// source metadata, private excerpts and attributed claims out of the projection.
export function catalogPreview(candidate: Candidate) {
  const stops = (candidate.stops ?? []).map((stop, position) => ({
    position,
    kind: stop.kind,
    place_id: null,
    pendingPlaceCandidate: stop.kind === "place" ? stop.entityId : null,
    label_ru: stop.name,
    optional: stop.optional,
  }));
  return {
    localCandidateId: candidate.id,
    existingProductId: candidate.productId ?? null,
    is_mock: true,
    publication_status: "draft",
    ...candidate.kind === "place" ? { region_label: candidate.region }
      : { origin_region: null, origin_region_hint: candidate.region, orderedStops: stops },
    text: { locale: "ru", title: candidate.name, description: null },
    blockers: [
      ...candidate.productId ? [] : ["catalog_identity_and_slug"],
      "approved_source_and_rights", "editorial_and_publication_approval", "ru_description_and_review", "en_localization_and_review",
      ...candidate.kind === "place" ? ["reviewed_region_key", "catalog_attributes"]
        : ["author_name", "reviewed_origin_region", ...stops.some((stop) => stop.kind === "place") ? ["approved_place_references"] : []],
    ],
  };
}
