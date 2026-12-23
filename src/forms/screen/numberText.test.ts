import { describe, expect, it } from "vitest";
import { acceptTyping, askForPoint, NUMBER_BOX, numberFromText, textToShow } from "./numberText";

describe("the number box", () => {
  it("is a plain text box, so the mouse wheel and the arrow keys scroll the page instead of changing the answer", () => {
    // A browser number box steps its value under the wheel while it has focus: 9 became -8 on staging (21 Dec 2026).
    expect(NUMBER_BOX.type).toBe("text");
    expect(NUMBER_BOX.inputMode).toBe("decimal");
  });
});

describe("what may be typed into a number box", () => {
  it("takes digits, one decimal point and a leading minus, including the steps on the way to a number", () => {
    for (const text of ["", "0", "12", "12.5", "12.", ".5", "-", "-3", "-0.25", "007"]) {
      expect(acceptTyping(text)).toBe(text);
    }
  });

  it("refuses letters, exponents, a plus sign, a second point, a comma and a second minus", () => {
    for (const text of ["1e", "1e3", "e", "+5", "1.2.3", "1,000", "12a", "--1", "1-", "1 2"]) {
      expect(acceptTyping(text)).toBeNull();
    }
  });

  it("drops spaces pasted around a number", () => {
    expect(acceptTyping(" 42 ")).toBe("42");
  });
});

// 23 Dec 2026: a hip of "95,5" went to Avni as 955 cm, and nothing on the screen said why.
describe("a comma typed for the decimal point", () => {
  const typing = (...texts: string[]) => texts.reduce((asked, text) => askForPoint(asked, text), false);

  it("asks for a point, and goes on asking while the number is without one", () => {
    expect(typing("9", "95", "95,")).toBe(true);
    expect(typing("95", "95,", "955")).toBe(true); // what the box makes of the next digit
    expect(typing("95", "95,", "955", "95")).toBe(true);
    expect(typing("95,5")).toBe(true);
  });

  it("is settled by a point, or by an empty box", () => {
    expect(typing("95", "95,", "95.")).toBe(false);
    expect(typing("95", "95.", "95.5", "95.5,")).toBe(false); // the number is right, and the comma went nowhere
    expect(typing("95", "95,", "9", "")).toBe(false);
    expect(typing("95", "95x", "95.5")).toBe(false);
  });
});

describe("the answer a number box stands for", () => {
  it("reads a finished number", () => {
    expect(numberFromText("12")).toBe(12);
    expect(numberFromText("12.")).toBe(12);
    expect(numberFromText(".5")).toBe(0.5);
    expect(numberFromText("-8")).toBe(-8);
    expect(numberFromText("007")).toBe(7);
  });

  it("is blank while the box is empty or holds only a minus or a point", () => {
    for (const text of ["", "-", ".", "-."]) {
      expect(numberFromText(text)).toBeUndefined();
    }
  });
});

describe("the text a number box shows", () => {
  it("keeps what was typed while it still stands for the answer", () => {
    expect(textToShow("12.", 12)).toBe("12.");
    expect(textToShow("0.50", 0.5)).toBe("0.50");
    expect(textToShow("-", null)).toBe("-");
    expect(textToShow("", null)).toBe("");
  });

  it("shows the answer when it changed from outside the box, such as a restored draft or a rule", () => {
    expect(textToShow("", 159)).toBe("159");
    expect(textToShow("5", 6)).toBe("6");
    expect(textToShow("12", null)).toBe("");
  });
});
