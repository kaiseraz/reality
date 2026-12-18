import { Blobatar } from '@blobatar/react';
import { useGaze } from '@blobatar/react/gaze';
import type { Presence } from '@reality/schemas';
import { happy, idle, smug, surprised, thinking, unsure } from 'blobatar/expression';
import 'blobatar/motion.css';
import 'blobatar/gaze.css';
import { useResolvedTheme } from '../ui/hooks.ts';

/**
 * A bot's figure: a blob figure (@blobatar) made from its name, so the same name is the same
 * creature everywhere. Every bot is black and white like the interface; bots tell apart by
 * their silhouette and eyes, not their colour. What the bot is doing shows in its face; figures
 * big enough to see it follow the pointer with their eyes.
 */

/**
 * The ten silhouettes, one point inside each of blobatar's bands, so the name picks among them
 * evenly. Left to the bands most bots would be round, which in one colour all look alike.
 */
const SHAPES = [0.11, 0.35, 0.54, 0.65, 0.745, 0.825, 0.8875, 0.9325, 0.965, 0.99];
/** Eyes from round to tall, and upright or leaning, so bots of one shape still differ. */
const TRAITS = { shape: SHAPES, 'eye.ratio': [0, 0.5, 1], 'eye.lean': [0, 0.5, 1] };
const INK = {
  dark: { head: '#ffffff', eye: '#0b0b0d' },
  light: { head: '#111114', eye: '#ffffff' },
} as const;

export const PRESENCE_TEXT: Record<Presence, string> = {
  idle: 'free',
  thinking: 'thinking',
  talking: 'writing',
  working: 'working',
  searching: 'searching',
  reading: 'reading',
  waiting: 'waiting for you',
  celebrate: 'done',
};

const FACE_OF: Record<Presence, typeof idle> = {
  idle,
  thinking,
  talking: happy,
  working: thinking,
  searching: unsure,
  reading: smug,
  waiting: surprised,
  celebrate: happy,
};

type FigureProps = {
  /** Whose figure this is; the whole look follows from it. */
  name: string;
  /** The main bot. Kept for callers; every bot now wears the interface's black and white. */
  main?: boolean | undefined;
  state?: Presence;
  size?: number;
  title?: string;
};

export function BotFigure({ name, state = 'idle', size = 40, title }: FigureProps) {
  const palette = INK[useResolvedTheme() === 'dark' ? 'dark' : 'light'];
  const label = `${title ?? name}, ${PRESENCE_TEXT[state]}`;
  return (
    <span
      className="bot-figure"
      role="img"
      aria-label={label}
      style={{ width: size, height: size }}
    >
      {size >= 48 && typeof window.matchMedia === 'function' ? (
        <LookingFigure name={name} state={state} size={size} palette={palette} />
      ) : (
        <Blobatar
          name={name}
          size={size}
          palette={palette}
          traits={TRAITS}
          expression={FACE_OF[state]}
          animate={state === 'idle' ? 'hover' : 'always'}
        />
      )}
    </span>
  );
}

function LookingFigure({
  name,
  state,
  size,
  palette,
}: Required<Pick<FigureProps, 'name' | 'state' | 'size'>> & {
  palette: { head: string; eye: string };
}) {
  const { ref } = useGaze({ travel: 3 });
  return (
    <Blobatar
      ref={ref}
      name={name}
      size={size}
      palette={palette}
      traits={TRAITS}
      expression={FACE_OF[state]}
      animate="always"
    />
  );
}
