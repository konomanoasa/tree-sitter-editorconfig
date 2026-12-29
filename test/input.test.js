import assert from "node:assert/strict";
import { test } from "node:test";
import { issues, leaves, owners } from "./support/cst.js";
import { createParser, parse } from "./support/parser.js";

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

test("editorconfig: decoding distinguishes isolated surrogates from split pairs and U+FFFD", () => {
  const parser = createParser();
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

for (const { name, prefix, suffix, expectedLeaves } of [
  {
    name: "escape",
    prefix: "[\\",
    suffix: "a]",
    expectedLeaves: [
      ["section_open", "["],
      ["invalid_encoding", "\uFFFD\uFFFD\uFFFD"],
      ["glob_literal", "a"],
      ["section_close", "]"],
    ],
  },
  {
    name: "literal brace backslash",
    prefix: "[{a\\",
    suffix: "}]",
    expectedLeaves: [
      ["section_open", "["],
      ["glob_literal", "{a\\"],
      ["invalid_encoding", "\uFFFD\uFFFD\uFFFD"],
      ["glob_literal", "}"],
      ["section_close", "]"],
    ],
  },
  {
    name: "literal brace backslash after a path separator",
    prefix: "[{/\\",
    suffix: "*}]",
    expectedLeaves: [
      ["section_open", "["],
      ["glob_literal", "{"],
      ["path_separator", "/"],
      ["glob_literal", "\\"],
      ["invalid_encoding", "\uFFFD\uFFFD\uFFFD"],
      ["wildcard", "*"],
      ["glob_literal", "}"],
      ["section_close", "]"],
    ],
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
    assert.deepEqual(owners(tree), ["pattern"]);
    assert.deepEqual(leaves(source, tree), expectedLeaves);
  });
}

test("editorconfig: internal whitespace after undecodable bytes stays in the value", () => {
  const source = Buffer.concat([
    Buffer.from("k= "),
    Buffer.from([255]),
    Buffer.from(" v "),
    Buffer.from([255]),
    Buffer.from(" "),
  ]);
  const tree = parse(source);
  assert.deepEqual(issues(tree), [
    ["invalid_syntax", "invalid_encoding", 3, 4],
    ["invalid_syntax", "invalid_encoding", 7, 8],
  ]);
  assert.deepEqual(leaves(source, tree), [
    ["key_text", "k"],
    ["assignment_operator", "="],
    ["invalid_encoding", "\uFFFD"],
    ["value_text", " v "],
    ["invalid_encoding", "\uFFFD"],
  ]);
});

for (const { name, suffix, expected, expectedOwners, tail } of [
  {
    name: "at EOF",
    suffix: "",
    expected: [
      ["invalid_syntax", "invalid_encoding", 6, 7],
      ["incomplete_syntax", "missing_brace_close", 7, 7],
      ["incomplete_syntax", "missing_section_close", 7, 7],
    ],
    expectedOwners: ["numeric_range", "numeric_range", "section_header"],
    tail: [],
  },
  {
    name: "before blanks at EOF",
    suffix: " ",
    expected: [
      ["invalid_syntax", "invalid_encoding", 6, 7],
      ["invalid_syntax", "missing_brace_close", 7, 7],
      ["incomplete_syntax", "missing_section_close", 7, 7],
    ],
    expectedOwners: ["numeric_range", "numeric_range", "section_header"],
    tail: [],
  },
  {
    name: "before source that cannot continue it",
    suffix: "3}]",
    expected: [
      ["invalid_syntax", "invalid_encoding", 6, 7],
      ["invalid_syntax", "missing_brace_close", 7, 7],
    ],
    expectedOwners: ["numeric_range", "numeric_range"],
    tail: [
      ["glob_literal", "3}"],
      ["section_close", "]"],
    ],
  },
]) {
  test(`editorconfig: a numeric range cut by undecodable source lacks its closing ${name}`, () => {
    const source = Buffer.concat([
      Buffer.from("[{1..2"),
      Buffer.from([255]),
      Buffer.from(suffix),
    ]);
    const tree = parse(source);
    assert.deepEqual(issues(tree), expected);
    assert.deepEqual(owners(tree), expectedOwners);
    if (tail.length)
      assert.deepEqual(leaves(source, tree).slice(-tail.length), tail);
  });
}

test("editorconfig: source after a cut numeric range resumes the enclosing alternative", () => {
  const source = Buffer.concat([
    Buffer.from("[{x,{1..2"),
    Buffer.from([255]),
    Buffer.from(",y}}]"),
  ]);
  const tree = parse(source);
  assert.deepEqual(issues(tree), [
    ["invalid_syntax", "invalid_encoding", 9, 10],
    ["invalid_syntax", "missing_brace_close", 10, 10],
  ]);
  assert.deepEqual(owners(tree), ["numeric_range", "numeric_range"]);
  assert.deepEqual(leaves(source, tree).slice(-5), [
    ["alternative_separator", ","],
    ["glob_literal", "y"],
    ["brace_close", "}"],
    ["glob_literal", "}"],
    ["section_close", "]"],
  ]);
  const closing = tree.find(
    ({ kind, start }) => kind === "brace_close" && start === 12,
  );
  assert.ok(closing);
  assert.equal(tree[closing.parent].kind, "alternation");
});
