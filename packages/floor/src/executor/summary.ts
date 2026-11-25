// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/executor/dshd-summary.ts
// Changed: a worker is an hc terminal that ended with exit 0 and no report, not a dshd unit; the name pattern follows hc names.
/** The Report summary the executor gives a worker that exited 0 without a report; it imports nothing, so a Source may read it. */
const NO_ANSWER = /^Worker [a-z0-9][a-z0-9_.-]* exited without a report\.$/
/** The whole summary of an Assignment whose worker `name` exited 0 and reported nothing: the Ticket ended with no result. */
export const noAnswerSummary = (name: string): string => `Worker ${name} exited without a report.`
/** Whether a Report's summary is the one `noAnswerSummary` writes, so its worker gave no answer. */
export const isNoAnswer = (summary: string): boolean => NO_ANSWER.test(summary)
