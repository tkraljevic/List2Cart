import { test, expect } from "bun:test";
import { calcLineCents, formatCents, parseEuroCents } from "../src/api";

test("UI matches Rust integer cent rounding and unit conversion", () => {
  expect(calcLineCents(1.005, "kom", 100)).toBe(101);
  expect(calcLineCents(1.25, "kg", 130)).toBe(163);
  expect(calcLineCents(500, "g", 130)).toBe(65);
  expect(calcLineCents(250, "ml", 200)).toBe(50);
  expect(formatCents(298)).toBe("2,98 €");
  expect(formatCents(-1)).toBe("-0,01 €");
  expect(formatCents(Number.MAX_SAFE_INTEGER)).toBe("90071992547409,91 €");
});

test("UI rejects nonfinite, excessive precision and unsafe amounts", () => {
  for (const q of [NaN, Infinity, -1, 0, 0.0001, 1.0001]) {
    expect(calcLineCents(q, "kg", 100)).toBe(0);
  }
  expect(calcLineCents(2, "kom", Number.MAX_SAFE_INTEGER)).toBe(0);
  expect(calcLineCents(1, "kom", Number.MAX_SAFE_INTEGER + 1)).toBe(0);
});

test("amounts are read the way people type them, and a wrong one is not guessed", () => {
  expect(parseEuroCents("")).toBe(0);
  expect(parseEuroCents("12,49")).toBe(1249);
  expect(parseEuroCents("2,5 €")).toBe(250);
  expect(parseEuroCents("3.49")).toBe(349);
  expect(parseEuroCents("1.234,56")).toBe(123456);
  expect(parseEuroCents("1.234.567,89")).toBe(123456789);
  for (const wrong of ["-2,00", "1.234", "1,234", "abc", "12,4,9", "1..2"]) expect(parseEuroCents(wrong)).toBeNull();
});
