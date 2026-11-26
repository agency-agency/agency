// The default approval hub of a ChatService: chat-approvals' ChatApprovals in <stateDir>/approvals, wired to the
// service's hooks. A subpath of its own (`@factory-floor/chat/approvals`) because chat-approvals uses a constructor
// parameter property: it needs `node --experimental-transform-types` (the floor's run mode), while the service entry
// itself runs under plain `node` (chat-dev --file).
import { join } from 'node:path'

import { ChatApprovals, type ChatApprovalsOptions } from '@factory-floor/chat-approvals'

import type { ApprovalHooks, ApprovalsPort } from './service.ts'

/** A factory for ChatServiceOptions.approvals: `new ChatService({ ..., approvals: chatApprovals() })`. */
export function chatApprovals(extra: Omit<ChatApprovalsOptions, 'dir' | 'onChange' | 'onTurn' | 'onCommand' | 'log'> & { dir?: string } = {}): (hooks: ApprovalHooks) => ApprovalsPort {
  return (hooks) => {
    const dir = extra.dir ?? (hooks.stateDir ? join(hooks.stateDir, 'approvals') : '')
    if (!dir) throw new Error('chatApprovals: the service has no stateDir and no dir was given')
    return new ChatApprovals({
      ...extra,
      dir,
      onChange: hooks.onChange,
      onTurn: hooks.onTurn,
      onCommand: hooks.onCommand,
      log: hooks.log,
    })
  }
}
