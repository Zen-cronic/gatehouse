#!/usr/bin/env bash
# Scan the repo for private or secret text before a commit or push.
#
#   scripts/check-clean.sh [--generic-only] [--history] [--terms FILE]
#
# Two kinds of check, both case-insensitive:
#   1. Built-in generic patterns: email addresses, absolute home paths, Slack tokens,
#      sk- API keys, Stripe live keys, AWS access key ids, GitHub tokens and private key blocks.
#   2. A private term list, when the file exists. Default path:
#      ~/.config/agent-harness/private-terms.txt (override with --terms or
#      AGENT_HARNESS_TERMS). It lives outside the repo and is never committed.
#
# Term file format, one entry per line:
#   word or phrase   fixed string anywhere in a line
#   w:<word>         whole word only
#   re:<regex>       Perl-compatible regex
#   !<regex>         allow: text matching this is removed from a line before checking
#   # comment
#
# Scans tracked and untracked files (ignored files are skipped). --history also scans
# every commit message and diff in `git log -p --all`. Prints file:line and the term
# label, never the matched text. Exits 1 on any hit, 0 when clean. Needs git and perl.

set -euo pipefail

root="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "check-clean: run inside a git repository" >&2; exit 2; }
cd "$root"

terms="${AGENT_HARNESS_TERMS:-$HOME/.config/agent-harness/private-terms.txt}"
generic_only=0
history=0
while [ $# -gt 0 ]; do
  case "$1" in
    --generic-only) generic_only=1 ;;
    --history) history=1 ;;
    --terms) shift; terms="${1:?--terms needs a file}" ;;
    -h|--help) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "check-clean: unknown argument $1" >&2; exit 2 ;;
  esac
  shift
done

if [ "$generic_only" = 1 ]; then
  terms_file=""
  note="generic patterns only"
elif [ -f "$terms" ]; then
  terms_file="$terms"
  note="generic patterns and the private term list"
else
  terms_file=""
  note="generic patterns only (no private term list at the configured path)"
fi

# The matcher. Reads "label<TAB>text" rows on stdin, prints "label: term" for each hit.
# Generic patterns are written so they never match their own source text.
# shellcheck disable=SC2016  # Perl code, expanded by perl, not the shell
matcher='
use strict; use warnings;
my ($terms_file, $mode) = @ARGV;
my @generic = (
  ["email address",     q{[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}}],
  ["macOS home path",   q{/Users/[A-Za-z0-9_][A-Za-z0-9_.-]*}],
  ["Linux home path",   q{/home/[A-Za-z0-9_][A-Za-z0-9_.-]*}],
  ["Slack token",       q{xox[abposr]-[A-Za-z0-9-]{10,}}],
  ["sk- API key",       q{sk-[A-Za-z0-9_-]{20,}}],
  ["Stripe live key",   q{(?:sk|rk)_live_[A-Za-z0-9]{16,}}],
  ["AWS access key id", q{(?:AKIA|ASIA)[0-9A-Z]{16}}],
  ["GitHub token",      q{(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}}],
  ["private key block", q{-----BEGIN [A-Z ]*PRIVATE KEY-----}],
);
# Placeholders that are fine in docs and commit trailers.
my $generic_allow = q{[A-Za-z0-9._%+-]+@(?:example\.(?:com|org|net)|users\.noreply\.github\.com|anthropic\.com)|/Users/(?:you|me|USER|<user>)\b|/home/(?:you|me|user|runner|USER|<user>)\b};
my (@terms, @allow);
if ($terms_file) {
  open(my $fh, "<", $terms_file) or die "cannot read term list\n";
  my $n = 0;
  while (my $line = <$fh>) {
    $n++; chomp $line; $line =~ s/\r$//;
    next if $line =~ /^\s*$/ || $line =~ /^#/;
    if ($line =~ /^!(.+)$/) { push @allow, $1; next; }
    my $re;
    if ($line =~ /^w:(.+)$/) { $re = qr/(?<![A-Za-z0-9_])\Q$1\E(?![A-Za-z0-9_])/i; }
    elsif ($line =~ /^re:(.+)$/) { $re = qr/$1/i; }
    else { $re = qr/\Q$line\E/i; }
    push @terms, ["private term (list line $n)", $re];
  }
}
my $allow_re = @allow ? join("|", @allow) : "";
my @checks = map { [$_->[0], qr/$_->[1]/i, 1] } @generic;
push @checks, map { [$_->[0], $_->[1], 0] } @terms;
my %seen;
while (my $row = <STDIN>) {
  chomp $row;
  my ($where, $text) = split(/\t/, $row, 2);
  next unless defined $text;
  for my $c (@checks) {
    my ($label, $re, $is_generic) = @$c;
    next if $mode eq "history" && $label eq "email address";
    my $t = $text;
    if ($is_generic) { $t =~ s/$generic_allow//gi; } elsif (length $allow_re) { $t =~ s/$allow_re//gi; }
    next unless $t =~ $re;
    my $key = "$where\t$label";
    next if $seen{$key}++;
    print "  $where  [$label]\n";
  }
}
'

echo "check-clean: scanning $(basename "$root") ($note)"

# Every tracked and untracked, non-ignored text file, as "path:line<TAB>text" rows.
tree_rows() {
  git ls-files -z --cached --others --exclude-standard | while IFS= read -r -d '' f; do
    [ -f "$f" ] || continue
    perl -ne 'BEGIN { exit 0 if -B $ARGV[0] } chomp; print "$ARGV:$.\t$_\n"' "$f"
  done
}

out="$(tree_rows | perl -e "$matcher" "$terms_file" tree)"

if [ "$history" = 1 ] && git rev-parse --verify -q HEAD >/dev/null; then
  echo "check-clean: scanning history (git log -p --all)"
  hist="$(git log -p --all --format='commit %h%n%an%n%B' | perl -ne 'chomp; print "history:$.\t$_\n"' | perl -e "$matcher" "$terms_file" history)"
  [ -n "$hist" ] && out="${out:+$out
}$hist"
fi

if [ -n "$out" ]; then
  printf '%s\n' "$out"
  echo "check-clean: $(printf '%s\n' "$out" | wc -l | tr -d ' ') hit(s). Fix them, or narrow a term with an !allow line in the private list."
  exit 1
fi
echo "check-clean: clean"
