CREATE TABLE chat_model_settings_new (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    openrouter_enabled INTEGER NOT NULL DEFAULT 1,
    default_model TEXT NOT NULL,
    enabled_models_json TEXT NOT NULL,
    catalog_json TEXT NOT NULL,
    catalog_fetched_at TEXT,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    autonomy_mode TEXT NOT NULL DEFAULT 'review'
        CHECK (autonomy_mode IN ('review', 'private', 'workspace'))
);

INSERT INTO chat_model_settings_new(
    id, openrouter_enabled, default_model, enabled_models_json, catalog_json,
    catalog_fetched_at, updated_at, version, autonomy_mode
)
SELECT
    id, openrouter_enabled, default_model, enabled_models_json, catalog_json,
    catalog_fetched_at, updated_at, version, autonomy_mode
FROM chat_model_settings;

DROP TABLE chat_model_settings;
ALTER TABLE chat_model_settings_new RENAME TO chat_model_settings;
