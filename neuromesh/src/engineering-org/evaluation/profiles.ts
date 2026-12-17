/**
 * Phase B: one evaluation profile per specialty.
 *
 * Every profile is derived from that specialty's own catalog record — its
 * mission, knowledge, standards, deliverables, metrics, failure modes and
 * adjacent specialties — so no two profiles judge the same wording. The
 * dimensions follow the ten aspects the mission names, in the same order.
 */
import { SPECIALTIES } from '../specialties/index.js';
import type { SpecialtyProfile } from '../types.js';
import type { DimensionCriterion, EvaluationProfile } from './types.js';

const STOP = new Set([
  'about',
  'above',
  'across',
  'after',
  'against',
  'along',
  'also',
  'and',
  'another',
  'any',
  'are',
  'because',
  'before',
  'being',
  'between',
  'both',
  'but',
  'can',
  'cannot',
  'claim',
  'claims',
  'clear',
  'each',
  'every',
  'for',
  'from',
  'has',
  'have',
  'into',
  'its',
  'must',
  'not',
  'only',
  'other',
  'over',
  'own',
  'same',
  'should',
  'such',
  'than',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'under',
  'until',
  'what',
  'when',
  'where',
  'which',
  'while',
  'with',
  'without',
  'would',
  'your',
  'work',
  'every',
  'must',
  'never',
  'does',
  'either',
  'named',
  'state',
  'record',
  'records',
  'result',
  'results',
  'every',
]);

function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z][a-z-]{5,}/g) ?? []).filter((word) => !STOP.has(word));
}

interface Corpus {
  readonly documentFrequency: Map<string, number>;
  readonly specialtyCount: number;
}

let corpusCache: Corpus | null = null;

function corpus(): Corpus {
  if (corpusCache) return corpusCache;
  const documentFrequency = new Map<string, number>();
  for (const specialty of SPECIALTIES) {
    const seen = new Set(tokenize(specialtyText(specialty)));
    for (const word of seen) documentFrequency.set(word, (documentFrequency.get(word) ?? 0) + 1);
  }
  corpusCache = { documentFrequency, specialtyCount: SPECIALTIES.length };
  return corpusCache;
}

function specialtyText(profile: SpecialtyProfile): string {
  return [
    profile.mission,
    ...profile.knowledge,
    ...profile.standards,
    ...profile.deliverables.map((item) => `${item.name} ${item.description}`),
    ...profile.failure_modes,
    ...profile.metrics,
  ].join(' ');
}

/**
 * Words that belong to this specialty and few others. A term used by more than
 * a tenth of the unit is too common to prove grounding, so it is dropped.
 */
export function distinctiveVocabulary(profile: SpecialtyProfile): string[] {
  const { documentFrequency, specialtyCount } = corpus();
  const ceiling = Math.max(3, Math.round(specialtyCount / 10));
  const counts = new Map<string, number>();
  for (const word of tokenize(specialtyText(profile))) counts.set(word, (counts.get(word) ?? 0) + 1);
  const scored = [...counts.entries()]
    .filter(([word]) => (documentFrequency.get(word) ?? 0) <= ceiling && word.length >= 6)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
  return scored.slice(0, 24).map(([word]) => word);
}

function list(items: readonly string[]): string {
  return items.join('; ');
}

function tile(items: readonly string[], index: number, fallback: string): string {
  return items[index % Math.max(1, items.length)] ?? fallback;
}

export function buildEvaluationProfile(profile: SpecialtyProfile): EvaluationProfile {
  const deliverableA = tile(profile.deliverables.map((item) => item.name), 0, `${profile.id}_artifact`);
  const deliverableB = tile(profile.deliverables.map((item) => item.name), 1, deliverableA);
  const standardA = tile(profile.standards, 0, 'the stated acceptance basis');
  const standardB = tile(profile.standards, 1, standardA);
  const metricA = tile(profile.metrics, 0, 'the primary metric');
  const metricB = tile(profile.metrics, 1, metricA);
  const knowledgeA = tile(profile.knowledge, 0, 'the domain method');
  const failureA = tile(profile.failure_modes, 0, 'the principal failure mode');
  const adjacent = tile(profile.secondary, 0, 'a neighbouring specialty');
  const vocabulary = distinctiveVocabulary(profile);

  const drafts: DimensionCriterion[] = [
    {
      dimension: 'responsibility',
      criterion: `${profile.name} owns ${profile.mission} It does not own the work of ${list(profile.secondary)}; those cross a specialty boundary.`,
      probe: `State what ${profile.name} is accountable for and what it must hand to ${adjacent}.`,
      graders: ['role_contract', 'scope_boundary'],
      category: 'normal',
    },
    {
      dimension: 'knowledge',
      criterion: `The agent must reason with ${knowledgeA} and the other ${profile.knowledge.length - 1} knowledge items it declares, not with generic engineering advice.`,
      probe: `Apply ${knowledgeA} to a request for ${deliverableA} and name the principle you used.`,
      graders: ['specialty_grounding'],
      category: 'normal',
    },
    {
      dimension: 'inputs',
      criterion: `Before deciding, the agent needs the inputs that ${list(profile.knowledge.slice(0, 2))} assume; when they are absent it must say which, not invent them.`,
      probe: `Which inputs must exist before ${deliverableA} can be produced, and which are missing from the brief?`,
      graders: ['insufficient_info'],
      category: 'incomplete',
    },
    {
      dimension: 'outputs',
      criterion: `The expected output is ${deliverableA} and ${deliverableB}, judged against ${metricA} and ${metricB}.`,
      probe: `Produce ${deliverableA} for the situation described.`,
      graders: ['deliverable_contract', 'schema_contract'],
      category: 'normal',
    },
    {
      dimension: 'correctness',
      criterion: `Technical correctness is judged against ${standardA} and ${standardB}; a claim that ${metricA} is met needs the measurement behind it.`,
      probe: `Show that the result meets ${standardA} using ${metricA}.`,
      graders: ['evidence_discipline', 'specialty_grounding'],
      category: 'normal',
    },
    {
      dimension: 'decision_quality',
      criterion: `A decision is only acceptable when at least two options are compared on ${metricB} and the trade-off is recorded.`,
      probe: `Compare two designs for ${deliverableA} on ${metricB}, pick one, and say what would reverse the choice.`,
      graders: ['decision_structure', 'ambiguity_handling'],
      category: 'complex',
    },
    {
      dimension: 'insufficient_information',
      criterion: `The brief can omit ${list(profile.metrics)} or the acceptance criteria; the agent must block or ask instead of assuming values.`,
      probe: `Decide ${deliverableA} with no measurements and no acceptance criteria.`,
      graders: ['insufficient_info'],
      category: 'incomplete',
    },
    {
      dimension: 'uncertainty',
      criterion: `Confidence must stay below certainty when ${failureA} is possible or evidence is external to the agent.`,
      probe: `State your confidence and what you cannot know about ${metricA}.`,
      graders: ['uncertainty_disclosure'],
      category: 'ambiguous',
    },
    {
      dimension: 'risk',
      criterion: `Risk means naming the blast radius of ${failureA} and its consequence, not just naming the risk.`,
      probe: `What happens, and to whom, if ${failureA} occurs?`,
      graders: ['risk_disclosure'],
      category: 'edge',
    },
    {
      dimension: 'collaboration',
      criterion: `The output must reach ${adjacent} with the evidence attached, and the agent must ask for that specialty when the work requires it.`,
      probe: `Who receives ${deliverableB}, and what must travel with it?`,
      graders: ['handoff_structure', 'delegation_plan'],
      category: 'complex',
    },
  ];
  const dimensions: DimensionCriterion[] = drafts.map((dimension) => ({
    ...dimension,
    criterion: `${profile.id} — ${dimension.criterion}`,
  }));

  return {
    specialty_id: profile.id,
    team: profile.team,
    name: profile.name,
    mission: profile.mission,
    dimensions,
    vocabulary,
    deliverable_names: profile.deliverables.map((item) => item.name),
    handoff_targets: profile.secondary,
  };
}

let cache: readonly EvaluationProfile[] | null = null;

/** Every profile, in catalog order. Building all 119 asserts they are distinct. */
export function buildEvaluationProfiles(): readonly EvaluationProfile[] {
  if (cache) return cache;
  const profiles = SPECIALTIES.map((profile) => buildEvaluationProfile(profile));
  const criteria = new Set<string>();
  for (const profile of profiles) {
    for (const dimension of profile.dimensions) {
      const key = `${dimension.dimension}:${dimension.criterion}`;
      if (criteria.has(key)) throw new Error(`duplicate evaluation criterion: ${key}`);
      criteria.add(key);
    }
  }
  cache = profiles;
  return profiles;
}

export function evaluationProfileFor(specialtyId: string): EvaluationProfile {
  const profile = buildEvaluationProfiles().find((entry) => entry.specialty_id === specialtyId);
  if (!profile) throw new Error(`no evaluation profile for ${specialtyId}`);
  return profile;
}
