import type { BotLesson, EquipmentItem, Expertise, OwnTool } from '@reality/schemas';

const STATE: Record<EquipmentItem['status'], [string, string]> = {
  ready: ['✓', 'tested'],
  failed: ['✗', 'did not work'],
  refused: ['✗', 'stopped by a check'],
  waiting: ['…', 'waiting'],
  denied: ['–', 'not allowed'],
};

/** An expert's sources, and the worked examples from them it reproduced (compared by code). */
export function LibraryView({
  library,
  proofs,
}: {
  library: { id: number; title: string; origin: string }[];
  proofs: { task: string; expected: number; got: number | null; passed: boolean }[];
}) {
  if (library.length === 0 && proofs.length === 0) return null;
  const passed = proofs.filter((p) => p.passed).length;
  return (
    <details>
      <summary className="small">
        Library ({library.length} {library.length === 1 ? 'source' : 'sources'}
        {proofs.length ? `, ${passed} of ${proofs.length} skills proven` : ''})
      </summary>
      <ul className="plain equipment-list small">
        {proofs.map((p) => (
          <li key={`proof:${p.task}`}>
            <span className={`equipment-mark state-${p.passed ? 'ready' : 'failed'}`}>
              {p.passed ? '✓' : '✗'}
            </span>{' '}
            <strong>{p.task}</strong>{' '}
            <span className="muted">
              source {p.expected}, got {p.got ?? 'no number'}
            </span>
          </li>
        ))}
        {library.map((s) => (
          <li key={`source:${s.id}`} title={s.origin}>
            <span className="muted">L{s.id}</span> {s.title}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** What a bot fetched for its work and the tools it built, with what code found. */
export function EquipmentView({
  equipment,
  tools,
}: {
  equipment: EquipmentItem[];
  tools: Omit<OwnTool, 'command'>[];
}) {
  if (equipment.length === 0 && tools.length === 0) return null;
  const ready = equipment.filter((e) => e.status === 'ready').length;
  return (
    <details>
      <summary className="small">
        Equipment ({ready} tested{tools.length ? `, ${tools.length} own tools` : ''})
      </summary>
      <ul className="plain equipment-list small">
        {equipment.map((e) => {
          const [mark, label] = STATE[e.status];
          return (
            <li key={`${e.kind}:${e.manager}:${e.name}`} title={e.detail}>
              <span className={`equipment-mark state-${e.status}`} aria-label={label}>
                {mark}
              </span>{' '}
              <strong>{e.name}</strong>
              {e.version ? ` ${e.version}` : ''}{' '}
              <span className="muted">
                {e.manager === 'web' ? 'web' : e.manager}
                {e.need ? ` · ${e.need}` : ''}
                {e.status !== 'ready' ? ` · ${label}` : ''}
              </span>
            </li>
          );
        })}
        {tools.map((t) => (
          <li key={`tool:${t.name}`} title={t.description}>
            <span className="equipment-mark state-ready">✓</span> <strong>my_{t.name}</strong>{' '}
            <span className="muted">
              own tool · {t.description} · used {t.uses}×
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

const SECTIONS: [keyof Omit<Expertise, 'field'>, string][] = [
  ['methods', 'Methods and standards'],
  ['qualityBar', 'Quality bar'],
  ['pitfalls', 'Watches for'],
  ['sanityChecks', 'Plausibility checks'],
  ['tools', 'Programs and sources'],
];

/** How a specialist works: its field, then what a senior in that field holds to, folded. */
export function ExpertiseView({ expertise, name }: { expertise: Expertise; name: string }) {
  const filled = SECTIONS.filter(([key]) => expertise[key].length > 0);
  return (
    <div className="expertise">
      <span className="expertise-field small">{expertise.field}</span>
      {filled.length > 0 && (
        <details>
          <summary className="small">How {name} works</summary>
          <dl className="team-terms small">
            {filled.map(([key, label]) => (
              <div key={key} className="expertise-row">
                <dt>{label}</dt>
                <dd>
                  <ul className="plain">
                    {expertise[key].map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}

/** What a bot learned in earlier jobs: its own lessons, and how its jobs ended. */
export function LessonsView({ lessons }: { lessons: BotLesson[] }) {
  if (lessons.length === 0) return null;
  const own = lessons.filter((l) => l.kind === 'lesson');
  const ends = lessons.filter((l) => l.kind === 'outcome');
  return (
    <details>
      <summary className="small">
        Learned in earlier jobs ({own.length} {own.length === 1 ? 'lesson' : 'lessons'},{' '}
        {ends.length} {ends.length === 1 ? 'job' : 'jobs'})
      </summary>
      {own.length > 0 && (
        <ul className="plain lessons small">
          {own.map((l) => (
            <li key={l.id}>{l.text}</li>
          ))}
        </ul>
      )}
      {ends.length > 0 && (
        <ul className="plain lessons small muted">
          {ends.map((l) => (
            <li key={l.id}>{l.text}</li>
          ))}
        </ul>
      )}
    </details>
  );
}
