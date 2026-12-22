import assert from "node:assert/strict";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-editorconfig";
import Parser from "tree-sitter";

test("Node.js language parses EditorConfig with the scanner and exposes node metadata and highlights", () => {
  const parser = new Parser();
  parser.setLanguage(language);
  assert.equal(parser.getLanguage(), language);
  const source = "[*]\nindent_style = space\n";
  const root = parser.parse(source).rootNode;
  assert.equal(root.type, "document");
  assert.equal(root.hasError, false);
  assert.equal(root.text, source);
  assert.equal(root.descendantsOfType("syntax_issue").length, 0);
  assert.ok(
    language.nodeTypeInfo.some(
      (node) => node.type === "document" && node.named,
    ),
  );

  const query = new Parser.Query(language, language.HIGHLIGHTS_QUERY);
  assert.deepEqual(
    query
      .captures(root)
      .filter(({ name }) => name === "property")
      .map(({ name, node }) => [name, node.text]),
    [["property", "indent_style"]],
  );
});
