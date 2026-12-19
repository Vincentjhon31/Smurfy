// The messages of one conversation, kept current while a reply is written. Used by the conversation page and by canvas cards.
import { useCallback, useEffect, useState } from 'react';
import type { Message } from '@shared/types';
import { call, on } from './api';

/**
 * `count`: only the newest messages, for a card that shows a glimpse. null: all of them.
 * `version`: loads again whenever it changes.
 */
export function useMessages(id: string, count: number | null, version: unknown) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await (count === null ? call('conversations.messages', { id }) : call('conversations.tail', { id, count }));
      // Text that arrived while this was loading may be newer than the answer: keep the longer one.
      setMessages((previous) =>
        list.map((m) => {
          const shown = m.status === 'streaming' ? previous?.find((x) => x.id === m.id) : undefined;
          return shown && shown.content.length > m.content.length ? { ...m, content: shown.content } : m;
        }),
      );
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id, count]);

  useEffect(() => void load(), [load, version]);

  useEffect(() => {
    const stops = [
      on('run.text', (e) => {
        if (e.conversationId !== id) return;
        setMessages((list) => {
          const target = list?.find((m) => m.id === e.messageId);
          if (!list || !target) return list;
          if (target.content.length < e.offset) {
            void load(); // Something was missed: get the whole text.
            return list;
          }
          const content = target.content.slice(0, e.offset) + e.delta;
          return content.length <= target.content.length ? list : list.map((m) => (m.id === e.messageId ? { ...m, content } : m));
        });
      }),
      on('run.message', (message) => {
        if (message.conversationId === id) setMessages((list) => list?.map((m) => (m.id === message.id ? message : m)) ?? list);
      }),
    ];
    return () => stops.forEach((stop) => stop());
  }, [id, load]);

  return { messages, setMessages, error };
}
