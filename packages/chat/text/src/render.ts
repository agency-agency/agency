import type { ConversationTurn, ConversationPart } from '@factory-floor/chat-model'

export interface RenderOptions {
  width?: number
  color?: boolean
  tail?: number
}

const CSI = /\u001b\[[0-?]*[ -\/]*[@-~]/g
const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g
const TAB = /\t/g
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g

export function stripControl(s: string): string {
  return s.replace(CSI, '').replace(OSC, '').replace(TAB, ' ').replace(CONTROL, '')
}

export function wrap(text: string, width: number): string[] {
  const w = width < 10 ? 10 : width
  const result: string[] = []
  for (const line of text.split('\n')) {
    const before = result.length
    if (line !== '') {
      const words = line.split(' ')
      let current = ''
      for (const word of words) {
        if (word === '') continue
        if (current === '') {
          if (word.length <= w) {
            current = word
          } else {
            let rest = word
            while (rest.length > w) {
              result.push(rest.slice(0, w))
              rest = rest.slice(w)
            }
            current = rest
          }
          continue
        }
        const candidate = current + ' ' + word
        if (candidate.length <= w) {
          current = candidate
          continue
        }
        result.push(current)
        current = ''
        if (word.length <= w) {
          current = word
        } else {
          let rest = word
          while (rest.length > w) {
            result.push(rest.slice(0, w))
            rest = rest.slice(w)
          }
          current = rest
        }
      }
      if (current !== '') result.push(current)
    }
    if (result.length === before) result.push('')
  }
  return result
}

export function formatTime(ts: string | null): string {
  if (ts === null) return '--'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return '--'
  const pad = (n: number): string => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    ` ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  )
}

function nonEmptyLines(text: string): string[] {
  return text.split('\n').filter((line) => line !== '')
}

function renderPart(part: ConversationPart, width: number, color: boolean): string[] {
  switch (part.kind) {
    case 'text': {
      const lines = wrap(stripControl(part.text), width)
      if (part.failed === true && lines.length > 0) {
        lines[0] = '! ' + (lines[0] ?? '')
      }
      return lines
    }
    case 'thinking': {
      const line = `thinking (${part.text.length} chars)`
      return [color ? `\u001b[2m${line}\u001b[0m` : line]
    }
    case 'tool': {
      const name = stripControl(part.name)
      const summary = stripControl(part.summary).replace(/\n/g, ' ')
      const status = part.error === true ? 'error' : (part.state ?? 'ok')
      const marker =
        status === 'error' && color ? '\u001b[31m[error]\u001b[0m' : `[${status}]`
      const lines = [`* ${name}: ${summary} ${marker}`]
      if (status === 'error') {
        for (const line of nonEmptyLines(stripControl(part.output)).slice(0, 6)) {
          lines.push('  ' + line.slice(0, width))
        }
      }
      return lines
    }
    case 'notice': {
      const line = `-- ${stripControl(part.text).replace(/\n/g, ' ')} --`
      return [color ? `\u001b[33m${line}\u001b[0m` : line]
    }
    case 'compact':
      return ['== compacted ==']
    case 'shell': {
      const lines = [`$ ${stripControl(part.command)}`]
      const output = [
        ...nonEmptyLines(stripControl(part.stdout ?? '')),
        ...nonEmptyLines(stripControl(part.stderr ?? '')),
      ]
      for (const line of output.slice(0, 6)) {
        lines.push('  ' + line.slice(0, width))
      }
      return lines
    }
    case 'image':
      return ['[image]']
    case 'skill': {
      const name = stripControl(part.skill.name)
      return [`+ skill ${name} (${part.skill.status})`]
    }
  }
}

export function renderText(turns: ConversationTurn[], opts: RenderOptions = {}): string {
  const width = Math.max(10, opts.width ?? 100)
  const color = opts.color === true
  const selected =
    opts.tail !== undefined && Number.isInteger(opts.tail) && opts.tail > 0
      ? turns.slice(-opts.tail)
      : turns
  const blocks: string[] = []
  for (const turn of selected) {
    const headerText = `[${turn.role}] ${formatTime(turn.ts)}`
    const header = color ? `\u001b[1m${headerText}\u001b[0m` : headerText
    const lines = [header]
    for (const part of turn.parts) {
      lines.push(...renderPart(part, width, color))
    }
    blocks.push(lines.join('\n'))
  }
  return blocks.join('\n\n')
}
