# 01 — Open-Source Agent Discovery: Master Research Report

**Mission:** discover, inspect, classify and assess open-source agents, sub-agents, skills and tools against the official NeuroMesh Software Engineering Unit (**10 teams / 115 specialties**).
**Mode:** read-only research. Nothing was installed, imported, copied, committed, pushed or deployed. No file outside this directory was modified.
**Date of evidence:** 2026-12-06. All repository reads are pinned to the commits listed in §3.

---

## 1. Executive summary

| Question | Answer |
|---|---|
| Repositories examined | **14** (5 fully cloned and read, 9 enumerated at file-tree level) |
| Definitions actually read | **1,519** records (831 agent definitions, 103 commands, 185 SKILL.md, 400 tool catalogue entries) |
| Unique assets after de-duplication | **891** |
| Assets mapped to a NeuroMesh specialty | **657** (58.7 % of the 1,119 non-tool definitions) |
| Evaluation buckets | ADOPT **4** · ADAPT **305** · COMPOSE **679** · REFERENCE **131** |
| Specialties with at least one source | **96 / 115** |
| Specialties with no dedicated source | **19** (16 term-mention only, 3 genuinely absent) |
| Coverage against the 5,520-asset target | **825 assets (14.9 %)** |

**The headline finding is not a shortage of text — it is a shortage of *dedicated* coverage.** The corpus is enormous and mostly high quality, but it is organised around role archetypes ("backend architect", "security auditor"), not around the 115 specialties. Frontend, Security, AI and Backend are well served. Network engineering, OS internals, Deployment verification, and roughly a third of Architecture Engineering have **no dedicated agent at all** — only passing mentions inside broader agents.

**Second finding:** mapping cannot be trusted blindly. A 20-item judged sample of the automated mapping measured **70 % exact / 85 % acceptable** precision. That is good enough to direct research, not good enough to import without a human review gate.

---

## 2. Method

### 2.1 Evidence tiers

- **Tier A — read in full.** `msitarzewski/agency-agents`, `wshobson/agents`, `VoltAgent/awesome-codex-subagents`, `autohandai/awesome-sub-agents`, `yeaight7/awesome-ai-devtools`. Cloned at depth 1; every definition file parsed (frontmatter, description, body).
- **Tier B — metadata only.** 9 further skill/agent repositories enumerated through the GitHub tree API: file counts, `SKILL.md` counts and slugs. **Bodies were not read** — the bulk clone approval did not come through in this run. Tier B counts appear in `03` and `04` but are *not* folded into any score or coverage number.

### 2.2 Counting rule

README claims were ignored. Counts come from walking the actual trees: a file counts as an agent only if it has an agent definition (frontmatter `name:`/`description:` for markdown, `name =`/`description =` for TOML). `README`, `CONTRIBUTING`, `LICENSE`, `SECURITY`, `CHANGELOG` and `AGENTS.md` were excluded. `wshobson/agents` publishes 861 paths under `skills/` but only **185** of them are real `SKILL.md` entry points — the rest are reference files *inside* skills. That distinction matters and is why the skill count is 185, not 861.

### 2.3 Matching

Each definition's name, description and first 4,000 characters of body were matched against a per-specialty lexicon (10 teams × 115 specialties, ~10 terms each, listed in `09-research-evidence.json` → `method`), with word-boundary regex:

- name hit ×3, description hit ×2, body hit ×1
- **primary specialty** requires a name hit on a non-ambiguous term, or ≥1.0 weighted description evidence
- homonyms that appear in business text (`operator`, `pipeline`, `recovery`, `pci`, `real-time`, `streaming`, `cluster`, `capacity`, …) count **half** and need corroboration

This rule was tuned in three measured iterations (§2.5). Loosening it re-introduced false positives such as `payment-integration → Drivers & Hardware Interfaces` (PCI-DSS read as the PCI bus).

### 2.4 Suitability rubric (0–5 per criterion, 35 total)

| | Criterion | How it was measured |
|---|---|---|
| A | Specialty fit | Weighted match strength, capped |
| B | Technical depth | Body length + section count |
| C | Independence | Presence of an explicit mission/responsibility scope |
| D | Executability | Declared tools, declared model, numbered workflow, code blocks |
| E | Output quality | Deliverables / output format / success criteria / handoff language |
| F | Portability | Penalty for `.claude/`, `subagent_type`, Task-tool or plugin-manifest coupling |
| G | Source maintenance | Stars, recency, licence |

Buckets: **ADOPT** ≥27 with F≥4 and D≥3 · **ADAPT** ≥21 · **COMPOSE** ≥15 · **REFERENCE** ≥9 · **REJECT** <9. Copyleft or non-standard licences force REFERENCE regardless of score.

### 2.5 Measured mapping precision

Judged sample, n = 20, fixed seed:

- exact specialty match: **14/20 = 70 %**
- acceptable (right domain, arguable sub-specialty): **17/20 = 85 %**
- wrong: **3/20 = 15 %** (`prompt-engineer → Backend Architecture`, `minecraft-bukkit-pro → Event-Driven Architecture`, `LLM Post-Training Engineer → CI/CD`)

This is the relevance number for this report and it is the number that should gate any future import: **treat every mapping in `02` as a proposal requiring review.**

---

## 3. Repositories examined

| Repository | Licence | Commit | Files | Read | What it actually contains |
|---|---|---|---|---|---|
| msitarzewski/agency-agents | MIT | `dca2ec4` | 435 | full | 284 agent definitions across engineering, security, design, specialised, marketing, GIS, game-dev |
| wshobson/agents | MIT | `e66c24f` | 2,084 | full | 199 agents + 103 slash commands + 185 skills, packaged as 91 Claude Code plugins |
| VoltAgent/awesome-codex-subagents | MIT | `9abe327` | 206 | full | 176 TOML sub-agent definitions in 8 categories |
| autohandai/awesome-sub-agents | MIT | `6be0d1d` | 209 | full | **mirror** of the above (172 agents, 170 identical descriptions) |
| yeaight7/awesome-ai-devtools | MIT | `b49ec80` | 65 | full | 400 tool entries in `data/tools.yml` with per-entry licence |
| mattpocock/skills | MIT | — | 221 | tree | 40 SKILL.md |
| obra/superpowers | MIT | — | 236 | tree | 15 SKILL.md |
| addyosmani/agent-skills | MIT | — | 441 | tree | 26 SKILL.md |
| anthropics/skills | see repo | — | — | tree | 20 SKILL.md + 3 agents |
| lst97/claude-code-sub-agents | see repo | — | 40 | tree | 37 agent definitions, 0 skills |
| hashicorp/agent-skills | MPL-2.0 | — | — | tree | 20 vendor skills (file-level copyleft) |
| cloudflare/security-audit-skill | see repo | — | — | tree | single-purpose security skill |
| affaan-m/ECC | see repo | — | 6,756 | tree | 1,089 SKILL.md + 311 agents — largest library found |
| davepoon/buildwithclaude | see repo | — | 3,898 | tree | 471 skills + 343 agents |

---

## 4. What was actually found

- **831 agent definitions**, median body length ~2,300 characters. These are role prompts with mission, rules and workflow — not one-line stubs.
- **103 commands** (slash-entry workflows) and **185 real skills**.
- **400 tool entries**, each with an explicit licence field (124 of them `not specified` — treat as all-rights-reserved).
- **891 unique names.** 228 rows are duplicates across repositories; the largest single source of duplication is the autohandai mirror.
- Only **~3 % of definitions hard-depend** on a specific runtime (`.claude/`, `subagent_type`, Task API). The corpus is portable **text**, so adaptation cost is editorial, not architectural.

Bucket distribution over the 1,119 non-tool definitions:

| Bucket | Count | Share |
|---|---|---|
| ADOPT CANDIDATE | 4 | 0.4 % |
| ADAPT CANDIDATE | 305 | 27.3 % |
| COMPOSE CANDIDATE | 679 | 60.7 % |
| REFERENCE ONLY | 131 | 11.7 % |
| REJECT | 0 | 0 % |

No definition scored below 9 — the ecosystem's floor is high; the constraint is fit, not quality.

---

## 5. Coverage by team

| Team | Specialties | Covered | Core assets | Sub assets | Skills | Tools |
|---|---|---|---|---|---|---|
| Network Engineering | 8 | 7 (88 %) | 1 | 13 | 7 | 0 |
| Operating Systems Engineering | 10 | 8 (80 %) | 4 | 29 | 4 | 5 |
| AI Engineering | 8 | 8 (100 %) | 7 | 30 | 21 | 54 |
| Backend & Distributed Systems | 12 | 10 (83 %) | 10 | 88 | 30 | 8 |
| Frontend & UI Engineering | 8 | 8 (100 %) | 35 | 49 | 20 | 8 |
| Software Security Engineering | 10 | 10 (100 %) | 16 | 44 | 15 | 1 |
| Deployment Engineering | 10 | 8 (80 %) | 11 | 53 | 20 | 45 |
| Test Engineering | 18 | 14 (78 %) | 12 | 29 | 11 | 16 |
| Software Quality Engineering | 8 | 7 (88 %) | 17 | 25 | 8 | 9 |
| Architecture Engineering | 23 | 16 (70 %) | 10 | 48 | 12 | 0 |

Status split across the 115: **GOOD 16 · PARTIAL 31 · THIN 49 · MENTION ONLY 16 · NOT FOUND 3**.

Specialties with **no dedicated source** (full list in `05`): SDN & NFV, Linux Engineering, Kernel & System Internals, Storage & Data Persistence, Message Brokers & Streaming, Linux & Windows Server Deployment, Serverless Deployment, UAT, Stress Testing, Exploratory Testing, Acceptance & Release Validation, Quality Standards, Serverless Architecture, Edge Architecture, Layered Architecture, SOA, AI & Cognitive Architecture, Agentic & Multi-Agent Architecture, Enterprise Architecture.

Several of these are mentioned hundreds of times inside other agents (Message Brokers & Streaming: 118 documents) — knowledge exists, **dedicated specialists do not**. That distinction is recorded per specialty in `05`.

---

## 6. Arithmetic control of the mission brief

The brief's final checklist was recomputed from the structure itself:

| Quantity | Brief | Recomputed | Verdict |
|---|---|---|---|
| Teams | 10 | 10 | ✅ |
| Specialties | 115 | 115 (8+10+8+12+8+10+10+18+8+23) | ✅ |
| Core agents | 345 | 3 × 115 = 345 | ✅ |
| Sub-agents | 1,150 | 10 × 115 = 1,150 | ✅ |
| Total agents | 1,495 | 345 + 1,150 = 1,495 | ✅ |
| Skills | 2,875 | 25 × 115 = 2,875 | ✅ |
| Tools | 1,150 | 10 × 115 = 1,150 | ✅ |
| **Total assets** | **5,220** | **1,495 + 2,875 + 1,150 = 5,520** | ❌ **brief is 300 low** |

The brief's total of 5,220 is an arithmetic error; the correct target is **5,520**. Every coverage percentage in this report uses 5,520. The structural counts (10 / 115 / 345 / 1,150 / 1,495 / 2,875 / 1,150) are all confirmed and the 115-record requirement is satisfied — `05` contains exactly 115 numbered rows, and `09` contains exactly 115 specialty objects.

---

## 7. Ecosystem quality

**What is genuinely good**

- Definitions are long, structured and opinionated: mission, constraints, workflow, deliverables. Median ~2,300 characters.
- Licence hygiene is decent: 1,253 of 1,519 records are MIT; only 31 carry copyleft or non-standard terms.
- Naming is stable enough to re-index: names are unique slugs, which makes idempotent re-discovery possible.

**What is weak**

- **Duplication is structural.** autohandai is a mirror of VoltAgent; 172 names collide across repositories. Any naive inventory double-counts by ~20 %.
- **Role archetypes beat specialisation.** There are dozens of "backend-architect"-shaped agents and almost nothing for kernel, storage or network automation.
- **Business-role noise.** agency-agents ships marketing, sales, finance, GIS and game-dev agents in the same namespace; ~46 % of its 284 definitions are outside the Software Engineering Unit and must be filtered out.
- **Quotas are far from met everywhere.** Best team reaches 100 % of specialties but only ~20-30 % of the *asset* target; the architecture target of 49 assets/specialty is not reachable from open source at any team.

---

## 8. Best sources to continue from

| Rank | Source | Why |
|---|---|---|
| 1 | `wshobson/agents` | Only corpus that pairs agents **with** commands **and** real skills; plugin grouping maps cleanly onto teams |
| 2 | `msitarzewski/agency-agents` | Deepest single-agent prompts; strongest architecture/design/security content |
| 3 | `yeaight7/awesome-ai-devtools` | The only structured tool catalogue with per-entry licences |
| 4 | `affaan-m/ECC` | 1,089 skills — largest skill pool, unread here (Tier B) |
| 5 | `VoltAgent/awesome-codex-subagents` | Clean TOML, minimal framework coupling, easy to adapt |
| — | `autohandai/awesome-sub-agents` | **Skip** — mirror, adds nothing |

---

## 9. Limits of this research (stated, not hidden)

1. **Tier B repositories were not read.** 9 repositories were counted at tree level only; their 1,700+ skill files could materially change the coverage of AI Engineering and Quality Engineering.
2. **No execution was performed.** Nothing was run, so "executability" (criterion D) means *declared* tooling, not verified behaviour.
3. **Mapping is heuristic, not human-verified end to end.** Precision measured at 70 % exact / 85 % acceptable on 20 items; 657 mappings were not individually read.
4. **Licence verification stops at the repository level** for Tier B; those entries are marked "see repository".
5. **Sub-agent vs agent distinction is approximate.** VoltAgent's TOML files are sub-agents by construction; agency/wshobson markdown could serve either role, and the report classifies by capability, not by packaging.

---

## 10. Mission checklist

- [x] 10 teams covered
- [x] 115 specialties, each with an independent record (`02`, `05`, `09`)
- [x] Specialties without results recorded explicitly (NOT FOUND / MENTION ONLY)
- [x] Counts computed from real data, not README claims
- [x] Duplicates de-duplicated and documented (`06`)
- [x] Every proposed agent has repository, path and commit (`03`)
- [x] Scores and buckets backed by a stated rubric and a measured precision figure
- [x] No code, dependency or file outside `neuromesh/research/open-source-agent-discovery/` changed

**Deliverable status: research complete; import blocked by design.** No source here has been evaluated against NeuroMesh contracts, and no licence clearance has been granted.
