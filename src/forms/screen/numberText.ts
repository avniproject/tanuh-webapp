/**
 * A numeric question's box. It is a plain text box: a browser number box changes its value under the
 * mouse wheel and the arrow keys while it has focus, so scrolling the page edited the answer, and it
 * takes "1e3" as 1000. The phone's keypad still opens for numbers through inputMode.
 */
export const NUMBER_BOX = { type: "text", inputMode: "decimal" } as const;

/** Text on the way to a number: an optional minus, digits, at most one decimal point. */
const TYPING = /^-?\d*\.?\d*$/;
/** A finished number: digits with an optional fraction, or a fraction alone. */
const NUMBER = /^-?(\d+\.?\d*|\.\d+)$/;

/** The text the box may hold after a keystroke or a paste, or null to keep what it had. */
export function acceptTyping(text: string): string | null {
  const t = text.trim();
  return TYPING.test(t) ? t : null;
}

/**
 * Whether to say that decimals take a point. The box refuses a comma, so "95,5" goes on as 955: that is said from the
 * comma on, until the number has a point or the box is empty. `asked`: said already; `text`: what was typed or pasted.
 */
export const askForPoint = (asked: boolean, text: string): boolean => !text.includes(".") && (text.includes(",") || (asked && text !== ""));

/** The answer the box's text stands for: none while it is blank or holds only a minus or a point. */
export function numberFromText(text: string): number | undefined {
  return NUMBER.test(text) ? Number(text) : undefined;
}

/** What the box shows: the typed text while it still stands for the answer, else the answer itself. */
export function textToShow(typed: string, answer: number | null): string {
  return (numberFromText(typed) ?? null) === answer ? typed : answer === null ? "" : String(answer);
}
