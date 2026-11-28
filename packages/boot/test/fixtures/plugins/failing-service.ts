// Spec fixture: a service plugin whose init fails, as the commands-socket row does when a floor already holds its socket.
import { Service, type Context } from '@deepseek-ai/cordis'

export default class Failing extends Service {
  constructor(ctx: Context) {
    super(ctx, 'failing')
  }

  async [Service.init](): Promise<void> {
    throw new Error('fixture service init failed on purpose')
  }
}
