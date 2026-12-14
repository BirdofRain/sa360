import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CANONICAL_US_STATE_SET } from "./us-state.js";
import { isUsZip5, normalizeUsZip5, usZipPrefixToStateCode } from "./us-zip.js";

describe("normalizeUsZip5", () => {
  it("accepts five digits and ZIP+4, trimming whitespace", () => {
    assert.equal(normalizeUsZip5("30301"), "30301");
    assert.equal(normalizeUsZip5("  30301 "), "30301");
    assert.equal(normalizeUsZip5("30301-1234"), "30301");
  });

  it("rejects malformed values without throwing", () => {
    for (const bad of ["", "1234", "123456", "abcde", "3030l", "30301-12", "30301 1234", "३०३०१"]) {
      assert.equal(normalizeUsZip5(bad), null, bad);
    }
    assert.equal(normalizeUsZip5(undefined), null);
    assert.equal(normalizeUsZip5(null), null);
    assert.equal(normalizeUsZip5(30301), null);
    assert.equal(normalizeUsZip5({}), null);
    assert.equal(normalizeUsZip5("1".repeat(5000)), null);
  });
});

describe("isUsZip5", () => {
  it("is strict about shape", () => {
    assert.equal(isUsZip5("12345"), true);
    assert.equal(isUsZip5("12345-6789"), false);
    assert.equal(isUsZip5(12345), false);
  });
});

describe("usZipPrefixToStateCode", () => {
  const samples: Array<[string, string]> = [
    ["02108", "MA"],
    ["10001", "NY"],
    ["19103", "PA"],
    ["20001", "DC"],
    ["22201", "VA"],
    ["28202", "NC"],
    ["30301", "GA"],
    ["33101", "FL"],
    ["37201", "TN"],
    ["43215", "OH"],
    ["48201", "MI"],
    ["60601", "IL"],
    ["75201", "TX"],
    ["79901", "TX"],
    ["80202", "CO"],
    ["85001", "AZ"],
    ["90001", "CA"],
    ["96801", "HI"],
    ["98101", "WA"],
    ["99501", "AK"],
  ];

  for (const [zip, state] of samples) {
    it(`maps ${zip} to ${state}`, () => {
      assert.equal(usZipPrefixToStateCode(zip), state);
    });
  }

  it("returns null for reserved, military, territory, and malformed ZIPs", () => {
    for (const zip of ["00000", "00601", "09001", "34001", "96910", "abcde", "1234", ""]) {
      assert.equal(usZipPrefixToStateCode(zip), null, zip);
    }
  });

  it("only ever returns canonical state codes", () => {
    for (let prefix = 0; prefix < 1000; prefix += 1) {
      const zip = `${String(prefix).padStart(3, "0")}01`;
      const state = usZipPrefixToStateCode(zip);
      if (state !== null) assert.ok(CANONICAL_US_STATE_SET.has(state), `${zip} -> ${state}`);
    }
  });

  it("assigns every canonical state at least one prefix", () => {
    const seen = new Set<string>();
    for (let prefix = 0; prefix < 1000; prefix += 1) {
      const state = usZipPrefixToStateCode(`${String(prefix).padStart(3, "0")}01`);
      if (state) seen.add(state);
    }
    for (const code of CANONICAL_US_STATE_SET) assert.ok(seen.has(code), `missing ${code}`);
  });
});
