# Hinki product and workspace

Hinki helps travelers plan Georgia trips and discover places and routes. Useful
expertise helps someone choose an option, know who it suits, adapt it under real
conditions and avoid planning mistakes. Hinki's initial catalog uses stable
entity identities and slugs, localized Russian and English copy, and ordered
route stops of kind place, activity or transfer. Source archives and editorial
authority stay private. Catalog preparation is separate from acquisition.
Preserve the contributor's own language in knowledge and sources.

## File contract

Use `knowledge/places`, `knowledge/routes` and `knowledge/expertise` for
`place`, `route` and `expertise` records. Put individual Markdown files directly
in the corresponding directory. Use lowercase ASCII slugs, with hyphens between
words. Begin each file with a JSON object between two lines containing only
`---`. Use LF line endings. Put nuanced knowledge in the Markdown body.

```markdown
---
{"id":"058d4eb8-0255-45a1-adee-207d08ad2bbc","kind":"place","name":"Синтетическая смотровая","aliases":[]}
---
Оля советует приезжать утром, если хочется тишины. [source: demo-001]
```

- Use lowercase UUIDs for records and route stops. Use `aliases`, `region`,
  `related` (a list of record IDs), and `status: "retired"` as needed. Keep a
  brief reason in the body when retiring a record.
- Put `[source: <source-version-id>]` next to the evidence it supports. For
  material verbatim quotations, add an optional `quotes` array of
  `{"source":"demo-001","text":"exact original text"}` objects in metadata.
  Each source file is a JSON object with the unchanged `text`, `id` and
  `scope`. Find an older version with `rg -F` against the `sources/` files,
  or use the path included in current turn data.
- Routes require an ordered `stops` array. Each stop has `id`, `kind`, `name`
  and `sources` (a list of version IDs). A place stop also needs exactly one of
  `placeId` (an existing place UUID) or `unresolvedPlace` (the candidate name
  or ambiguity). Optional fields are `optional`, `timing` and `logistics`.
  Keep stop IDs in corrections. Mark a withdrawn stop with `status: "retired"`
  and explain the change in the body.
  Use Markdown for route concept, author, alternatives, conditions and intent.
  Do not invent durations or optionality.
- Keep unresolved questions in the relevant document. Add conditions, rationale
  and conflicts in prose. A reference establishes provenance, while the body
  explains who said what and under which circumstances.
