import assert from "node:assert/strict";
import { test } from "node:test";
import { issues } from "./support/cst.js";
import { parse } from "./support/parser.js";

const largeInputCounts = {
  pairs: 5_000,
  valueCharacters: 100_000,
};
for (const [name, source] of [
  ["many pairs", `[*]\n${"key=value\n".repeat(largeInputCounts.pairs)}`],
  [
    "one long value",
    `[*]\nkey=${"x".repeat(largeInputCounts.valueCharacters)}`,
  ],
]) {
  test(`editorconfig: large input: ${name}`, () => {
    assert.deepEqual(issues(parse(source)), []);
  });
}

const alternativeDepth = 300;
for (const { name, source, expectedReasons } of [
  {
    name: "complete nested alternatives",
    source: `[${"{a,".repeat(alternativeDepth)}z${"}".repeat(alternativeDepth)}]`,
    expectedReasons: [],
  },
  {
    name: "incomplete nested alternatives",
    source: `[${"{a,".repeat(alternativeDepth)}z`,
    expectedReasons: [
      ...Array(alternativeDepth).fill("missing_brace_close"),
      "missing_section_close",
    ],
  },
]) {
  test(`editorconfig: large input: ${name}`, () => {
    const found = issues(parse(source));
    assert.deepEqual(
      found.map(([outcome, reason]) => [outcome, reason]),
      expectedReasons.map((reason) => ["incomplete_syntax", reason]),
    );
  });
}
