import { createContext } from "react";
import type { ThemePreference } from "../lib/themes";

/** What a jump or a quick action needs from the app's shell. */
export interface CommandActions {
  /** Closes any other app dialog, which would cover the screen jumped to. */
  readonly onNavigate: () => void;
  readonly onOpenWelcome: () => void;
  readonly onOpenHelp: () => void;
  /** Null when the navigation has nothing to collapse. */
  readonly onToggleSidebar: (() => void) | null;
  readonly onSelectTheme: (theme: ThemePreference) => void;
  readonly currentTheme: ThemePreference;
}

/** Lets the field over the schedule list the same actions as the quick jump. */
export const CommandActionsContext = createContext<CommandActions | null>(null);
