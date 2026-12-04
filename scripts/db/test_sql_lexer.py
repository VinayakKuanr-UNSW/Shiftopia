"""Fixtures for sql_lexer: a comment or whitespace change is comment-only; a
change anywhere inside a literal, or to code, never is.

    python3 -m pytest scripts/db/test_sql_lexer.py
"""
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(__file__))
from sql_lexer import LexError, comment_only_difference, normalize  # noqa: E402


def fn(body: str) -> str:
    """A definition shaped like pg_get_functiondef() output."""
    return (
        "CREATE OR REPLACE FUNCTION public.f(p_id uuid)\n"
        " RETURNS boolean\n LANGUAGE plpgsql\n"
        " SET search_path TO 'pg_catalog', 'public'\n"
        f"AS $function$\n{body}\n$function$\n"
    )


BASE = """BEGIN
    -- the shift must exist
    IF NOT EXISTS (SELECT 1 FROM public.shifts WHERE id = p_id) THEN
        RAISE EXCEPTION 'no such shift: %', p_id;
    END IF;
    RETURN true;
END;"""


# ── comment-only / whitespace-only: same meaning ─────────────────────────────

@pytest.mark.parametrize("changed", [
    BASE.replace("-- the shift must exist", "-- reworded: the shift has to exist"),
    BASE.replace("-- the shift must exist", ""),
    BASE.replace("BEGIN", "BEGIN /* added */"),
    BASE.replace("BEGIN", "BEGIN /* outer /* nested */ still outer */"),
    BASE.replace("RETURN true;", "RETURN true; -- trailing"),
    BASE.replace("    ", "\t"),
    BASE.replace("\n", "\n\n"),
    BASE.replace("RETURN true;", "RETURN /* inline */ true;"),
])
def test_comment_or_whitespace_change_is_comment_only(changed: str) -> None:
    assert comment_only_difference(fn(BASE), fn(changed))


def test_identical_text_is_not_a_difference() -> None:
    assert not comment_only_difference(fn(BASE), fn(BASE))


# ── real changes: never comment-only ─────────────────────────────────────────

@pytest.mark.parametrize("changed", [
    BASE.replace("RETURN true;", "RETURN false;"),                         # code
    BASE.replace("id = p_id", "id <> p_id"),                               # operator
    BASE.replace("'no such shift: %'", "'no such shift -- %'"),            # -- inside a string
    BASE.replace("'no such shift: %'", "'no such shift /* % */'"),         # /* inside a string
    BASE.replace("'no such shift: %'", "'no  such shift: %'"),             # whitespace inside a string
    BASE.replace("'no such shift: %'", "E'no such\\' shift -- %'"),        # escape string
    BASE.replace("public.shifts", '"public".shifts'),                      # identifier quoting
])
def test_real_change_is_not_comment_only(changed: str) -> None:
    assert not comment_only_difference(fn(BASE), fn(changed))


def test_change_inside_quoted_identifier_with_dashes_is_real() -> None:
    a = fn('BEGIN PERFORM 1 FROM "odd--name"; END;')
    b = fn('BEGIN PERFORM 1 FROM "odd--other"; END;')
    assert not comment_only_difference(a, b)


def test_change_inside_nested_dollar_literal_is_real() -> None:
    a = fn("BEGIN EXECUTE $q$ SELECT 1 -- note a $q$; END;")
    b = fn("BEGIN EXECUTE $q$ SELECT 1 -- note b $q$; END;")
    assert not comment_only_difference(a, b)


def test_comment_beside_nested_dollar_literal_is_comment_only() -> None:
    a = fn("BEGIN EXECUTE $q$ SELECT 1 $q$; -- first END;\nEND;")
    b = fn("BEGIN EXECUTE $q$ SELECT 1 $q$; -- second END;\nEND;")
    assert comment_only_difference(a, b)


def test_escape_string_with_escaped_quote_keeps_following_comment_out() -> None:
    # E'it\'s' must close after s', so the -- after it is a real comment.
    a = fn("BEGIN RAISE NOTICE E'it\\'s'; -- one\nEND;")
    b = fn("BEGIN RAISE NOTICE E'it\\'s'; -- two\nEND;")
    assert comment_only_difference(a, b)


def test_doubled_quote_in_standard_string_is_part_of_the_literal() -> None:
    a = fn("BEGIN RAISE NOTICE 'it''s -- not a comment'; END;")
    b = fn("BEGIN RAISE NOTICE 'it''s -- still not one'; END;")
    assert not comment_only_difference(a, b)


def test_positional_parameters_are_not_dollar_quotes() -> None:
    a = fn("SELECT $1 + $2 -- add")
    b = fn("SELECT $1 + $2 -- sum")
    assert comment_only_difference(a, b)
    assert not comment_only_difference(a, fn("SELECT $1 - $2 -- add"))


def test_dollar_inside_identifier_is_not_a_quote() -> None:
    assert normalize("SELECT a$b$c FROM t -- x") == "SELECT a$b$c FROM t"


def test_removed_comment_still_separates_tokens() -> None:
    assert normalize("SELECT a/*x*/b") == "SELECT a b"
    assert not comment_only_difference(fn("SELECT a/*x*/b"), fn("SELECT ab"))


def test_minus_and_slash_operators_are_kept() -> None:
    assert normalize("SELECT a-b, c/d") == "SELECT a-b, c/d"


# ── cannot lex: treated as a real difference ─────────────────────────────────

@pytest.mark.parametrize("broken", [
    "SELECT 'unterminated",
    'SELECT "unterminated',
    "SELECT 1 /* unterminated",
    "SELECT 1 /* outer /* inner */ unterminated",
    "AS $function$ SELECT 1",
])
def test_unlexable_input_raises(broken: str) -> None:
    with pytest.raises(LexError):
        normalize(broken)


def test_unlexable_input_is_never_comment_only() -> None:
    assert not comment_only_difference("SELECT 'a -- x", "SELECT 'a -- y")
