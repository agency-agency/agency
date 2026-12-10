# scripts/names/reverse.pl: the inverse of scripts/names/forward.pl (VENDORED.md B1), agency -> dsh.
# No dsh donor: this is the reverse substitution that proves B1. scripts/lineage-check
# runs it over a copy of every lifted file and diffs the result against upstream/dsh.
# Usage: perl -pi scripts/names/reverse.pl <files...>   (rules keyed on $ARGV need the file path)
BEGIN { $L = 'app-boot|atomic-write|base|brand|cmdline|error|hmr|home-paths|host-plugin-inventory|http-proxy|launch-environment|official-bundles|package-manifest|plugin-manager|plugin-market-generator|plugin-market-index|plugin-market|plugin-detail|util-values|credentials-local|credentials|authorization|experimental-plugin-market-bundle|timeout|subprocess|typert-protocol|native-command|config-editor|settings|sdk-protocol|scope|skill-filesystem|skill'; }
s{'\@agency-agency',(\s*)'($L)'}{'\@deepseek-ai',$1'dsh-$2'}g;
s{'\@agency-agency',(\s*)'agency'}{'\@deepseek-ai',$1'dsh'}g;
s{\@agency-agency/agency(?![\w-])}{\@deepseek-ai/dsh}g;
s{\@agency-agency/($L)(?![\w-])}{\@deepseek-ai/dsh-$1}g;
s{agency-agency-agency(?![\w-])}{deepseek-ai-dsh}g;
s{agency-agency-($L)(?![\w-])}{deepseek-ai-dsh-$1}g;
s{\bAGENCY_}{DSH_}g;
s{\bagency_}{dsh_}g;
s{\.agency-module-fallback}{.dsh-module-fallback}g;
s{(?<![\w\@/])agency-profile(?=[-/])}{dsh-profile}g;
s{\.agency/core}{.dsh}g;
s{(?<=[\w)\]!?])\.agency(?![\w-])}{.dsh}g;
s{(?<=\\n)agency(?![\w-])}{dsh}g;
s{(?<![\w\@/.\-])agency(?![\w\-])}{dsh}g;
s{(?<![\w])agency(?=[A-Z])}{dsh}g;
# B1's last two rows: the flag and the peer prefix
s{--agency-version}{--dsh-version}g;
s{'\@agency-agency/'}{'\@deepseek-ai/dsh-'}g;
s{\@agency-agency/\*}{\@deepseek-ai/dsh-*}g;
if ($ARGV =~ m{/plugin-compatibility\.spec\.ts$}) { s{\@agency-agency/(session|tools)(?![\w-])}{\@deepseek-ai/dsh-$1}g; s{\@agency-agencyx(?![\w-])}{\@deepseek-ai/dshx}g; }
if ($ARGV =~ m{/plugin-market-generator/tests/(?:discovery|generate)\.spec\.ts$}) { s{\@agency-agency/(?=\$\{peer\})}{\@deepseek-ai/dsh-}g; s{\@agency-agency/(a|b|c|d|x|agent|tools|llm)(?![\w-])}{\@deepseek-ai/dsh-$1}g; }
if ($ARGV =~ m{/compatibility-preflight\.spec\.ts$}) { s{\@agency-agency/test(?![\w-])}{\@deepseek-ai/dsh-test}g; }
