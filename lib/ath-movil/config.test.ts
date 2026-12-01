import { describe, expect, it } from "vitest";
import { athMovilPhone, buttonTakes, paymentCode } from "./config";

describe("paymentCode", () => {
  const id = "3f9a1c2d-77b0-4e1a-9c3d-0123456789ab";

  it("is NR- and the first eight hex characters of the id, upper case", () => {
    expect(paymentCode(id)).toBe("NR-3F9A1C2D");
  });

  it("still starts with the six-character code older messages carry", () => {
    expect(paymentCode(id).startsWith("NR-3F9A1C")).toBe(true);
  });

  it("does not run across the id's hyphens", () => {
    expect(paymentCode("abcdef12-3456-4789-8abc-def012345678")).toBe("NR-ABCDEF12");
  });
});

describe("athMovilPhone", () => {
  it("keeps the ten digits however they were typed", () => {
    expect(athMovilPhone("(787) 555-0148")).toBe("7875550148");
    expect(athMovilPhone("787-555-0148")).toBe("7875550148");
    expect(athMovilPhone("+1 787 555 0148")).toBe("7875550148");
    expect(athMovilPhone("17875550148")).toBe("7875550148");
  });

  it("refuses what is not a North American number", () => {
    expect(athMovilPhone("555-0148")).toBeNull();
    expect(athMovilPhone("0875550148")).toBeNull();
    expect(athMovilPhone("+44 20 7946 0958")).toBeNull();
    expect(athMovilPhone("")).toBeNull();
  });
});

describe("buttonTakes", () => {
  it("takes $1.00 to $1,500.00", () => {
    expect(buttonTakes(0.99)).toBe(false);
    expect(buttonTakes(1)).toBe(true);
    expect(buttonTakes(1500)).toBe(true);
    expect(buttonTakes(1500.01)).toBe(false);
  });
});
