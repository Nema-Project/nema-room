/** The answer a task is writing (#407 D-8). `ahead` arrived past a gap and waits for the text before it. */
export type LiveOutput = { taskId: string; segment: number; text: string; ahead: { start: number; text: string } | null };

const overwrite = (base: string, start: number, text: string) => base.slice(0, start) + text + base.slice(start + text.length);

/**
 * Adds a fragment; a snapshot is one that starts at 0. A segment only grows, so an overlap is written over in
 * place and an older snapshot never shortens the text: either order gives the same result.
 */
export function joinOutput(current: LiveOutput | null, taskId: string, { segment, start, text }: { segment: number; start: number; text: string }): LiveOutput {
  const own = current?.taskId === taskId ? current : null;
  if (own && segment < own.segment) return own;
  let { text: written, ahead } = own?.segment === segment ? own : { text: "", ahead: null };
  if (start <= written.length) written = overwrite(written, start, text);
  else if (ahead && start >= ahead.start && start <= ahead.start + ahead.text.length) ahead = { start: ahead.start, text: overwrite(ahead.text, start - ahead.start, text) };
  else ahead = { start, text };
  if (ahead && ahead.start <= written.length) return { taskId, segment, text: overwrite(written, ahead.start, ahead.text), ahead: null };
  return { taskId, segment, text: written, ahead };
}
