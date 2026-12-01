#!/usr/bin/env bash
# Refuses committed secrets, real-provider sign-in endpoints in our code, and non-synthetic emails.
set -euo pipefail
cd "$(dirname "$0")/../.."
fail=0
files=$(git ls-files -co --exclude-standard -- . ':!:docs/**' ':!:LAUNCH.md' ':!:CLAUDE.md' ':!:tools/ci/hygiene.sh' ':!:**/pnpm-lock.yaml' ':!:pnpm-lock.yaml' | while read -r f; do [ -f "$f" ] && echo "$f"; done)
[ -z "$files" ] && exit 0
check() { # pattern, message
  local hits; hits=$(printf '%s\n' "$files" | xargs -d '\n' grep -nIE -- "$1" 2>/dev/null || true)
  if [ -n "$hits" ]; then echo "hygiene: $2"; echo "$hits" | head -20; fail=1; fi
}
check '-----BEGIN [A-Z ]*PRIVATE KEY-----' 'private key material committed'
check '(accounts\.google\.com|oauth2\.googleapis\.com|github\.com/login/oauth)' 'real provider sign-in endpoint in our code'
check '(ghp_|gho_|github_pat_)[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{35}' 'token-shaped string'
# emails must be @example.invalid or @example.com (reserved), or the service's own public contact address (support@agency.agency)
emails=$(printf '%s\n' "$files" | xargs -d '\n' grep -noIE '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' 2>/dev/null | grep -vE '@example\.(invalid|com)$|noreply@anthropic\.com$|:support@agency\.agency$' | grep -vE ':[^:]*@(types|cordis-accounts|deepseek-ai|better-auth|hono|playwright|vitest|babel|esbuild|rollup|anthropic-ai)' || true)
if [ -n "$emails" ]; then echo "hygiene: non-synthetic email-like strings"; echo "$emails" | head -20; fail=1; fi
exit $fail
