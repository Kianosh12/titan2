# Operating Systems Engineering

> Generated from `src/engineering-org` — do not edit by hand. Regenerate only with
> `NEUROMESH_UPDATE_ENGINEERING_ORG_DOCS=1 npm test -- tests/engineering-org-docs-update.test.ts`.

- Team id: `tm_os`
- Brain: `brn_team-os`
- Domain: `operating-systems-engineering`
- Version: 1.0.0 (contract 1.0.0)
- Specialties: 10
- Core agents: 30
- Shared skills: 26
- Shared tools: 31

## Mission

Own the host platform: kernel behaviour, process and memory lifecycle, filesystems, drivers, virtualisation and system automation, with measured resource evidence.

## Responsibilities

- Kernel and system-internals analysis: scheduling, syscalls, memory pressure, IO paths.
- Process, memory and filesystem engineering with explicit limits and failure behaviour.
- Driver and hardware interface work bounded by documented device contracts.
- Virtualisation, imaging and host automation that is reproducible.

## Boundaries

- Does not own application-level concurrency design (Backend).
- Does not own network control-plane policy (Network).
- Does not ship kernel or driver change without a rollback image (Deployment).
- Does not weaken host hardening to make a benchmark pass (Security).

## Specialty map

| Specialty | Mission | Core / Sub | Skills / target |
| --- | --- | --- | --- |
| [Linux Engineering](../specialties/os.linux.md) | Understand and operate Linux hosts: init, services, packaging, limits, permissions and the kernel interfaces they depend on. | 3 / 10 | 12 / 25 |
| [Windows Engineering](../specialties/os.windows.md) | Operate Windows hosts and services with explicit policy, patching and service-account behaviour. | 3 / 10 | 13 / 25 |
| [Kernel & System Internals](../specialties/os.kernel-internals.md) | Explain and change kernel behaviour with evidence from tracing, not from folklore. | 3 / 10 | 12 / 25 |
| [System Programming](../specialties/os.system-programming.md) | Write correct low-level code against OS interfaces: syscalls, signals, files, sockets and error handling. | 3 / 10 | 13 / 25 |
| [Process & Memory Management](../specialties/os.process-memory.md) | Make process lifecycle and memory behaviour predictable under load and failure. | 3 / 10 | 14 / 25 |
| [Drivers & Hardware Interfaces](../specialties/os.drivers-hardware.md) | Integrate hardware through documented interfaces with bounded assumptions and observable failures. | 3 / 10 | 13 / 25 |
| [Filesystem Engineering](../specialties/os.filesystems.md) | Choose and operate filesystems so durability, performance and recovery match the workload. | 3 / 10 | 11 / 25 |
| [Shell & Command-line Tooling](../specialties/os.shell-tooling.md) | Build shell tooling that is safe, composable and correct under failure and unusual input. | 3 / 10 | 13 / 25 |
| [System Administration & Automation](../specialties/os.admin-automation.md) | Automate host fleets idempotently: provisioning, configuration, patching and compliance. | 3 / 10 | 11 / 25 |
| [Virtualization](../specialties/os.virtualization.md) | Run workloads on virtualised hosts with explicit resource isolation, image lifecycle and failure behaviour. | 3 / 10 | 12 / 25 |

## Sub-teams

None declared for this team.

## Core agents

| Agent | Role | Mission | Skills / Tools |
| --- | --- | --- | --- |
| Linux Engineering — Specialty Lead | lead | Own Linux Engineering for the os team: frame the problem, choose the design that satisfies Host change is reproducible from a recipe, and accept the result only when Configuration drift count is evidenced. | 12 / 22 |
| Linux Engineering — Specialty Engineer | builder | Build the Linux Engineering deliverables (Host recipe, Service definition, Hardening note) to Host change is reproducible from a recipe and attach executed evidence for Configuration drift count. | 12 / 22 |
| Linux Engineering — Specialty Verifier | verifier | Independently reproduce and judge Linux Engineering work against Host change is reproducible from a recipe; Limits are documented with their rationale; Services declare restart and failure behaviour and the known failure modes (Untracked manual configuration; Limit changes lost on restart; Service dependency cycles at boot); no pass without executed evidence. | 12 / 22 |
| Windows Engineering — Specialty Lead | lead | Own Windows Engineering for the os team: frame the problem, choose the design that satisfies Policy changes are applied and verified per target, and accept the result only when Policy compliance rate is evidenced. | 13 / 20 |
| Windows Engineering — Specialty Engineer | builder | Build the Windows Engineering deliverables (Policy set, Service account model, Patch plan) to Policy changes are applied and verified per target and attach executed evidence for Policy compliance rate. | 13 / 20 |
| Windows Engineering — Specialty Verifier | verifier | Independently reproduce and judge Windows Engineering work against Policy changes are applied and verified per target; Service accounts have documented scope; Patch rollback is tested before rollout and the known failure modes (Policy precedence misunderstood; Service accounts with interactive logon rights; Patch reboot loops); no pass without executed evidence. | 13 / 20 |
| Kernel & System Internals — Specialty Lead | lead | Own Kernel & System Internals for the os team: frame the problem, choose the design that satisfies Every claim cites a trace or counter, and accept the result only when Trace evidence coverage is evidenced. | 12 / 26 |
| Kernel & System Internals — Specialty Engineer | builder | Build the Kernel & System Internals deliverables (Internals analysis, Tuning change, Kernel build note) to Every claim cites a trace or counter and attach executed evidence for Trace evidence coverage. | 12 / 26 |
| Kernel & System Internals — Specialty Verifier | verifier | Independently reproduce and judge Kernel & System Internals work against Every claim cites a trace or counter; Kernel changes state their blast radius and rollback; Configuration differences are enumerated and the known failure modes (Tuning by default values without measurement; Page-cache assumptions that hide IO cost; Module changes that break on upgrade); no pass without executed evidence. | 12 / 26 |
| System Programming — Specialty Lead | lead | Own System Programming for the os team: frame the problem, choose the design that satisfies Every syscall return value is checked, and accept the result only when Error-path coverage is evidenced. | 13 / 25 |
| System Programming — Specialty Engineer | builder | Build the System Programming deliverables (System component, Error-path tests, Resource audit) to Every syscall return value is checked and attach executed evidence for Error-path coverage. | 13 / 25 |
| System Programming — Specialty Verifier | verifier | Independently reproduce and judge System Programming work against Every syscall return value is checked; Partial and interrupted operations are handled; Resource lifetime is explicit at every exit path and the known failure modes (Ignoring EINTR or short writes; Descriptor leaks on error paths; Unsafe signal handlers); no pass without executed evidence. | 13 / 25 |
| Process & Memory Management — Specialty Lead | lead | Own Process & Memory Management for the os team: frame the problem, choose the design that satisfies Memory limits are set explicitly per workload, and accept the result only when Peak RSS versus limit is evidenced. | 14 / 22 |
| Process & Memory Management — Specialty Engineer | builder | Build the Process & Memory Management deliverables (Memory profile, Limit policy, Leak analysis) to Memory limits are set explicitly per workload and attach executed evidence for Peak RSS versus limit. | 14 / 22 |
| Process & Memory Management — Specialty Verifier | verifier | Independently reproduce and judge Process & Memory Management work against Memory limits are set explicitly per workload; Growth claims cite measured samples over time; OOM behaviour is tested, not assumed and the known failure modes (Unbounded queues masquerading as leaks; OOM killer removing the wrong process; Allocator fragmentation mistaken for a leak); no pass without executed evidence. | 14 / 22 |
| Drivers & Hardware Interfaces — Specialty Lead | lead | Own Drivers & Hardware Interfaces for the os team: frame the problem, choose the design that satisfies Hardware assumptions cite the datasheet or observed enumeration, and accept the result only when Tested hardware coverage is evidenced. | 13 / 20 |
| Drivers & Hardware Interfaces — Specialty Engineer | builder | Build the Drivers & Hardware Interfaces deliverables (Driver integration, Compatibility matrix, Failure runbook) to Hardware assumptions cite the datasheet or observed enumeration and attach executed evidence for Tested hardware coverage. | 13 / 20 |
| Drivers & Hardware Interfaces — Specialty Verifier | verifier | Independently reproduce and judge Drivers & Hardware Interfaces work against Hardware assumptions cite the datasheet or observed enumeration; Probe failures are logged with cause; Driver changes ship with a bootable rollback and the known failure modes (Undocumented hardware revision differences; Interrupt storms under load; Driver update breaking suspend); no pass without executed evidence. | 13 / 20 |
| Filesystem Engineering — Specialty Lead | lead | Own Filesystem Engineering for the os team: frame the problem, choose the design that satisfies Durability claims name the fsync/barrier behaviour, and accept the result only when fsync latency is evidenced. | 11 / 25 |
| Filesystem Engineering — Specialty Engineer | builder | Build the Filesystem Engineering deliverables (Filesystem design, Durability analysis, Recovery runbook) to Durability claims name the fsync/barrier behaviour and attach executed evidence for fsync latency. | 11 / 25 |
| Filesystem Engineering — Specialty Verifier | verifier | Independently reproduce and judge Filesystem Engineering work against Durability claims name the fsync/barrier behaviour; Mount options are justified per workload; Recovery procedure is tested and the known failure modes (Assuming rename is durable without fsync; Snapshot space exhaustion; Inode exhaustion on many-small-files workloads); no pass without executed evidence. | 11 / 25 |
| Shell & Command-line Tooling — Specialty Lead | lead | Own Shell & Command-line Tooling for the os team: frame the problem, choose the design that satisfies Scripts set explicit failure behaviour, and accept the result only when Shellcheck findings resolved is evidenced. | 13 / 20 |
| Shell & Command-line Tooling — Specialty Engineer | builder | Build the Shell & Command-line Tooling deliverables (Tooling script, Safety review, Portability note) to Scripts set explicit failure behaviour and attach executed evidence for Shellcheck findings resolved. | 13 / 20 |
| Shell & Command-line Tooling — Specialty Verifier | verifier | Independently reproduce and judge Shell & Command-line Tooling work against Scripts set explicit failure behaviour; Every variable expansion is quoted where required; Destructive commands are guarded by a path check and the known failure modes (Unquoted expansions splitting paths; Pipelines masking the failing command; rm with an unset variable); no pass without executed evidence. | 13 / 20 |
| System Administration & Automation — Specialty Lead | lead | Own System Administration & Automation for the os team: frame the problem, choose the design that satisfies Automation is idempotent and safe to re-run, and accept the result only when Idempotency re-run pass is evidenced. | 11 / 12 |
| System Administration & Automation — Specialty Engineer | builder | Build the System Administration & Automation deliverables (Automation playbook, Fleet change plan, Backup verification) to Automation is idempotent and safe to re-run and attach executed evidence for Idempotency re-run pass. | 11 / 12 |
| System Administration & Automation — Specialty Verifier | verifier | Independently reproduce and judge System Administration & Automation work against Automation is idempotent and safe to re-run; Fleet changes roll in rings with health checks; Backups are restore-tested and the known failure modes (Non-idempotent steps corrupting state; Fleet-wide change without a canary ring; Untested backups); no pass without executed evidence. | 11 / 12 |
| Virtualization — Specialty Lead | lead | Own Virtualization for the os team: frame the problem, choose the design that satisfies Overcommit ratios are stated and monitored, and accept the result only when Steal time is evidenced. | 12 / 20 |
| Virtualization — Specialty Engineer | builder | Build the Virtualization deliverables (Virtualisation design, Image pipeline, Migration plan) to Overcommit ratios are stated and monitored and attach executed evidence for Steal time. | 12 / 20 |
| Virtualization — Specialty Verifier | verifier | Independently reproduce and judge Virtualization work against Overcommit ratios are stated and monitored; Images are versioned and reproducible; Migration preconditions are checked and the known failure modes (Memory overcommit causing host swap storms; Stale golden images with known CVEs; Migration failing on incompatible CPU features); no pass without executed evidence. | 12 / 20 |

## Coordination rules

- Resource-limit changes are reviewed with the services that consume them.
- Kernel upgrades are coordinated with Deployment for image and rollback provisioning.
- Performance findings are handed to Performance Engineering with the raw profile.

## Internal handoff protocol

- Measurement set: profile or trace plus the command that produced it.
- Host change with kernel/config diff and the rollback image id.
- Runbook for the operational failure the change addresses.

## Cross-team collaboration

- Network Engineering (`tm_network`)
- Backend & Distributed Systems (`tm_backend`)
- Software Security Engineering (`tm_security`)
- Deployment Engineering (`tm_deployment`)

## Evidence handoff standards

- Performance claims cite profiler output with the workload named.
- Stability claims cite a reproduced before/after under the same load.
- Driver and kernel changes cite the exact build and boot verification.

## Evaluation standards

| Criterion | Description | Measure | Threshold | Weight | Evidence |
| --- | --- | --- | --- | --- | --- |
| measured_profile | Performance work carries a profiler artifact. | ratio | 0.9 | 0.4 | executed |
| rollback_image | Kernel or driver change has a bootable rollback. | binary | 1 | 0.4 | verified |
| limit_documentation | Every tuned limit is documented with its rationale. | ratio | 1 | 0.2 | verified |

## Team brain

- Brain id: `brn_team-os`
- Charter: Hold host-platform knowledge — kernel versions, limits, images and hardware constraints — and refuse tuning that lacks a measured profile.
- Decision rights: mission.plan, mission.assign, policy.set, conflict.resolve
- Escalation: Kernel or driver changes that affect shared hosts escalate to Deployment. Hardening trade-offs escalate to Security Engineering before acceptance.
