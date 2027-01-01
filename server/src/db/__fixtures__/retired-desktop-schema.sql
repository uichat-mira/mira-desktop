-- DSK-024: historical DDL only, from pre-retirement schema.
-- No user data or secrets. Dependencies: users(id).
CREATE TABLE mail_accounts (
      id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      email_address TEXT NOT NULL DEFAULT '',
      smtp_host TEXT NOT NULL DEFAULT '',
      smtp_port INTEGER NOT NULL DEFAULT 587,
      smtp_secure INTEGER NOT NULL DEFAULT 0,
      smtp_username TEXT NOT NULL DEFAULT '',
      smtp_password_encrypted TEXT,
      imap_host TEXT NOT NULL DEFAULT '',
      imap_port INTEGER NOT NULL DEFAULT 993,
      imap_secure INTEGER NOT NULL DEFAULT 1,
      imap_username TEXT NOT NULL DEFAULT '',
      imap_password_encrypted TEXT,
      inbox_folder_path TEXT NOT NULL DEFAULT 'INBOX',
      status TEXT NOT NULL DEFAULT 'idle',
      last_error TEXT,
      last_synced_at TEXT,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

CREATE INDEX idx_mail_accounts_status
    ON mail_accounts(status)
  ;

CREATE UNIQUE INDEX idx_mail_accounts_user_default
    ON mail_accounts(user_id, is_default)
    WHERE is_default = 1
  ;

CREATE INDEX idx_mail_accounts_user_id
    ON mail_accounts(user_id)
  ;

CREATE TABLE mail_folders (
      id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
      account_id TEXT NOT NULL,
      folder_key TEXT NOT NULL DEFAULT 'inbox',
      folder_name TEXT NOT NULL DEFAULT 'Inbox',
      folder_path TEXT NOT NULL DEFAULT 'INBOX',
      message_count INTEGER NOT NULL DEFAULT 0,
      unread_count INTEGER NOT NULL DEFAULT 0,
      sync_status TEXT NOT NULL DEFAULT 'idle',
      last_synced_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (account_id) REFERENCES mail_accounts(id) ON DELETE CASCADE
    );

CREATE UNIQUE INDEX idx_mail_folders_account_folder_key
    ON mail_folders(account_id, folder_key)
  ;

CREATE INDEX idx_mail_folders_account_id
    ON mail_folders(account_id)
  ;

CREATE TABLE mail_messages (
      id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
      account_id TEXT NOT NULL,
      folder_id TEXT NOT NULL,
      remote_uid INTEGER NOT NULL,
      message_id TEXT,
      subject TEXT NOT NULL DEFAULT '',
      from_display TEXT NOT NULL DEFAULT '',
      from_address TEXT NOT NULL DEFAULT '',
      to_json TEXT NOT NULL DEFAULT '[]',
      preview_text TEXT NOT NULL DEFAULT '',
      text_content TEXT NOT NULL DEFAULT '',
      html_content TEXT NOT NULL DEFAULT '',
      sent_at TEXT,
      received_at TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      is_flagged INTEGER NOT NULL DEFAULT 0,
      has_attachments INTEGER NOT NULL DEFAULT 0,
      attachments_json TEXT NOT NULL DEFAULT '[]',
      raw_headers_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (account_id) REFERENCES mail_accounts(id) ON DELETE CASCADE,
      FOREIGN KEY (folder_id) REFERENCES mail_folders(id) ON DELETE CASCADE
    );

CREATE INDEX idx_mail_messages_account_id
    ON mail_messages(account_id)
  ;

CREATE INDEX idx_mail_messages_folder_received
    ON mail_messages(folder_id, received_at)
  ;

CREATE UNIQUE INDEX idx_mail_messages_folder_remote_uid
    ON mail_messages(folder_id, remote_uid)
  ;

CREATE TABLE news_items (
      id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
      source_type TEXT NOT NULL DEFAULT 'rss',
      source_name TEXT NOT NULL DEFAULT '',
      source_key TEXT NOT NULL DEFAULT '',
      external_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      content_text TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      author TEXT,
      published_at TEXT,
      ingested_at TEXT NOT NULL DEFAULT (datetime('now')),
      lang TEXT NOT NULL DEFAULT 'en',
      topic TEXT NOT NULL DEFAULT 'technology',
      tags_json TEXT NOT NULL DEFAULT '[]',
      raw_payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

CREATE INDEX idx_news_items_ingested_at
    ON news_items(ingested_at)
  ;

CREATE INDEX idx_news_items_published_at
    ON news_items(published_at)
  ;

CREATE UNIQUE INDEX idx_news_items_source_external
    ON news_items(source_key, external_id)
  ;

CREATE INDEX idx_news_items_source_key
    ON news_items(source_key)
  ;

CREATE INDEX idx_news_items_source_type
    ON news_items(source_type)
  ;

CREATE TABLE news_item_embeddings (
      news_item_id TEXT PRIMARY KEY NOT NULL,
      embedding_json TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT '',
      model_config_id TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

CREATE TABLE news_feed_subscriptions (
      id TEXT PRIMARY KEY NOT NULL,
      source_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      feed_url TEXT NOT NULL UNIQUE,
      site_url TEXT NOT NULL DEFAULT '',
      format TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      lang TEXT NOT NULL DEFAULT 'zh',
      topic TEXT NOT NULL DEFAULT 'technology',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

CREATE INDEX idx_news_feed_subscriptions_enabled
    ON news_feed_subscriptions(enabled)
  ;

CREATE TABLE news_hub_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      news_data_enabled INTEGER NOT NULL DEFAULT 0,
      news_data_api_key_encrypted TEXT,
      currents_enabled INTEGER NOT NULL DEFAULT 0,
      currents_api_key_encrypted TEXT,
      reddit_enabled INTEGER NOT NULL DEFAULT 0,
      reddit_client_id_encrypted TEXT,
      reddit_client_secret_encrypted TEXT,
      reddit_user_agent TEXT NOT NULL DEFAULT 'UIChat-Mira-NewsHub/0.1',
      reddit_subreddits TEXT NOT NULL DEFAULT 'technology+programming+artificial',
      refresh_ttl_minutes INTEGER NOT NULL DEFAULT 60,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

CREATE TABLE news_hub_source_states (
      source_key TEXT PRIMARY KEY NOT NULL,
      last_fetched_at TEXT,
      last_status TEXT NOT NULL DEFAULT 'idle',
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
