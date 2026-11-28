// The agencies the intent Source reads, as specs give them: roots on disk, named as the core's `agencies` service names them
// (an id is the path from the home directory to the root, `master` for the home directory itself).
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { agencyId } from '@agency/agencies'
import { intentAgency, type AgencyRead, type IntentAgency } from '../src/sources/intent.ts'

/** The agencies at `roots`. */
export const agenciesAt = (roots: readonly string[], home: string = homedir()): IntentAgency[] =>
  [...new Set(roots.map(root => resolve(root)))].map(root => intentAgency({ id: agencyId(root, resolve(home)), root }))

/** A read that always finds the agencies at `roots`. */
export const readRoots = (roots: readonly string[], home?: string): AgencyRead => async () => ({ agencies: agenciesAt(roots, home), missing: [] })
