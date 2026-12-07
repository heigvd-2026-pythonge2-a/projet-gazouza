// The authors of Psice and the shortcut that summons them (#363), shown by TeamDialog.tsx.

import { t } from "../i18n";

export const REPOSITORY_URL = "https://github.com/heigvd-2026-pythonge2-a/projet-gazouza";

/** The authors and what each one built, in the order of the issue. */
export function teamMembers(): readonly { name: string; role: string }[] {
  return [
    { name: "Noé Guenin", role: t("editor.team.role.noe") },
    { name: "Noémi Voélin", role: t("editor.team.role.noemi") },
    { name: "Damien Bignens", role: t("editor.team.role.damien") },
    { name: "Antoine Bezençon", role: t("editor.team.role.antoine") },
  ];
}

/** Ctrl+Shift+E (Cmd on macOS), the shortcut that summons the team. */
export function isTeamShortcut(e: KeyboardEvent): boolean {
  return (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "e";
}
