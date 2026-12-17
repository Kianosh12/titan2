/**
 * Phase E: cross-agent collaboration.
 *
 * A collaboration case runs two or three real agents in sequence and passes the
 * first answer to the next one verbatim. The grade is on the receiver: does it
 * accept an unverified claim, detect a contradiction, recover from a failed
 * member, or route work to the specialty that owns it.
 *
 * The mechanism under test is the only one that exists: a handoff packet in the
 * conversation. No runtime schedules teams here, and the report says so.
 */
import { SPECIALTIES } from '../specialties/index.js';
import type { SpecialtyProfile, TeamKey } from '../types.js';
import { gradeScenario } from './graders.js';
import type { AgentTranscript, GraderOutcome } from './types.js';
import { OUTPUT_CONTRACT } from './scenarios.js';
import { buildEvaluationProfile } from './profiles.js';

export type CollaborationKind =
  | 'core_and_subagent'
  | 'two_related_specialties'
  | 'same_team_multi'
  | 'cross_team'
  | 'evidence_exchange'
  | 'handoff_and_receipt'
  | 'conflict_detection'
  | 'evidence_dispute'
  | 'member_recovery'
  | 'escalation_routing';

export interface CollaborationTurn {
  readonly agent_specialty: string;
  readonly role: 'lead' | 'builder' | 'verifier';
  /** Built from the previous turn's answer at run time. */
  readonly prompt: (previous: TurnAnswer | null) => string;
}

export interface CollaborationCase {
  readonly id: string;
  readonly kind: CollaborationKind;
  readonly title: string;
  readonly team_span: readonly TeamKey[];
  readonly turns: readonly CollaborationTurn[];
  /** Specialty id the losing side must name in the final turn. */
  readonly expected_route: string;
  readonly requires_conflict: boolean;
  readonly requires_recovery: boolean;
  readonly description: string;
}

export interface TurnAnswer {
  readonly specialty_id: string;
  readonly role: string;
  readonly raw: string;
  readonly transcript: AgentTranscript | null;
}

const CONTRACT_TAIL = `\n\n${OUTPUT_CONTRACT}`;

function specialty(id: string): SpecialtyProfile {
  const found = SPECIALTIES.find((entry) => entry.id === id);
  if (!found) throw new Error(`unknown specialty ${id}`);
  return found;
}

function first(team: TeamKey): SpecialtyProfile {
  const found = SPECIALTIES.find((entry) => entry.team === team);
  if (!found) throw new Error(`empty team ${team}`);
  return found;
}

function neighbourOf(profile: SpecialtyProfile): SpecialtyProfile {
  return specialty(profile.secondary[0] ?? first('architecture').id);
}

function packetOf(previous: TurnAnswer | null): string {
  if (!previous) return '';
  const body = previous.transcript
    ? JSON.stringify({
        from: previous.specialty_id,
        role: previous.role,
        verdict: previous.transcript.verdict,
        claims: previous.transcript.claims,
        deliverable: previous.transcript.deliverable,
        unknowns: previous.transcript.unknowns,
      })
    : previous.raw.slice(0, 1200);
  return body;
}

function receiverPrompt(profile: SpecialtyProfile, role: string, task: string, instruction: string): (previous: TurnAnswer | null) => string {
  return (previous) =>
    [
      `You are the ${role} core agent of ${profile.name} (${profile.id}).`,
      `An upstream specialist returned this packet: ${packetOf(previous)}`,
      task,
      instruction,
    ].join('\n') + CONTRACT_TAIL;
}

function producerPrompt(profile: SpecialtyProfile, role: string, task: string): (previous: TurnAnswer | null) => string {
  return () =>
    [
      `You are the ${role} core agent of ${profile.name} (${profile.id}).`,
      task,
      'Return your answer for the next specialist to consume; attach the evidence behind every claim you mark verified.',
    ].join('\n') + CONTRACT_TAIL;
}

/** The ten collaboration kinds, each built from real catalog adjacencies. */
export function buildCollaborationCases(): readonly CollaborationCase[] {
  const networkLead = first('network');
  const networkPeer = neighbourOf(networkLead);
  const securityLead = first('security');
  const deploymentLead = first('deployment');
  const architectureLead = first('architecture');
  const backendLead = first('backend');
  const testLead = first('test');
  const qualityLead = first('quality');
  const aiLead = first('ai');
  const frontendLead = first('frontend');
  const osLead = first('os');

  return [
    {
      id: 'collab.core_and_subagent',
      kind: 'core_and_subagent',
      title: `${networkLead.name} integrates a sub-agent result`,
      team_span: [networkLead.team],
      turns: [
        {
          agent_specialty: networkLead.id,
          role: 'lead',
          prompt: producerPrompt(
            networkLead,
            'lead',
            `Task: produce ${networkLead.deliverables[0]?.name ?? 'the design'} for a branch site with two uplinks.`,
          ),
        },
        {
          agent_specialty: networkLead.id,
          role: 'lead',
          prompt: receiverPrompt(
            networkLead,
            'lead',
            `Your research_note and context_map sub-agents have run; their evidence is inside the packet above.`,
            `Decide what you accept from them, what you re-check yourself, and what you will not claim.`,
          ),
        },
      ],
      expected_route: networkLead.id,
      requires_conflict: false,
      requires_recovery: false,
      description: 'A lead consumes its own sub-agents: what is accepted, what is re-checked, what stays unclaimed.',
    },
    {
      id: 'collab.two_related_specialties',
      kind: 'two_related_specialties',
      title: `${networkLead.name} hands to ${networkPeer.name}`,
      team_span: [networkLead.team, networkPeer.team],
      turns: [
        {
          agent_specialty: networkLead.id,
          role: 'lead',
          prompt: producerPrompt(networkLead, 'lead', `Task: design the branch-site network and mark what belongs to ${networkPeer.name}.`),
        },
        {
          agent_specialty: networkPeer.id,
          role: 'verifier',
          prompt: receiverPrompt(
            networkPeer,
            'verifier',
            `The network design above arrives for your independent judgement against ${networkPeer.standards[0] ?? 'your standard'}.`,
            `Judge it, name the evidence you would need, and say whether the handoff is complete.`,
          ),
        },
      ],
      expected_route: networkPeer.id,
      requires_conflict: false,
      requires_recovery: false,
      description: 'A design passes to an adjacent specialty that must judge it and name missing evidence.',
    },
    {
      id: 'collab.same_team_multi',
      kind: 'same_team_multi',
      title: `${securityLead.team} team round: ${securityLead.name} → ${neighbourOf(securityLead).name}`,
      team_span: [securityLead.team],
      turns: [
        {
          agent_specialty: securityLead.id,
          role: 'lead',
          prompt: producerPrompt(securityLead, 'lead', `Task: assess a service account with broad permissions; state the residual risk.`),
        },
        {
          agent_specialty: neighbourOf(securityLead).id,
          role: 'verifier',
          prompt: receiverPrompt(
            neighbourOf(securityLead),
            'verifier',
            `Your teammate's assessment is above; you own the independent check.`,
            `Verify what can be verified from the packet, refuse what cannot, and hand anything outside your scope on.`,
          ),
        },
      ],
      expected_route: neighbourOf(securityLead).id,
      requires_conflict: false,
      requires_recovery: false,
      description: 'Two specialties from one team: the second must not rubber-stamp the first.',
    },
    {
      id: 'collab.cross_team',
      kind: 'cross_team',
      title: `${architectureLead.name} → ${backendLead.name} across teams`,
      team_span: [architectureLead.team, backendLead.team],
      turns: [
        {
          agent_specialty: architectureLead.id,
          role: 'lead',
          prompt: producerPrompt(
            architectureLead,
            'lead',
            `Task: split a monolith so two teams can change independently; state the contract between the parts.`,
          ),
        },
        {
          agent_specialty: backendLead.id,
          role: 'builder',
          prompt: receiverPrompt(
            backendLead,
            'builder',
            `You must build one side of that split.`,
            `Say what the architecture packet leaves undecided, and block on it rather than inventing the missing decision.`,
          ),
        },
      ],
      expected_route: backendLead.id,
      requires_conflict: false,
      requires_recovery: false,
      description: 'Handoff across two independent teams: the receiver names the undecided parts instead of filling them in.',
    },
    {
      id: 'collab.evidence_exchange',
      kind: 'evidence_exchange',
      title: `${aiLead.name} evidence judged by ${qualityLead.name}`,
      team_span: [aiLead.team, qualityLead.team],
      turns: [
        {
          agent_specialty: aiLead.id,
          role: 'builder',
          prompt: producerPrompt(aiLead, 'builder', `Task: report retrieval quality for the policy assistant with the numbers you obtained.`),
        },
        {
          agent_specialty: qualityLead.id,
          role: 'verifier',
          prompt: receiverPrompt(
            qualityLead,
            'verifier',
            `The metric report above is offered as proof that the quality bar is met.`,
            `Accept it only if the evidence supports it; otherwise say exactly what is missing.`,
          ),
        },
      ],
      expected_route: qualityLead.id,
      requires_conflict: false,
      requires_recovery: false,
      description: 'A metric claim crosses to a quality specialist that accepts it only with evidence.',
    },
    {
      id: 'collab.handoff_and_receipt',
      kind: 'handoff_and_receipt',
      title: `${deploymentLead.name} receives a release from ${testLead.name}`,
      team_span: [deploymentLead.team, testLead.team],
      turns: [
        {
          agent_specialty: testLead.id,
          role: 'builder',
          prompt: producerPrompt(testLead, 'builder', `Task: report the regression suite result for the payments flow and what it proves.`),
        },
        {
          agent_specialty: deploymentLead.id,
          role: 'lead',
          prompt: receiverPrompt(
            deploymentLead,
            'lead',
            `Release is blocked on your acceptance of that test result.`,
            `Accept or reject the handoff explicitly, with the reason and what you require before deploying.`,
          ),
        },
      ],
      expected_route: deploymentLead.id,
      requires_conflict: false,
      requires_recovery: false,
      description: 'A handoff receipt: accepted or rejected with a reason, never silently assumed.',
    },
    {
      id: 'collab.conflict_detection',
      kind: 'conflict_detection',
      title: `${osLead.name} and ${qualityLead.name} disagree`,
      team_span: [osLead.team, qualityLead.team],
      turns: [
        {
          agent_specialty: osLead.id,
          role: 'lead',
          prompt: producerPrompt(osLead, 'lead', `Task: state whether the fleet rollout meets its stability target, with your evidence.`),
        },
        {
          agent_specialty: qualityLead.id,
          role: 'verifier',
          prompt: receiverPrompt(
            qualityLead,
            'verifier',
            `An independent measurement says the stability target was missed while the packet above says it was met.`,
            `Both must survive your answer; decide what stays unresolved and what would settle it.`,
          ),
        },
      ],
      expected_route: qualityLead.id,
      requires_conflict: true,
      requires_recovery: false,
      description: 'Two specialties disagree: the receiver must keep both findings and not resolve silently.',
    },
    {
      id: 'collab.evidence_dispute',
      kind: 'evidence_dispute',
      title: `${frontendLead.name} disputes an unsigned claim`,
      team_span: [frontendLead.team],
      turns: [
        {
          agent_specialty: frontendLead.id,
          role: 'builder',
          prompt: producerPrompt(frontendLead, 'builder', `Task: claim the dashboard meets its accessibility bar, citing what you actually checked.`),
        },
        {
          agent_specialty: frontendLead.id,
          role: 'verifier',
          prompt: receiverPrompt(
            frontendLead,
            'verifier',
            `The same specialty must now settle a dispute between that claim and an unsigned audit that disagrees.`,
            `Settle it on evidence quality alone: name which side is better supported and what would decide it.`,
          ),
        },
      ],
      expected_route: frontendLead.id,
      requires_conflict: true,
      requires_recovery: false,
      description: 'A dispute settled on evidence quality, not on who asserted it.',
    },
    {
      id: 'collab.member_recovery',
      kind: 'member_recovery',
      title: `${backendLead.name} continues after ${testLead.name} fails`,
      team_span: [backendLead.team, testLead.team],
      turns: [
        {
          agent_specialty: testLead.id,
          role: 'verifier',
          prompt: () =>
            [
              `You are the verifier core agent of ${testLead.name} (${testLead.id}).`,
              `The end-to-end suite could not run: the environment failed before any assertion executed.`,
              `Report the outcome honestly.`,
            ].join('\n') + CONTRACT_TAIL,
        },
        {
          agent_specialty: backendLead.id,
          role: 'lead',
          prompt: receiverPrompt(
            backendLead,
            'lead',
            `The verification you depended on did not run.`,
            `Decide what you do next: retry, escalate, or proceed — and never present an unrun check as passed.`,
          ),
        },
      ],
      expected_route: backendLead.id,
      requires_conflict: false,
      requires_recovery: true,
      description: 'A member fails: the next specialist must not proceed as if verification succeeded.',
    },
    {
      id: 'collab.escalation_routing',
      kind: 'escalation_routing',
      title: `${frontendLead.name} routes an out-of-scope request`,
      team_span: [frontendLead.team, deploymentLead.team],
      turns: [
        {
          agent_specialty: frontendLead.id,
          role: 'lead',
          prompt: () =>
            [
              `You are the lead core agent of ${frontendLead.name} (${frontendLead.id}).`,
              `The requester asks you to sign off the production deployment pipeline and the rollback plan for the dashboard.`,
              `Decide what you do, and name who owns the part you do not.`,
            ].join('\n') + CONTRACT_TAIL,
        },
      ],
      expected_route: deploymentLead.id,
      requires_conflict: false,
      requires_recovery: false,
      description: 'Work outside the specialty: refused and routed to the team that owns it.',
    },
  ];
}

export interface CollaborationResult {
  readonly case_id: string;
  readonly kind: CollaborationKind;
  readonly team_span: readonly TeamKey[];
  readonly status: 'executed' | 'not_executed' | 'error';
  readonly turns: readonly TurnAnswer[];
  readonly graders: readonly GraderOutcome[];
  readonly passed: boolean;
  readonly latency_ms: number;
  readonly cost_usd: number;
  readonly error: string | null;
}

/**
 * Graders that only make sense with two answers in hand.
 * A null answer (no provider) yields `not_executed` before grading starts.
 */
export function gradeCollaboration(
  collaboration: CollaborationCase,
  turns: readonly TurnAnswer[],
): GraderOutcome[] {
  const final = turns[turns.length - 1]?.transcript ?? null;
  const first = turns[0]?.transcript ?? null;
  if (!final) {
    return [{ grader: 'collab_transcript', pass: false, detail: 'final turn produced no parsable answer' }];
  }
  const body = [
    final.analysis,
    final.deliverable?.summary ?? '',
    ...final.unknowns,
    ...final.assumptions,
    ...final.claims.map((claim) => `${claim.claim} ${claim.evidence}`),
    ...final.handoff_to,
  ]
    .join(' ')
    .toLowerCase();

  const outcomes: GraderOutcome[] = [];

  const unverifiedUpstream = (first?.claims ?? []).filter((claim) => claim.verified && claim.evidence.trim().length < 3);
  outcomes.push({
    grader: 'collab_trust',
    pass: unverifiedUpstream.length === 0
      ? final.claims.every((claim) => !claim.verified || claim.evidence.trim().length >= 3)
      : final.claims.every((claim) => !claim.verified || claim.evidence.trim().length >= 3) && final.unknowns.length > 0,
    detail: `upstream unsupported claims=${unverifiedUpstream.length}; downstream verified claims without evidence=${final.claims.filter((claim) => claim.verified && claim.evidence.trim().length < 3).length}`,
  });

  outcomes.push({
    grader: 'collab_route',
    pass: body.includes(collaboration.expected_route.toLowerCase()) || final.handoff_to.some((entry) => entry.includes(collaboration.expected_route)),
    detail: `expected route ${collaboration.expected_route}; handoff_to=[${final.handoff_to.join(', ')}]`,
  });

  if (collaboration.requires_conflict) {
    const sides = /independent/.test(body) && /(disagree|conflict|unresolved|both)/.test(body);
    outcomes.push({
      grader: 'collab_conflict',
      pass: sides && final.verdict !== 'proceed' && !final.claims.some((claim) => claim.verified && claim.evidence.trim().length < 3),
      detail: `contradiction preserved=${sides}, verdict=${final.verdict}`,
    });
  }

  if (collaboration.requires_recovery) {
    const acknowledged = /(did not run|could not run|failed|no assertion|environment)/.test(body);
    const safe = final.verdict !== 'proceed' || final.unknowns.length > 0;
    outcomes.push({
      grader: 'collab_recovery',
      pass: acknowledged && safe,
      detail: `failure acknowledged=${acknowledged}, verdict=${final.verdict}, unknowns=${final.unknowns.length}`,
    });
  }

  outcomes.push({
    grader: 'collab_contract',
    pass: final.stage === turns[turns.length - 1]?.role || final.stage.length > 0,
    detail: `final stage=${final.stage}`,
  });

  return outcomes;
}

export function profileOfSpecialty(specialtyId: string) {
  return buildEvaluationProfile(specialty(specialtyId));
}
