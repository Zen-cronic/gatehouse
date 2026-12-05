#!/usr/bin/env python3
"""Check that every claim in FACTS.md names a test that exists.

    python3 -I check_facts.py [FACTS.md] [--root DIR]

FACTS.md has a Markdown table with the columns Claim | Test | Last verified. The Test cell is
`path/to/test_file` :: `test name` (backticks optional). For each row the script checks that the
file exists under --root (default: the folder holding FACTS.md) and that the test name appears in
it as written. It does not run the tests: run them and update "Last verified" yourself.
Exits 0 when every row passes, 1 otherwise. Standard library only.
"""

import argparse
import os
import re
import sys


def rows(text):
    header = None
    for line in text.splitlines():
        if not line.strip().startswith("|"):
            header = None if header and not line.strip() else header
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if all(re.fullmatch(r":?-{2,}:?", c) for c in cells):
            continue
        if header is None:
            header = [c.lower() for c in cells]
            continue
        yield dict(zip(header, cells))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("facts", nargs="?", default="FACTS.md")
    parser.add_argument("--root")
    args = parser.parse_args()
    root = args.root or os.path.dirname(os.path.abspath(args.facts))
    with open(args.facts) as handle:
        text = handle.read()
    problems, count = [], 0
    for row in rows(text):
        claim, test = row.get("claim", ""), row.get("test", "")
        if not claim:
            continue
        count += 1
        match = re.fullmatch(r"`?([^`]+?)`?\s*::\s*`?(.+?)`?", test)
        if not match:
            problems.append(f"{claim[:60]!r}: Test cell must be `file` :: `test name`, got {test!r}")
            continue
        path, name = match.group(1).strip(), match.group(2).strip()
        full = os.path.join(root, path)
        if not os.path.isfile(full):
            problems.append(f"{claim[:60]!r}: test file {path} does not exist")
            continue
        with open(full, errors="replace") as handle:
            if name not in handle.read():
                problems.append(f"{claim[:60]!r}: {path} has no test named {name!r}")
        if not row.get("last verified"):
            problems.append(f"{claim[:60]!r}: Last verified is empty")
    if count == 0:
        problems.append("no claims found: FACTS.md needs a table with Claim | Test | Last verified")
    if problems:
        print("\n".join(problems))
        sys.exit(1)
    print(f"facts ok: {count} claim(s), each names an existing test")


if __name__ == "__main__":
    main()
