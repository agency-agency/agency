// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/hmr/tests/package-reload.spec.ts (a plugin whose import of a package fails).
import 'chain-package-that-does-not-exist'

export const name = 'chain-broken-import'

export function apply() {}
