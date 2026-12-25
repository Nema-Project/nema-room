import { BUILT_IN_ACCOUNT_NAME } from "@nema/shared";
import type { useT } from "./i18n";

type T = ReturnType<typeof useT>;

/** An account's name as shown: the built-in one in the page's language (#507), a name the user chose as it is. */
export const accountName = (name: string, t: T): string => (name === BUILT_IN_ACCOUNT_NAME ? t("account.builtIn") : name);

/** The same for a param that lists names, as the daemon joins them. */
export const accountNames = (names: string, t: T): string => names.split(", ").map((name) => accountName(name, t)).join(", ");
