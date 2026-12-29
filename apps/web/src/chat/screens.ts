import { isScreenWork, type ChatMessage } from '@reality/schemas';

/**
 * The person's message whose job has reached a computer or the bench, or null while it has not.
 * An answer to a bot's question belongs to the job that asked it.
 */
export function screenJob(messages: ChatMessage[] | undefined): number | null {
  if (!Array.isArray(messages)) return null;
  const asked = messages.findLastIndex(
    (m) => m.role === 'user' && !m.text.startsWith('Answer to “'),
  );
  const watch = messages.slice(asked + 1).some((m) => m.role === 'action' && isScreenWork(m.text));
  return watch ? (messages[asked]?.id ?? 0) : null;
}
