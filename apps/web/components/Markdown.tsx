"use client";

import { memo, useMemo, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { blockSources, splitBlocks } from "@/lib/markdownBlocks";

const SAFE = /^(https?:|mailto:)/i;
const ENTRY_HREF = "nema-entry:";
const MARKER = /\[([RDTQSGW]-[1-9]\d*)\]/g;

function BaseLink({ href, children }: { href?: string; children?: React.ReactNode }) {
  if (!href || !SAFE.test(href)) return <span>{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

// Raw HTML is never enabled (no rehype-raw): it renders as literal text. Only http(s)/mailto links become anchors.
const base: Components = {
  a: BaseLink,
  img({ alt }) {
    return <span>{alt}</span>;
  },
};

const plainTransform = (url: string) => (SAFE.test(url) ? url : "");
const entryTransform = (url: string) => (url.startsWith(ENTRY_HREF) || SAFE.test(url) ? url : "");

/**
 * With `onOpenEntry`, source markers of every entry kind (R/D/T/Q/S/G/W, e.g. `[D-12]`, `[W-3]`) become buttons that open that entry.
 * Without it the text renders as written.
 */
export function Markdown({ source, onOpenEntry }: { source: string; onOpenEntry?: (entryId: string) => void }) {
  const components = useMemo<Components>(
    () =>
      onOpenEntry
        ? {
            ...base,
            a(props) {
              const { href, children } = props;
              if (href?.startsWith(ENTRY_HREF)) {
                const id = href.slice(ENTRY_HREF.length);
                return (
                  <button type="button" className="link mark" onClick={() => onOpenEntry(id)}>
                    {children}
                  </button>
                );
              }
              return <BaseLink {...props} />;
            },
          }
        : base,
    [onOpenEntry],
  );
  const text = onOpenEntry ? source.replace(MARKER, (_m, id: string) => `[\\[${id}\\]](${ENTRY_HREF}${id})`) : source;
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} urlTransform={onOpenEntry ? entryTransform : plainTransform}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

const Block = memo(function Block({ source }: { source: string }) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={base} urlTransform={plainTransform}>{source}</ReactMarkdown>;
});

/** An answer while it is written: looks like `Markdown` without `onOpenEntry`, but new text renders only the last block again (#407). `writing`: more will follow, so a table's unfinished header waits (#494). */
export function LiveMarkdown({ source, writing = false }: { source: string; writing?: boolean }) {
  const [blocks, setBlocks] = useState(() => splitBlocks(null, source));
  if (blocks.text !== source) setBlocks(splitBlocks(blocks, source));
  return <div className="md">{blockSources(blocks, writing).map((block, i) => <Block key={i} source={block} />)}</div>;
}
