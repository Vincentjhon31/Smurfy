// Decides why Copilot failed. It reports failures as text, so this goes by GitHub's own wording.
import type { RunError, RunErrorKind } from '@shared/types';

export function classifyCopilotFailure(text: string): RunError {
  const message = text.replace(/^Error:\s*/, '').trim();
  return { kind: kindOf(message), message: message || 'GitHub Copilot stopped without saying why.' };
}

function kindOf(text: string): RunErrorKind {
  if (/session .*not found/i.test(text)) return 'session_missing';
  if (/authentication (required|failed)|not (logged|signed) in|\b401\b|bad credentials|token (expired|revoked)/i.test(text)) return 'auth';
  // The plan's allowance is used up. It comes back with the next billing month, or when the user raises their budget.
  if (/quota_exceeded|no quota|exceeded your (premium|monthly|weekly|session|ai|usage|included)|(weekly|monthly|session|usage|credit) limit|out of (ai )?credits|\b402\b/i.test(text)) return 'usage_limit';
  if (/rate.?limit|too many requests|\b429\b/i.test(text)) return 'rate_limited';
  if (/\b5\d\d\b|overloaded|internal server error|bad gateway|service unavailable/i.test(text)) return 'server';
  if (/ECONN|ENOTFOUND|EAI_AGAIN|timed? ?out|fetch failed|network|dns|unable to connect/i.test(text)) return 'network';
  return 'unknown';
}
