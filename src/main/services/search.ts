// Search across conversation titles, message text (SQLite FTS5) and project names.
import type { SearchHit } from '@shared/types';
import type { ServiceContext } from './context';

/**
 * Turns what the user typed into a safe FTS5 query: each word becomes a quoted prefix term,
 * so characters like " * ( - : have no special meaning. Returns null if nothing searchable is left.
 */
export function toFtsQuery(text: string): string | null {
  const words = text
    .split(/\s+/)
    .map((w) => w.replace(/["\u0000]/g, '').trim())
    .filter((w) => w.length > 0)
    .slice(0, 8);
  if (words.length === 0) return null;
  return `{content}: (${words.map((w) => `"${w}"*`).join(' AND ')})`;
}

function likePattern(text: string): string {
  return `%${text.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** How many of the best matches are looked at. Many of them can be in the same conversation, or in Trash. */
const BEST = 500;

export function createSearchService(ctx: ServiceContext) {
  const titleStmt = ctx.sqlite.prepare(`
    select c.id, c.title, c.updated_at as updatedAt, p.name as projectName
    from conversations c left join projects p on p.id = c.project_id
    where c.deleted_at is null and c.title like ? escape '\\'
    order by c.updated_at desc limit ?`);

  // First the best matches, then what belongs to them. A common word can match every message there is.
  const bestStmt = ctx.sqlite.prepare(`select rowid, message_id as messageId from messages_fts where messages_fts match ? order by rank limit ${BEST}`);
  const aboutStmt = ctx.sqlite.prepare(`
    select c.id as conversationId, c.title, c.updated_at as updatedAt, p.name as projectName
    from messages m
    join conversations c on c.id = m.conversation_id
    left join projects p on p.id = c.project_id
    where m.id = ? and c.deleted_at is null`);
  const snippetStmt = ctx.sqlite.prepare(`select snippet(messages_fts, 0, '[[', ']]', '…', 14) as snippet from messages_fts where messages_fts match ? and rowid = ?`);

  const projectStmt = ctx.sqlite.prepare(`
    select id, name, root_path as rootPath, updated_at as updatedAt from projects
    where name like ? escape '\\' or root_path like ? escape '\\'
    order by updated_at desc limit ?`);

  function query(text: string, limit: number): SearchHit[] {
    const trimmed = text.trim();
    if (!trimmed) return [];
    const hits: SearchHit[] = [];
    const seen = new Set<string>();
    const like = likePattern(trimmed);

    for (const p of projectStmt.all(like, like, 5) as { id: string; name: string; rootPath: string; updatedAt: number }[]) {
      hits.push({ kind: 'project', id: p.id, conversationId: null, title: p.name, snippet: p.rootPath, projectName: null, updatedAt: p.updatedAt });
    }
    for (const c of titleStmt.all(like, limit) as { id: string; title: string; updatedAt: number; projectName: string | null }[]) {
      seen.add(c.id);
      hits.push({ kind: 'conversation', id: c.id, conversationId: c.id, title: c.title, snippet: '', projectName: c.projectName, updatedAt: c.updatedAt });
    }
    const fts = toFtsQuery(trimmed);
    if (fts && trimmed.length > 1) {
      // A single letter is in nearly every message, which says nothing and takes the longest to find.
      const best = bestStmt.all(fts) as { rowid: number; messageId: string }[];
      for (const { rowid, messageId } of best) {
        if (hits.length >= limit + 5) break;
        const about = aboutStmt.get(messageId) as { conversationId: string; title: string; updatedAt: number; projectName: string | null } | undefined;
        if (!about || seen.has(about.conversationId)) continue; // one hit per conversation: its best match
        seen.add(about.conversationId);
        const { snippet } = snippetStmt.get(fts, rowid) as { snippet: string };
        hits.push({ kind: 'conversation', id: about.conversationId, conversationId: about.conversationId, title: about.title, snippet, projectName: about.projectName, updatedAt: about.updatedAt });
      }
    }
    return hits.slice(0, limit + 5);
  }

  return { query };
}
export type SearchService = ReturnType<typeof createSearchService>;
