import { useState } from 'react';
import type { ChatCard } from '@reality/schemas';
import { Icon } from '../ui/Icon.tsx';

type LabCard = Extract<ChatCard, { kind: 'lab' }>;
type Row = Record<string, unknown>;

const FILES: [string, string][] = [
  ['board.kicad_pcb', 'KiCad board'],
  ['copper_top.gtl', 'Gerber top'],
  ['copper_bottom.gbl', 'Gerber bottom'],
  ['outline.gko', 'Gerber outline'],
  ['drill.drl', 'Drill'],
];

/** What the check found on a board. The board itself is built and seen in KiCad, on the bot's screen. */
export function PcbView({ card, rows }: { card: LabCard; rows: Row[] }) {
  if (card.summary.engine === 'kicad9') return <KicadBoardView card={card} />;
  const s = card.summary;
  const edges = rows.filter((r) => r.kind === 'edge');
  const W = Math.max(1, ...edges.map((r) => Number(r.x2)));
  const H = Math.max(1, ...edges.map((r) => Number(r.y2)));
  const unrouted = (s.unrouted as string[] | undefined) ?? [];
  const pourNets = (s.pour_nets as string[] | undefined) ?? [];
  // The lab's own copper files have no plane in them; KiCad's in the project folder do.
  const files = (card.files ?? []).filter(
    (f) =>
      FILES.some(([name]) => name === f.name) && (!pourNets.length || f.name === 'board.kicad_pcb'),
  );

  return (
    <>
      <dl className="lab-facts">
        {[
          ['Board', `${W} × ${H} mm`],
          ['Parts / nets', `${String(s.parts)} / ${String(s.nets)}`],
          ['Nets routed', `${String(s.nets_routed)} of ${String(s.nets)}`],
          ['Track length', `${Number(s.track_length_mm).toFixed(1)} mm`],
          ['Vias', String(s.vias)],
          ['Design-rule violations', String(s.drc_violations)],
        ].map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {pourNets.length > 0 && (
        <p className="muted small">
          {pourNets.join(', ')} joins through a copper plane: KiCad fills it on the bot's computer
          and its own rule check judges it. Fabrication files with the plane are in the project
          folder.
        </p>
      )}
      {unrouted.length > 0 && (
        <p className="bad small">
          Not routed: {unrouted.join(', ')}.{' '}
          {s.hand_edited
            ? 'The saved file leaves this open: connect it again in KiCad and check once more.'
            : 'Try a larger board, more spacing or fewer layers of constraints.'}
        </p>
      )}
      {files.length > 0 && (
        <div className="pcb-files">
          {FILES.map(([name, label]) => {
            const f = files.find((x) => x.name === name);
            return f ? (
              <a key={name} className="btn-ghost small" href={`/api/files/${f.id}?download=1`}>
                <Icon name="file" size={13} /> {label}
              </a>
            ) : null;
          })}
        </div>
      )}
    </>
  );
}

const VIEWS: [string, string][] = [
  ['render_iso.png', '3D'],
  ['render_top.png', 'Top'],
  ['render_bottom.png', 'Bottom'],
  ['schematic.svg', 'Schematic'],
];
const KICAD_FILES: [string, string][] = [
  ['board.kicad_pcb', 'KiCad board'],
  ['gerbers.zip', 'Gerbers and drill'],
  ['board.step', 'STEP model'],
  ['schematic.pdf', 'Schematic (PDF)'],
  ['schematic.kicad_sch', 'KiCad schematic'],
  ['kicad_drc.json', 'KiCad rule check'],
];

/** A board from KiCad 9: as it looks (KiCad's own renders), what KiCad's check found, its files. */
function KicadBoardView({ card }: { card: LabCard }) {
  const s = card.summary;
  const files = card.files ?? [];
  const views = VIEWS.filter(([name]) => files.some((f) => f.name === name));
  const [view, setView] = useState(views[0]?.[0] ?? '');
  const shown = files.find((f) => f.name === view);
  const electrical = s.electrical as
    | { passed?: boolean; covered?: boolean; failed?: { detail: string }[]; rules_passed?: number }
    | undefined;
  const unrouted = (s.unrouted as string[] | undefined) ?? [];
  const failed = electrical?.failed ?? [];
  const wrongPins = (s.circuit_mismatches as string[] | undefined) ?? [];
  return (
    <>
      {shown && (
        <figure className={`pcb-render${view === 'schematic.svg' ? ' paper' : ''}`}>
          <a href={`/api/files/${shown.id}`} target="_blank" rel="noreferrer" title="Full size">
            <img
              src={`/api/files/${shown.id}`}
              alt={`The board, ${view.replace('render_', '').replace('.png', '')} view`}
            />
          </a>
          {views.length > 1 && (
            <div className="seg pcb-render-views" role="tablist" aria-label="View">
              {views.map(([name, label]) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  aria-selected={view === name}
                  className={view === name ? 'on' : ''}
                  onClick={() => setView(name)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </figure>
      )}
      <dl className="lab-facts">
        {[
          ['Board', `${String(s.board_width_mm)} × ${String(s.board_height_mm)} mm`],
          ['Parts / nets', `${String(s.parts)} / ${String(s.nets)}`],
          ['Nets routed', `${String(s.nets_routed)} of ${String(s.nets)}`],
          ['Vias', String(s.vias)],
          ['KiCad rule errors', String(s.drc_violations)],
          ['Open connections', String(s.unconnected_items)],
          [
            'Electrical rules',
            electrical?.covered === false
              ? 'not covered'
              : electrical?.passed
                ? `${String(electrical.rules_passed ?? 0)} hold`
                : `${failed.length} broken`,
          ],
        ].map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {unrouted.length > 0 && <p className="bad small">Not connected: {unrouted.join(', ')}.</p>}
      {wrongPins.length > 0 && (
        <ul className="bad small lab-notes">
          {wrongPins.slice(0, 6).map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      {failed.length > 0 && (
        <ul className="bad small lab-notes">
          {failed.slice(0, 6).map((f) => (
            <li key={f.detail}>{f.detail}</li>
          ))}
        </ul>
      )}
      <div className="pcb-files">
        {KICAD_FILES.map(([name, label]) => {
          const f = files.find((x) => x.name === name);
          return f ? (
            <a key={name} className="btn-ghost small" href={`/api/files/${f.id}?download=1`}>
              <Icon name="file" size={13} /> {label}
            </a>
          ) : null;
        })}
      </div>
    </>
  );
}
