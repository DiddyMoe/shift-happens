import type { TimeOfDay } from "../lib/employees";

/** How good a choice someone is, or how they are drawn: lit, lit, dimmed. */
export type BoardTone = "ready" | "caution" | "off";

/** One cell of the staff view. */
export function boardCellKey(employeeId: string, date: string): string {
  return `${employeeId}|${date}`;
}

/** A small label in one cell, for example "22.5 → 34 h". */
export interface BoardCellMark {
  readonly label: string;
  /** A few words under the label, for example "Over by 3.5 h". */
  readonly note?: string;
  /** Stands in for the label where a day is too narrow for it. */
  readonly short?: string;
  /** All of it, for the tooltip. */
  readonly title?: string;
  readonly tone: BoardTone;
  /** Makes the mark a button. `label` is the full sentence read out. */
  readonly action?: {
    readonly label: string;
    readonly onSelect: () => void;
    readonly disabled?: boolean;
  };
}

/** People grouped under a heading, in this order. */
export interface BoardSection {
  readonly id: string;
  readonly title: string;
  readonly tone: BoardTone;
  readonly employeeIds: readonly string[];
}

/** Why someone is or is not a good choice. */
export interface BoardReason {
  readonly text: string;
  readonly tone: BoardTone;
}

/** Time off drawn before it is saved. */
export interface BoardTimeOff {
  readonly employeeId: string;
  readonly startDate: string;
  readonly endDate: string;
}

/**
 * What a tool lays over the staff board: who stays lit, how people are
 * grouped, and what is only a proposal. The board draws it and saves nothing.
 * Leave a part out to leave the board as it is. Build it with useMemo, because
 * a new object redraws the board.
 */
export interface BoardFocus {
  /**
   * Which tool set it, so one tool never clears another's. "edit" is no tool:
   * it only outlines what the last edit changed.
   */
  readonly source:
    | "gap"
    | "stamps"
    | "assign"
    | "causes"
    | "bench"
    | "draft"
    | "type-it"
    | "edit";
  readonly sections?: readonly BoardSection[];
  /** Everyone else is dimmed. */
  readonly litEmployees?: ReadonlySet<string>;
  /** Assignment ids that need a look, ringed in amber. */
  readonly flagged?: ReadonlySet<string>;
  /** Weeks that need a look, tinted in amber: `boardCellKey` of the person and
   * each of the days. A period in Rules can start inside a week of the board. */
  readonly weeks?: ReadonlySet<string>;
  /** Assignment ids that just changed, ringed in the highlight color. */
  readonly changed?: ReadonlySet<string>;
  /** By `boardCellKey`. */
  readonly marks?: ReadonlyMap<string, BoardCellMark>;
  /** Assignment id to its proposed holder. Null means it would be open. */
  readonly moves?: ReadonlyMap<string, string | null>;
  /** A few words on why each person stands where they do, by employee id. They
   * take the place of the hours beside the name. */
  readonly reasons?: ReadonlyMap<string, BoardReason>;
  readonly timeOff?: readonly BoardTimeOff[];
  /** The day and the part of it to mark in the column and the bottom rows. */
  readonly date?: string;
  readonly period?: TimeOfDay;
}
