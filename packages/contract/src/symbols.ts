/**
 * Symbol matching shared by the Context Agent's verifier and the drift check.
 *
 * Lives in the contract because both need the same answer, and the orchestrator cannot
 * depend on the Context Agent (which depends on the orchestrator).
 */

/**
 * Whether `symbol` occurs in `text` as a whole identifier.
 *
 * Whole-identifier matching matters in both directions. A substring check would accept
 * a citation to `transition` on a line that only contains `transitionInTx`, which is a
 * different function — the agent would have been wrong and we would have agreed. And
 * rejecting a legitimate match because it is adjacent to a dot or a paren would fail
 * correct citations, which is worse: it would inflate the metric with our own bugs.
 *
 * Symbols are matched literally, not as patterns: a symbol containing regex characters
 * (an operator name, a generic) must not be interpreted.
 */
export function containsSymbol(text: string, symbol: string): boolean {
  const needle = symbol.trim();
  if (needle.length === 0) return false;

  // A dotted or qualified symbol (`Foo.bar`, `std::vector`) is matched as written.
  const isIdentifierChar = (c: string | undefined): boolean =>
    c !== undefined && /[A-Za-z0-9_$]/.test(c);

  const startsWithIdentifierChar = isIdentifierChar(needle[0]);
  const endsWithIdentifierChar = isIdentifierChar(needle[needle.length - 1]);

  let from = 0;
  for (;;) {
    const at = text.indexOf(needle, from);
    if (at === -1) return false;

    const before = at === 0 ? undefined : text[at - 1];
    const after = at + needle.length >= text.length ? undefined : text[at + needle.length];

    // Only enforce a boundary on an end that is itself an identifier character; a
    // symbol like `#private` or `foo()` carries its own delimiters.
    const okBefore = !startsWithIdentifierChar || !isIdentifierChar(before);
    const okAfter = !endsWithIdentifierChar || !isIdentifierChar(after);

    if (okBefore && okAfter) return true;
    from = at + 1;
  }
}
