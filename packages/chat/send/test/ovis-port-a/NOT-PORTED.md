# Ovis send cases not ported (Y10)

Donor: devswha/ovis @741a7f1d, `server/core/`. Each line names the donor file and case, then the reason.

## agent-input-send.test.ts

- "takes no colours from a viewport that is not the live screen ..." : screen reading (viewport vs live read); chat reads no screen, hc finds the draft itself.
- "reads again when text is typed between the viewport's read and the live one, and refuses over it" : the read-twice race is inside hc's draft check; the queue side (one call held in flight, nothing typed) is the first ported case.
- "takes the viewport for the live screen when the live read only holds a row more above it, as Gemini's does" : screen reading.
- "takes nothing from a read without colour, where a placeholder looks typed" : screen reading.
- "refuses a send to a working pi over text typed in its pi-powerline-footer box ..." : screen reading of a third-party footer.
- "sends to a working pi whose pi-powerline-footer box is empty ..." : screen reading.
- "sends to a working plain pi as before, though its stock box is misread under a rule of earlier output" : screen reading.

## input-line-send.test.ts

- (none beyond the ported ones; the three "types a long input line as before when herdr refuses its prompt" cases are ported with the opposite assertion, because factory-floor never falls back to typing a prompt)

## input-receipt.test.ts

- "Stop cancels the running ACP turn instead of typing into its terminal" : ACP keeper; factory-floor has no ACP child.
- "counts what a person types into a pane, by any way, and not the terminal's own answers or the mouse" : the pty input lane (typedInto); chat sends prompts only.
- "types a lone cursor key queued behind a key into a herdr-core attach ..." : raw keys through an attach; chat never sends keys.
- "sends a lone cursor key as hc's named key while the herdr-core attach is paused ..." : raw keys through an attach.

## chat-prompt-guard.test.ts

- "still types a chat message into a pane herdr finds no agent in" : factory-floor never types a prompt as keys; an hc `not_found` is a definite refusal (ported in input-line-send.spec.ts).
