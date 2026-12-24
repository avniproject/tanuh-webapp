import { useEffect, useState } from "react";
import { openCount } from "./breastList";
import { loadBreastCases, watchOpenCount } from "./loadBreastCases";
import type { DraftScope } from "./drafts";

/**
 * PE-317: how many breast cases are open in the user's hospitals, for the number beside the
 * module's name. Null while it is not known or the user has no breast module. It is read again
 * when the address changes, from the same cached reads the list uses, so a case completed on
 * its page is no longer counted once the user is back at the list. `onList`: the list is on the
 * screen, so the number is read again as often as the list is.
 */
export function useOpenCaseCount(enabled: boolean, scope: DraftScope, pathname: string, onList: boolean): number | null {
  const [count, setCount] = useState<number | null>(null);
  const { orgId, userUuid } = scope;
  useEffect(() => {
    if (!enabled || !userUuid) {
      setCount(null);
      return;
    }
    let cancelled = false;
    const read = (failed: () => void) =>
      void loadBreastCases({ orgId, userUuid }, { freshPatients: false }).then((cases) => !cancelled && setCount(openCount(cases)), failed);
    // The list itself reports a failed read; the header just shows no number.
    read(() => !cancelled && setCount(null));
    // A new referral moves the number without a reload; a failed refresh leaves it as it was.
    const stop = watchOpenCount(() => read(() => undefined), onList);
    return () => {
      cancelled = true;
      stop();
    };
  }, [enabled, orgId, userUuid, pathname, onList]);
  return count;
}
