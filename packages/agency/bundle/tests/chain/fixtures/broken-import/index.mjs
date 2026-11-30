// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/hmr/tests/package-reload.spec.ts (a plugin whose import of a package fails) and the 30 Nov harness plugin pf (N1 case 4d).
import 'chain-package-that-does-not-exist'

export const name = 'chain-broken-import'

export function apply() {}
