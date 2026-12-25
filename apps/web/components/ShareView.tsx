"use client";

import { Fragment } from "react";
import { Markdown } from "@/components/Markdown";
import { formatUtc } from "@/lib/format";
import { useLocale, useT } from "@/lib/i18n";

export type ShareListEntry = {
  id: string;
  title: string;
  tags?: string[];
  body?: string;
  status?: string;
  basis?: string | null;
  confirmedAt?: string | null;
  implementationStatus?: string;
  implementationAccepted?: boolean;
  implementationInferred?: boolean;
  workpackage?: {
    blockedOn: string | null;
    taskCount: number;
    tasks?: { n: number; title: string; status: string; inferred: boolean }[];
  };
};

export type ShareEntryView = ShareListEntry & {
  body: string;
  quotes: { text: string }[];
};

export function ShareUnavailable({ temporary }: { temporary?: boolean }) {
  const t = useT();
  return <main className="share"><p>{t(temporary ? "share.temporarilyUnavailable" : "share.linkUnavailable")}</p></main>;
}

function ShareMetadata({ entry, listHref }: { entry: ShareListEntry; listHref: string }) {
  const t = useT();
  const [locale] = useLocale();
  const statusKey = ["draft", "approved", "in_progress", "done"].includes(entry.status ?? "") ? "wp.status" : "status";
  const implementation = entry.implementationStatus === "verified"
    ? t(entry.implementationAccepted === true ? "share.acceptedByUser" : "share.commitsCheckedOnly")
    : entry.implementationStatus ? t(`impl.${entry.implementationStatus}`) : null;
  // Null: nobody confirmed it. A work package is approved, not confirmed, so it has no such line.
  const unconfirmed = entry.confirmedAt === null && !entry.workpackage;
  return (
    <dl>
      {!!entry.tags?.length && <div><dt>{t("tags.title")}</dt><dd>{entry.tags.map(tag => <Fragment key={tag}><a href={`${listHref}?tag=${encodeURIComponent(tag)}`}>#{tag}</a> </Fragment>)}</dd></div>}
      {entry.status && <div><dt>{t("share.entryStatus")}</dt><dd>{t(`${statusKey}.${entry.status}`)}</dd></div>}
      {entry.basis && <div><dt>{t("detail.basis")}</dt><dd>{t(`basis.${entry.basis}`)}</dd></div>}
      {entry.confirmedAt && <div><dt>{t("detail.confirmedAt")}</dt><dd>{/* Browsers may space or order the parts differently from Node. */}<time dateTime={entry.confirmedAt} suppressHydrationWarning>{formatUtc(entry.confirmedAt, locale)}</time></dd></div>}
      {unconfirmed && <div><dt>{t("detail.confirmedAt")}</dt><dd>{t("detail.notConfirmed")}</dd></div>}
      {(implementation || entry.implementationAccepted || entry.implementationInferred) && <div>
        <dt>{t("impl.title")}</dt>
        <dd>
          {implementation && <span>{implementation}</span>}
          {entry.implementationAccepted === true && entry.implementationStatus !== "verified" && <>{implementation && " · "}<span>{t("share.acceptedByUser")}</span></>}
          {entry.implementationInferred && <> · <span>{t("basis.inferred")}</span></>}
        </dd>
      </div>}
    </dl>
  );
}

/** Read-only knowledge. It must not import the private hub client. */
export function ShareView({
  token,
  workspaceName,
  entries,
  entry,
  selectedTag,
}: {
  token: string;
  workspaceName: string;
  entries: ShareListEntry[];
  entry?: ShareEntryView;
  selectedTag?: string;
}) {
  const t = useT();
  const listHref = `/s/${token}`;
  // The filter travels with the reader: into an entry and back to the list.
  const filter = selectedTag ? `?tag=${encodeURIComponent(selectedTag)}` : "";
  if (entry) return (
    <main className="share">
      <article>
        <p className="share-workspace">{workspaceName}</p>
        <h1>{entry.title}</h1>
        <ShareMetadata entry={entry} listHref={listHref} />
        <Markdown source={entry.body} />
        {entry.workpackage?.tasks && <section>
          <h2>{t("wp.tasks")}</h2>
          <ul>{entry.workpackage.tasks.map((task) => <li key={task.n}>
            {t("wp.taskLabel", { n: task.n })}: {task.title}{" · "}
            <span>{t(task.status === "pending" ? "wp.task.pending" : task.status === "verified" ? "share.commitsCheckedOnly" : `impl.${task.status}`)}</span>
            {task.inferred && <> · <span>{t("basis.inferred")}</span></>}
          </li>)}</ul>
        </section>}
        {(Array.isArray(entry.quotes) ? entry.quotes : []).map((quote, index) => (
          <blockquote key={`${index}-${quote.text}`}>{quote.text}</blockquote>
        ))}
      </article>
      <p className="share-back"><a href={`${listHref}${filter}`}>{t("share.backToList")}</a></p>
    </main>
  );
  return (
    <main className="share">
      <h1>{workspaceName}</h1>
      {selectedTag !== undefined && <a href={listHref}>{t("tags.clear")}</a>}
      {!entries.length ? <p>{t(selectedTag === undefined ? "know.empty" : "tags.empty")}</p> : <ul className="share-list">
        {entries.map((item) => (
          <li key={item.id}>
            <a href={`${listHref}/e/${item.id}${filter}`}>{item.title}</a>
            <ShareMetadata entry={item} listHref={listHref} />
          </li>
        ))}
      </ul>}
    </main>
  );
}
