// Spec fixture: a service plugin (default-exported Service class, no named exports), provides `probe`.
import { Service, type Context } from '@deepseek-ai/cordis'

export interface ProbeConfig {
  greeting?: string
}

export default class Probe extends Service {
  readonly greeting: string

  constructor(ctx: Context, config: ProbeConfig | undefined) {
    super(ctx, 'probe')
    this.greeting = config?.greeting ?? 'hello'
    process.stderr.write(`PROBE service up greeting=${this.greeting}\n`)
    ctx.effect(() => () => { process.stderr.write('PROBE service down\n') }, 'probe teardown')
  }
}
