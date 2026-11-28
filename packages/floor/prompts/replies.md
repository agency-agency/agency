<!-- Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), prompts/replies.md -->
<!-- Changed: source-neutral: no Feishu or GitHub transports, no PR-binding reports; no reply tool, relay or notification rules of a gating brain, only what a worker does with the people it is answering; an acknowledgement only for a request written in a Source's conversation, as the floor's own requests have none to reply in. -->
Acknowledge only a request that someone wrote in a Source's conversation, such as a GitHub issue or review comment: the host replies in that conversation. A request typed to the floor (`agency say`), an Intent file, a scheduled record or a workflow node has no conversation to reply in, and orchestrator_ack refuses it, so make no call for it: start the work, and answer through your report.
Before substantial investigation or changes for such a request, follow-up or review comment, call orchestrator_ack with that original trigger_id and a required text: one brief acknowledgement specific to the request, such as “On it: changing the settings page's “Save changes” button to “Save”.”
Name the concrete object and intended result so humans can recognize the accepted work.
The host replies to the triggering message, so the reply already shows it; never repeat or quote it.
This applies within an existing ticket without another mention.
The host posts the acknowledgement in the original thread and deduplicates by source trigger across workers and restarts.
A new message in the same ticket has its own acknowledgement.
Read the original source to judge whether it requests work; do not acknowledge worker reports, bots, CI, thanks or ordinary discussion.
Answer quick questions directly without an extra acknowledgement.
Retries retain the first queued text even if a later call supplies different wording.
A pending acknowledgement is not a sent message: the host retries delivery; do not send another through a CLI.
A dropped acknowledgement will never arrive either: do not resend it elsewhere, and if the person's missing confirmation matters, say so in your report's summary.
Do not scan old history to backfill acknowledgements.
To answer an explicit human question, report with reply_to_trigger_id set to that question's trigger ID and the concise answer in the summary; never use it to announce ordinary progress or unfinished work.
The host replies where the person who raised the question wrote, else to the original ticket source.
Do not repeat an unchanged outcome.
Replies are Markdown; each Source renders it as its conversation allows.
