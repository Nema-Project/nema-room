import Head from "next/head";
import { ShareUnavailable, ShareView } from "./ShareView";
import type { SharePageProps } from "@/lib/sharePage";
import icon from "@/app/icon.png";

export function SharePage(props: SharePageProps) {
  return <>
    <Head>
      <title>{props.workspaceName || "Nema Room"}</title>
      <meta name="robots" content="noindex, nofollow" />
      {/* The built asset, not /icon.png: a reader has no session, and the desktop gateway gives readers only /s/ and /_next/static/. */}
      <link rel="icon" href={icon.src} />
    </Head>
    {props.temporary || props.unavailable ? <ShareUnavailable temporary={props.temporary} /> : <ShareView {...props} />}
  </>;
}
