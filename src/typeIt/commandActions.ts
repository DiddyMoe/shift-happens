import { createContext } from "react";
import type { ThemePreference } from "../lib/themes";

/** What a jump or a quick action needs from the app's shell. */
export interface CommandActions {
  /** Closes any other app dialog, which would cover the screen jumped to. */
  readonly onNavigate: () => void;
  readonly onOpenWelcome: () => void;
  readonly onOpenHelp: (topic?: string) => void;
  readonly onOpenTheme: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onCycleRail: () => void;
  readonly onToggleCircadianAuto: () => void;
  readonly circadianAuto: boolean;
  readonly onSelectTheme: (theme: ThemePreference) => void;
  readonly currentTheme: ThemePreference;
}

/** Lets the command bar over the schedule list the same actions as the global Spotlight bar. */
export const CommandActionsContext = createContext<CommandActions | null>(null);
