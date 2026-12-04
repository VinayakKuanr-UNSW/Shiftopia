"""Strip comments from a function definition without touching anything else.

Used by fingerprint_compare.py to tell a comment-only (or whitespace-only)
difference between two pg_get_functiondef() texts from a real one.

normalize(sql) removes `--` and (nested) `/* */` comments and collapses runs
of whitespace to one space, but only in CODE. It never looks inside:
  'standard strings' (with '' escapes), E'escape strings' (backslash escapes),
  "quoted identifiers" (with "" escapes), and dollar-quoted literals.

The one dollar-quoted string at the top level of a definition (the AS
$function$ ... $function$ body) is code, so it is normalized too; dollar
quotes nested inside the body are string literals and are kept byte for byte.
A change inside any literal therefore always shows up as a real difference.

Anything it cannot lex (an unterminated quote or comment) raises LexError, and
comment_only_difference() then answers False: a real difference.
"""
import re

_TAG = re.compile(r"\$(?:[A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$")
_IDENT_CHAR = re.compile(r"[A-Za-z0-9_$\u0080-￿]")
_SPECIAL = "'\"$-/"


class LexError(ValueError):
    pass


def _is_ident_char(ch: str) -> bool:
    return bool(ch) and bool(_IDENT_CHAR.match(ch))


def _quoted_end(sql: str, i: int, quote: str, backslash_escapes: bool) -> int:
    """Index just past the closing quote of the literal opening at sql[i]."""
    j = i + 1
    while j < len(sql):
        ch = sql[j]
        if backslash_escapes and ch == "\\":
            j += 2
            continue
        if ch == quote:
            if j + 1 < len(sql) and sql[j + 1] == quote:  # doubled quote = escaped
                j += 2
                continue
            return j + 1
        j += 1
    raise LexError(f"unterminated {quote} literal at offset {i}")


def _block_comment_end(sql: str, i: int) -> int:
    """Index just past the (possibly nested) block comment opening at sql[i]."""
    depth, j = 0, i
    while j < len(sql):
        if sql.startswith("/*", j):
            depth += 1
            j += 2
        elif sql.startswith("*/", j):
            depth -= 1
            j += 2
            if depth == 0:
                return j
        else:
            j += 1
    raise LexError(f"unterminated block comment at offset {i}")


def _normalize(sql: str, body_is_code: bool) -> str:
    out, pending_space, i = [], False, 0

    def emit(text: str) -> None:
        nonlocal pending_space
        if pending_space and out:
            out.append(" ")
        pending_space = False
        out.append(text)

    while i < len(sql):
        ch = sql[i]
        prev = sql[i - 1] if i > 0 else ""
        if ch.isspace():
            pending_space = True
            i += 1
        elif sql.startswith("--", i):
            end = sql.find("\n", i)
            i = len(sql) if end < 0 else end
            pending_space = True
        elif sql.startswith("/*", i):
            i = _block_comment_end(sql, i)
            pending_space = True
        elif ch == "'":
            escape = prev in ("E", "e") and not _is_ident_char(sql[i - 2] if i > 1 else "")
            end = _quoted_end(sql, i, "'", escape)
            emit(sql[i:end])
            i = end
        elif ch == '"':
            end = _quoted_end(sql, i, '"', False)
            emit(sql[i:end])
            i = end
        elif ch == "$" and not _is_ident_char(prev) and _TAG.match(sql, i):
            tag = _TAG.match(sql, i).group(0)
            start = i + len(tag)
            close = sql.find(tag, start)
            if close < 0:
                raise LexError(f"unterminated dollar quote {tag} at offset {i}")
            if body_is_code:
                emit(tag + " " + _normalize(sql[start:close], body_is_code=False) + " " + tag)
            else:
                emit(sql[i:close + len(tag)])
            i = close + len(tag)
        else:
            # Plain code up to the next character that needs a decision. A '-',
            # '/', '$' or quote that turns out not to start anything special is
            # taken here on the next pass; with no whitespace in between, emit()
            # glues it on, so "a-b" stays one token.
            j = i + 1
            while j < len(sql) and not sql[j].isspace() and sql[j] not in _SPECIAL:
                j += 1
            emit(sql[i:j])
            i = j
    return "".join(out).strip()


def normalize(sql: str) -> str:
    """sql with comments removed and whitespace collapsed; literals untouched."""
    return _normalize(sql, body_is_code=True)


def comment_only_difference(a: str, b: str) -> bool:
    """True when a and b differ, but only in comments or whitespace outside
    literals. False whenever either side cannot be lexed."""
    try:
        return a != b and normalize(a) == normalize(b)
    except LexError:
        return False
