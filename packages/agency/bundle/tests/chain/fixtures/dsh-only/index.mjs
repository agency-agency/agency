// Donors: dsh-ace-music@0.2.0 on npm (a DSH plugin's entry point). It is never loaded: agency refuses the package before installing it.
export const name = 'dsh-only-plugin'

export function apply() {
  throw new Error('a DSH plugin was loaded by agency')
}
