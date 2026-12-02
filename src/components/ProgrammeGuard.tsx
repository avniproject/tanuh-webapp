import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import type { ProgrammeKey } from "@/auth/programmes";

/**
 * Shows its screens only to a clinician allocated the programme. Anyone else is sent to where their
 * own app opens, with no message: the address of a module that is not theirs simply does not open.
 */
export function ProgrammeGuard({
  programme,
  allocated,
  home,
  children,
}: {
  programme: ProgrammeKey;
  allocated: ProgrammeKey[];
  /** Where this user's app opens. */
  home: string;
  children: ReactNode;
}) {
  return allocated.includes(programme) ? <>{children}</> : <Navigate to={home} replace />;
}
