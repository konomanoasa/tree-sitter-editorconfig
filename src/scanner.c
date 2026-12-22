#include "tokens.h"
#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"
#include <string.h>

enum Line { LINE_START, BLANK_LINE, COMMENT_LINE, PAIR_LINE, HEADER_LINE };

static const uint32_t NONE = UINT32_MAX;

typedef struct {
  uint32_t position, content_end, equals, key_end, glob_end, invalid, kind;
} Scanner;

static bool whitespace(int32_t c) {
  return c == ' ' || c == '\t' || c == '\v' || c == '\f';
}

static bool digit(int32_t c) {
  return c >= '0' && c <= '9';
}

static bool emit(TSLexer *lexer, const bool *valid, enum Token token) {
  if (!valid[token]) return false;
  lexer->result_symbol = token;
  return true;
}

static int32_t take_scalar(TSLexer *lexer) {
  int32_t first = lexer->lookahead;
  lexer->advance(lexer, false);
  if (first < 0xd800 || first > 0xdfff) return first;
  int32_t low = lexer->lookahead;
  if (first > 0xdbff || low < 0xdc00 || low > 0xdfff) return -1;
  lexer->advance(lexer, false);
  return 0x10000 + ((first - 0xd800) << 10) + (low - 0xdc00);
}

static void advance(Scanner *s, TSLexer *lexer) {
  take_scalar(lexer);
  s->position++;
  lexer->mark_end(lexer);
}

static void skip(Scanner *s, TSLexer *lexer) {
  lexer->advance(lexer, true);
  s->position++;
}

static bool
take(Scanner *s, TSLexer *lexer, const bool *valid, enum Token token) {
  advance(s, lexer);
  return emit(lexer, valid, token);
}

static bool undecodable(Scanner *s, TSLexer *lexer, const bool *valid) {
  s->invalid = NONE;
  for (uint32_t position = s->position; position < s->content_end; position++) {
    if (take_scalar(lexer) >= 0) continue;
    if (position != s->position) {
      s->invalid = position;
      break;
    }
    s->position++;
    lexer->mark_end(lexer);
  }
  return emit(lexer, valid, INVALID_ENCODING);
}

static bool text(
  Scanner *s,
  TSLexer *lexer,
  const bool *valid,
  enum Token token,
  uint32_t end
) {
  if (s->position == s->invalid) return undecodable(s, lexer, valid);
  while (s->position < end && s->position != s->invalid) advance(s, lexer);
  return emit(lexer, valid, token);
}

static bool
boundary_issue(TSLexer *lexer, const bool *valid, enum Token invalid_token) {
  if (!valid[invalid_token] && !valid[invalid_token + 1]) return false;
  lexer->mark_end(lexer);
  while (whitespace(lexer->lookahead)) lexer->advance(lexer, false);
  return emit(
    lexer,
    valid,
    (enum Token)(invalid_token + (lexer->eof(lexer) ? 1 : 0))
  );
}

static bool start_line(Scanner *s, TSLexer *lexer, const bool *valid) {
  if (lexer->eof(lexer)) return false;
  Scanner line = {.equals = NONE, .invalid = NONE};
  uint32_t length = 0;
  int32_t first = 0, last = 0;
  lexer->mark_end(lexer);
  while (
    !lexer->eof(lexer) && lexer->lookahead != '\n' && lexer->lookahead != '\r'
  ) {
    int32_t c = take_scalar(lexer);
    if (c < 0 && line.invalid == NONE) line.invalid = length;
    length++;
    if (whitespace(c)) {
      if (line.content_end == 0) {
        line.position = length;
        lexer->mark_end(lexer);
      }
      continue;
    }
    if (line.content_end == 0) first = c;
    if (line.equals == NONE) {
      if (c == '=') line.equals = length - 1;
      else line.key_end = length;
    }
    line.content_end = length;
    last = c;
  }
  if (line.content_end == 0) line.kind = BLANK_LINE;
  else if (first == '#' || first == ';') line.kind = COMMENT_LINE;
  else if (first == '[' && (last == ']' || line.equals == NONE)) {
    line.kind = HEADER_LINE;
    line.glob_end = line.content_end - (last == ']' ? 1 : 0);
  } else line.kind = PAIR_LINE;
  *s = line;
  return emit(
    lexer,
    valid,
    (enum Token)(BLANK_START + (line.kind - BLANK_LINE))
  );
}

static bool end_line(Scanner *s, TSLexer *lexer, const bool *valid) {
  enum Token token = LINE_ENDING;
  while (whitespace(lexer->lookahead)) skip(s, lexer);
  if (lexer->eof(lexer)) token = END_OF_FILE;
  else if (lexer->lookahead == '\n') lexer->advance(lexer, false);
  else if (lexer->lookahead == '\r') {
    lexer->advance(lexer, false);
    if (lexer->lookahead == '\n') lexer->advance(lexer, false);
    else
      token = lexer->eof(lexer) ? INCOMPLETE_LINE_ENDING : INVALID_LINE_ENDING;
  } else return false;
  lexer->mark_end(lexer);
  memset(s, 0, sizeof(Scanner));
  return emit(lexer, valid, token);
}

static bool comment(Scanner *s, TSLexer *lexer, const bool *valid) {
  if (s->position >= s->content_end) return end_line(s, lexer, valid);
  if (valid[COMMENT_MARKER]) return take(s, lexer, valid, COMMENT_MARKER);
  return text(s, lexer, valid, COMMENT_TEXT, s->content_end);
}

static bool pair(Scanner *s, TSLexer *lexer, const bool *valid) {
  if (s->position < s->key_end)
    return text(s, lexer, valid, KEY_TEXT, s->key_end);
  if (s->equals == NONE)
    return boundary_issue(lexer, valid, INVALID_MISSING_ASSIGNMENT_OPERATOR) ||
      end_line(s, lexer, valid);
  if (s->position <= s->equals) {
    while (s->position < s->equals) skip(s, lexer);
    return take(s, lexer, valid, ASSIGNMENT_OPERATOR);
  }
  if (s->position == s->equals + 1)
    while (whitespace(lexer->lookahead)) skip(s, lexer);
  if (s->position < s->content_end)
    return text(s, lexer, valid, VALUE_TEXT, s->content_end);
  return end_line(s, lexer, valid);
}

static void peek(TSLexer *lexer, uint32_t *position) {
  take_scalar(lexer);
  (*position)++;
}

static bool dot(TSLexer *lexer, uint32_t *position) {
  if (lexer->lookahead != '.') return false;
  peek(lexer, position);
  return true;
}

static bool integer(TSLexer *lexer, uint32_t *position) {
  if (lexer->lookahead == '-') peek(lexer, position);
  if (!digit(lexer->lookahead)) return false;
  while (digit(lexer->lookahead)) peek(lexer, position);
  return true;
}

static enum Token brace(Scanner *s, TSLexer *lexer, bool leading) {
  uint32_t position = s->position, depth = 1;
  int32_t delimiter = 0;
  bool in_set = false, escaped = false;
  peek(lexer, &position);
  if (leading) lexer->mark_end(lexer);
  bool range = integer(lexer, &position) &&
    dot(lexer, &position) &&
    dot(lexer, &position) &&
    integer(lexer, &position);
  while (position < s->glob_end && position != s->invalid) {
    int32_t c = lexer->lookahead;
    if (!in_set && !escaped && depth == 1 && (c == '}' || c == ',')) {
      delimiter = c;
      break;
    }
    range = false;
    if (in_set) in_set = c != ']';
    else if (escaped) escaped = false;
    else if (c == '\\') escaped = true;
    else if (c == '[') in_set = true;
    else if (c == '{') depth++;
    else if (c == '}') depth--;
    peek(lexer, &position);
  }
  if (delimiter == ',' || range) {
    if (leading) s->position++;
    return delimiter == ',' ? ALTERNATION_OPEN : RANGE_OPEN;
  }
  if (delimiter == '}') peek(lexer, &position);
  s->position = position;
  lexer->mark_end(lexer);
  return GLOB_LITERAL;
}

static bool literal_character(int32_t c, const bool *valid) {
  switch (c) {
    case '*':
    case '?':
    case '/':
    case '[':
    case '\\':
      return false;
    case '}':
      return !valid[BRACE_CLOSE];
    case ',':
      return !valid[ALTERNATIVE_SEPARATOR];
    default:
      return true;
  }
}

static bool literal(Scanner *s, TSLexer *lexer, const bool *valid) {
  uint32_t start = s->position;
  while (s->position < s->glob_end && s->position != s->invalid) {
    int32_t c = lexer->lookahead;
    if (c == '{') {
      bool leading = s->position == start;
      enum Token open = brace(s, lexer, leading);
      if (open != GLOB_LITERAL)
        return emit(lexer, valid, leading ? open : GLOB_LITERAL);
    } else if (literal_character(c, valid)) advance(s, lexer);
    else break;
  }
  return emit(lexer, valid, GLOB_LITERAL);
}

static bool atom(Scanner *s, TSLexer *lexer, const bool *valid) {
  switch (lexer->lookahead) {
    case '*':
      advance(s, lexer);
      if (lexer->lookahead == '*')
        return take(s, lexer, valid, RECURSIVE_WILDCARD);
      return emit(lexer, valid, WILDCARD);
    case '?':
      return take(s, lexer, valid, SINGLE_CHARACTER);
    case '/':
      return take(s, lexer, valid, PATH_SEPARATOR);
    case '[':
      return take(s, lexer, valid, SET_OPEN);
    case '\\':
      advance(s, lexer);
      if (s->position == s->glob_end)
        return boundary_issue(lexer, valid, INVALID_ESCAPE);
      if (s->position == s->invalid) return emit(lexer, valid, ESCAPE_PREFIX);
      return take(s, lexer, valid, ESCAPE);
    default:
      return literal(s, lexer, valid);
  }
}

static bool set(Scanner *s, TSLexer *lexer, const bool *valid) {
  int32_t c = lexer->lookahead;
  if (c == ']') return take(s, lexer, valid, SET_CLOSE);
  if (c == '!' && valid[SET_NEGATION])
    return take(s, lexer, valid, SET_NEGATION);
  return take(s, lexer, valid, SET_TEXT);
}

static bool glob(Scanner *s, TSLexer *lexer, const bool *valid) {
  int32_t c = lexer->lookahead;
  if (s->position == s->invalid) return undecodable(s, lexer, valid);
  if (valid[SET_TEXT]) return set(s, lexer, valid);
  if (valid[DIGITS]) {
    if (c == '-') return take(s, lexer, valid, INTEGER_SIGN);
    while (digit(lexer->lookahead)) advance(s, lexer);
    return emit(lexer, valid, DIGITS);
  }
  if (valid[RANGE_SEPARATOR]) {
    advance(s, lexer);
    return take(s, lexer, valid, RANGE_SEPARATOR);
  }
  if (c == '}' && valid[BRACE_CLOSE]) return take(s, lexer, valid, BRACE_CLOSE);
  if (c == ',' && valid[ALTERNATIVE_SEPARATOR])
    return take(s, lexer, valid, ALTERNATIVE_SEPARATOR);
  if (valid[ESCAPE_PREFIX]) return atom(s, lexer, valid);
  lexer->mark_end(lexer);
  return emit(lexer, valid, INVALID_MISSING_BRACE_CLOSE);
}

static bool header(Scanner *s, TSLexer *lexer, const bool *valid) {
  if (valid[SECTION_OPEN]) return take(s, lexer, valid, SECTION_OPEN);
  if (s->position < s->glob_end) return glob(s, lexer, valid);
  if (s->position == s->glob_end) {
    if (
      boundary_issue(lexer, valid, INVALID_MISSING_SET_CLOSE) ||
      boundary_issue(lexer, valid, INVALID_MISSING_BRACE_CLOSE)
    )
      return true;
    if (s->glob_end < s->content_end)
      return take(s, lexer, valid, SECTION_CLOSE);
    if (boundary_issue(lexer, valid, INVALID_MISSING_SECTION_CLOSE))
      return true;
  }
  return end_line(s, lexer, valid);
}

static bool scan(Scanner *s, TSLexer *lexer, const bool *valid) {
  if (valid[ERROR_SENTINEL]) return false;
  switch (s->kind) {
    case LINE_START:
      return start_line(s, lexer, valid);
    case COMMENT_LINE:
      return comment(s, lexer, valid);
    case PAIR_LINE:
      return pair(s, lexer, valid);
    case HEADER_LINE:
      return header(s, lexer, valid);
    default:
      return end_line(s, lexer, valid);
  }
}

void *tree_sitter_editorconfig_external_scanner_create(void) {
  return ts_calloc(1, sizeof(Scanner));
}

void tree_sitter_editorconfig_external_scanner_destroy(void *payload) {
  ts_free(payload);
}

unsigned tree_sitter_editorconfig_external_scanner_serialize(
  void *payload,
  char *buffer
) {
  if (payload == NULL) return 0;
  memcpy(buffer, payload, sizeof(Scanner));
  return sizeof(Scanner);
}

void tree_sitter_editorconfig_external_scanner_deserialize(
  void *payload,
  const char *buffer,
  unsigned length
) {
  if (payload == NULL) return;
  memset(payload, 0, sizeof(Scanner));
  if (length == sizeof(Scanner)) memcpy(payload, buffer, length);
}

bool tree_sitter_editorconfig_external_scanner_scan(
  void *payload,
  TSLexer *lexer,
  const bool *valid
) {
  if (payload == NULL) return false;
  Scanner next = *(Scanner *)payload;
  if (!scan(&next, lexer, valid)) return false;
  *(Scanner *)payload = next;
  return true;
}
