# scripts/names/forward.pl: VENDORED.md B1, the name table, dsh -> agency, literal for literal.
# No dsh donor (dsh has no name table): this is the substitution that applies B1, kept here so
# scripts/lineage-check and every roll-in use the same table.
# Usage: perl -pi scripts/names/forward.pl <files...>   (rules keyed on $ARGV need the file path)
# B1's last two rows: the flag a person types, and the peer prefix agency plugins declare peers with.
s{--dsh-version}{--agency-version}g;
s{'\@deepseek-ai/dsh-'}{'\@agency-agency/'}g;
s{\@deepseek-ai/dsh-\*}{\@agency-agency/*}g;
if ($ARGV =~ m{/plugin-compatibility\.spec\.ts$}) { s{\@deepseek-ai/dsh-(session|tools)(?![\w-])}{\@agency-agency/$1}g; s{\@deepseek-ai/dshx(?![\w-])}{\@agency-agencyx}g; }
if ($ARGV =~ m{/plugin-market-generator/tests/(?:discovery|generate)\.spec\.ts$}) { s{\@deepseek-ai/dsh-(?=\$\{peer\})}{\@agency-agency/}g; s{\@deepseek-ai/dsh-(a|b|c|d|x|agent|tools|llm)(?![\w-])}{\@agency-agency/$1}g; }
if ($ARGV =~ m{/compatibility-preflight\.spec\.ts$}) { s{\@deepseek-ai/dsh-test(?![\w-])}{\@agency-agency/test}g; }
# The lifted packages (B1: `@deepseek-ai/dsh-<x>` of a lifted package).
BEGIN { $L = 'app-boot|atomic-write|base|brand|cmdline|error|hmr|home-paths|host-plugin-inventory|http-proxy|launch-environment|official-bundles|package-manifest|plugin-manager|plugin-market-generator|plugin-market-index|plugin-market|plugin-detail|util-values|credentials-local|credentials|authorization|experimental-plugin-market-bundle|timeout|subprocess|typert-protocol|native-command|config-editor|settings|sdk-protocol|scope|skill-filesystem|skill'; }
s{'\@deepseek-ai',(\s*)'dsh-($L)'}{'\@agency-agency',$1'$2'}g;
s{'\@deepseek-ai',(\s*)'dsh'}{'\@agency-agency',$1'agency'}g;
s{\@deepseek-ai/dsh-($L)(?![\w-])}{\@agency-agency/$1}g;
s{\@deepseek-ai/dsh(?![\w-])}{\@agency-agency/agency}g;
s{deepseek-ai-dsh-($L)(?![\w-])}{agency-agency-$1}g;
s{deepseek-ai-dsh(?![\w-])}{agency-agency-agency}g;
s{\bDSH_(?!(?:ENV_PREFIX|HOME_DIR_NAME|HOME_ENV|LAUNCH_ENVIRONMENT_KEY)\b)}{AGENCY_}g;
s{\bdsh_}{agency_}g;
s{\.dsh-module-fallback}{.agency-module-fallback}g;
s{(?<![\w\@/])dsh-profile(?=[-/])}{agency-profile}g;
# The git ref namespace refs/dsh/ is left as dsh wrote it (B1), also where a test spells it as a path pair.
s{'refs', 'dsh'}{'refs', "\0"}g;
s{(?<=\\n)dsh(?![\w-])}{agency}g;
s{(?<=[\w)\]!?])\.dsh(?![\w-])}{.agency}g;
s{(?<![\w)\]!?])\.dsh(?![\w-])}{.agency/core}g;
s{(?<![\w\@/.\-])dsh(?![\w\-])}{agency}g;
s{(?<![\w])dsh(?=[A-Z])}{agency}g;
s{'refs', "\0"}{'refs', 'dsh'}g;
