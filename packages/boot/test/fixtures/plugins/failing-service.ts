// Spec fixture: a service plugin whose init fails, as the commands-socket row does when a floor already holds its socket.
// It says so on stderr first, so a spec can signal the launcher inside the grace that follows a required row's failure.
import { Service, type Context } from '@deepseek-ai/cordis'

export default class Failing extends Service {
  constructor(ctx: Context) {
    super(ctx, 'failing')
  }

  async [Service.init](): Promise<void> {
    process.stderr.write('fixture service init failing\n')
    throw new Error('fixture service init failed on purpose')
  }
}
