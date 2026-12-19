// Decides why a Codex reply failed, from the cause Codex names (its codexErrorInfo) and, failing that, its words.
import type { RunError, RunErrorKind } from '@shared/types';

export function classifyCodexFailure(message: string, info: unknown, resetsAt: number | null = null): RunError {
  const kind = kindOf(message, info);
  return { kind, message: message.trim() || 'ChatGPT stopped without saying why.', ...(kind === 'usage_limit' ? { resetsAt } : {}) };
}

function kindOf(message: string, info: unknown): RunErrorKind {
  const cause = typeof info === 'string' ? info : info && typeof info === 'object' ? (Object.keys(info)[0] ?? '') : '';
  switch (cause) {
    case 'usageLimitExceeded':
    case 'sessionBudgetExceeded':
      return 'usage_limit';
    case 'rateLimitExceeded':
      return 'rate_limited';
    case 'unauthorized':
      return 'auth';
    case 'apiKeySpendLimitExceeded':
    case 'projectSpendLimitExceeded':
    case 'organizationSpendLimitExceeded':
    case 'gatewaySpendLimitExceeded':
      return 'billing';
    case 'serverOverloaded':
    case 'internalServerError':
    case 'policyCapacityUnavailable':
      return 'server';
    case 'httpConnectionFailed':
    case 'responseStreamConnectionFailed':
    case 'responseStreamDisconnected':
    case 'responseTooManyFailedAttempts':
      return 'network';
    case 'threadRollbackFailed':
      return 'session_missing';
  }
  if (/usage limit|hit your .*limit/i.test(message)) return 'usage_limit';
  if (/not (?:logged|signed) in|log ?in again|sign ?in again|unauthori[sz]ed|token .*(?:expired|revoked)|refresh token/i.test(message)) return 'auth';
  if (/no (?:rollout|thread|session) found|thread not found|unknown thread/i.test(message)) return 'session_missing';
  if (/timed out|connection (?:error|refused|reset)|ENOTFOUND|EAI_AGAIN|ECONN|network/i.test(message)) return 'network';
  if (/\b5\d\d\b|overloaded|internal server error/i.test(message)) return 'server';
  return 'unknown';
}
