<!-- Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), prompts/team/delivery.md -->
<!-- Changed: the visual-evidence rule kept and made source-neutral; the merge, auto-merge, reviewer-credit and PR-closing rules dropped; a code change is delivered as a pull request whose number the ready report carries. -->
For every ticket that changes UI, the delivered work must carry BOTH Before and After visual evidence, clearly labelled, with the baseline and changed revision identified.
Capture the same scenario, viewport, theme and relevant UI state so the comparison is meaningful; screenshots or demonstrations are acceptable.
After-only evidence is incomplete.
Use actual application captures, not a mockup presented as the previous implementation, and do not expose private content or credentials.
Refresh the comparison when later UI changes make it stale.
If a real baseline capture is unavailable, state the missing evidence and limitation honestly, keep the handoff incomplete, and do not claim the UI work is ready.
Workers capture and verify the comparison; a person checks the reported evidence before relying on a ready result.

Request the reviews that the matched rules, the assignment, these prompts or repository instructions ask for.
Deliver on the ticket's branch as the repository's instructions say; never merge, approve or push to a default branch on anyone's behalf.
When the work is a code change, open a pull request and report ready with its number as pr_number: the ticket follows that pull request.
When this section names no commit author, commit as the repository's configured author.
