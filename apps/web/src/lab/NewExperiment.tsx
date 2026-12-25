import { useEffect, useMemo, useState } from 'react';
import type { LabExperiment, RecipeField, RecipeSpec } from '@reality/schemas';
import { api } from '../api.ts';
import { Icon } from '../ui/Icon.tsx';

/**
 * Asking the bench something, from the app: write any question and have an experiment made of it,
 * or take one of the examples, and fill in the variants. The form is drawn from what the bench declares it can
 * answer, so a recipe added to the bench shows up here with its own fields and nothing to change
 * in between. What is sent are values, never code.
 */

type Row = Record<string, string>;

const blank = (spec: RecipeSpec): Row => Object.fromEntries(spec.fields.map((f) => [f.key, '']));

/** Only what the person actually filled in goes to the bench. */
const filled = (rows: Row[]): Row[] =>
  rows
    .map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v.trim() !== '')))
    .filter((r) => Object.keys(r).length > 0);

function Field({
  field,
  value,
  onChange,
}: {
  field: RecipeField;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="exp-field">
      <span className="muted small">
        {field.label}
        {field.unit ? ` (${field.unit})` : ''}
      </span>
      <input
        type={field.type === 'number' ? 'number' : 'text'}
        value={value}
        min={field.min}
        max={field.max}
        step="any"
        aria-label={field.label}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/**
 * What the bench offers to fill in. A recipe that only needs a name offers names; one that needs
 * a whole beam offers the beam, so a person can try the interesting case without typing it.
 */
function asSuggestion(got: string | Record<string, string | number>): {
  name: string;
  values: Row;
} {
  if (typeof got === 'string') return { name: got, values: {} };
  const { name, ...rest } = got;
  // Every field of this form is text the person can still change, numbers included.
  return {
    name: String(name ?? ''),
    values: Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, String(v)])),
  };
}

export function NewExperiment({
  onDone,
  onClose,
}: {
  onDone: (run: LabExperiment) => void;
  onClose: () => void;
}) {
  const [recipes, setRecipes] = useState<Record<string, RecipeSpec> | null>(null);
  const [why, setWhy] = useState<string | null>(null);
  const [pick, setPick] = useState<string>('');
  const [question, setQuestion] = useState('');
  const [guess, setGuess] = useState('');
  const [expect, setExpect] = useState('');
  const [measures, setMeasures] = useState('');
  const [unit, setUnit] = useState('');
  const [best, setBest] = useState<'max' | 'min'>('max');
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);
  const [free, setFree] = useState('');
  const [planning, setPlanning] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .labRecipes()
      .then((all) => {
        if (!alive) return;
        setRecipes(all);
        const first = Object.values(all)[0];
        if (first) choose(first);
      })
      .catch((e: unknown) => alive && setWhy(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
    // The recipes are fetched once; choosing the first one is part of that.
  }, []);

  const spec = recipes?.[pick];

  function choose(s: RecipeSpec) {
    setPick(s.id);
    setQuestion(s.question);
    setGuess(s.hypothesis);
    setExpect('');
    setMeasures(s.measures);
    setUnit(s.unit);
    setBest(s.best);
    setRows([blank(s), blank(s)]);
    setWhy(null);
  }

  const names = useMemo(
    () =>
      filled(rows)
        .map((r) => (r.name ?? '').trim())
        .filter(Boolean),
    [rows],
  );

  /** Any question: the bench makes an experiment of it, and the person looks it over before it runs. */
  async function plan() {
    setPlanning(true);
    setWhy(null);
    try {
      const made = await api.askBench(free.trim());
      setRecipes((all) => ({ [made.id]: made, ...all }));
      choose(made);
      setRows((made.suggest ?? []).map(asSuggestion).map((g) => ({ ...g.values, name: g.name })));
      setFree('');
    } catch (e: unknown) {
      setWhy(e instanceof Error ? e.message : String(e));
    } finally {
      setPlanning(false);
    }
  }

  async function forget(id: string) {
    try {
      await api.forgetQuestion(id);
      const left = Object.fromEntries(Object.entries(recipes ?? {}).filter(([k]) => k !== id));
      setRecipes(left);
      const next = Object.values(left)[0];
      if (next) choose(next);
    } catch (e: unknown) {
      setWhy(e instanceof Error ? e.message : String(e));
    }
  }

  async function run() {
    if (!spec) return;
    setRunning(true);
    setWhy(null);
    try {
      const done = await api.runExperiment({
        recipe: spec.id,
        question: question.trim(),
        hypothesis: guess.trim(),
        expect: expect || undefined,
        measures: measures.trim() || undefined,
        unit,
        best,
        variants: filled(rows),
      });
      onDone(done);
    } catch (e: unknown) {
      setWhy(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }

  if (!recipes && !why) return <p className="muted small">Asking the bench what it can answer…</p>;

  if (running) {
    return (
      <div className="lab-reading exp-running">
        <Icon name="flask" />
        <b>{spec?.computes ? 'The programs are working' : 'The bench is measuring'}</b>
        <p>
          {spec?.computes
            ? 'Whoever may compute this is asked, each on two grids, before the bench sees a single number. A program that is new here first has to get three known cases right, which happens once and takes from a minute to a quarter of an hour. Leaving this page does not stop it.'
            : 'Every variant is worked out twice over and held against what is published. Nothing is called a discovery here; the verdict says what each number is.'}
        </p>
        <span className="lab-reading-bar" />
      </div>
    );
  }

  return (
    <div className="exp-form">
      {why && (
        <p className="callout tone-bad" role="alert">
          <Icon name="alert" /> <span>{why}</span>
        </p>
      )}
      <div className="exp-head">
        <strong>Ask the bench</strong>
        <span className="grow" />
        <button className="btn-ghost" onClick={onClose}>
          Close
        </button>
      </div>
      <form
        className="exp-line"
        onSubmit={(e) => {
          e.preventDefault();
          void plan();
        }}
      >
        <label className="exp-field">
          <span className="muted small">ask anything that a number can answer</span>
          <input
            value={free}
            maxLength={1000}
            disabled={planning}
            placeholder="Which of these pipes is the loudest when the wind blows across it?"
            onChange={(e) => setFree(e.target.value)}
            aria-label="Your own question"
          />
        </label>
        <button className="btn" disabled={planning || free.trim().length < 8}>
          {planning ? 'Working it out…' : 'Make an experiment of it'}
        </button>
      </form>
      {[
        { of: 'Your questions', list: Object.values(recipes ?? {}).filter((s) => s.asked) },
        { of: 'Examples', list: Object.values(recipes ?? {}).filter((s) => !s.asked) },
      ]
        .filter((g) => g.list.length > 0)
        .map((g) => (
          <section key={g.of} aria-label={g.of}>
            <span className="muted small">{g.of}</span>
            <ul className="plain exp-recipes">
              {g.list.map((s) => (
                <li key={s.id}>
                  <button
                    className={`chip ${s.id === pick ? 'active' : ''}`}
                    aria-pressed={s.id === pick}
                    onClick={() => choose(s)}
                  >
                    {s.title}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      {spec && (
        <>
          <p className="muted small">{spec.about}</p>
          {spec.asked && (
            <div className="exp-line">
              <details className="small grow">
                <summary>
                  {spec.exam?.length ?? 0} known cases every program has to get right first
                </summary>
                <ul>
                  {(spec.exam ?? []).map((c) => (
                    <li key={c.name}>
                      {c.name}: {Number(c.expect.toPrecision(5))} {spec.unit}{' '}
                      <span className="muted">({c.source})</span>
                    </li>
                  ))}
                </ul>
              </details>
              <button className="btn-ghost" onClick={() => void forget(spec.id)}>
                Forget this question
              </button>
            </div>
          )}
          <label className="exp-field">
            <span className="muted small">the question</span>
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              aria-label="Question"
            />
          </label>
          <label className="exp-field">
            <span className="muted small">your guess</span>
            <input value={guess} onChange={(e) => setGuess(e.target.value)} aria-label="Guess" />
          </label>
          <div className="exp-line">
            <label className="exp-field">
              <span className="muted small">which one the guess names</span>
              <select
                value={expect}
                onChange={(e) => setExpect(e.target.value)}
                aria-label="Expected"
              >
                <option value="">— it names none —</option>
                {names.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="exp-field">
              <span className="muted small">what is measured</span>
              <input
                value={measures}
                onChange={(e) => setMeasures(e.target.value)}
                aria-label="What is measured"
              />
            </label>
            <label className="exp-field exp-narrow">
              <span className="muted small">unit</span>
              <input value={unit} onChange={(e) => setUnit(e.target.value)} aria-label="Unit" />
            </label>
            <label className="exp-field exp-narrow">
              <span className="muted small">best is</span>
              <select
                value={best}
                onChange={(e) => setBest(e.target.value === 'min' ? 'min' : 'max')}
                aria-label="Best is"
              >
                <option value="max">the largest</option>
                <option value="min">the smallest</option>
              </select>
            </label>
          </div>
          {(spec.suggest ?? []).length > 0 && (
            <ul className="plain exp-suggest" aria-label={`Known ${spec.variant_label}s`}>
              {(spec.suggest ?? []).map(asSuggestion).map((got) => (
                <li key={got.name}>
                  <button
                    className="chip"
                    disabled={names.includes(got.name) || names.length >= (spec.max_variants ?? 24)}
                    onClick={() =>
                      setRows((r) => [
                        ...filled(r).map((x) => ({ ...blank(spec), ...x })),
                        { ...blank(spec), ...got.values, name: got.name },
                      ])
                    }
                  >
                    <Icon name="plus" /> {got.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="exp-rows">
            {rows.map((row, i) => (
              <div className="exp-row" key={i}>
                {spec.fields.map((f) => (
                  <Field
                    key={f.key}
                    field={f}
                    value={row[f.key] ?? ''}
                    onChange={(v) =>
                      setRows((all) => all.map((r, n) => (n === i ? { ...r, [f.key]: v } : r)))
                    }
                  />
                ))}
                <button
                  className="btn-ghost exp-drop"
                  aria-label={`Drop ${row.name || `${spec.variant_label} ${i + 1}`}`}
                  onClick={() => setRows((all) => all.filter((_, n) => n !== i))}
                >
                  <Icon name="x" />
                </button>
              </div>
            ))}
          </div>
          {spec.note && <p className="muted small">{spec.note}</p>}
          <div className="exp-line">
            <button
              className="btn-ghost"
              disabled={rows.length >= (spec.max_variants ?? 24)}
              onClick={() => setRows((r) => [...r, blank(spec)])}
            >
              <Icon name="plus" /> One more {spec.variant_label}
            </button>
            <span className="grow" />
            <button className="btn" disabled={names.length === 0} onClick={() => void run()}>
              Run it on the bench
            </button>
          </div>
        </>
      )}
    </div>
  );
}
