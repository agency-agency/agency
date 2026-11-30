// SHIM proof, not a product file. The donor's fakeService on 127.0.0.1, on a port chosen free at run time, its address written to $PROVE_SCRATCH/service.url. The person's half of the sign-in is a line written to $PROVE_SCRATCH/service.cmd: "approve <user code>", "deny <user code>", or "down" (the service stops answering).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fakeService } from '../tests/helpers.ts'

const scratch = process.env.PROVE_SCRATCH!
const svc = await fakeService()
writeFileSync(join(scratch, 'service.url'), svc.url)
const cmdFile = join(scratch, 'service.cmd')
setInterval(() => {
  if (!existsSync(cmdFile)) return
  const [cmd, code] = readFileSync(cmdFile, 'utf8').trim().split(/\s+/)
  if (cmd === undefined || cmd === '') return
  writeFileSync(cmdFile, '')
  if (cmd === 'approve' && code) svc.approve(code)
  else if (cmd === 'deny' && code) svc.deny(code)
  else if (cmd === 'down') void svc.close()
}, 50)
process.on('SIGTERM', () => process.exit(0))
