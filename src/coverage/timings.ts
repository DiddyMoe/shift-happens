/** Where an item's shift falls, relative to its operational day. */
export const timings = [
  { value: "0,0", start: 0, end: 0, label: "Same day" },
  { value: "0,1", start: 0, end: 1, label: "Ends next day" },
  { value: "1,1", start: 1, end: 1, label: "Starts next day" },
] as const;

export type TimingValue = (typeof timings)[number]["value"];
