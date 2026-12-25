import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remend from "remend";
import { unified } from "unified";

const parser = unified().use(remarkParse).use(remarkGfm);
type Node = { type: string; position?: { start: { offset?: number }; end: { offset?: number } }; children?: Node[] };
/** `finished` no longer changes and ends at `end`. A footnote numbers the whole text, so it is not split (`whole`). */
export type Blocks = { text: string; finished: string[]; end: number; links: string[]; openLinks: string[]; whole: boolean };
const NONE: Blocks = { text: "", finished: [], end: 0, links: [], openLinks: [], whole: false };

const find = (node: Node, type: string): Node[] => [...(node.type === type ? [node] : []), ...(node.children ?? []).flatMap((child) => find(child, type))];

/** Splits an answer that is still being written (#407 D-8), reading only what follows the blocks finished before. */
export function splitBlocks(previous: Blocks | null, text: string): Blocks {
  const base = previous && text.startsWith(previous.text) ? previous : NONE;
  const complete = text.slice(base.end, text.lastIndexOf("\n") + 1);
  if (base.whole || !text.slice(base.text.length).includes("\n")) return { ...base, text };
  const root: Node = parser.parse(complete);
  if (find(root, "footnoteDefinition").length > 0) return { ...NONE, text, whole: true };
  const nodes = root.children ?? [];
  // Markdown is read line by line: only the last block can still change, and an unfinished line may belong to it.
  // Without a blank line before it, what comes earlier can still change how a block is read.
  const lineStart = (offset: number) => complete.lastIndexOf("\n", offset - 1) + 1;
  const cuts = nodes.map((node) => lineStart(node.position!.start.offset!)).filter((start) => start > 0 && complete.slice(lineStart(start - 1), start).trim() === "");
  const cut = cuts.at(-1) ?? 0;
  const definitions = (of: Node[]) => of.flatMap((node) => find(node, "definition")).map(({ position }) => complete.slice(position!.start.offset, position!.end.offset));
  return {
    ...base, text,
    finished: [...base.finished, ...cuts.map((end, i) => complete.slice(cuts[i - 1] ?? 0, end))],
    end: base.end + cut,
    links: [...base.links, ...definitions(nodes.filter((node) => node.position!.start.offset! < cut))],
    openLinks: definitions(nodes.filter((node) => node.position!.start.offset! >= cut)),
  };
}

/**
 * `open` without a last line that may become a table's header (#494): it starts with a pipe, and nothing or only a
 * part of a separator line follows. The next line shows it, as a table or as text; code and table rows are never held.
 */
function withoutTableStart(open: string): string {
  const at = /(?:^|\n)([ \t]*\|[^\n]*)(?:\n[ \t|:-]*)?$/.exec(open);
  if (!at) return open;
  const start = at.index + at[0].indexOf(at[1]!);
  const pipe = open.indexOf("|", start);
  const text = find(parser.parse(open), "paragraph").some(({ position }) => position!.start.offset! <= pipe && pipe < position!.end.offset!);
  return text ? open.slice(0, start) : open;
}

/** One source per block. A block that may use a link defined elsewhere (`[text][1]`) gets the definitions too. `writing`: more text will follow. */
export function blockSources({ text, finished, end, links, openLinks }: Blocks, writing = false): string[] {
  const definitions = [...links, ...openLinks].join("\n");
  // Off: what would look different in the reply, where math and raw HTML are plain text.
  const open = remend(writing ? withoutTableStart(text.slice(end)) : text.slice(end), { katex: false, htmlTags: false, comparisonOperators: false, singleTilde: false });
  return [...finished, open].map((block) => (definitions && block.includes("[") ? `${definitions}\n\n${block}` : block));
}
