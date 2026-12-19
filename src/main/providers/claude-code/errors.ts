// Decides why a Claude Code run failed. Wording comes from Anthropic's error reference
// (code.claude.com/docs/en/errors) and from output recorded on a real install.
import type { RunError, RunErrorKind } from '@shared/types';

export interface FailureFacts {
  /** The human-readable text Claude Code printed. */
  text: string;
  /** Machine-readable cause on the assistant event, such as authentication_failed or rate_limit. */
  code: string | null;
  /** From a result event that never started, such as resume_target_not_found. */
  startupFailure: string | null;
  /** True if a rate_limit_event said the plan's limit was reached. */
  limited: boolean;
  resetsAt: number | null;
}

export function classifyClaudeFailure(facts: FailureFacts): RunError {
  const kind = kindOf(facts);
  return {
    kind,
    message: facts.text.trim() || 'Claude Code stopped without saying why.',
    ...(kind === 'usage_limit' ? { resetsAt: facts.resetsAt } : {}),
  };
}

function kindOf({ text, code, startupFailure, limited }: FailureFacts): RunErrorKind {
  if (startupFailure === 'resume_target_not_found' || /no conversation found with session id|this session was started with/i.test(text)) {
    return 'session_missing';
  }
  // "Server is temporarily limiting requests (not your usage limit)" must never count as a usage limit.
  if (/temporarily limiting requests|not your usage limit/i.test(text)) return 'rate_limited';
  if (/hit your (?:[\w-]+ )*limit/i.test(text)) return 'usage_limit';
  if (
    code === 'authentication_failed' ||
    /not logged in|login expired|invalid api key|token revoked|invalid authentication credentials|session has expired|organization has disabled/i.test(text)
  ) {
    return 'auth';
  }
  if (code === 'billing_error' || /credit balance is too low/i.test(text)) return 'billing';
  if (code === 'rate_limit' || /request rejected \(429\)/i.test(text)) return limited ? 'usage_limit' : 'rate_limited';
  if (code === 'overloaded' || code === 'server_error' || /\b5\d\d\b.*(error|overloaded)|overloaded|internal server error/i.test(text)) return 'server';
  if (/no response from api|timed out|connection error|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|unable to connect/i.test(text)) return 'network';
  return 'unknown';
}
