import { describe, expect, it } from "vitest";
import { DESIGN_OPTIONS, savedCategory } from "./design-options";

describe("material design categories", () => {
  it("supports shoes independently of outfit types", () => {
    expect(DESIGN_OPTIONS.shoes.categories).toEqual(
      expect.arrayContaining(["Sneaker", "Casual", "Boot", "Heels"]),
    );
    expect(savedCategory("shoes", "Derby")).toBe("Shoe · Derby");
  });
  it("supports bags independently of outfit types", () => {
    expect(savedCategory("bags", "Tote")).toBe("Bag · Tote");
    expect(DESIGN_OPTIONS.bags.categories).toContain("Crossbody");
  });
  it("preserves outfit saved categories", () => {
    expect(savedCategory("outfits", "Dress")).toBe("Dress");
  });
});
