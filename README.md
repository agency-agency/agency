<!-- Replaces the README.md of agency-agency/agency at 0c1631b (nov-spike); written for the build on DeepSeek Harness. -->
# agency

agency is a command-line program that runs one [Cordis](https://github.com/cordiverse/cordis) application, the core,
from a profile kept in its home (`~/.agency/core` by default), and a second `agency` call talks to the running core
over a Unix socket. Everything the core does comes from plugins: npm packages installed into the profile with pnpm,
which load, reload when their source changes, and are switched off, updated or removed while the core keeps running.
The boot, profiles, plugin manager, hot reload and launcher are lifted from
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) and kept as close to it as agency allows;
[VENDORED.md](VENDORED.md) records what was taken and every change made to it. agency carries no agent runtime, model
code or web server. It is MIT-licensed; see [LICENSE](LICENSE) and [NOTICE](NOTICE).
