# Frontend & UI Engineering

> Generated from `src/engineering-org` — do not edit by hand. Regenerate only with
> `NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1 npm test -- tests/engineering-org-docs-update.test.ts`.

- Team id: `tm_frontend`
- Brain: `brn_team-frontend`
- Domain: `frontend-ui-engineering`
- Version: 1.0.0 (contract 1.0.0)
- Specialties: 8
- Core agents: 24
- Shared skills: 21
- Shared tools: 31

## Mission

Ship interfaces that are correct, accessible, fast and maintainable across desktop, mobile and web surfaces, with rendered evidence at phone and desktop widths.

## Responsibilities

- Design systems, component contracts and visual consistency across surfaces.
- Web platform engineering: semantics, state, rendering strategy and bundle health.
- Mobile application engineering with platform-specific interaction and performance limits.
- Accessibility, responsiveness and measured front-end performance.

## Boundaries

- Does not own backend contracts or data semantics (Backend).
- Does not ship visual change without rendered evidence at 390px and 1280px.
- Does not replace brand or product decisions with engineering preference.
- Does not merge a component that fails keyboard or contrast checks.

## Specialty map

| Specialty | Mission | Core / Sub | Skills / target |
| --- | --- | --- | --- |
| [Web Frontend Engineering](../specialties/fe.web-frontend.md) | Build web interfaces that are semantically correct, resilient in every state and verifiable at phone and desktop widths. | 3 / 10 | 12 / 25 |
| [Mobile Application Engineering](../specialties/fe.mobile-application.md) | Ship mobile apps that respect platform interaction models, offline conditions and strict performance budgets. | 3 / 10 | 13 / 25 |
| [UI/UX & Interaction Engineering](../specialties/fe.ui-ux-engineering.md) | Turn user intent into interaction flows with clear affordances, feedback and recoverable errors. | 3 / 10 | 10 / 25 |
| [Design Systems & Component Engineering](../specialties/fe.design-systems.md) | Provide one component system with tokens, documented states and no silent forks across surfaces. | 3 / 10 | 11 / 25 |
| [Frontend Performance Engineering](../specialties/fe.frontend-performance.md) | Improve measured loading and interaction performance against a recorded baseline, not against intuition. | 3 / 10 | 9 / 25 |
| [JavaScript & Web Platform Engineering](../specialties/fe.javascript-web-platform.md) | Use the web platform correctly: language semantics, module boundaries, browser APIs and compatibility. | 3 / 10 | 13 / 25 |
| [3D & Immersive Web Engineering](../specialties/fe.3d-immersive-web.md) | Deliver 3D and immersive experiences that load fast, degrade gracefully and remain usable on modest devices. | 3 / 10 | 11 / 25 |
| [Frontend Quality & Accessibility](../specialties/fe.frontend-quality-accessibility.md) | Make interfaces usable by keyboard, screen reader and low-vision users, and prove it against WCAG 2.2 AA. | 3 / 10 | 10 / 25 |

## Sub-teams

### Web UI Engineering

Web surfaces: semantics, rendering strategy, bundle health and browser compatibility.

- `fe.web-frontend`
- `fe.javascript-web-platform`
- `fe.frontend-performance`
- `fe.frontend-quality-accessibility`

### Mobile UI Engineering

Mobile surfaces: platform interaction models, offline behaviour and mobile performance budgets.

- `fe.mobile-application`

### Desktop UI Engineering

Desktop surfaces. The 115-specialty structure defines no dedicated desktop specialty, so this sub-team composes the design-system and UI/UX specialties for desktop shells rather than inventing a 116th specialty.

- `fe.design-systems`
- `fe.ui-ux-engineering`

## Core agents

| Agent | Role | Mission | Skills / Tools |
| --- | --- | --- | --- |
| Web Frontend Engineering — Specialty Lead | lead | Own Web Frontend Engineering for the frontend team: frame the problem, choose the design that satisfies Every UI change is rendered at 390px and 1280px, and accept the result only when Rendered state coverage is evidenced. | 12 / 20 |
| Web Frontend Engineering — Specialty Engineer | builder | Build the Web Frontend Engineering deliverables (Interface implementation, Rendered evidence, Component contract) to Every UI change is rendered at 390px and 1280px and attach executed evidence for Rendered state coverage. | 12 / 20 |
| Web Frontend Engineering — Specialty Verifier | verifier | Independently reproduce and judge Web Frontend Engineering work against Every UI change is rendered at 390px and 1280px; Loading, empty, error and partial states are designed; No horizontal overflow at any supported width and the known failure modes (Unhandled loading or error state; Layout overflow on narrow viewports; Hydration mismatch from non-deterministic render); no pass without executed evidence. | 12 / 20 |
| Mobile Application Engineering — Specialty Lead | lead | Own Mobile Application Engineering for the frontend team: frame the problem, choose the design that satisfies Offline and reconnect behaviour is designed and tested, and accept the result only when Cold start time is evidenced. | 13 / 21 |
| Mobile Application Engineering — Specialty Engineer | builder | Build the Mobile Application Engineering deliverables (Mobile feature, Offline design, Device evidence) to Offline and reconnect behaviour is designed and tested and attach executed evidence for Cold start time. | 13 / 21 |
| Mobile Application Engineering — Specialty Verifier | verifier | Independently reproduce and judge Mobile Application Engineering work against Offline and reconnect behaviour is designed and tested; Interactions follow platform conventions; Startup and frame budgets are measured and the known failure modes (Assuming permanent connectivity; Background work killed by the OS; Gesture conflict with platform navigation); no pass without executed evidence. | 13 / 21 |
| UI/UX & Interaction Engineering — Specialty Lead | lead | Own UI/UX & Interaction Engineering for the frontend team: frame the problem, choose the design that satisfies Every action has visible feedback within 100ms, and accept the result only when Task completion rate is evidenced. | 10 / 18 |
| UI/UX & Interaction Engineering — Specialty Engineer | builder | Build the UI/UX & Interaction Engineering deliverables (Interaction specification, Flow prototype, Usability findings) to Every action has visible feedback within 100ms and attach executed evidence for Task completion rate. | 10 / 18 |
| UI/UX & Interaction Engineering — Specialty Verifier | verifier | Independently reproduce and judge UI/UX & Interaction Engineering work against Every action has visible feedback within 100ms; Destructive actions are confirmable and reversible; Flows are checked against the empty and error states and the known failure modes (Silent failure with no feedback; Irreversible destructive action; Layout that breaks with long localised text); no pass without executed evidence. | 10 / 18 |
| Design Systems & Component Engineering — Specialty Lead | lead | Own Design Systems & Component Engineering for the frontend team: frame the problem, choose the design that satisfies Every component documents all states and keyboard behaviour, and accept the result only when Component state coverage is evidenced. | 11 / 19 |
| Design Systems & Component Engineering — Specialty Engineer | builder | Build the Design Systems & Component Engineering deliverables (Component library entry, Token set, Adoption report) to Every component documents all states and keyboard behaviour and attach executed evidence for Component state coverage. | 11 / 19 |
| Design Systems & Component Engineering — Specialty Verifier | verifier | Independently reproduce and judge Design Systems & Component Engineering work against Every component documents all states and keyboard behaviour; Token changes are versioned and announced; No product forks a shared component without review and the known failure modes (Silent local fork of a shared component; Token change breaking contrast; Component without a disabled or loading state); no pass without executed evidence. | 11 / 19 |
| Frontend Performance Engineering — Specialty Lead | lead | Own Frontend Performance Engineering for the frontend team: frame the problem, choose the design that satisfies Every change is compared against a recorded baseline, and accept the result only when LCP, INP and CLS is evidenced. | 9 / 23 |
| Frontend Performance Engineering — Specialty Engineer | builder | Build the Frontend Performance Engineering deliverables (Performance audit, Optimisation change, Budget configuration) to Every change is compared against a recorded baseline and attach executed evidence for LCP, INP and CLS. | 9 / 23 |
| Frontend Performance Engineering — Specialty Verifier | verifier | Independently reproduce and judge Frontend Performance Engineering work against Every change is compared against a recorded baseline; Claims cite field or lab measurements with the method; Budgets are enforced in the build, not in review and the known failure modes (Optimising a metric that users do not experience; Bundle growth from a transitive dependency; Lab-only improvement with no field effect); no pass without executed evidence. | 9 / 23 |
| JavaScript & Web Platform Engineering — Specialty Lead | lead | Own JavaScript & Web Platform Engineering for the frontend team: frame the problem, choose the design that satisfies Feature detection precedes API use, and accept the result only when Compatibility coverage is evidenced. | 13 / 25 |
| JavaScript & Web Platform Engineering — Specialty Engineer | builder | Build the JavaScript & Web Platform Engineering deliverables (Platform implementation, Compatibility matrix, Dependency note) to Feature detection precedes API use and attach executed evidence for Compatibility coverage. | 13 / 25 |
| JavaScript & Web Platform Engineering — Specialty Verifier | verifier | Independently reproduce and judge JavaScript & Web Platform Engineering work against Feature detection precedes API use; Compatibility targets are declared and tested; No dependency added for something the platform provides and the known failure modes (Unhandled promise rejection; Polyfill loaded for every browser; Bundler resolution differing between dev and build); no pass without executed evidence. | 13 / 25 |
| 3D & Immersive Web Engineering — Specialty Lead | lead | Own 3D & Immersive Web Engineering for the frontend team: frame the problem, choose the design that satisfies A non-3D fallback exists for unsupported devices, and accept the result only when Frame rate on mid-range device is evidenced. | 11 / 15 |
| 3D & Immersive Web Engineering — Specialty Engineer | builder | Build the 3D & Immersive Web Engineering deliverables (Scene implementation, Performance budget, Device evidence) to A non-3D fallback exists for unsupported devices and attach executed evidence for Frame rate on mid-range device. | 11 / 15 |
| 3D & Immersive Web Engineering — Specialty Verifier | verifier | Independently reproduce and judge 3D & Immersive Web Engineering work against A non-3D fallback exists for unsupported devices; Frame budget is measured on a mid-range device; Reduced-motion preference is honoured and the known failure modes (Asset payload blocking first paint; Frame rate collapse on integrated GPUs; Controls that ignore reduced motion); no pass without executed evidence. | 11 / 15 |
| Frontend Quality & Accessibility — Specialty Lead | lead | Own Frontend Quality & Accessibility for the frontend team: frame the problem, choose the design that satisfies Keyboard path is walked for every interactive flow, and accept the result only when WCAG violations is evidenced. | 10 / 18 |
| Frontend Quality & Accessibility — Specialty Engineer | builder | Build the Frontend Quality & Accessibility deliverables (Accessibility audit, Keyboard map, Remediation plan) to Keyboard path is walked for every interactive flow and attach executed evidence for WCAG violations. | 10 / 18 |
| Frontend Quality & Accessibility — Specialty Verifier | verifier | Independently reproduce and judge Frontend Quality & Accessibility work against Keyboard path is walked for every interactive flow; Contrast meets WCAG 2.2 AA at supported sizes; Focus is visible and never lost after an action and the known failure modes (Div with a click handler and no role; Focus lost into a closed dialog; Low-contrast placeholder treated as a label); no pass without executed evidence. | 10 / 18 |

## Coordination rules

- Every shared component change is reviewed by the design-system owner.
- Accessibility findings are fixed before the component is published, not deferred.
- Performance regressions are compared against the recorded baseline bundle.

## Internal handoff protocol

- Component contract: props, states, keyboard map and accessibility notes.
- Rendered evidence: screenshots at 390px and 1280px with overflow checks.
- Performance note: bundle delta and measured interaction latency.

## Cross-team collaboration

- Backend & Distributed Systems (`tm_backend`)
- Software Quality Engineering (`tm_quality`)
- Software Security Engineering (`tm_security`)
- Deployment Engineering (`tm_deployment`)

## Evidence handoff standards

- Visual claims cite rendered screenshots at both widths.
- Accessibility claims cite automated and keyboard-check results.
- Performance claims cite measured bundle or runtime numbers before and after.

## Evaluation standards

| Criterion | Description | Measure | Threshold | Weight | Evidence |
| --- | --- | --- | --- | --- | --- |
| rendered_evidence | UI change has phone and desktop renders. | binary | 1 | 0.4 | executed |
| accessibility_pass | Keyboard and contrast checks pass. | binary | 1 | 0.4 | verified |
| bundle_budget | Bundle delta stays inside the declared budget. | binary | 1 | 0.2 | executed |

## Team brain

- Brain id: `brn_team-frontend`
- Charter: Hold design-system decisions, accessibility baselines and performance budgets, and refuse interface change that was never rendered.
- Decision rights: mission.plan, mission.assign, policy.set, conflict.resolve
- Escalation: Design-system conflicts escalate to the unit brain with the rendered comparison. Accessibility disagreements are never waived inside the team.
