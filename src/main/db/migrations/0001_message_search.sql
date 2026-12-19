-- Full-text search over finished messages.
-- message_id is indexed (not UNINDEXED) so a trigger can find a row with a fast MATCH instead of scanning.
-- Searches must filter on the content column: {content}: ...
-- Messages still streaming are left out; they are added once they finish.
CREATE VIRTUAL TABLE `messages_fts` USING fts5(
	content,
	message_id,
	tokenize = 'unicode61 remove_diacritics 2'
);
--> statement-breakpoint
CREATE TRIGGER `messages_fts_insert` AFTER INSERT ON `messages`
WHEN new.status <> 'streaming'
BEGIN
	INSERT INTO messages_fts (content, message_id) VALUES (new.content, new.id);
END;
--> statement-breakpoint
CREATE TRIGGER `messages_fts_finish` AFTER UPDATE OF status ON `messages`
WHEN old.status = 'streaming' AND new.status <> 'streaming'
BEGIN
	INSERT INTO messages_fts (content, message_id) VALUES (new.content, new.id);
END;
--> statement-breakpoint
CREATE TRIGGER `messages_fts_edit` AFTER UPDATE OF content ON `messages`
WHEN old.status <> 'streaming' AND new.status <> 'streaming'
BEGIN
	DELETE FROM messages_fts WHERE rowid IN (
		SELECT rowid FROM messages_fts WHERE messages_fts MATCH '{message_id}: "' || old.id || '"'
	);
	INSERT INTO messages_fts (content, message_id) VALUES (new.content, new.id);
END;
--> statement-breakpoint
CREATE TRIGGER `messages_fts_delete` AFTER DELETE ON `messages`
BEGIN
	DELETE FROM messages_fts WHERE rowid IN (
		SELECT rowid FROM messages_fts WHERE messages_fts MATCH '{message_id}: "' || old.id || '"'
	);
END;
