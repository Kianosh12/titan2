# Gap analysis

> Generated from measured counts. A gap is a difference between the declared
> capacity target and what exists as a validated asset — it is not hidden.

## Capacity target versus instantiated

| Asset | Capacity target | Instantiated | Note |
| --- | --- | --- | --- |
| Core agents per specialty | 3 | 3 in all 119 specialties | met |
| Sub-agents per specialty | 10 | 10 in all 119 specialties | met |
| Skills per specialty | 25 | mean 10.8 bindings from a shared catalog of 36 | not met by design: skills are shared capabilities, not per-specialty duplicates |
| Tools per specialty | 10 | mean 18.7 bindings from a shared catalog of 36 | above the target in most specialties because tools bind by capability family; 8 specialties bind fewer than 10 |

## Specialties below the skill target

119 of 119 specialties bind fewer than 25 skills; every binding is a validated, reusable skill.

## Specialties below the tool target

8 of 119 specialties bind fewer than 10 tools.

## Known capability gaps

- 32 catalogued tools are PROPOSED: contracts exist, execution does not.
- One reference specialty title names a hosting vendor; the repository isolation guard forbids that literal in `src/`, so it is catalogued as `dep.workers-pages-deployment` with the same scope and a 1:1 mapping to the reference entry.
- Sub-agents carry contracts (purpose, scope, schemas, tools) but no prompt field exists in `SubAgentContract`; their briefs are documented in each specialty page instead of inventing a field.
- External sources are studied for patterns; no third-party text is copied, so no foreign asset can be counted as coverage.
