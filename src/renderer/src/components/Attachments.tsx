// Photos and files of a message: in the message box before it is sent, and in the conversation afterwards.
import { FileText, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Attachment } from '@shared/types';
import { call } from '@/lib/api';
import { fileSize } from '@/lib/format';
import { attempt } from '@/stores/app';

/** Pictures seen lately, so scrolling doesn't load them again. */
const pictures = new Map<string, Promise<string | null>>();
const KEEP = 40;

function pictureOf(conversationId: string, id: string): Promise<string | null> {
  const known = pictures.get(id);
  if (known) return known;
  const loading = call('attachments.preview', { id: conversationId, attachmentId: id }).catch(() => null);
  pictures.set(id, loading);
  if (pictures.size > KEEP) pictures.delete(pictures.keys().next().value!);
  return loading;
}

/** `onRemove`: not sent yet, so it can still be taken out. */
export function Attachments({ conversationId, items, onRemove }: { conversationId: string; items: Attachment[]; onRemove?: (a: Attachment) => void }) {
  return (
    <ul aria-label="Attached files" className="flex flex-wrap gap-2">
      {items.map((a) => (
        <li key={a.id} className="group/file relative">
          <button
            type="button"
            title={`${a.name}, ${fileSize(a.size)}. Click to open.`}
            onClick={() => void attempt(() => call('attachments.open', { id: conversationId, attachmentId: a.id }))}
            className="block overflow-hidden rounded-[var(--radius-control)] border border-line bg-surface text-left hover:border-line-strong"
          >
            {a.picture ? <Picture conversationId={conversationId} a={a} small={onRemove !== undefined} /> : <File a={a} />}
          </button>
          {onRemove && (
            <button
              type="button"
              aria-label={`Remove ${a.name}`}
              title="Remove"
              onClick={() => onRemove(a)}
              className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border border-line-strong bg-raised text-muted hover:text-text"
            >
              <X size={11} />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function File({ a }: { a: Attachment }) {
  return (
    <span className="flex h-12 max-w-60 items-center gap-2.5 px-3">
      <FileText size={17} className="flex-none text-muted" />
      <span className="min-w-0">
        <span className="block truncate text-small">{a.name}</span>
        <span className="block text-caption text-faint">{fileSize(a.size)}</span>
      </span>
    </span>
  );
}

function Picture({ conversationId, a, small }: { conversationId: string; a: Attachment; small: boolean }) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void pictureOf(conversationId, a.id).then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
  }, [conversationId, a.id]);
  if (url === null) return <File a={a} />;
  return url ? <img src={url} alt={a.name} className={small ? 'size-12 object-cover' : 'max-h-56 max-w-72 object-contain'} /> : <span className={`block ${small ? 'size-12' : 'h-32 w-44'}`} />;
}
