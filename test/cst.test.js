import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import EditorConfig from "@konomanoasa/tree-sitter-editorconfig";
import Parser from "tree-sitter";
import { root } from "../scripts/tree-sitter.js";
import nodeTypes from "../src/node-types.json" with { type: "json" };
import { issues, leaves, owners, parseCst } from "./support/cst.js";
import { parse } from "./support/parser.js";

function parseCorpus(text) {
  const sections = text.split("==================\n");
  assert.equal(sections.shift(), "", "corpus must begin with a header");
  assert.equal(sections.length % 2, 0, "corpus headers must be paired");
  const cases = [];
  for (let index = 0; index < sections.length; index += 2) {
    const [name, ...attributes] = sections[index].trimEnd().split("\n");
    assert.ok(name, "corpus case must have a name");
    for (const attribute of attributes) {
      assert.ok(
        attribute === ":cst" || attribute === ":error",
        `unsupported corpus attribute: ${attribute}`,
      );
    }
    const body = sections[index + 1];
    const end = body.lastIndexOf("\n---\n");
    assert.notEqual(end, -1, `${name}: missing output separator`);
    const input = body.slice(0, end);
    const source = input.endsWith("\r") ? input.slice(0, -1) : input;
    cases.push({ name, source });
  }
  return cases;
}

const corpusDirectory = join(root, "test/corpus");
for (const file of readdirSync(corpusDirectory).sort()) {
  assert.ok(file.endsWith(".txt"), `unexpected corpus entry: ${file}`);
  const entries = parseCorpus(
    readFileSync(join(corpusDirectory, file), "utf8"),
  );
  for (const { name, source } of entries) {
    test(`editorconfig: corpus source coverage issue structure and fresh determinism: ${file}: ${name}`, () => {
      const tree = parse(source);
      issues(tree);
      assert.deepEqual(parse(source), tree);
    });
  }
}

test("editorconfig: corpus inputs retain BOM NUL whitespace and line endings", () => {
  const text = [
    "==================\nEmpty\n==================\n\n---\n(document)\n\n",
    "==================\nLayout\n:cst\n==================\n",
    "\uFEFF \t\v\f\r\n---\na=b\n\n\n---\nignored output\n\n",
    "==================\nNUL\n:cst\n==================\n",
    "\0=\0\n---\nignored output\n\n",
    "==================\nFinal CR\n:cst\n==================\n",
    "a=b\r\r\n---\nignored output\n",
  ].join("");
  assert.deepEqual(parseCorpus(text), [
    { name: "Empty", source: "" },
    { name: "Layout", source: "\uFEFF \t\v\f\r\n---\na=b\n\n" },
    { name: "NUL", source: "\0=\0" },
    { name: "Final CR", source: "a=b\r" },
  ]);
});

test("editorconfig: corpus input reader rejects unsupported conditions and framing", () => {
  for (const text of [
    "not a corpus file",
    "==================\nUnclosed header\n",
    "==================\nSkipped\n:skip\n==================\na=b\n---\n",
    "==================\nNo separator\n==================\na=b\n",
  ]) {
    assert.throws(() => parseCorpus(text), { code: "ERR_ASSERTION" }, text);
  }
});

test("editorconfig: public issue nodes have one outcome and one reason leaf", () => {
  const issue = nodeTypes.find(({ type }) => type === "syntax_issue");
  assert.ok(issue);
  assert.ok(issue.children);
  assert.equal(issue.children.required, true);
  assert.equal(issue.children.multiple, false);
  assert.deepEqual(
    issue.children.types.map(({ type }) => type),
    ["incomplete_syntax", "invalid_syntax"],
  );
  for (const { type } of issue.children.types) {
    const outcome = nodeTypes.find((node) => node.type === type);
    assert.ok(outcome, type);
    assert.ok(outcome.children, type);
    assert.equal(outcome.children.required, true);
    assert.equal(outcome.children.multiple, false);
    for (const child of outcome.children.types) {
      const reason = nodeTypes.find((node) => node.type === child.type);
      assert.ok(reason, child.type);
      assert.equal(reason.children, undefined);
    }
  }
});

test("editorconfig: a truncated UTF-8 sequence at EOF is invalid", () => {
  const source = Buffer.concat([Buffer.from("a="), Buffer.from([0xc3])]);
  const tree = parse(source);
  assert.deepEqual(issues(tree), [
    ["invalid_syntax", "invalid_encoding", 2, 3],
  ]);
  assert.deepEqual(owners(tree), ["value"]);
});

for (const { name, prefix, suffix, owner } of [
  { name: "key", prefix: "k", suffix: "ey=v", owner: "key" },
  { name: "value", prefix: "k=v", suffix: "alue", owner: "value" },
  { name: "comment", prefix: "# a", suffix: "b", owner: "comment" },
  { name: "glob", prefix: "[a", suffix: "b]", owner: "pattern" },
  { name: "set", prefix: "[[a", suffix: "b]]", owner: "character_set" },
  { name: "literal brace", prefix: "[{a", suffix: "b}]", owner: "pattern" },
  {
    name: "numeric range",
    prefix: "[{1..2",
    suffix: "}]",
    owner: "numeric_range",
  },
]) {
  test(`editorconfig: an invalid UTF-8 run inside ${name} has an isolated range`, () => {
    const source = Buffer.concat([
      Buffer.from(prefix),
      Buffer.from([255, 254, 128]),
      Buffer.from(suffix),
    ]);
    const tree = parse(source);
    assert.deepEqual(issues(tree), [
      ["invalid_syntax", "invalid_encoding", prefix.length, prefix.length + 3],
    ]);
    assert.deepEqual(owners(tree), [owner]);
  });
}

test("editorconfig: only issues carry the issue field after an undecodable escape", () => {
  const source = Buffer.concat([
    Buffer.from("[\\"),
    Buffer.from([0xc3]),
    Buffer.from("\\!2[]}"),
  ]);
  assert.deepEqual(
    parse(source)
      .filter(({ field }) => field === "issue")
      .map(({ kind }) => kind),
    ["syntax_issue", "syntax_issue"],
  );
});

test("editorconfig: field lookup on a pattern skips the issues of its structures", () => {
  const parser = new Parser();
  parser.setLanguage(EditorConfig);
  for (const { source, structure, inner, own } of [
    { source: "[[]", structure: "character_set", inner: [2, 2], own: null },
    { source: "[a[]", structure: "character_set", inner: [3, 3], own: null },
    { source: "[{a,]", structure: "alternation", inner: [4, 4], own: null },
    { source: "[{1..2]", structure: "numeric_range", inner: [6, 6], own: null },
    {
      source: "[{1..2\ud800}\ud800]",
      structure: "numeric_range",
      inner: [6, 7],
      own: [8, 9],
    },
  ]) {
    const root = parser.parse(source).rootNode;
    for (const { type, range } of [
      { type: structure, range: inner },
      { type: "pattern", range: own },
    ]) {
      const issue = root.descendantsOfType(type)[0].childForFieldName("issue");
      assert.deepEqual(
        issue && [issue.startIndex, issue.endIndex],
        range,
        `${source}: ${type}`,
      );
    }
  }
});

test("editorconfig: only patterns carry the alternative field when a stopped parse resumes", () => {
  const parser = new Parser();
  parser.setLanguage(EditorConfig);
  let stops = 0;
  for (let count = 1; count <= 40; count++) {
    const source = `[{${"a,".repeat(count)}}]`;
    for (let stop = 1; ; stop++) {
      let reports = 0;
      const progressCallback = () => ++reports === stop;
      if (parser.parse(source, null, { progressCallback })) break;
      stops++;
      const root = parser.parse(source).rootNode;
      const [alternation] = root.descendantsOfType("alternation");
      assert.deepEqual(
        alternation.childrenForFieldName("alternative").map(({ type }) => type),
        Array(count).fill("pattern"),
        `${count} alternatives stopped at report ${stop}`,
      );
    }
  }
  assert.ok(stops > 0);
});

test("editorconfig: CST helpers preserve fields, hierarchy and UTF-8 ranges across CRLF", () => {
  const source = "日=値\r\nx=";
  const text = [
    "0:0 - 1:2 document",
    "0:0 - 1:0   pair",
    "0:0 - 0:3     key: key_text `日`",
    "0:3 - 0:4     assignment_operator `=`",
    "0:4 - 0:7     value: value_text `値`",
    "0:7 - 1:0     line_ending",
    "1:0 - 1:2   pair",
    "1:0 - 1:1     key: key_text `x`",
    "1:1 - 1:2     assignment_operator `=`",
  ].join("\n");
  const nodes = parseCst(text, source);
  assert.deepEqual(nodes, [
    { kind: "document", field: null, start: 0, end: 11, parent: null },
    { kind: "pair", field: null, start: 0, end: 9, parent: 0 },
    { kind: "key_text", field: "key", start: 0, end: 3, parent: 1 },
    { kind: "assignment_operator", field: null, start: 3, end: 4, parent: 1 },
    { kind: "value_text", field: "value", start: 4, end: 7, parent: 1 },
    { kind: "line_ending", field: null, start: 7, end: 9, parent: 1 },
    { kind: "pair", field: null, start: 9, end: 11, parent: 0 },
    { kind: "key_text", field: "key", start: 9, end: 10, parent: 6 },
    { kind: "assignment_operator", field: null, start: 10, end: 11, parent: 6 },
  ]);
  assert.deepEqual(leaves(source, nodes), [
    ["key_text", "日"],
    ["assignment_operator", "="],
    ["value_text", "値"],
    ["line_ending", "\r\n"],
    ["key_text", "x"],
    ["assignment_operator", "="],
  ]);
});

test("editorconfig: CST helpers reject truncated roots and native recovery", () => {
  for (const text of [
    "0:0 - 0:2 document",
    "0:0 - 0:3 document\n0:0 - 0:1   ERROR",
    "0:0 - 0:3 document\n0:3 - 0:3   MISSING",
  ]) {
    assert.throws(() => parseCst(text, "a=b"), { code: "ERR_ASSERTION" });
  }
});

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

test("editorconfig: decoding distinguishes isolated surrogates from split pairs and U+FFFD", () => {
  const parser = new Parser();
  parser.setLanguage(EditorConfig);
  const source = "\ud800😀=�\udc00\n#😀\ud800\ud800x\n[a\\\ud800😀\\😀[😀]]";
  for (const bufferSize of [2, 3, 64]) {
    const root = parser.parse(source, null, { bufferSize }).rootNode;
    assert.equal(root.hasError, false);
    assert.deepEqual(
      root.descendantsOfType("syntax_issue").map((issue) => {
        const outcome = issue.firstNamedChild;
        const reason = outcome?.firstNamedChild;
        return [
          issue.parent?.type,
          outcome?.type,
          reason?.type,
          reason?.startIndex,
          reason?.endIndex,
        ];
      }),
      [
        ["key", "invalid_syntax", "invalid_encoding", 0, 1],
        ["value", "invalid_syntax", "invalid_encoding", 5, 6],
        ["comment", "invalid_syntax", "invalid_encoding", 10, 12],
        ["pattern", "invalid_syntax", "invalid_encoding", 17, 18],
      ],
    );
    assert.deepEqual(
      root
        .descendantsOfType(["glob_literal", "escape", "set_text"])
        .map((node) => [node.type, node.text]),
      [
        ["glob_literal", "a"],
        ["glob_literal", "😀"],
        ["escape", "\\😀"],
        ["set_text", "😀"],
      ],
    );
  }
});
