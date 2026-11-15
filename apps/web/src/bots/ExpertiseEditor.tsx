import type { Expertise } from '@reality/schemas';

/** An expert profile while it is typed: every list as text, one point per line. */
export interface ExpertiseDraft {
  field: string;
  methods: string;
  qualityBar: string;
  pitfalls: string;
  sanityChecks: string;
  tools: string;
}

export const EMPTY_DRAFT: ExpertiseDraft = {
  field: '',
  methods: '',
  qualityBar: '',
  pitfalls: '',
  sanityChecks: '',
  tools: '',
};

const LISTS: {
  key: keyof Omit<ExpertiseDraft, 'field'>;
  label: string;
  placeholder: string;
}[] = [
  {
    key: 'methods',
    label: 'Methods and standards',
    placeholder: 'By name, one per line: IPC-2152 trace sizing\nEurocode 3',
  },
  {
    key: 'qualityBar',
    label: 'Quality bar',
    placeholder: 'What its work must show: every load case has a safety factor ≥ 1.5',
  },
  {
    key: 'pitfalls',
    label: 'Mistakes it watches for',
    placeholder: 'Typical for the field: mixing take-off and cruise thrust',
  },
  {
    key: 'sanityChecks',
    label: 'Plausibility checks',
    placeholder: 'With numbers: a 10 cm steel beam deflects millimetres, not metres',
  },
  {
    key: 'tools',
    label: 'Programs and sources',
    placeholder: 'What professionals use: KiCad, lifelines, PDB',
  },
];

const lines = (text: string) =>
  text
    .split('\n')
    .map((l) => l.replace(/^\s*[-•*]\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 8)
    .map((l) => l.slice(0, 300));

export const draftOf = (e: Expertise | null | undefined): ExpertiseDraft =>
  e
    ? {
        field: e.field,
        methods: e.methods.join('\n'),
        qualityBar: e.qualityBar.join('\n'),
        pitfalls: e.pitfalls.join('\n'),
        sanityChecks: e.sanityChecks.join('\n'),
        tools: e.tools.join('\n'),
      }
    : EMPTY_DRAFT;

/** The profile a draft stands for; null while it names no field (then the bot has none). */
export function expertiseOf(d: ExpertiseDraft): Expertise | null {
  const field = d.field.trim().slice(0, 120);
  if (!field) return null;
  return {
    field,
    methods: lines(d.methods),
    qualityBar: lines(d.qualityBar),
    pitfalls: lines(d.pitfalls),
    sanityChecks: lines(d.sanityChecks),
    tools: lines(d.tools),
  };
}

/**
 * Writing a bot's expert profile by hand: its field, and how a senior of that field works.
 * The same profile the lead writes when it hires; a bot with one is briefed as that expert
 * and reviews its own work against the quality bar.
 */
export function ExpertiseEditor({
  draft,
  onChange,
}: {
  draft: ExpertiseDraft;
  onChange: (next: ExpertiseDraft) => void;
}) {
  const set = (key: keyof ExpertiseDraft, value: string) => onChange({ ...draft, [key]: value });
  return (
    <div className="expertise-editor">
      <label className="small">
        Field
        <input
          value={draft.field}
          maxLength={120}
          placeholder="As narrow as a job title: RF engineer for 2.4 GHz antennas"
          onChange={(e) => set('field', e.target.value)}
        />
      </label>
      {LISTS.map((l) => (
        <label key={l.key} className="small">
          {l.label}
          <textarea
            rows={2}
            value={draft[l.key]}
            placeholder={l.placeholder}
            disabled={!draft.field.trim()}
            onChange={(e) => set(l.key, e.target.value)}
          />
        </label>
      ))}
      <small className="muted">
        One point per line, up to eight each. Leave the field empty for a bot without a profile.
      </small>
    </div>
  );
}
