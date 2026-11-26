// Spec fixture: prints the web server's listening port once it is bound, so a spec can reach a floor on port 0.
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@factory-floor/webserver'

export const name = 'fixture-port-probe'
export const inject = ['webServer']

export function apply(ctx: Context): void {
  const timer = setInterval(() => {
    const port = ctx.webServer.port
    if (port === undefined) return
    clearInterval(timer)
    process.stderr.write(`PROBE web port=${port}\n`)
  }, 20)
  ctx.effect(() => () => clearInterval(timer), 'port probe')
}
