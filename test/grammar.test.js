import assert from "node:assert/strict";
import { test } from "node:test";
import { issues, leaves, owners } from "./support/cst.js";
import { parse } from "./support/parser.js";

test("editorconfig: set characters and numeric signs split only inside the header", () => {
  const source = '[[0-9abc]{-12..34}***]\nx = "abc\\ndef"';
  const tree = parse(source);
  assert.deepEqual(issues(tree), []);
  assert.deepEqual(leaves(source, tree), [
    ["section_open", "["],
    ["set_open", "["],
    ["set_text", "0"],
    ["set_text", "-"],
    ["set_text", "9"],
    ["set_text", "a"],
    ["set_text", "b"],
    ["set_text", "c"],
    ["set_close", "]"],
    ["brace_open", "{"],
    ["integer_sign", "-"],
    ["digits", "12"],
    ["range_separator", ".."],
    ["digits", "34"],
    ["brace_close", "}"],
    ["recursive_wildcard", "**"],
    ["wildcard", "*"],
    ["section_close", "]"],
    ["line_ending", "\n"],
    ["key_text", "x"],
    ["assignment_operator", "="],
    ["value_text", '"abc\\ndef"'],
  ]);
});

const incompleteCases = [
  {
    name: "assignment",
    source: "key",
    reasons: [
      { reason: "missing_assignment_operator", byte: 3, owner: "pair" },
    ],
  },
  {
    name: "header",
    source: "[a",
    reasons: [
      { reason: "missing_section_close", byte: 2, owner: "section_header" },
    ],
  },
  {
    name: "literal brace backslash and header",
    source: "[{a\\",
    reasons: [
      { reason: "missing_section_close", byte: 4, owner: "section_header" },
    ],
  },
  {
    name: "set and header",
    source: "[[a",
    reasons: [
      { reason: "missing_set_close", byte: 3, owner: "character_set" },
      { reason: "missing_section_close", byte: 3, owner: "section_header" },
    ],
  },
  {
    name: "alternation and header",
    source: "[{a,b",
    reasons: [
      { reason: "missing_brace_close", byte: 5, owner: "alternation" },
      { reason: "missing_section_close", byte: 5, owner: "section_header" },
    ],
  },
  {
    name: "range and header",
    source: "[{1..2",
    reasons: [
      { reason: "missing_brace_close", byte: 6, owner: "numeric_range" },
      { reason: "missing_section_close", byte: 6, owner: "section_header" },
    ],
  },
  {
    name: "escape and header",
    source: "[a\\",
    reasons: [
      { reason: "incomplete_escape", byte: 2, owner: "pattern", end: 3 },
      { reason: "missing_section_close", byte: 3, owner: "section_header" },
    ],
  },
];
for (const { name, source, reasons } of incompleteCases) {
  for (const [suffix, outcome] of [
    ["", "incomplete_syntax"],
    ["  ", "incomplete_syntax"],
    ["\n", "invalid_syntax"],
    [" \r\n", "invalid_syntax"],
  ]) {
    test(`editorconfig: ${name} missing before ${JSON.stringify(suffix)}`, () => {
      const tree = parse(source + suffix);
      assert.deepEqual(
        issues(tree),
        reasons.map(({ reason, byte, end = byte }) => [
          outcome,
          reason,
          byte,
          end,
        ]),
      );
      if (name === "escape and header")
        assert.ok(!tree.some(({ kind }) => kind === "escape"));
      assert.deepEqual(
        owners(tree),
        reasons.map(({ owner }) => owner),
      );
    });
  }
}
