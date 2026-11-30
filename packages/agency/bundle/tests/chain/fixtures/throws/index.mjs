// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/hmr/tests/package-reload.spec.ts (the addon fixture) and packages/boot/hmr/tests/package-manifest-dispatch.spec.ts (an apply that throws, 340: `export function apply() { throw new Error(...) }`).
export const name = 'chain-throws'

export function apply() {
  throw new Error('chain-throws: this plugin fails in apply')
}
