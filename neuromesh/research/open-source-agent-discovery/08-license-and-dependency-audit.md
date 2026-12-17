# 08 — Licence & Dependency Audit

This audit is about **redistribution risk and framework coupling**, not about permission to import anything: the mission forbade importing. Every statement below comes from the repository licence files and the definition bodies actually read.

## 8.1 Repository licences

| Repository | Licence (API) | Implication for reuse |
|---|---|---|
| msitarzewski/agency-agents | MIT | permissive; attribution + licence text retained |
| wshobson/agents | MIT | permissive |
| VoltAgent/awesome-codex-subagents | MIT | permissive |
| autohandai/awesome-sub-agents | MIT | permissive, but a mirror (see 06) |
| yeaight7/awesome-ai-devtools | MIT (catalog) | catalogue MIT; **each listed tool carries its own licence** |
| mattpocock/skills | MIT | permissive |
| obra/superpowers | MIT | permissive |
| addyosmani/agent-skills | MIT | permissive |
| anthropics/skills | see repository | not verified in this run (metadata tier) |
| lst97/claude-code-sub-agents | see repository | not verified in this run (metadata tier) |
| hashicorp/agent-skills | MPL-2.0 (per API) | file-level copyleft on modified MPL files |
| cloudflare/security-audit-skill | see repository | not verified in this run (metadata tier) |
| affaan-m/ECC | see repository | not verified in this run (metadata tier) |
| davepoon/buildwithclaude | see repository | not verified in this run (metadata tier) |

Exact per-repository values read from the GitHub API in this run: see `09-research-evidence.json` → `repositories`.

## 8.2 Licence distribution across the 1,519 read records

| Licence | Records |
|---|---|
| MIT | 1253 |
| not specified | 124 |
| Apache-2.0 | 106 |
| AGPL-3.0 | 14 |
| NOASSERTION | 7 |
| GPL-3.0 | 3 |
| FSL-1.1-ALv2 | 2 |
| GPL-3.0-or-later | 1 |
| BSD-3-Clause | 1 |
| Elastic-2.0 | 1 |
| MIT-0 | 1 |
| CC0-1.0 | 1 |
| SSPL-1.0 | 1 |
| LicenseRef-PolyForm-Shield-1.0.0 | 1 |
| BUSL-1.1 | 1 |
| MIT AND Apache-2.0 | 1 |
| W3C | 1 |

## 8.3 Non-permissive entries (blocking for direct reuse)

- Agent Notifications — GPL-3.0-or-later — yeaight7/awesome-ai-devtools `data/tools.yml#agent-notifications`
- Agent QA — FSL-1.1-ALv2 — yeaight7/awesome-ai-devtools `data/tools.yml#agent-qa`
- AIGNE DocSmith — Elastic-2.0 — yeaight7/awesome-ai-devtools `data/tools.yml#aigne-docsmith`
- Browserless — SSPL-1.0 — yeaight7/awesome-ai-devtools `data/tools.yml#browserless`
- DESIGN:OS CLI — LicenseRef-PolyForm-Shield-1.0.0 — yeaight7/awesome-ai-devtools `data/tools.yml#design-os-cli`
- Dify — NOASSERTION — yeaight7/awesome-ai-devtools `data/tools.yml#dify`
- dotskills — AGPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#dotskills`
- Firecrawl — AGPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#firecrawl`
- Grafana GenAI Observability — AGPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#grafana-genai-observability`
- HyperAgent — AGPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#hyperagent`
- Ivy Tendril — FSL-1.1-ALv2 — yeaight7/awesome-ai-devtools `data/tools.yml#ivy-tendril`
- KoboldCpp — AGPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#koboldcpp`
- Langfuse — NOASSERTION — yeaight7/awesome-ai-devtools `data/tools.yml#langfuse`
- Langtrace — AGPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#langtrace`
- LangWatch — BUSL-1.1 — yeaight7/awesome-ai-devtools `data/tools.yml#langwatch`
- Local LLM Docker (mythrantic) — NOASSERTION — yeaight7/awesome-ai-devtools `data/tools.yml#local-llm-docker-mythrantic`
- MCP GitHub Actions — GPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#mcp-github-actions`
- mcp-cli (wong2) — GPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#mcp-cli-wong2`
- Open WebUI Platform — NOASSERTION — yeaight7/awesome-ai-devtools `data/tools.yml#open-webui-platform`
- OpenObserve LLM Observability — AGPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#openobserve-llm-observability`
- Orbi — AGPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#orbi`
- Pleng — AGPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#pleng`
- PostHog LLM Analytics — NOASSERTION — yeaight7/awesome-ai-devtools `data/tools.yml#posthog-llm-analytics`
- Refact.ai — NOASSERTION — yeaight7/awesome-ai-devtools `data/tools.yml#refact-ai`
- Renovate — AGPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#renovate`
- Skyvern — AGPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#skyvern`
- Smithery CLI — AGPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#smithery-cli`
- Smithery MCP Installer Server — GPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#smithery-mcp-installer-server`
- Sweep — NOASSERTION — yeaight7/awesome-ai-devtools `data/tools.yml#sweep`
- TabbyAPI — AGPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#tabbyapi`
- text-generation-webui — AGPL-3.0 — yeaight7/awesome-ai-devtools `data/tools.yml#text-generation-webui`

**31 records** carry a copyleft/non-standard licence. They stay REFERENCE ONLY regardless of quality score.

**0 records** have no licence field at all; a missing licence means *all rights reserved* by default and must be treated as non-reusable.

## 8.4 Framework coupling

| Coupling signal | Definitions |
|---|---|
| declares model | 416 |
| declares tools frontmatter | 202 |
| claude-code coupling | 33 |
| subagent/Task API coupling | 27 |
| plugin manifest reference | 13 |

Only ~3% of definitions hard-depend on a specific agent runtime; the rest are portable markdown/TOML text. That is the single most important portability finding: the corpus is **text, not code**, so adaptation cost is editorial, not architectural.

Tool entries are a different matter: they are links to external products with their own licences, service terms and often paid APIs. None were fetched or installed.

